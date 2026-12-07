/**
 * The whole farm's Hexas and full triangles, drawn by the GPU as instances (a MapLibre custom
 * WebGL2 layer).
 *
 * Each full triangle is one instance of a single 3-vertex triangle: per instance only its hexa
 * centre (lattice metres, float32) and slot; the corners come from the slot in the vertex shader
 * ([centre, V(30°+60°(t-1)), V(30°+60°t)], as hexa_grid.cut). Each Hexa outline is one instance of
 * a 12-vertex line set (its six outer edges; an edge whose triangle is not full collapses). A block
 * is drawn with its own lattice → Web-Mercator affine as a uniform, relative to a farm reference
 * point so float32 keeps millimetres. Colour is a per-instance RGBA buffer: a recolour rewrites
 * bytes, never geometry. The clipped edge pieces are a small GeoJSON layer (field-layers).
 *
 * Fades mirror the flicker fix: each layer ramps in over FADE_DZ zoom before its threshold.
 *
 * Focus (./focus, as the tree map's detail radius): only blocks near the view's centre, zoomed in,
 * draw their triangles and triangle outlines; every other block shows its Hexa outlines only.
 *
 * Calm lines: outlines are a warm grey, thin and light, and each segment fades by its own on-screen
 * size — an edge shorter than a few pixels (far away in a tilted view, or zoomed out) melts away
 * instead of piling into a dark moiré — and everything fades into the paper haze with distance
 * (soft-view hazeRange; none at pitch 0).
 *
 * Terrain (setTerrain): a second set of programs puts every vertex on the ground — the farm's DEM
 * (lib/farm-dem: the same Terrarium tiles MapLibre's terrain draws) as a float texture, sampled
 * bilinearly in the vertex shader at the vertex's own position, so vertices shared by triangles
 * and Hexas share a height and the net is one continuous surface. Heights are absolute, times
 * ``u_ex`` (the terrain's exaggeration), in mercator units at the block's latitude, as MapLibre's
 * terrain; the triangles sit a hand's breadth above it, out of z-fight. The layer turns "3d" so it
 * shares MapLibre's depth buffer. Flat, it draws exactly as before. No geometry is added.
 */
import maplibregl from "maplibre-gl";
import type { HeldLattice } from "@/lib/field-geo";
import { demGradient, demScale, type DemGrid } from "@/lib/farm-dem";
import { CLAY_GROUND_OPACITY, FADE_DZ, HEXA_LINE_OPACITY, HEXA_LINE_ZOOM, LINE_GREY, TRI_LINE_OPACITY, TRI_LINE_ZOOM, groundColor } from "./field-layers";
import { BASEMAP_EVENT } from "./basemaps";
import { MAP_DARK, mapIsDark } from "@/lib/map-theme";
import { HAZE_MAX, HAZE_RGB, centreMerc, hazeRange, worldSize } from "./soft-view";
import { boxInFocus, mapFocus } from "./focus";

export const LATTICE_LAYER_ID = "fg-lattice";
const C = 2 * Math.PI * 6378137; // Web-Mercator metres per mercator unit
const VISITED_ALPHA = 0.88;
const UNSCOUTED_ALPHA = CLAY_GROUND_OPACITY;
const HEXA_ALPHA = HEXA_LINE_OPACITY;
const TRI_LINE_ALPHA = TRI_LINE_OPACITY;
/** Outline colour: a light warm grey (field-layers LINE_GREY), not black. */
export const LINE_RGB: [number, number, number] = [
  parseInt(LINE_GREY.slice(1, 3), 16) / 255,
  parseInt(LINE_GREY.slice(3, 5), 16) / 255,
  parseInt(LINE_GREY.slice(5, 7), 16) / 255,
];
/** On-screen edge length (CSS px) over which an outline fades in: gone below LO, full above HI. */
export const LINE_FADE_PX: [number, number] = [4, 18];

/** "#rgb", "#rrggbb" or "rgba(r,g,b,a)" -> [r, g, b, alpha 0..1]. The tone bands are rgba strings:
 *  their alpha is the strength step. */
export function parseColor(c: string): [number, number, number, number] {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(c.trim());
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : Math.min(1, Math.max(0, +m[4]))];
  const h = c.replace("#", "");
  const v = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h.slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 1];
}
function hexRgb(hex: string): [number, number, number] {
  const [r, g, b] = parseColor(hex);
  return [r, g, b];
}
let UNSCOUTED_RGB = hexRgb(groundColor());

/** 0 at z - FADE_DZ, 1 at z. */
export function fade(zoom: number, z: number): number {
  return Math.min(1, Math.max(0, (zoom - (z - FADE_DZ)) / FADE_DZ));
}

/** Fixed attribute locations, so one VAO serves the flat and the terrain program alike. */
const LOC = { a_c: 0, a_t: 1, a_mask: 1, a_col: 2 } as const;
/** Metres above the terrain surface (× exaggeration): triangles, then their outlines a little higher. */
export const TRI_LIFT_M = 0.6;
export const LINE_LIFT_M = 0.7;
/** The lifts keep at least this share of themselves however flat the terrain eases. */
export const LIFT_FLOOR = 0.3;
/** Below this exaggeration the terrain is flat (the top view): drawn with the flat programs. */
export const FLAT_EX = 1e-3;

// Flat: z = 0, as always. Terrain: z = DEM height at the vertex (× exaggeration) + lift, in mercator units.
type Z = { decl: string; z: (lift: number) => string };
const Z_FLAT: Z = { decl: "", z: () => "0.0" };
/** GLSL: the DEM uniforms and ``demH(q)`` = bilinear height (metres) at mercator ``q`` relative to the
 *  farm reference — shared by every layer that stands on the same terrain (ScoutedTriadsLayer). */
export const DEM_GLSL = `uniform highp sampler2D u_dem; uniform vec2 u_dem_o; uniform float u_dem_n; uniform float u_ex; uniform float u_mpm;
float demH(vec2 q) {
  vec2 t = (q - u_dem_o) * u_dem_n; // MapLibre's convention: pixel k is the height at position k
  ivec2 sz = textureSize(u_dem, 0) - 1;
  ivec2 i0 = ivec2(floor(t));
  vec2 f = clamp(t - floor(t), 0.0, 1.0);
  ivec2 a = clamp(i0, ivec2(0), sz); ivec2 b = clamp(i0 + 1, ivec2(0), sz);
  float h00 = texelFetch(u_dem, a, 0).r; float h10 = texelFetch(u_dem, ivec2(b.x, a.y), 0).r;
  float h01 = texelFetch(u_dem, ivec2(a.x, b.y), 0).r; float h11 = texelFetch(u_dem, b, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}
uniform highp sampler2D u_grad;
// Clay light: the ground's slope (u_grad: precomputed per DEM pixel, hardware-filtered, one fetch)
// against a north-west sun, normalised so flat ground keeps its colour; sun-facing slopes
// brighten, the far side falls into soft shadow.
float clayLit(vec2 q) {
  vec2 uv = ((q - u_dem_o) * u_dem_n + 0.5) / vec2(textureSize(u_grad, 0));
  vec2 g = texture(u_grad, uv).rg * u_ex;
  vec3 gn = normalize(vec3(-g.x, -g.y, 1.0));
  const vec3 SUN = vec3(-0.4729, -0.5780, 0.7357); // normalize(-0.45, -0.55, 0.7)
  const float AMB = 0.55;
  return clamp((AMB + (1.0 - AMB) * max(dot(gn, SUN), 0.0)) / (AMB + (1.0 - AMB) * SUN.z), 0.62, 1.08);
}`;
const Z_TERRAIN: Z = {
  decl: DEM_GLSL,
  // the lift scales with the exaggeration, as any difference from MapLibre's own terrain mesh does —
  // but never below LIFT_FLOOR of itself, so a terrain easing toward flat (the top-view switch)
  // never lands the net exactly on the ground mesh and z-fights
  z: (lift) => `(demH(q) * u_ex + ${lift.toFixed(2)} * max(u_ex, ${LIFT_FLOOR.toFixed(2)})) * u_mpm`,
};

// Haze (x near, y far, z strength, in clip w) and the outline size fade (u_pxk = px per mercator
// unit × the centre's clip w, so an edge of L units spans L·u_pxk/w px; u_fpx = fade window, px).
const SOFT = `uniform vec3 u_haze; uniform vec3 u_hazeCol; uniform float u_pxk; uniform vec2 u_fpx;
float hazeAt(float w) { return u_haze.z * smoothstep(u_haze.x, u_haze.y, w); }
float sizeFade(float units, float w) { return smoothstep(u_fpx.x, u_fpx.y, units * u_pxk / max(w, 1e-6)); }`;

/** Clay light (terrain only): DEM_GLSL's ``clayLit`` — one filtered fetch per vertex. */
const CLAY_LIGHT_GLSL = "rgb *= clayLit(q);";

const vsTri = (r: Z) => `#version 300 es
in vec2 a_c; in float a_t; in vec4 a_col; ${r.decl}
uniform mat4 u_m; uniform mat2 u_lin; uniform vec2 u_o; uniform float u_side; uniform float u_alpha;
${SOFT}
out vec4 v_col;
void main() {
  int v = gl_VertexID;
  vec2 p = a_c;
  if (v > 0) { float a = radians(30.0 + 60.0 * (a_t - 1.0 + float(v - 1))); p += u_side * vec2(cos(a), sin(a)); }
  vec2 q = u_o + u_lin * p;
  gl_Position = u_m * vec4(q, ${r.z(TRI_LIFT_M)}, 1.0);
  float a = a_col.a * u_alpha;
  vec3 rgb = a_col.rgb;
  ${r.decl.includes("demH") ? CLAY_LIGHT_GLSL : ""}
  v_col = vec4(mix(rgb, u_hazeCol, hazeAt(gl_Position.w)) * a, a);
}`;

// Triangle outline: 3 segments = 6 vertices per instance, corners [C, Va, Vb].
const vsTriLine = (r: Z) => `#version 300 es
in vec2 a_c; in float a_t; ${r.decl}
uniform mat4 u_m; uniform mat2 u_lin; uniform vec2 u_o; uniform float u_side;
${SOFT}
out float v_a; out float v_fog;
void main() {
  int seg = gl_VertexID / 2; int end = gl_VertexID - seg * 2;
  int v = (seg + end) - ((seg + end) / 3) * 3; // 0,1 | 1,2 | 2,0
  vec2 p = a_c;
  if (v > 0) { float a = radians(30.0 + 60.0 * (a_t - 1.0 + float(v - 1))); p += u_side * vec2(cos(a), sin(a)); }
  vec2 q = u_o + u_lin * p;
  gl_Position = u_m * vec4(q, ${r.z(LINE_LIFT_M)}, 1.0);
  v_a = sizeFade(u_side * length(u_lin[0]), gl_Position.w);
  v_fog = hazeAt(gl_Position.w);
}`;

// Hexa outline: 6 edges = 12 vertices per instance; edge k is drawn when slot k+1 is a full triangle.
const vsHexa = (r: Z) => `#version 300 es
in vec2 a_c; in float a_mask; ${r.decl}
uniform mat4 u_m; uniform mat2 u_lin; uniform vec2 u_o; uniform float u_side;
${SOFT}
out float v_a; out float v_fog;
void main() {
  int seg = gl_VertexID / 2; int end = gl_VertexID - seg * 2;
  vec2 p = a_c;
  int mk = int(a_mask + 0.5);
  if (((mk >> seg) & 1) == 1) { float a = radians(30.0 + 60.0 * float(seg + end)); p += u_side * vec2(cos(a), sin(a)); }
  vec2 q = u_o + u_lin * p;
  gl_Position = u_m * vec4(q, ${r.z(LINE_LIFT_M)}, 1.0);
  v_a = sizeFade(u_side * length(u_lin[0]), gl_Position.w);
  v_fog = hazeAt(gl_Position.w);
}`;

const FS_VARYING = `#version 300 es
precision mediump float; in vec4 v_col; out vec4 o;
void main() { o = v_col; }`;
// Outlines: u_col is straight RGB + alpha; faded by size, hazed, premultiplied here.
const FS_UNIFORM = `#version 300 es
precision mediump float; uniform vec4 u_col; uniform vec3 u_hazeCol; in float v_a; in float v_fog; out vec4 o;
void main() { float a = u_col.a * v_a * (1.0 - v_fog); o = vec4(mix(u_col.rgb, u_hazeCol, v_fog) * a, a); }`;

interface GpuBlock {
  held: HeldLattice;
  nTri: number;
  nHex: number;
  colors: Uint8Array;
  dirty: boolean;
  lin: Float32Array; // mat2, column-major
  o: Float32Array; // block origin (mercator units) minus the farm reference
  side: number;
  merc: [number, number, number, number]; // mercator box for culling
  mpm: number; // mercator units per metre at the block's latitude
  vaoTri?: WebGLVertexArrayObject | null;
  vaoTriLine?: WebGLVertexArrayObject | null;
  vaoHex?: WebGLVertexArrayObject | null;
  colorBuf?: WebGLBuffer | null;
  bufs: WebGLBuffer[];
}

/** Start compiling and linking; nothing here waits on the GPU. Asking for the result
 *  (getShaderParameter / getProgramParameter / getUniformLocation / getAttribLocation) is what
 *  blocks the main thread until the driver is done, so that is left to programStatus, asked from
 *  render. Attribute slots are bound up front (LOC), so binding buffers never asks the program. */
export function startProgram(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(p, sh);
  }
  for (const [name, loc] of Object.entries(LOC)) gl.bindAttribLocation(p, loc, name);
  gl.linkProgram(p);
  return p;
}

/** COMPLETION_STATUS_KHR of KHR_parallel_shader_compile. */
const COMPLETION_STATUS_KHR = 0x91b1;

/** "pending" while the driver is still compiling (only knowable with KHR_parallel_shader_compile;
 *  without it the answer waits for the compile), else "ok"; throws the log on a failed link. */
export function programStatus(gl: WebGL2RenderingContext, p: WebGLProgram, parallel: boolean): "pending" | "ok" {
  if (parallel && !gl.getProgramParameter(p, COMPLETION_STATUS_KHR)) return "pending";
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const logs = (gl.getAttachedShaders(p) ?? []).map((sh) => gl.getShaderInfoLog(sh)).filter(Boolean);
    throw new Error([gl.getProgramInfoLog(p), ...logs].filter(Boolean).join("\n") || "link");
  }
  return "ok";
}

/** How the lattice is drawn. The default is the scouting map's (filled triangles, grey outlines);
 *  `fill: false` draws the outlines only, as an overlay on a heat field (the Application Floor Plan's
 *  contour bands), in its own ink and from its own zooms. */
export interface LatticeStyle {
  fill?: boolean;
  /** outline colour 0..1 (default: the map's line grey) */
  lineRgb?: [number, number, number];
  hexaAlpha?: number;
  triLineAlpha?: number;
  /** where the triangle outlines start (default max(TRI_LINE_ZOOM, triZoom)) */
  triLineZoom?: number;
}

/** The DEM's slope (farm-dem demGradient) as an RG16F texture, LINEAR-filtered, so the clay light
 *  is one hardware-interpolated fetch per vertex. Into ``tex`` or a new one. */
export function uploadGradTexture(gl: WebGL2RenderingContext, dem: DemGrid, tex: WebGLTexture | null): WebGLTexture {
  const t = tex ?? gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, dem.w, dem.h, 0, gl.RG, gl.FLOAT, demGradient(dem));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

/** The DEM as an R32F texture (nearest; the shader interpolates), into ``tex`` or a new one. */
export function uploadDemTexture(gl: WebGL2RenderingContext, dem: DemGrid, tex: WebGLTexture | null): WebGLTexture {
  const t = tex ?? gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, dem.w, dem.h, 0, gl.RED, gl.FLOAT, dem.data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

export class FieldLatticeLayer implements maplibregl.CustomLayerInterface {
  id = LATTICE_LAYER_ID;
  type = "custom" as const;
  renderingMode: "2d" | "3d" = "2d";

  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private blocks: GpuBlock[] = [];
  private pending: GpuBlock[] = [];
  private ref: [number, number] | null = null;
  private byHeld = new Map<HeldLattice, GpuBlock>();
  /** uniform locations per program (looked up once) */
  private locs = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private progTri: WebGLProgram | null = null;
  private progTriLine: WebGLProgram | null = null;
  private progHex: WebGLProgram | null = null;
  private progTri3: WebGLProgram | null = null;
  private progTriLine3: WebGLProgram | null = null;
  private progHex3: WebGLProgram | null = null;
  /** whether the driver compiles in the background (KHR_parallel_shader_compile) */
  private parallel = false;
  /** the programs linked (checked from render, never waited for in onAdd) */
  private linked = false;
  /** a program failed to link: the layer draws nothing (warned once) */
  private broken = false;
  /** Alpha of a triangle with no colour: the ground by default, 0 where only findings should show. */
  private unscoutedAlpha = UNSCOUTED_ALPHA;
  /** The farm's DEM (null = flat) and its texture. */
  private dem: DemGrid | null = null;
  private demTex: WebGLTexture | null = null;
  private gradTex: WebGLTexture | null = null;
  private ex = 1;
  private visible = { tri: true, hexa: true };
  /** Last frame's time (ms) and a rolling count, for the measurements. */
  frameMs = 0;
  /** How many blocks drew their triangles in the last frame (focus). */
  focusedCount = 0;

  constructor(
    private triZoom: number,
    private hexaZoom = HEXA_LINE_ZOOM,
    unscoutedAlpha = UNSCOUTED_ALPHA,
    private style: LatticeStyle = {},
  ) {
    this.unscoutedAlpha = unscoutedAlpha;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    if (!(typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext)) {
      console.warn("[field] WebGL2 unavailable: Hexas and triangles are not drawn");
      return;
    }
    this.gl = gl;
    // Compiled in the background where the driver can (KHR_parallel_shader_compile): waiting for
    // six compiles + links here was seconds on a software GL, before the farm's download even
    // started. Nothing below asks the programs anything until render finds them linked.
    this.parallel = !!gl.getExtension("KHR_parallel_shader_compile");
    this.progTri = startProgram(gl, vsTri(Z_FLAT), FS_VARYING);
    this.progTriLine = startProgram(gl, vsTriLine(Z_FLAT), FS_UNIFORM);
    this.progHex = startProgram(gl, vsHexa(Z_FLAT), FS_UNIFORM);
    this.progTri3 = startProgram(gl, vsTri(Z_TERRAIN), FS_VARYING);
    this.progTriLine3 = startProgram(gl, vsTriLine(Z_TERRAIN), FS_UNIFORM);
    this.progHex3 = startProgram(gl, vsHexa(Z_TERRAIN), FS_UNIFORM);
    for (const b of this.pending) this.upload(b);
    if (this.dem) this.uploadDem();
    this.blocks.push(...this.pending);
    this.pending = [];
    map.on?.(BASEMAP_EVENT as never, this.onTheme);
  }

  /** The theme flipped: outlines go light grey (a hair stronger), unscouted triangles go from clay to
   *  charcoal grey. Colours are baked into the instance buffers, so swap the ones that carry the old
   *  unscouted colour (a scout's colour never equals it). */
  private onTheme = (): void => {
    const from = UNSCOUTED_RGB;
    const lineHex = mapIsDark() ? MAP_DARK.line : LINE_GREY;
    LINE_RGB[0] = parseInt(lineHex.slice(1, 3), 16) / 255;
    LINE_RGB[1] = parseInt(lineHex.slice(3, 5), 16) / 255;
    LINE_RGB[2] = parseInt(lineHex.slice(5, 7), 16) / 255;
    const to = hexRgb(groundColor());
    UNSCOUTED_RGB = to;
    if (from[0] !== to[0] || from[1] !== to[1] || from[2] !== to[2]) {
      for (const b of [...this.blocks, ...this.pending]) {
        for (let k = 0; k < b.nTri; k++) {
          const o = k * 4;
          if (b.colors[o] === from[0] && b.colors[o + 1] === from[1] && b.colors[o + 2] === from[2]) {
            b.colors[o] = to[0];
            b.colors[o + 1] = to[1];
            b.colors[o + 2] = to[2];
          }
        }
        b.dirty = true;
      }
    }
    this.map?.triggerRepaint();
  };

  onRemove(): void {
    this.map?.off?.(BASEMAP_EVENT as never, this.onTheme);
    const gl = this.gl;
    if (gl) {
      for (const b of this.blocks) {
        for (const buf of b.bufs) gl.deleteBuffer(buf);
        for (const v of [b.vaoTri, b.vaoTriLine, b.vaoHex]) if (v) gl.deleteVertexArray(v);
      }
      for (const p of [this.progTri, this.progTriLine, this.progHex, this.progTri3, this.progTriLine3, this.progHex3]) if (p) gl.deleteProgram(p);
      if (this.demTex) gl.deleteTexture(this.demTex);
      if (this.gradTex) gl.deleteTexture(this.gradTex);
      this.demTex = null;
      this.gradTex = null;
    }
    this.blocks = [];
    this.byHeld.clear();
    this.locs.clear();
    this.linked = false;
    this.broken = false;
    this.gl = null;
    this.map = null;
  }

  setVisible(v: { tri: boolean; hexa: boolean }): void {
    this.visible = v;
    this.map?.triggerRepaint();
  }

  setTriZoom(z: number): void {
    this.triZoom = z;
    this.map?.triggerRepaint();
  }

  /**
   * Drape the lattice on the terrain: ``dem`` = the farm's heights (lib/farm-dem, absolute metres),
   * ``exaggeration`` = the terrain's. ``null`` = flat, exactly as without terrain. The DEM goes to
   * the GPU here (one float texture), never per frame.
   */
  setTerrain(dem: DemGrid | null, exaggeration: number): void {
    const changed = dem !== this.dem;
    this.dem = dem;
    this.ex = exaggeration;
    this.renderingMode = dem && exaggeration > FLAT_EX ? "3d" : "2d";
    if (changed && dem && this.gl) this.uploadDem();
    this.map?.triggerRepaint();
  }

  private uploadDem(): void {
    this.demTex = uploadDemTexture(this.gl!, this.dem!, this.demTex);
    this.gradTex = uploadGradTexture(this.gl!, this.dem!, this.gradTex);
  }

  get triangleCount(): number {
    return [...this.blocks, ...this.pending].reduce((n, b) => n + b.nTri, 0);
  }

  /** Add loaded blocks (their buffers go to the GPU at once, or on add if the layer is not on yet). */
  addBlocks(held: HeldLattice[]): void {
    for (const h of held) {
      const enc = h.enc;
      if (!enc.aff || !h.cells.n) continue;
      const a = enc.aff;
      const ox = (a[2] + C / 2) / C;
      const oy = (C / 2 - a[5]) / C;
      if (!this.ref) this.ref = [ox, oy];
      let nTri = 0;
      for (let i = 0; i < h.cells.n; i++) for (let f = h.cells.full[i]; f; f &= f - 1) nTri++;
      const b: GpuBlock = {
        held: h,
        nTri,
        nHex: 0,
        colors: new Uint8Array(nTri * 4),
        dirty: false,
        // ideal metres -> mercator units (y flips: Web-Mercator Y grows north, mercator y south)
        lin: new Float32Array([a[0] / C, -a[3] / C, a[1] / C, -a[4] / C]),
        o: new Float32Array([ox - this.ref[0], oy - this.ref[1]]),
        side: enc.side ?? 5,
        merc: [0, 0, 0, 0],
        mpm: 0,
        bufs: [],
      };
      this.byHeld.set(h, b);
      for (let k = 0; k < nTri; k++) {
        b.colors.set(UNSCOUTED_RGB, k * 4);
        b.colors[k * 4 + 3] = Math.round(this.unscoutedAlpha * 255);
      }
      const [w, s, e, n] = h.box;
      const mx = (lng: number) => (lng + 180) / 360;
      const my = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2;
      b.merc = [mx(w), my(n), mx(e), my(s)];
      b.mpm = maplibregl.MercatorCoordinate.fromLngLat([(w + e) / 2, (s + n) / 2]).meterInMercatorCoordinateUnits();
      if (this.gl) {
        this.upload(b);
        this.blocks.push(b);
      } else this.pending.push(b);
    }
    this.map?.triggerRepaint();
  }

  private upload(b: GpuBlock): void {
    const gl = this.gl!;
    const { cells } = b.held;
    const tri = new Float32Array(b.nTri * 3);
    let k = 0;
    for (let i = 0; i < cells.n; i++)
      for (let t = 1; t <= 6; t++)
        if ((cells.full[i] >> (t - 1)) & 1) {
          tri[k * 3] = cells.x[i];
          tri[k * 3 + 1] = cells.y[i];
          tri[k * 3 + 2] = t;
          k++;
        }
    const hexList: number[] = [];
    for (let i = 0; i < cells.n; i++) if (cells.full[i]) hexList.push(cells.x[i], cells.y[i], cells.full[i]);
    b.nHex = hexList.length / 3;
    const mk = (data: ArrayBufferView, usage: number) => {
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      b.bufs.push(buf);
      return buf;
    };
    const triBuf = mk(tri, gl.STATIC_DRAW);
    b.colorBuf = mk(b.colors, gl.DYNAMIC_DRAW);
    const hexBuf = mk(new Float32Array(hexList), gl.STATIC_DRAW);
    // Fixed slots (LOC, bound before linking): no program is asked, so a compile still running
    // in the background is never waited for here.
    const attr = (name: keyof typeof LOC, buf: WebGLBuffer, size: number, type: number, norm: boolean, stride: number, off: number) => {
      const loc = LOC[name];
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, norm, stride, off);
      gl.vertexAttribDivisor(loc, 1);
    };
    b.vaoTri = gl.createVertexArray();
    gl.bindVertexArray(b.vaoTri);
    attr("a_c", triBuf, 2, gl.FLOAT, false, 12, 0);
    attr("a_t", triBuf, 1, gl.FLOAT, false, 12, 8);
    attr("a_col", b.colorBuf, 4, gl.UNSIGNED_BYTE, true, 4, 0);
    b.vaoTriLine = gl.createVertexArray();
    gl.bindVertexArray(b.vaoTriLine);
    attr("a_c", triBuf, 2, gl.FLOAT, false, 12, 0);
    attr("a_t", triBuf, 1, gl.FLOAT, false, 12, 8);
    b.vaoHex = gl.createVertexArray();
    gl.bindVertexArray(b.vaoHex);
    attr("a_c", hexBuf, 2, gl.FLOAT, false, 12, 0);
    attr("a_mask", hexBuf, 1, gl.FLOAT, false, 12, 8);
    gl.bindVertexArray(null);
  }

  /** Colour one full triangle (its block, instance index); ``null`` = unscouted. Applied on the next frame. */
  setColor(held: HeldLattice, i: number, hex: string | null): void {
    const b = this.byHeld.get(held);
    if (!b || i >= b.nTri) return;
    // a tone band's rgba alpha is its strength step: it scales the visited alpha
    const [r, g, bl, a] = hex ? parseColor(hex) : [...UNSCOUTED_RGB, 1];
    b.colors.set([r, g, bl], i * 4);
    b.colors[i * 4 + 3] = Math.round((hex ? VISITED_ALPHA * a : this.unscoutedAlpha) * 255);
    b.dirty = true;
  }

  repaint(): void {
    this.map?.triggerRepaint();
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const g = this.gl;
    const map = this.map;
    if (!g || !map || !this.ref || !this.blocks.length || this.broken) return;
    const t0 = performance.now();
    if (!this.linked) {
      const progs = [this.progTri!, this.progTriLine!, this.progHex!, this.progTri3!, this.progTriLine3!, this.progHex3!];
      try {
        if (progs.some((p) => programStatus(g, p, this.parallel) === "pending")) {
          map.triggerRepaint(); // look again next frame; the rest of the map keeps drawing
          return;
        }
      } catch (e) {
        this.broken = true;
        console.warn("[field] lattice shaders failed: Hexas and triangles are not drawn", e);
        return;
      }
      this.linked = true;
    }
    const a = args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> }; matrix?: ArrayLike<number> };
    const M = a?.defaultProjectionData?.mainMatrix ?? a?.matrix ?? (Array.isArray(args) ? (args as number[]) : null);
    if (!M || M.length !== 16) return;
    const zoom = map.getZoom();
    const st = this.style;
    const fTri = this.visible.tri && st.fill !== false ? fade(zoom, this.triZoom) : 0;
    const fLine = this.visible.tri ? fade(zoom, st.triLineZoom ?? Math.max(TRI_LINE_ZOOM, this.triZoom)) : 0;
    const fHex = this.visible.hexa ? fade(zoom, this.hexaZoom) : 0;
    if (!fTri && !fHex && !fLine) return;
    const lineRgb = st.lineRgb ?? LINE_RGB;
    // u_m = M · translate(ref), in float64, then float32: offsets stay small and exact.
    const [rx, ry] = this.ref;
    const m = new Float32Array(16);
    for (let i = 0; i < 12; i++) m[i] = M[i];
    for (let r = 0; r < 4; r++) m[12 + r] = M[r] * rx + M[4 + r] * ry + M[12 + r];
    // Cull blocks off screen (mercator box against the padded view).
    const bnd = map.getBounds();
    const mx = (lng: number) => (lng + 180) / 360;
    const my = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360)) / Math.PI) / 2;
    const vw = [mx(bnd.getWest()), my(bnd.getNorth()), mx(bnd.getEast()), my(bnd.getSouth())];
    const inView = (b: GpuBlock) => !(b.merc[2] < vw[0] || b.merc[0] > vw[2] || b.merc[3] < vw[1] || b.merc[1] > vw[3]);

    const relief = this.dem !== null && this.demTex !== null && this.ex > FLAT_EX;
    // 3D: keep MapLibre's depth mode (shared depth buffer); flat: none, as always.
    if (!relief) g.disable(g.DEPTH_TEST);
    g.disable(g.STENCIL_TEST);
    g.disable(g.CULL_FACE);
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    // Haze window and the px-per-unit × w0 constant, once per frame.
    let haze = { near: 1e30, far: 2e30, w0: 1 };
    try {
      const c = centreMerc(map);
      haze = hazeRange(M, c.xy, c.z);
    } catch {
      /* no haze */
    }
    const pxk = worldSize(map) * haze.w0;
    // Uniform locations are looked up once per program, not per block per frame.
    const loc = (p: WebGLProgram, name: string) => {
      let byName = this.locs.get(p);
      if (!byName) this.locs.set(p, (byName = new Map()));
      let l = byName.get(name);
      if (l === undefined) byName.set(name, (l = g.getUniformLocation(p, name)));
      return l;
    };
    const uniforms = (p: WebGLProgram, b: GpuBlock) => {
      g.uniformMatrix4fv(loc(p, "u_m"), false, m);
      g.uniform3f(loc(p, "u_haze"), haze.near, haze.far, haze.near < 1e29 ? HAZE_MAX : 0);
      g.uniform3fv(loc(p, "u_hazeCol"), HAZE_RGB);
      g.uniform1f(loc(p, "u_pxk"), pxk);
      g.uniform2f(loc(p, "u_fpx"), LINE_FADE_PX[0], LINE_FADE_PX[1]);
      g.uniformMatrix2fv(loc(p, "u_lin"), false, b.lin);
      g.uniform2fv(loc(p, "u_o"), b.o);
      g.uniform1f(loc(p, "u_side"), b.side);
      if (relief) {
        g.uniform1f(loc(p, "u_mpm"), b.mpm);
        g.uniform1f(loc(p, "u_ex"), this.ex);
        g.uniform1i(loc(p, "u_dem"), 0);
        g.uniform1i(loc(p, "u_grad"), 1);
        g.uniform2fv(loc(p, "u_dem_o"), demO);
        g.uniform1f(loc(p, "u_dem_n"), demN);
      }
    };
    // DEM origin relative to the farm reference (float64 here, small in float32), pixels per unit.
    const demN = this.dem ? demScale(this.dem) : 0;
    const demO = new Float32Array(this.dem ? [this.dem.x0 / demN - rx, this.dem.y0 / demN - ry] : [0, 0]);
    if (relief) {
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, this.gradTex);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, this.demTex);
    }
    const progTri = relief ? this.progTri3! : this.progTri!;
    const progTriLine = relief ? this.progTriLine3! : this.progTriLine!;
    const progHex = relief ? this.progHex3! : this.progHex!;
    const shown = this.blocks.filter(inView);
    const focus = mapFocus(map);
    const focused = shown.filter((b) => boxInFocus(b.merc, focus));
    this.focusedCount = focused.length;
    if (fTri > 0) {
      g.useProgram(progTri);
      g.uniform1f(loc(progTri, "u_alpha"), fTri);
      for (const b of focused) {
        if (b.dirty && b.colorBuf) {
          g.bindBuffer(g.ARRAY_BUFFER, b.colorBuf);
          g.bufferSubData(g.ARRAY_BUFFER, 0, b.colors);
          b.dirty = false;
        }
        uniforms(progTri, b);
        g.bindVertexArray(b.vaoTri!);
        g.drawArraysInstanced(g.TRIANGLES, 0, 3, b.nTri);
      }
    }
    // Outlines test depth against the triangles but do not write it.
    if (relief) g.depthMask(false);
    if (fLine > 0) {
      g.useProgram(progTriLine);
      const al = Math.min(1, (st.triLineAlpha ?? TRI_LINE_ALPHA) * fLine * (mapIsDark() ? 1.7 : 1));
      g.uniform4f(loc(progTriLine, "u_col"), lineRgb[0], lineRgb[1], lineRgb[2], al);
      for (const b of focused) {
        uniforms(progTriLine, b);
        g.bindVertexArray(b.vaoTriLine!);
        g.drawArraysInstanced(g.LINES, 0, 6, b.nTri);
      }
    }
    if (fHex > 0) {
      g.useProgram(progHex);
      const al = Math.min(1, (st.hexaAlpha ?? HEXA_ALPHA) * fHex * (mapIsDark() ? 1.7 : 1));
      g.uniform4f(loc(progHex, "u_col"), lineRgb[0], lineRgb[1], lineRgb[2], al);
      for (const b of shown) {
        uniforms(progHex, b);
        g.bindVertexArray(b.vaoHex!);
        g.drawArraysInstanced(g.LINES, 0, 12, b.nHex);
      }
    }
    g.bindVertexArray(null);
    if (relief) {
      g.depthMask(true);
      g.bindTexture(g.TEXTURE_2D, null);
      g.activeTexture(g.TEXTURE1);
      g.bindTexture(g.TEXTURE_2D, null);
      g.activeTexture(g.TEXTURE0);
    }
    this.frameMs = performance.now() - t0;
    void gl;
  }
}
