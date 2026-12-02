/**
 * The scouted area on the hexa map: every triad a scout covered, flat on the terrain in exactly
 * THAT scout's colour (the legend's, the string's, the pin head's) — one custom MapLibre WebGL2 layer, ONE instanced draw for every triad.
 *
 * A triad is drawn as its own triangle (the top face of a template prism whose bevel and walls are no
 * longer used: no extrusion), draped on the same DEM the lattice drapes on (FieldLatticeLayer's
 * DEM_GLSL) a hair above the lattice's own triangles (TRI_LIFT_M + TOP_CLEAR_M), so the two never
 * z-fight. Per instance: its three corners (mercator relative to a farm reference, float32) and its
 * colour (RGB, refilled on a highlight change, never geometry). Solid and unshaded, so it reads as the
 * scout's own colour; far triads still fade into the paper haze.
 *
 * Focus (./focus, as the tree map): an item is either FINE (a scouted triad) or COARSE (one of the six
 * triangles of a scouted Hexa). Blocks in focus — near the view's centre, zoomed in — draw their fine
 * items; every other block its coarse ones, so out of focus the scouted area reads as whole Hexas.
 * Both sets sit in the one instance buffer; per frame only a small uniform of per-block flags
 * changes (the vertex shader drops what is not shown), never a buffer.
 *
 * ``setScoutColors(fn)`` gives each scout's colour (softened toward the paper, ``softTone``);
 * ``setHighlight(scout)`` keeps that scout's triads in colour and pales the others. Drawn in the top
 * view too (flat), so 2D and 3D show the same scouted area.
 */
import type maplibregl from "maplibre-gl";
import { demScale, sampleDem, type DemGrid } from "@/lib/farm-dem";
import { DEM_GLSL, TRI_LIFT_M, uploadDemTexture, uploadGradTexture } from "./FieldLatticeLayer";
import { mercPerMetre, mercXY, projectMerc } from "./pins-geometry";
import { HAZE_MAX, HAZE_RGB, centreMerc, hazeRange } from "./soft-view";
import { boxInFocus, mapFocus, type Focus } from "./focus";
import { BASEMAP_EVENT } from "./basemaps";
import { MAP_DARK, mapIsDark } from "@/lib/map-theme";

export const SCOUTED_TRIADS_LAYER_ID = "scouted-triads-3d";

export interface TriadItem {
  key: string;
  /** the three LngLat corners */
  ring: [number, number][];
  /** metres above the terrain (hexa-3d raiseM) */
  raiseM: number;
  scout: string;
  /** its block (focus is per block); absent = always shown as fine */
  block?: string;
  /** part of a scouted Hexa, shown when the block is out of focus */
  coarse?: boolean;
  /** part of a scouted cluster (hexa-clusters): shown, alone, when zoomed out past CLUSTER_ZOOM */
  cluster?: boolean;
}

/** Below this zoom the scouted area is drawn as clusters (the level above the Hexa) only. */
export const CLUSTER_ZOOM = 16;

/** Blocks the focus flags can tell apart (a vec4 uniform array of MAX_FOCUS_BLOCKS / 4). */
export const MAX_FOCUS_BLOCKS = 256;

/** Bevel (chamfer) size, metres: horizontal inset = vertical drop. Capped by the triangle and raise. */
export const BEVEL_M = 0.35;
/** Every scouted triad stands this high off the map (metres): one minimal, uniform extrusion, so the
 *  scouted area reads as a low relief of equal blocks. Flattens with the top view (u_k). */
export const TRIAD_EXTRUDE_M = 0.7;
/** A prism's top never sits below this far over the lattice's triangles (metres × exaggeration). */
export const TOP_CLEAR_M = 0.15;
/** Opacity of the scouted area: solid (the clay look shades it; nothing shows through). */
export const TRIAD_ALPHA = 1;
/** Clay look: how far a scout's colour is lifted toward the paper — a pale tint of the same hue,
 *  so the scene stays high-key and the light and shadow of the ground carry the depth. The
 *  pins, strings and marker keep the full colour as the accent. */
export const CLAY_TINT = 0.5;
/* Clay light: FieldLatticeLayer DEM_GLSL ``clayLit`` (one slope texture shared in spirit by both layers). */
/** Where dimmed (non-highlighted) triads land between the colour and the paper. */
const DIM_TOWARD = 0.72;
/** How far the lit colour is softened: toward the paper, and toward its own grey. */
export const SOFT_TOWARD_PAPER = 0.14;
export const SOFT_DESATURATE = 0.18;
const PAPER_LIGHT: [number, number, number] = [0xf3, 0xef, 0xe6];
/** What colours are mixed towards: the paper, or on the dark map its charcoal (so a dimmed triad sinks into the ground). */
const paper = (): [number, number, number] => (mapIsDark() ? MAP_DARK.paper : PAPER_LIGHT);
/** The clay lift towards the paper: a pale tint on the light map; on the dark map the scout's colour stays (nearly) whole, so it keeps its contrast. */
const clayTintK = () => (mapIsDark() ? 0.1 : CLAY_TINT);
export const FLOATS_PER_INSTANCE = 7; // 3 corners (x, y) + raise

/* ---------- pure builders (tested) ---------- */

/**
 * The template prism: per vertex [corner, inset, level, face]. level 0 = ground, 1 = shoulder (top
 * minus bevel), 2 = top; face -1 = top, 0..2 = chamfer on edge k (corner k → k+1), 3..5 = wall on
 * edge k-3. Non-indexed triangles, so each face has its own vertices (flat shading).
 */
export function buildPrismTemplate(): Float32Array {
  const v: number[] = [];
  const push = (c: number, inset: number, level: number, face: number) => v.push(c, inset, level, face);
  for (const c of [0, 1, 2]) push(c, 1, 2, -1);
  for (let k = 0; k < 3; k++) {
    const a = k;
    const b = (k + 1) % 3;
    // chamfer: outer shoulder a, b → inset top b, a
    push(a, 0, 1, k); push(b, 0, 1, k); push(b, 1, 2, k);
    push(a, 0, 1, k); push(b, 1, 2, k); push(a, 1, 2, k);
  }
  for (let k = 0; k < 3; k++) {
    const a = k;
    const b = (k + 1) % 3;
    // wall: ground a, b → shoulder b, a
    push(a, 0, 0, 3 + k); push(b, 0, 0, 3 + k); push(b, 0, 1, 3 + k);
    push(a, 0, 0, 3 + k); push(b, 0, 1, 3 + k); push(a, 0, 1, 3 + k);
  }
  return new Float32Array(v);
}
export const PRISM_VERTS = 39;

export interface TriadInstances {
  /** farm reference, mercator [x, y] (float64) */
  ref: [number, number];
  /** per instance: c0x c0y c1x c1y c2x c2y (mercator − ref) raise */
  data: Float32Array;
  n: number;
  keys: string[];
  scouts: string[];
  /** per instance centroid, mercator (float64), for CPU picking */
  centre: Float64Array;
  /** per instance [block index, coarse 0/1] */
  meta: Float32Array<ArrayBuffer>;
  /** block names by index and their mercator boxes [x0, y0, x1, y1] */
  blocks: string[];
  boxes: Float64Array;
}

/** The instance buffer for the items (a typed-array fill, no per-triad objects). Rings with fewer
 *  than three corners are skipped. ``ref`` defaults to the first item's first corner. */
export function buildTriadInstances(items: TriadItem[], ref?: [number, number]): TriadInstances {
  const ok = items.filter((it) => it.ring && it.ring.length >= 3);
  const n = ok.length;
  const data = new Float32Array(n * FLOATS_PER_INSTANCE);
  const centre = new Float64Array(n * 2);
  const keys: string[] = new Array(n);
  const scouts: string[] = new Array(n);
  const r: [number, number] = ref ?? (n ? mercXY(ok[0].ring[0][0], ok[0].ring[0][1]) : [0, 0]);
  const meta = new Float32Array(n * 2);
  const blocks: string[] = [];
  const blockIdx = new Map<string, number>();
  const box: number[] = [];
  for (let i = 0; i < n; i++) {
    const it = ok[i];
    const o = i * FLOATS_PER_INSTANCE;
    let sx = 0;
    let sy = 0;
    const bname = it.block ?? "";
    let bi = blockIdx.get(bname);
    if (bi === undefined) {
      bi = blocks.length;
      blockIdx.set(bname, bi);
      blocks.push(bname);
      box.push(Infinity, Infinity, -Infinity, -Infinity);
    }
    meta[i * 2] = it.block === undefined ? -1 : bi;
    meta[i * 2 + 1] = it.cluster ? 2 : it.coarse ? 1 : 0;
    for (let c = 0; c < 3; c++) {
      const [x, y] = mercXY(it.ring[c][0], it.ring[c][1]);
      data[o + c * 2] = x - r[0];
      data[o + c * 2 + 1] = y - r[1];
      sx += x;
      sy += y;
      const b4 = bi * 4;
      box[b4] = Math.min(box[b4], x);
      box[b4 + 1] = Math.min(box[b4 + 1], y);
      box[b4 + 2] = Math.max(box[b4 + 2], x);
      box[b4 + 3] = Math.max(box[b4 + 3], y);
    }
    data[o + 6] = it.raiseM;
    centre[i * 2] = sx / 3;
    centre[i * 2 + 1] = sy / 3;
    keys[i] = it.key;
    scouts[i] = it.scout;
  }
  return { ref: r, data, n, keys, scouts, centre, meta, blocks, boxes: Float64Array.from(box) };
}

/** Per-block focus flags (1 = in focus) for the shader, packed as vec4s. Pure. */
export function focusFlags(boxes: ArrayLike<number>, nBlocks: number, f: Focus, out?: Float32Array): Float32Array {
  const a = out ?? new Float32Array(MAX_FOCUS_BLOCKS);
  a.fill(0);
  for (let b = 0; b < Math.min(nBlocks, MAX_FOCUS_BLOCKS); b++)
    a[b] = boxInFocus([boxes[b * 4], boxes[b * 4 + 1], boxes[b * 4 + 2], boxes[b * 4 + 3]], f) ? 1 : 0;
  return a;
}

/** An instance is drawn: zoomed out (``clusters``), only the cluster ones; else fine ones of blocks
 *  in focus and coarse ones of the rest; an item with no block (index -1) always as fine. Mirrors
 *  the vertex shader. Pure. */
export function shownAt(meta: ArrayLike<number>, i: number, flags: ArrayLike<number>, clusters = false): boolean {
  const b = meta[i * 2];
  const level = meta[i * 2 + 1];
  if (clusters || level > 1.5) return clusters && level > 1.5;
  const coarse = level > 0.5;
  if (b < 0) return !coarse;
  const on = b < MAX_FOCUS_BLOCKS && flags[b] > 0.5;
  return coarse ? !on : on;
}

/** 1 per highlighted instance, 0 dimmed; every instance 1 when no scout is highlighted. */
export function highlightMask(scouts: string[], scout: string | null, out?: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const m = out && out.length === scouts.length ? out : new Float32Array(scouts.length);
  for (let i = 0; i < scouts.length; i++) m[i] = !scout || scouts[i] === scout ? 1 : 0;
  return m;
}

/** Per instance RGB (0..1): the scout's colour, or its pale shade when another scout is
 *  highlighted. */
export function instanceColors(
  scouts: string[],
  colorOf: (scout: string) => string,
  highlight: string | null,
  out?: Float32Array<ArrayBuffer>,
  exact = false,
): Float32Array<ArrayBuffer> {
  const a = out && out.length === scouts.length * 3 ? out : new Float32Array(scouts.length * 3);
  const memo = new Map<string, ReturnType<typeof triadColors>>();
  for (let i = 0; i < scouts.length; i++) {
    const sc = scouts[i];
    let c = memo.get(sc);
    if (!c) memo.set(sc, (c = triadColors(colorOf(sc), exact)));
    a.set(!highlight || sc === highlight ? c.on : c.dim, i * 3);
  }
  return a;
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const v = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h.slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** A calmer tone of a colour (0..255 RGB): partly desaturated toward its own luminance, then
 *  lightened a little toward the paper. Keeps the hue, so pest colours stay recognisable. */
export function softTone(c: [number, number, number]): [number, number, number] {
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const P = paper();
  return c.map((v, i) => {
    const d = v + (l - v) * SOFT_DESATURATE;
    return d + (P[i] - d) * SOFT_TOWARD_PAPER;
  }) as [number, number, number];
}

/** The clay tint of a scout's colour (0..255): the same hue lifted toward the paper. */
export function clayTint(c: [number, number, number]): [number, number, number] {
  const P = paper();
  const k = clayTintK();
  return c.map((v, i) => v + (P[i] - v) * k) as [number, number, number];
}

/** The lit colour (the scout's clay tint) and the dimmed one (0..1 RGB) for a base colour. */
export function triadColors(base: string, exact = false): { on: [number, number, number]; dim: [number, number, number] } {
  // exact: the colour as given (it already means something, e.g. a pest's), not lifted to a clay tint
  const c = exact ? hexToRgb(base) : clayTint(hexToRgb(base));
  const on = c.map((v) => v / 255) as [number, number, number];
  const P = paper();
  const dim = c.map((v, i) => (v + (P[i] - v) * DIM_TOWARD) / 255) as [number, number, number];
  return { on, dim };
}

/* ---------- shaders ---------- */

const LOC = { a_v: 0, a_p0: 1, a_p1: 2, a_p2: 3, a_raise: 4, a_col: 5, a_meta: 6 } as const;

const vs = (relief: boolean) => `#version 300 es
in vec4 a_v; in vec2 a_p0; in vec2 a_p1; in vec2 a_p2; in float a_raise; in vec3 a_col; in vec2 a_meta;
uniform vec4 u_focus[${MAX_FOCUS_BLOCKS / 4}];
${relief ? DEM_GLSL : "uniform float u_ex; uniform float u_mpm;"}
uniform mat4 u_m; uniform float u_bevel; uniform float u_minTop; uniform vec3 u_sun; uniform float u_extrude;
uniform float u_k; uniform vec3 u_haze; uniform float u_clusters;
out vec3 v_col; out float v_fog;
float cr(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }
bool shown() {
  int b = int(a_meta.x + 0.5);
  bool isCluster = a_meta.y > 1.5;
  if (u_clusters > 0.5 || isCluster) return u_clusters > 0.5 && isCluster; // zoomed out: clusters only
  bool coarse = a_meta.y > 0.5;
  if (a_meta.x < -0.5) return !coarse;
  bool on = b < ${MAX_FOCUS_BLOCKS} && u_focus[b / 4][b - (b / 4) * 4] > 0.5;
  return coarse ? !on : on;
}
void main() {
  if (!shown()) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); v_col = vec3(0.0); v_fog = 0.0; return; }
  vec2 P[3] = vec2[3](a_p0, a_p1, a_p2);
  int ci = int(a_v.x + 0.5);
  float la = length(a_p1 - a_p2), lb = length(a_p2 - a_p0), lc = length(a_p0 - a_p1);
  float per = max(la + lb + lc, 1e-12);
  vec2 I = (la * a_p0 + lb * a_p1 + lc * a_p2) / per;          // incentre
  float r = abs(cr(a_p1 - a_p0, a_p2 - a_p0)) / per;            // inradius (mercator units)
  // metres above the ground: the raise (0 for the flat scouted area), never below the lattice
  float top = max(max(a_raise, u_extrude) * u_k, u_minTop * max(u_ex, 0.2));
  float d = min(u_bevel * u_mpm, min(0.4 * r, 0.4 * top * u_mpm)); // bevel, mercator units
  vec2 p = P[ci];
  if (a_v.y > 0.5) p = I + (p - I) * ((r - d) / max(r, 1e-12));
  float g = ${relief ? "demH(p) * u_ex" : "0.0"};
  int lv = int(a_v.z + 0.5);
  float zm = lv == 0 ? g - 0.05 : (lv == 1 ? g + top - d / u_mpm : g + top);
  gl_Position = u_m * vec4(p, zm * u_mpm, 1.0);
  // face normal (mercator frame: x east, y south, z up)
  int f = int(a_v.w + (a_v.w < 0.0 ? -0.5 : 0.5));
  vec3 n = vec3(0.0, 0.0, 1.0);
  if (f >= 0) {
    int k = f < 3 ? f : f - 3;
    vec2 e = P[(k + 1) - ((k + 1) / 3) * 3] - P[k];
    vec2 o = normalize(vec2(e.y, -e.x));
    if (dot(o, (P[k] + e * 0.5) - I) < 0.0) o = -o;
    n = f < 3 ? normalize(vec3(o, 1.0)) : vec3(o, 0.0);
  }
  float lit = 0.7 + 0.3 * max(dot(n, u_sun), 0.0);
  if (f < 0) {
    // Clay light on the draped top: the ground's own slope (from the DEM) against the sun,
    // normalised so flat ground is exactly the tint; sun-facing slopes brighten, the far side
    // falls into soft shadow. Flat (no terrain): the tint as is.
${relief ? "lit = clayLit(p);" : "lit = 1.0;"}
  }
  if (f >= 3 && lv == 0) lit *= 0.86;        // walls darken softly toward the ground
  v_col = a_col * lit;
  v_fog = u_haze.z * smoothstep(u_haze.x, u_haze.y, gl_Position.w);
}`;

const FS = `#version 300 es
precision mediump float; in vec3 v_col; in float v_fog; uniform vec3 u_hazeCol; out vec4 o;
uniform float u_alpha;
void main() { o = vec4(mix(v_col, u_hazeCol, v_fog), u_alpha); }`;

function compile(gl: WebGL2RenderingContext, vsrc: string, fsrc: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vsrc], [gl.FRAGMENT_SHADER, fsrc]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "shader");
    gl.attachShader(p, sh);
  }
  for (const [name, loc] of Object.entries(LOC)) gl.bindAttribLocation(p, loc, name);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
  return p;
}

const SUN = (() => {
  const v = [-0.45, -0.55, 0.7]; // from the north-west, above
  const l = Math.hypot(v[0], v[1], v[2]);
  return new Float32Array(v.map((x) => x / l));
})();

/* ---------- the layer ---------- */

export class ScoutedTriadsLayer implements maplibregl.CustomLayerInterface {
  id = SCOUTED_TRIADS_LAYER_ID;
  type = "custom" as const;
  renderingMode = "3d" as const;

  private map: maplibregl.Map | null = null;
  /** any cluster items: only then does zooming out switch to the cluster level */
  private hasClusters = false;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private prog3: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private tplBuf: WebGLBuffer | null = null;
  private instBuf: WebGLBuffer | null = null;
  private hlBuf: WebGLBuffer | null = null;
  private metaBuf: WebGLBuffer | null = null;
  private flags = new Float32Array(MAX_FOCUS_BLOCKS);
  private inst: TriadInstances = buildTriadInstances([]);
  private hl: Float32Array<ArrayBuffer> = new Float32Array(0); // per-instance RGB
  private instDirty = false;
  private hlDirty = false;
  private visible = false;
  /** the uniform extrusion of every scouted triad (metres); 0 = flat on the map */
  private extrudeM = TRIAD_EXTRUDE_M;
  private highlight: string | null = null;
  private colorOf: (scout: string) => string = () => "#C8553D";
  private exact = false;
  private dem: DemGrid | null = null;
  private demTex: WebGLTexture | null = null;
  private gradTex: WebGLTexture | null = null;
  private demDirty = false;
  private ex = 1;
  private relief = 1;
  private mpm = 0;
  private matrix: number[] | null = null;
  /** Time (ms) the last setData took to build the instance buffer (measurements). */
  buildMs = 0;

  /** The theme flipped: the scouts' colours are re-derived against the new ground. */
  private onTheme = (): void => this.refill();

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    map.on?.(BASEMAP_EVENT as never, this.onTheme);
    if (!(typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext)) {
      console.warn("[field] WebGL2 unavailable: scouted triads are not drawn");
      return;
    }
    this.gl = gl;
    this.prog = compile(gl, vs(false), FS);
    this.prog3 = compile(gl, vs(true), FS);
    this.tplBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tplBuf);
    gl.bufferData(gl.ARRAY_BUFFER, buildPrismTemplate(), gl.STATIC_DRAW);
    this.instBuf = gl.createBuffer();
    this.hlBuf = gl.createBuffer();
    this.metaBuf = gl.createBuffer();
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    const attr = (buf: WebGLBuffer | null, loc: number, size: number, type: number, norm: boolean, stride: number, off: number, div: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, norm, stride, off);
      gl.vertexAttribDivisor(loc, div);
    };
    const S = FLOATS_PER_INSTANCE * 4;
    attr(this.tplBuf, LOC.a_v, 4, gl.FLOAT, false, 16, 0, 0);
    attr(this.instBuf, LOC.a_p0, 2, gl.FLOAT, false, S, 0, 1);
    attr(this.instBuf, LOC.a_p1, 2, gl.FLOAT, false, S, 8, 1);
    attr(this.instBuf, LOC.a_p2, 2, gl.FLOAT, false, S, 16, 1);
    attr(this.instBuf, LOC.a_raise, 1, gl.FLOAT, false, S, 24, 1);
    attr(this.hlBuf, LOC.a_col, 3, gl.FLOAT, false, 12, 0, 1);
    attr(this.metaBuf, LOC.a_meta, 2, gl.FLOAT, false, 8, 0, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.instDirty = this.hlDirty = true;
    this.demDirty = !!this.dem;
  }

  onRemove(): void {
    this.map?.off?.(BASEMAP_EVENT as never, this.onTheme);
    const gl = this.gl;
    if (gl) {
      for (const b of [this.tplBuf, this.instBuf, this.hlBuf, this.metaBuf]) if (b) gl.deleteBuffer(b);
      if (this.vao) gl.deleteVertexArray(this.vao);
      for (const p of [this.prog, this.prog3]) if (p) gl.deleteProgram(p);
      if (this.demTex) gl.deleteTexture(this.demTex);
      if (this.gradTex) gl.deleteTexture(this.gradTex);
    }
    this.tplBuf = this.instBuf = this.hlBuf = this.metaBuf = null;
    this.vao = null;
    this.prog = this.prog3 = null;
    this.demTex = null;
    this.gradTex = null;
    this.gl = null;
    this.map = null;
  }

  /** The scouted triads (corners, raise, scout). One typed-array fill; uploaded on the next frame. */
  setData(items: TriadItem[]): void {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    this.inst = buildTriadInstances(items);
    this.hasClusters = items.some((it) => it.cluster);
    this.hl = instanceColors(this.inst.scouts, this.colorOf, this.highlight, undefined, this.exact);
    const lat = items.find((it) => it.ring?.length >= 3)?.ring[0][1] ?? 0;
    this.mpm = mercPerMetre(lat);
    this.instDirty = this.hlDirty = true;
    this.buildMs = (typeof performance !== "undefined" ? performance.now() : 0) - t0;
    this.map?.triggerRepaint();
  }

  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    this.map?.triggerRepaint();
  }

  /** Keep this scout's triads in their colour and pale the rest; ``null`` = every scout in colour. */
  setHighlight(scout: string | null): void {
    this.highlight = scout || null;
    this.refill();
  }

  /** Each scout's colour (hex); their triads take exactly it. */
  setScoutColors(colorOf: (scout: string) => string): void {
    this.colorOf = colorOf;
    this.refill();
  }

  /** Triads' ``scout`` is a colour of its own meaning: draw it exactly, not as the scout's clay tint. */
  setExactColors(on: boolean): void {
    if (on === this.exact) return;
    this.exact = on;
    this.refill();
  }

  /** One colour for every triad (hex). */
  setColor(base: string): void {
    this.setScoutColors(() => base);
  }

  private refill(): void {
    this.hl = instanceColors(this.inst.scouts, this.colorOf, this.highlight, this.hl, this.exact);
    this.hlDirty = true;
    this.map?.triggerRepaint();
  }

  /** Stand on the farm DEM (absolute metres; null = flat) × the terrain's exaggeration. */
  setTerrain(dem: DemGrid | null, exaggeration = 1): void {
    if (dem !== this.dem) this.demDirty = !!dem;
    this.dem = dem;
    this.ex = exaggeration;
    this.map?.triggerRepaint();
  }

  /** Raise scale with the view's 3D-ness (0 = top view, 1 = full); the flat area is drawn at both. */
  /** Zoomed out past CLUSTER_ZOOM: the scouted area reads as clusters. */
  private clustersNow(): boolean {
    return this.hasClusters && !!this.map && this.map.getZoom() < CLUSTER_ZOOM;
  }

  /** Height every scouted triad stands off the map (metres); 0 lays them flat. */
  setExtrude(m: number): void {
    this.extrudeM = Math.max(0, m);
    this.map?.triggerRepaint();
  }

  setRelief(k: number): void {
    const v = Math.min(1, Math.max(0, k));
    if (v === this.relief) return;
    this.relief = v;
    this.map?.triggerRepaint();
  }

  get count(): number {
    return this.inst.n;
  }

  /** The triad under a screen point (CSS px) in the last frame drawn — its top face, nearest the
   *  camera wins — or null. CPU, over the instances' corners. */
  pick(x: number, y: number): string | null {
    const m = this.matrix;
    const canvas = this.map?.getCanvas();
    if (!m || !canvas || !this.visible || !this.inst.n) return null;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const { data, centre, ref, n } = this.inst;
    const minTop = (TRI_LIFT_M + TOP_CLEAR_M) * Math.max(this.ex, 0.2);
    let best: string | null = null;
    let bestW = Infinity;
    for (let i = 0; i < n; i++) {
      if (!shownAt(this.inst.meta, i, this.flags, this.clustersNow())) continue;
      const o = i * FLOATS_PER_INSTANCE;
      const cx = centre[i * 2];
      const cy = centre[i * 2 + 1];
      const g = this.dem ? sampleDemMerc(this.dem, cx, cy) * this.ex : 0;
      const z = (g + Math.max(data[o + 6] * this.relief, minTop)) * this.mpm;
      const s: [number, number][] = [];
      for (let c = 0; c < 3; c++) {
        const q = projectMerc(m, [data[o + c * 2] + ref[0], data[o + c * 2 + 1] + ref[1], z], w, h);
        if (!q) break;
        s.push(q);
      }
      if (s.length < 3 || !inTri([x, y], s[0], s[1], s[2])) continue;
      const cw = m[3] * cx + m[7] * cy + m[11] * z + m[15];
      if (cw < bestW) {
        bestW = cw;
        best = this.inst.keys[i];
      }
    }
    return best;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const g = this.gl;
    if (!g || !this.prog || !this.visible || !this.inst.n) return;
    const a = args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> }; matrix?: ArrayLike<number> };
    const M = a?.defaultProjectionData?.mainMatrix ?? a?.matrix ?? (Array.isArray(args) ? (args as number[]) : null);
    if (!M || M.length !== 16) return;
    this.matrix = Array.from(M);
    if (this.instDirty) {
      g.bindBuffer(g.ARRAY_BUFFER, this.instBuf);
      g.bufferData(g.ARRAY_BUFFER, this.inst.data, g.STATIC_DRAW);
      g.bindBuffer(g.ARRAY_BUFFER, this.metaBuf);
      g.bufferData(g.ARRAY_BUFFER, this.inst.meta, g.STATIC_DRAW);
      this.instDirty = false;
    }
    if (this.hlDirty) {
      g.bindBuffer(g.ARRAY_BUFFER, this.hlBuf);
      g.bufferData(g.ARRAY_BUFFER, this.hl, g.DYNAMIC_DRAW);
      this.hlDirty = false;
    }
    if (this.demDirty && this.dem) {
      this.demTex = uploadDemTexture(g, this.dem, this.demTex);
      this.gradTex = uploadGradTexture(g, this.dem, this.gradTex);
      this.demDirty = false;
    }
    const relief = !!this.dem && !!this.demTex;
    const p = relief ? this.prog3! : this.prog;
    const [rx, ry] = this.inst.ref;
    // u_m = M · translate(ref), in float64, then float32 (as the lattice).
    const m = new Float32Array(16);
    for (let i = 0; i < 12; i++) m[i] = M[i];
    for (let r = 0; r < 4; r++) m[12 + r] = M[r] * rx + M[4 + r] * ry + M[12 + r];
    g.useProgram(p);
    const u = (name: string) => g.getUniformLocation(p, name);
    g.uniformMatrix4fv(u("u_m"), false, m);
    g.uniform1f(u("u_mpm"), this.mpm);
    g.uniform1f(u("u_ex"), this.ex);
    g.uniform1f(u("u_bevel"), 0); // flat: the full triangle, no chamfer
    g.uniform1f(u("u_minTop"), TRI_LIFT_M + TOP_CLEAR_M);
    g.uniform1f(u("u_extrude"), this.extrudeM);
    g.uniform1f(u("u_alpha"), TRIAD_ALPHA);
    if (this.map) focusFlags(this.inst.boxes, this.inst.blocks.length, mapFocus(this.map), this.flags);
    g.uniform1f(u("u_clusters"), this.clustersNow() ? 1 : 0);
    g.uniform4fv(u("u_focus"), this.flags);
    g.uniform3fv(u("u_sun"), SUN);
    g.uniform1f(u("u_k"), this.relief);
    const haze = this.map ? hazeOf(this.map, M) : null;
    g.uniform3f(u("u_haze"), haze ? haze.near : 1e30, haze ? haze.far : 2e30, haze ? HAZE_MAX : 0);
    g.uniform3fv(u("u_hazeCol"), HAZE_RGB);
    if (relief) {
      const dem = this.dem!;
      const n = demScale(dem);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, this.gradTex);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, this.demTex);
      g.uniform1i(u("u_dem"), 0);
      g.uniform1i(u("u_grad"), 1);
      g.uniform2f(u("u_dem_o"), dem.x0 / n - rx, dem.y0 / n - ry);
      g.uniform1f(u("u_dem_n"), n);
    }
    g.enable(g.DEPTH_TEST);
    g.depthMask(true);
    g.enable(g.BLEND);
    g.blendFuncSeparate(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA, g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.disable(g.CULL_FACE);
    g.disable(g.STENCIL_TEST);
    g.bindVertexArray(this.vao);
    // only the top face (the template's first three vertices): flat, no walls
    // the extruded block (top, walls) when the triads stand up; the top face alone when flat
    g.drawArraysInstanced(g.TRIANGLES, 0, this.extrudeM > 0 && this.relief > 0 ? PRISM_VERTS : 3, this.inst.n);
    g.bindVertexArray(null);
    if (relief) {
      g.bindTexture(g.TEXTURE_2D, null);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, null);
      g.activeTexture(g.TEXTURE0);
    }
    g.enable(g.BLEND);
  }
}

function hazeOf(map: maplibregl.Map, M: ArrayLike<number>): { near: number; far: number } | null {
  try {
    const c = centreMerc(map);
    return hazeRange(M, c.xy, c.z);
  } catch {
    return null;
  }
}

function sampleDemMerc(dem: DemGrid, mx: number, my: number): number {
  const lng = mx * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  return sampleDem(dem, lng, lat);
}

function inTri(p: [number, number], a: [number, number], b: [number, number], c: [number, number]): boolean {
  const s = (u: [number, number], v: [number, number]) => (p[0] - v[0]) * (u[1] - v[1]) - (u[0] - v[0]) * (p[1] - v[1]);
  const d1 = s(a, b);
  const d2 = s(b, c);
  const d3 = s(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
