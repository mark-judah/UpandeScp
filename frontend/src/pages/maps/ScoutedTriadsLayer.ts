/**
 * The scouted area on the hexa 3D view: each scouted triad a raised, bevelled prism standing on the
 * terrain — one custom MapLibre WebGL2 layer, ONE instanced draw for every triad.
 *
 * Geometry: a single 39-vertex template prism (no bottom face) is shared by all instances. Each
 * template vertex says which corner it is (0..2), whether it is pulled in for the bevel, its level
 * (ground / shoulder / top) and its face (top, a chamfer, a wall). Per instance only the triad's three
 * corners (mercator units relative to a farm reference, float32 — millimetres) and its raise (metres)
 * go to the GPU; the vertex shader builds the prism: the top face is the triangle shrunk about its
 * incentre (a uniform edge inset = the bevel), joined to the full-size shoulder by three 45° chamfers,
 * with vertical walls down to the ground. Gently shaded by face (a high ambient and a soft north-west
 * sun on the face normal), the walls darkening a little toward the ground (a soft contact shadow), so
 * the shape reads without hard contrast. Far prisms fade into the paper haze (soft-view hazeRange).
 *
 * Terrain: every vertex stands on the same DEM the lattice drapes on (FieldLatticeLayer's DEM_GLSL,
 * MapLibre's pixel convention), times the terrain exaggeration; the raise is real metres above it
 * (never exaggerated), as the pins' ``topM``. A raise never sits below the lattice's own triangles
 * (TRI_LIFT_M), so the two never z-fight.
 *
 * Colour: one colour for all raised triads (``setColor``), softened toward the paper (``softTone``:
 * a calmer, less saturated version of the pest colour). ``setHighlight(scout)`` keeps that scout's
 * triads in the colour and DIMS the others (pale, toward the paper) — a per-instance float, refilled
 * on change, never geometry.
 *
 * ``setRelief(k)`` (0..1) scales the raise while the view eases to the top view and back; at 0 the
 * prisms are not drawn (the flat lattice shows the scouted triangles there).
 */
import type maplibregl from "maplibre-gl";
import { demScale, sampleDem, type DemGrid } from "@/lib/farm-dem";
import { DEM_GLSL, TRI_LIFT_M, uploadDemTexture } from "./FieldLatticeLayer";
import { mercPerMetre, mercXY, projectMerc } from "./pins-geometry";
import { HAZE_MAX, HAZE_RGB, centreMerc, hazeRange } from "./soft-view";

export const SCOUTED_TRIADS_LAYER_ID = "scouted-triads-3d";

export interface TriadItem {
  key: string;
  /** the three LngLat corners */
  ring: [number, number][];
  /** metres above the terrain (hexa-3d raiseM) */
  raiseM: number;
  scout: string;
}

/** Bevel (chamfer) size, metres: horizontal inset = vertical drop. Capped by the triangle and raise. */
export const BEVEL_M = 0.35;
/** A prism's top never sits below this far over the lattice's triangles (metres × exaggeration). */
export const TOP_CLEAR_M = 0.15;
/** Where dimmed (non-highlighted) triads land between the colour and the paper. */
const DIM_TOWARD = 0.72;
/** How far the lit colour is softened: toward the paper, and toward its own grey. */
export const SOFT_TOWARD_PAPER = 0.14;
export const SOFT_DESATURATE = 0.18;
const PAPER: [number, number, number] = [0xf3, 0xef, 0xe6];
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
  for (let i = 0; i < n; i++) {
    const it = ok[i];
    const o = i * FLOATS_PER_INSTANCE;
    let sx = 0;
    let sy = 0;
    for (let c = 0; c < 3; c++) {
      const [x, y] = mercXY(it.ring[c][0], it.ring[c][1]);
      data[o + c * 2] = x - r[0];
      data[o + c * 2 + 1] = y - r[1];
      sx += x;
      sy += y;
    }
    data[o + 6] = it.raiseM;
    centre[i * 2] = sx / 3;
    centre[i * 2 + 1] = sy / 3;
    keys[i] = it.key;
    scouts[i] = it.scout;
  }
  return { ref: r, data, n, keys, scouts, centre };
}

/** 1 per highlighted instance, 0 dimmed; every instance 1 when no scout is highlighted. */
export function highlightMask(scouts: string[], scout: string | null, out?: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const m = out && out.length === scouts.length ? out : new Float32Array(scouts.length);
  for (let i = 0; i < scouts.length; i++) m[i] = !scout || scouts[i] === scout ? 1 : 0;
  return m;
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
  return c.map((v, i) => {
    const d = v + (l - v) * SOFT_DESATURATE;
    return d + (PAPER[i] - d) * SOFT_TOWARD_PAPER;
  }) as [number, number, number];
}

/** The lit colour (softened) and the dimmed one (0..1 RGB) for a base colour. */
export function triadColors(base: string): { on: [number, number, number]; dim: [number, number, number] } {
  const c = softTone(hexToRgb(base));
  const on = c.map((v) => v / 255) as [number, number, number];
  const dim = c.map((v, i) => (v + (PAPER[i] - v) * DIM_TOWARD) / 255) as [number, number, number];
  return { on, dim };
}

/* ---------- shaders ---------- */

const LOC = { a_v: 0, a_p0: 1, a_p1: 2, a_p2: 3, a_raise: 4, a_hl: 5 } as const;

const vs = (relief: boolean) => `#version 300 es
in vec4 a_v; in vec2 a_p0; in vec2 a_p1; in vec2 a_p2; in float a_raise; in float a_hl;
${relief ? DEM_GLSL : "uniform float u_ex; uniform float u_mpm;"}
uniform mat4 u_m; uniform float u_bevel; uniform float u_minTop; uniform vec3 u_on; uniform vec3 u_dim; uniform vec3 u_sun;
uniform float u_k; uniform vec3 u_haze;
out vec3 v_col; out float v_fog;
float cr(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }
void main() {
  vec2 P[3] = vec2[3](a_p0, a_p1, a_p2);
  int ci = int(a_v.x + 0.5);
  float la = length(a_p1 - a_p2), lb = length(a_p2 - a_p0), lc = length(a_p0 - a_p1);
  float per = max(la + lb + lc, 1e-12);
  vec2 I = (la * a_p0 + lb * a_p1 + lc * a_p2) / per;          // incentre
  float r = abs(cr(a_p1 - a_p0, a_p2 - a_p0)) / per;            // inradius (mercator units)
  float top = max(a_raise, u_minTop * u_ex) * u_k;               // metres above the ground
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
  if (f < 0) lit += 0.04;                    // the top catches a little more sky
  if (f >= 3 && lv == 0) lit *= 0.86;        // walls darken softly toward the ground
  v_col = mix(u_dim, u_on, a_hl) * lit;
  v_fog = u_haze.z * smoothstep(u_haze.x, u_haze.y, gl_Position.w);
}`;

const FS = `#version 300 es
precision mediump float; in vec3 v_col; in float v_fog; uniform vec3 u_hazeCol; out vec4 o;
void main() { o = vec4(mix(v_col, u_hazeCol, v_fog), 1.0); }`;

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
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private prog3: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private tplBuf: WebGLBuffer | null = null;
  private instBuf: WebGLBuffer | null = null;
  private hlBuf: WebGLBuffer | null = null;
  private inst: TriadInstances = buildTriadInstances([]);
  private hl: Float32Array<ArrayBuffer> = new Float32Array(0);
  private instDirty = false;
  private hlDirty = false;
  private visible = false;
  private highlight: string | null = null;
  private colors = triadColors("#C8553D");
  private dem: DemGrid | null = null;
  private demTex: WebGLTexture | null = null;
  private demDirty = false;
  private ex = 1;
  private relief = 1;
  private mpm = 0;
  private matrix: number[] | null = null;
  /** Time (ms) the last setData took to build the instance buffer (measurements). */
  buildMs = 0;

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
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
    attr(this.hlBuf, LOC.a_hl, 1, gl.FLOAT, false, 4, 0, 1); // float: a 1-byte stride is not honoured everywhere (ANGLE)
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.instDirty = this.hlDirty = true;
    this.demDirty = !!this.dem;
  }

  onRemove(): void {
    const gl = this.gl;
    if (gl) {
      for (const b of [this.tplBuf, this.instBuf, this.hlBuf]) if (b) gl.deleteBuffer(b);
      if (this.vao) gl.deleteVertexArray(this.vao);
      for (const p of [this.prog, this.prog3]) if (p) gl.deleteProgram(p);
      if (this.demTex) gl.deleteTexture(this.demTex);
    }
    this.tplBuf = this.instBuf = this.hlBuf = null;
    this.vao = null;
    this.prog = this.prog3 = null;
    this.demTex = null;
    this.gl = null;
    this.map = null;
  }

  /** The scouted triads (corners, raise, scout). One typed-array fill; uploaded on the next frame. */
  setData(items: TriadItem[]): void {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    this.inst = buildTriadInstances(items);
    this.hl = highlightMask(this.inst.scouts, this.highlight);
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

  /** Keep this scout's triads in the colour and dim the rest; ``null`` = all in the colour. */
  setHighlight(scout: string | null): void {
    this.highlight = scout || null;
    this.hl = highlightMask(this.inst.scouts, this.highlight, this.hl);
    this.hlDirty = true;
    this.map?.triggerRepaint();
  }

  /** The one colour of raised triads (hex). */
  setColor(base: string): void {
    this.colors = triadColors(base);
    this.map?.triggerRepaint();
  }

  /** Stand on the farm DEM (absolute metres; null = flat) × the terrain's exaggeration. */
  setTerrain(dem: DemGrid | null, exaggeration = 1): void {
    if (dem !== this.dem) this.demDirty = !!dem;
    this.dem = dem;
    this.ex = exaggeration;
    this.map?.triggerRepaint();
  }

  /** Raise scale with the view's 3D-ness (0 = top view: not drawn, 1 = full). */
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
    if (!m || !canvas || !this.visible || !this.inst.n || this.relief <= 0) return null;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const { data, centre, ref, n } = this.inst;
    const minTop = (TRI_LIFT_M + TOP_CLEAR_M) * this.ex;
    let best: string | null = null;
    let bestW = Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * FLOATS_PER_INSTANCE;
      const cx = centre[i * 2];
      const cy = centre[i * 2 + 1];
      const g = this.dem ? sampleDemMerc(this.dem, cx, cy) * this.ex : 0;
      const z = (g + Math.max(data[o + 6], minTop) * this.relief) * this.mpm;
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
    if (!g || !this.prog || !this.visible || !this.inst.n || this.relief <= 0) return;
    const a = args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> }; matrix?: ArrayLike<number> };
    const M = a?.defaultProjectionData?.mainMatrix ?? a?.matrix ?? (Array.isArray(args) ? (args as number[]) : null);
    if (!M || M.length !== 16) return;
    this.matrix = Array.from(M);
    if (this.instDirty) {
      g.bindBuffer(g.ARRAY_BUFFER, this.instBuf);
      g.bufferData(g.ARRAY_BUFFER, this.inst.data, g.STATIC_DRAW);
      this.instDirty = false;
    }
    if (this.hlDirty) {
      g.bindBuffer(g.ARRAY_BUFFER, this.hlBuf);
      g.bufferData(g.ARRAY_BUFFER, this.hl, g.DYNAMIC_DRAW);
      this.hlDirty = false;
    }
    if (this.demDirty && this.dem) {
      this.demTex = uploadDemTexture(g, this.dem, this.demTex);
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
    g.uniform1f(u("u_bevel"), BEVEL_M);
    g.uniform1f(u("u_minTop"), TRI_LIFT_M + TOP_CLEAR_M);
    g.uniform3fv(u("u_on"), this.colors.on);
    g.uniform3fv(u("u_dim"), this.colors.dim);
    g.uniform3fv(u("u_sun"), SUN);
    g.uniform1f(u("u_k"), this.relief);
    const haze = this.map ? hazeOf(this.map, M) : null;
    g.uniform3f(u("u_haze"), haze ? haze.near : 1e30, haze ? haze.far : 2e30, haze ? HAZE_MAX : 0);
    g.uniform3fv(u("u_hazeCol"), HAZE_RGB);
    if (relief) {
      const dem = this.dem!;
      const n = demScale(dem);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, this.demTex);
      g.uniform1i(u("u_dem"), 0);
      g.uniform2f(u("u_dem_o"), dem.x0 / n - rx, dem.y0 / n - ry);
      g.uniform1f(u("u_dem_n"), n);
    }
    g.enable(g.DEPTH_TEST);
    g.depthMask(true);
    g.disable(g.BLEND);
    g.disable(g.CULL_FACE);
    g.disable(g.STENCIL_TEST);
    g.bindVertexArray(this.vao);
    g.drawArraysInstanced(g.TRIANGLES, 0, PRISM_VERTS, this.inst.n);
    g.bindVertexArray(null);
    if (relief) g.bindTexture(g.TEXTURE_2D, null);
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
