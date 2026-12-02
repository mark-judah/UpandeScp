/**
 * The Hexa farm as ONE surface: MapLibre's own flat map, bent onto the farm's hills, with the triad
 * lattice painted into it — one mesh, one draw, nothing stacked on anything.
 *
 * * **The mesh**: a regular grid over the farm's box plus APRON_MARGIN_M (about GRID_STEP_M apart).
 *   Heights come from the farm's DEM in the vertex shader, relative to the farm's LOWEST point
 *   (`surfaceBase`; never below the map plane — MapLibre clips anything below it in the distance),
 *   easing to zero (the flat map) across the margin — no step at the edge.
 *   MapLibre's own 3D terrain stays OFF (it read a pixel back from the GPU on every mouse move).
 * * **The map**: OpenStreetMap, drawn by us (osm-ground): the farm's roads, tracks, water, land
 *   cover, building footprints, block outlines and names baked into a texture once (the overview),
 *   plus a sharper one around the view (the detail), and the buildings raised as our own 3D shapes
 *   on the ground. MapLibre draws no basemap on a Hexa farm: one map, on one surface.
 * * **The blocks** (fragment shader, per pixel): a block-map texture (made once on the CPU by a
 *   scanline fill of the outlines) says which block a pixel is in; a table texture holds each
 *   block's lattice (inverse affine, side) and where its colours sit in one atlas. From that, the
 *   hexa and triad the pixel lies in (`hexOf` mirrors the maths, tested), the scouted colour
 *   (atlas texel: alpha 255 = this triad, 128 = its hexa, shown out of focus), and the distance to
 *   the triad spokes and hexa edge for crisp, anti-aliased lines that fade out when too small.
 * * **Clay light**: the slope texture (farm-dem demGradient), per pixel.
 *
 * Picking the ground under the pointer is a ray cast against the same DEM on the CPU
 * (`surfaceAt`), never a GPU read-back.
 */
import type maplibregl from "maplibre-gl";
import { type HeldLattice } from "@/lib/field-geo";
import { demGradient, demRange, demScale, sampleDem, type DemGrid } from "@/lib/farm-dem";
import { HEXA_LINE_OPACITY, TRI_LINE_OPACITY, groundColor } from "./field-layers";
import { MAP_DARK, mapIsDark } from "@/lib/map-theme";
import { LINE_GREY } from "./field-layers";
import { extrudeBuildings, osmStyle, type OsmFeature } from "./osm-ground";
import { HAZE_MAX, HAZE_RGB, centreMerc, hazeRange } from "./soft-view";
import { boxInFocus, mapFocus } from "./focus";

export const BLOCK_SURFACE_LAYER_ID = "fg-block-surface";
/** The surface reaches this far past the farm's box, easing down to the flat map. */
export const APRON_MARGIN_M = 1200;
/** Mesh spacing (metres); the light and the pattern are per pixel, so the mesh only carries shape. */
export const GRID_STEP_M = 20;
const GRID_MAX_SIDE = 480;
/** Block-map resolution (metres per texel) and its cap (texels per side). */
export const BLOCK_MAP_M = 2;
const BLOCK_MAP_MAX = 4096;
const ATLAS_W = 4096;
export const MAX_BLOCKS = 255;
const C = 2 * Math.PI * 6378137;
const SQRT3 = Math.sqrt(3);
/** The baked map fades in when it lands (ease-out); the detail tile when it is swapped in. */
export const MAP_FADE_MS = 200;
export const DETAIL_FADE_MS = 150;
const easeOut = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/* ---------- pure ---------- */

/** The height the surface is drawn relative to: the farm's lowest ground (metres). Not the middle:
 *  ground below the map plane falls past MapLibre's far plane and is clipped in the distance. */
export function surfaceBase(dem: DemGrid): number {
  return demRange(dem).lo;
}

/** A regular grid's triangle indices (nx × ny vertices, row-major). Pure. */
export function gridIndices(nx: number, ny: number): Uint32Array {
  const out = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let k = 0;
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      out.set([a, b, c, b, d, c], k);
      k += 6;
    }
  return out;
}

/**
 * Fill each block's outline (even-odd over its rings, so holes stay empty) into a W × H grid of
 * block ids (1-based; 0 = no block). ``rings`` are in grid units (x right, y down, pixel centres at
 * +0.5). Scanline, exact — no antialiasing, so an id is never a blend of two. Pure.
 */
export function rasterizeBlocks(w: number, h: number, blocks: { id: number; rings: [number, number][][] }[]): Uint8Array {
  const out = new Uint8Array(w * h);
  const xs: number[] = [];
  for (const b of blocks) {
    let y0 = Infinity, y1 = -Infinity;
    for (const r of b.rings)
      for (const [, y] of r) {
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    const jA = Math.max(0, Math.floor(y0)), jB = Math.min(h - 1, Math.ceil(y1));
    for (let j = jA; j <= jB; j++) {
      const yc = j + 0.5;
      xs.length = 0;
      for (const r of b.rings)
        for (let i = 0; i < r.length; i++) {
          const [ax, ay] = r[i];
          const [bx, by] = r[(i + 1) % r.length];
          if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
        }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const iA = Math.max(0, Math.ceil(xs[k] - 0.5)), iB = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
        for (let i = iA; i <= iB; i++) out[j * w + i] = b.id;
      }
    }
  }
  return out;
}

/** Shelf-pack rectangles (w × h) into an atlas ``width`` wide: their (x, y) and the atlas height. Pure. */
export function packAtlas(sizes: { w: number; h: number }[], width = ATLAS_W): { at: [number, number][]; height: number } {
  const order = sizes.map((_s, i) => i).sort((a, b) => sizes[b].h - sizes[a].h);
  const at: [number, number][] = new Array(sizes.length);
  let x = 0, y = 0, shelf = 0;
  for (const i of order) {
    const s = sizes[i];
    if (x + s.w > width) {
      x = 0;
      y += shelf;
      shelf = 0;
    }
    at[i] = [x, y];
    x += s.w;
    shelf = Math.max(shelf, s.h);
  }
  return { at, height: Math.max(1, y + shelf) };
}

/**
 * The hexa (offset row/col on the block's odd-row pointy-top lattice) and triad slot (0..5 — slot
 * t+1 of field-geo's slotCorner) a lattice-frame point lies in, and its distances (metres) to the
 * nearest triad spoke and to the hexa's edge. Mirrors the fragment shader exactly. Pure.
 */
export function hexOf(x: number, y: number, side: number): { row: number; col: number; t: number; spoke: number; edge: number } {
  const Y = -y;
  const qa = ((SQRT3 / 3) * x - Y / 3) / side;
  const ra = ((2 / 3) * Y) / side;
  let rx = Math.round(qa), rz = Math.round(ra);
  const ry = Math.round(-qa - ra);
  const dx = Math.abs(rx - qa), dz = Math.abs(rz - ra), dy = Math.abs(ry - (-qa - ra));
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy <= dz) rz = -rx - ry;
  const row = rz + 0; // never -0
  const col = rx + (row - (row & 1)) / 2 + 0;
  const w = SQRT3 * side;
  const cx = col * w + ((row & 1) * w) / 2;
  const cy = -row * 1.5 * side;
  const ddx = x - cx, ddy = y - cy;
  const ang = (Math.atan2(ddy, ddx) * 180) / Math.PI;
  const t = Math.floor((((ang - 30) % 360) + 360) % 360 / 60) % 6;
  const A = ((30 + 60 * t) * Math.PI) / 180;
  const B = A + Math.PI / 3;
  const spoke = Math.min(Math.abs(Math.cos(A) * ddy - Math.sin(A) * ddx), Math.abs(Math.cos(B) * ddy - Math.sin(B) * ddx));
  const apo = (side * SQRT3) / 2;
  const edge = apo - Math.max(Math.abs(ddx), Math.abs(0.5 * ddx + 0.8660254 * ddy), Math.abs(-0.5 * ddx + 0.8660254 * ddy));
  return { row, col, t, spoke, edge };
}

/** Per-block (hexa, triad) colour texture: texel ((col − cmin)·6 + t, row − rmin). Pure. */
export interface StateTexture {
  w: number;
  h: number;
  cmin: number;
  rmin: number;
  data: Uint8Array;
}

export function stateTexture(
  held: Pick<HeldLattice, "cells">,
  fine: Map<number, [number, number, number]>,
  coarse: Map<number, [number, number, number]>,
): StateTexture {
  const c = held.cells;
  if (!c.n) return { w: 1, h: 1, cmin: 0, rmin: 0, data: new Uint8Array(4) };
  let cmin = Infinity, cmax = -Infinity, rmin = Infinity, rmax = -Infinity;
  for (let i = 0; i < c.n; i++) {
    cmin = Math.min(cmin, c.col[i]);
    cmax = Math.max(cmax, c.col[i]);
    rmin = Math.min(rmin, c.row[i]);
    rmax = Math.max(rmax, c.row[i]);
  }
  const w = (cmax - cmin + 1) * 6;
  const h = rmax - rmin + 1;
  const data = new Uint8Array(w * h * 4);
  const put = (cell: number, t: number, rgb: [number, number, number], a: number) => {
    const o = ((c.row[cell] - rmin) * w + (c.col[cell] - cmin) * 6 + t) * 4;
    data[o] = rgb[0];
    data[o + 1] = rgb[1];
    data[o + 2] = rgb[2];
    data[o + 3] = a;
  };
  for (const [cell, rgb] of coarse) for (let t = 0; t < 6; t++) put(cell, t, rgb, 128);
  for (const [k, rgb] of fine) put(Math.floor(k / 8), (k % 8) - 1, rgb, 255);
  return { w, h, cmin, rmin, data };
}

/** 0..1: how much of the farm's relief a point keeps — 1 inside the farm's box, easing to 0 at
 *  ``margin`` outside it. Mirrors the vertex shader. Pure. */
export function apronWeight(x: number, y: number, box: readonly number[], margin: number): number {
  const dx = Math.max(box[0] - x, 0, x - box[2]);
  const dy = Math.max(box[1] - y, 0, y - box[3]);
  const t = Math.min(1, Math.max(0, Math.hypot(dx, dy) / Math.max(margin, 1e-12)));
  return 1 - t * t * (3 - 2 * t);
}

/* ---------- shaders ---------- */

const VS = `#version 300 es
in vec2 a_p; // mercator offsets from the reference
uniform mat4 u_m; uniform float u_mpm;
uniform highp sampler2D u_dem; uniform vec2 u_dem_o; uniform float u_dem_n; uniform float u_ex; uniform float u_base;
uniform vec3 u_haze; uniform vec4 u_fbox; uniform float u_fmargin;
out vec2 v_q; out float v_fog; out float v_w;
float demH(vec2 q) {
  vec2 t = (q - u_dem_o) * u_dem_n;
  ivec2 sz = textureSize(u_dem, 0) - 1;
  ivec2 i0 = ivec2(floor(t));
  vec2 f = clamp(t - floor(t), 0.0, 1.0);
  ivec2 a = clamp(i0, ivec2(0), sz); ivec2 b = clamp(i0 + 1, ivec2(0), sz);
  float h00 = texelFetch(u_dem, a, 0).r; float h10 = texelFetch(u_dem, ivec2(b.x, a.y), 0).r;
  float h01 = texelFetch(u_dem, ivec2(a.x, b.y), 0).r; float h11 = texelFetch(u_dem, b, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}
void main() {
  vec2 q = a_p;
  vec2 d = max(max(u_fbox.xy - q, q - u_fbox.zw), vec2(0.0));
  float s = clamp(length(d) / max(u_fmargin, 1e-12), 0.0, 1.0);
  float w = 1.0 - s * s * (3.0 - 2.0 * s);
  float h = u_ex > 0.0 ? max(demH(q) - u_base, 0.0) * u_ex * w : 0.0;
  gl_Position = u_m * vec4(q, h * u_mpm, 1.0);
  v_q = q; v_w = w;
  v_fog = u_haze.z * smoothstep(u_haze.x, u_haze.y, gl_Position.w);
}`;

const FS = `#version 300 es
precision highp float; precision highp int;
in vec2 v_q; in float v_fog; in float v_w;
uniform highp sampler2D u_osm0; uniform vec4 u_osm0Box; // the baked map: the whole farm
uniform highp sampler2D u_osm1; uniform vec4 u_osm1Box; // the baked map: sharper, around the view
uniform vec2 u_osmMix; // their fade-ins (0..1)
uniform highp usampler2D u_bmap; uniform vec4 u_bmapBox; // block ids over the farm box (x0, y0, x1, y1)
uniform highp sampler2D u_btab;  // per block: 4 RGBA32F texels
uniform highp sampler2D u_atlas; // every block's (hexa, triad) colours
uniform vec4 u_focus[64];
uniform float u_tri; uniform float u_hex;
uniform vec3 u_ground; uniform vec3 u_line; uniform vec2 u_lineA; uniform vec3 u_hazeCol;
uniform highp sampler2D u_grad; uniform vec2 u_dem_o; uniform float u_dem_n; uniform float u_ex;
out vec4 o;
float clayLit(vec2 q) {
  if (u_ex <= 0.0) return 1.0;
  vec2 uv = ((q - u_dem_o) * u_dem_n + 0.5) / vec2(textureSize(u_grad, 0));
  vec2 g = texture(u_grad, uv).rg * u_ex;
  vec3 gn = normalize(vec3(-g.x, -g.y, 1.0));
  const vec3 SUN = vec3(-0.4729, -0.5780, 0.7357);
  const float AMB = 0.55;
  return clamp((AMB + (1.0 - AMB) * max(dot(gn, SUN), 0.0)) / (AMB + (1.0 - AMB) * SUN.z), 0.62, 1.08);
}
void main() {
  // the baked OpenStreetMap at this point: the farm overview, and the sharp tile around the view
  vec3 col3 = u_ground;
  float alpha = smoothstep(0.0, 0.7, v_w);
  vec2 o0 = (v_q - u_osm0Box.xy) / (u_osm0Box.zw - u_osm0Box.xy);
  if (u_osmMix.x > 0.0 && all(greaterThanEqual(o0, vec2(0.0))) && all(lessThanEqual(o0, vec2(1.0))))
    col3 = mix(col3, texture(u_osm0, o0).rgb, u_osmMix.x);
  vec2 o1 = (v_q - u_osm1Box.xy) / (u_osm1Box.zw - u_osm1Box.xy);
  if (u_osmMix.y > 0.0 && all(greaterThanEqual(o1, vec2(0.0))) && all(lessThanEqual(o1, vec2(1.0)))) {
    float e = smoothstep(0.0, 0.06, min(min(o1.x, o1.y), min(1.0 - o1.x, 1.0 - o1.y))); // soft seam
    col3 = mix(col3, texture(u_osm1, o1).rgb, u_osmMix.y * e);
  }
  // the block this pixel is in, if any
  vec2 bu = (v_q - u_bmapBox.xy) / (u_bmapBox.zw - u_bmapBox.xy);
  int id = 0;
  if (all(greaterThanEqual(bu, vec2(0.0))) && all(lessThan(bu, vec2(1.0)))) {
    ivec2 bs = textureSize(u_bmap, 0);
    id = int(texelFetch(u_bmap, ivec2(bu * vec2(bs)), 0).r);
  }
  float aLine = 0.0;
  if (id > 0) {
    int b = id - 1;
    vec4 t0 = texelFetch(u_btab, ivec2(b * 4, 0), 0);     // inverse affine (column-major mat2)
    vec4 t1 = texelFetch(u_btab, ivec2(b * 4 + 1, 0), 0); // origin (x, y), side, -
    vec4 t2 = texelFetch(u_btab, ivec2(b * 4 + 2, 0), 0); // atlas x, y, state w, h
    vec4 t3 = texelFetch(u_btab, ivec2(b * 4 + 3, 0), 0); // cmin, rmin
    vec2 p = mat2(t0.x, t0.y, t0.z, t0.w) * (v_q - t1.xy); // lattice-frame metres
    float s = t1.z;
    float X = p.x, Y = -p.y;
    float qa = (0.5773503 * X - Y / 3.0) / s;
    float ra = (0.6666667 * Y) / s;
    float sa = -qa - ra;
    float rx = floor(qa + 0.5), rz = floor(ra + 0.5), ry = floor(sa + 0.5);
    float dx = abs(rx - qa), dz = abs(rz - ra), dy = abs(ry - sa);
    if (dx > dy && dx > dz) rx = -ry - rz; else if (dy <= dz) rz = -rx - ry;
    int row = int(rz);
    int odd = row & 1;
    int col = int(rx) + (row - odd) / 2;
    float w = 1.7320508 * s;
    vec2 c = vec2(float(col) * w + float(odd) * w * 0.5, -float(row) * 1.5 * s);
    vec2 d = p - c;
    float ang = degrees(atan(d.y, d.x));
    int t = int(floor(mod(ang - 30.0, 360.0) / 60.0)) % 6;
    float A = radians(30.0 + 60.0 * float(t));
    float B = A + 1.0471976;
    float spoke = min(abs(cos(A) * d.y - sin(A) * d.x), abs(cos(B) * d.y - sin(B) * d.x));
    float edge = 0.8660254 * s - max(abs(d.x), max(abs(0.5 * d.x + 0.8660254 * d.y), abs(-0.5 * d.x + 0.8660254 * d.y)));
    ivec2 tc = ivec2((col - int(t3.x)) * 6 + t, row - int(t3.y));
    if (tc.x >= 0 && tc.y >= 0 && tc.x < int(t2.z) && tc.y < int(t2.w)) {
      vec4 st = texelFetch(u_atlas, ivec2(int(t2.x) + tc.x, int(t2.y) + tc.y), 0);
      bool fine = u_focus[b / 4][b - (b / 4) * 4] > 0.5;
      if (st.a > 0.9 || (!fine && st.a > 0.4)) col3 = st.rgb;
    }
    // lines: ~1 px, anti-aliased, fading out as the cells get too small on screen
    float mpp = max(length(fwidth(p)) * 0.7071, 1e-4);
    float cellPx = s / mpp;
    float aTri = u_tri * u_lineA.x * smoothstep(5.0, 16.0, cellPx) * (1.0 - smoothstep(0.35, 1.1, spoke / mpp));
    float aHex = u_hex * u_lineA.y * smoothstep(1.5, 5.0, cellPx) * (1.0 - smoothstep(0.5, 1.4, max(edge, 0.0) / mpp));
    aLine = max(aTri, aHex);
  }
  col3 *= mix(1.0, clayLit(v_q), v_w);
  col3 = mix(col3, u_line, aLine);
  o = vec4(mix(col3, u_hazeCol, v_fog), alpha);
}`;

// Buildings: walls and roofs standing on the same ground (heights fold flat with the top view).
const BVS = `#version 300 es
in vec4 a_p; // mercator offsets (x, y), metres above the ground, shade
uniform mat4 u_m; uniform float u_mpm;
uniform highp sampler2D u_dem; uniform vec2 u_dem_o; uniform float u_dem_n; uniform float u_ex; uniform float u_base;
uniform vec3 u_haze; uniform vec4 u_fbox; uniform float u_fmargin;
out float v_shade; out float v_fog;
float demH(vec2 q) {
  vec2 t = (q - u_dem_o) * u_dem_n;
  ivec2 sz = textureSize(u_dem, 0) - 1;
  ivec2 i0 = ivec2(floor(t));
  vec2 f = clamp(t - floor(t), 0.0, 1.0);
  ivec2 a = clamp(i0, ivec2(0), sz); ivec2 b = clamp(i0 + 1, ivec2(0), sz);
  float h00 = texelFetch(u_dem, a, 0).r; float h10 = texelFetch(u_dem, ivec2(b.x, a.y), 0).r;
  float h01 = texelFetch(u_dem, ivec2(a.x, b.y), 0).r; float h11 = texelFetch(u_dem, b, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}
void main() {
  vec2 q = a_p.xy;
  vec2 d = max(max(u_fbox.xy - q, q - u_fbox.zw), vec2(0.0));
  float s = clamp(length(d) / max(u_fmargin, 1e-12), 0.0, 1.0);
  float w = 1.0 - s * s * (3.0 - 2.0 * s);
  float h = u_ex > 0.0 ? max(demH(q) - u_base, 0.0) * u_ex * w : 0.0;
  gl_Position = u_m * vec4(q, (h + a_p.z * clamp(u_ex, 0.0, 1.0)) * u_mpm, 1.0);
  v_shade = a_p.w;
  v_fog = u_haze.z * smoothstep(u_haze.x, u_haze.y, gl_Position.w);
}`;
const BFS = `#version 300 es
precision highp float;
in float v_shade; in float v_fog;
uniform vec3 u_bcol; uniform vec3 u_hazeCol;
out vec4 o;
void main() { o = vec4(mix(u_bcol * v_shade, u_hazeCol, v_fog), 1.0); }`;

function compile(gl: WebGL2RenderingContext, vs = VS, fs = FS): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "shader");
    gl.attachShader(p, sh);
  }
  gl.bindAttribLocation(p, 0, "a_p");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "link");
  return p;
}

const hex3 = (h: string): [number, number, number] => {
  const v = parseInt(h.replace("#", "").slice(0, 6), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

/* ---------- the layer ---------- */

interface SurfBlock {
  held: HeldLattice;
  /** outline rings in absolute mercator (0..1) */
  rings: [number, number][][];
  /** mercator → lattice metres: inverse mat2 (column-major), and the absolute mercator origin */
  inv: [number, number, number, number];
  o: [number, number];
  side: number;
  /** mercator box [x0, y0, x1, y1] (focus) */
  merc: [number, number, number, number];
  state: StateTexture;
}

const mercToLngLat = (x: number, y: number): [number, number] => [x * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
const lngLatToMerc = (lng: number, lat: number): [number, number] => [(lng + 180) / 360, (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2];

export class BlockSurfaceLayer implements maplibregl.CustomLayerInterface {
  id = BLOCK_SURFACE_LAYER_ID;
  type = "custom" as const;
  renderingMode = "3d" as const;
  private map: maplibregl.Map | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private blocks: SurfBlock[] = [];
  private byName = new Map<string, SurfBlock>();
  private ref: [number, number] | null = null;
  /** the farm's mercator box (absolute) over every block added */
  private fbox: [number, number, number, number] | null = null;
  private mpm = 1 / C;
  private mesh: { vao: WebGLVertexArrayObject | null; bufs: WebGLBuffer[]; n: number } = { vao: null, bufs: [], n: 0 };
  private tex: Record<"dem" | "grad" | "bmap" | "btab" | "atlas" | "osm0" | "osm1", WebGLTexture | null> = { dem: null, grad: null, bmap: null, btab: null, atlas: null, osm0: null, osm1: null };
  /** baked map bitmaps waiting for the GPU, their boxes (absolute mercator) and fade-in clocks */
  private osm: Array<{ bitmap: ImageBitmap | null; box: [number, number, number, number] | null; t0: number; dirty: boolean }> = [
    { bitmap: null, box: null, t0: 0, dirty: false },
    { bitmap: null, box: null, t0: 0, dirty: false },
  ];
  private bprog: WebGLProgram | null = null;
  private buildings: { features: OsmFeature[]; dirty: boolean; vao: WebGLVertexArrayObject | null; bufs: WebGLBuffer[]; n: number } = { features: [], dirty: false, vao: null, bufs: [], n: 0 };
  private bLocs = new Map<string, WebGLUniformLocation | null>();
  private reducedMotion: boolean;
  private dirty = { mesh: false, dem: false, blocks: false, atlas: false };
  private bmapBox = new Float32Array(4);
  private dem: DemGrid | null = null;
  private base = 0;
  /** the farm's highest / lowest ground relative to ``base`` (metres, unexaggerated) */
  private span = 0;
  private lo = 0;
  private ex = 0;
  private visible = { tri: true, hexa: true };
  private focus = new Float32Array(256);
  private locs = new Map<string, WebGLUniformLocation | null>();
  private lastM: Float64Array | null = null;
  frameMs = 0;

  constructor(opts: { reducedMotion?: boolean } = {}) {
    this.reducedMotion = !!opts.reducedMotion;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl as WebGL2RenderingContext;
    this.prog = compile(this.gl);
    this.bprog = compile(this.gl, BVS, BFS);
    this.dirty = { mesh: true, dem: !!this.dem, blocks: true, atlas: true };
    for (const o of this.osm) o.dirty = !!o.bitmap;
    this.buildings.dirty = this.buildings.features.length > 0;
  }

  onRemove(): void {
    const gl = this.gl;
    if (gl) {
      for (const b of this.mesh.bufs) gl.deleteBuffer(b);
      if (this.mesh.vao) gl.deleteVertexArray(this.mesh.vao);
      for (const t of Object.values(this.tex)) if (t) gl.deleteTexture(t);
      for (const b of this.buildings.bufs) gl.deleteBuffer(b);
      if (this.buildings.vao) gl.deleteVertexArray(this.buildings.vao);
      if (this.prog) gl.deleteProgram(this.prog);
      if (this.bprog) gl.deleteProgram(this.bprog);
    }
    this.mesh = { vao: null, bufs: [], n: 0 };
    this.tex = { dem: null, grad: null, bmap: null, btab: null, atlas: null, osm0: null, osm1: null };
    this.buildings = { ...this.buildings, vao: null, bufs: [], n: 0 };
    this.prog = this.bprog = null;
    this.bLocs.clear();
    this.gl = null;
    this.map = null;
    this.locs.clear();
  }

  /** Add loaded blocks with their outlines (GeoJSON Polygon / MultiPolygon coordinates, lng/lat). */
  addBlocks(items: { held: HeldLattice; outline: number[][][][] }[]): void {
    for (const { held, outline } of items) {
      const enc = held.enc;
      if (!enc.aff || !held.cells.n || !outline.length) continue;
      const a = enc.aff;
      const ox = (a[2] + C / 2) / C, oy = (C / 2 - a[5]) / C;
      if (!this.ref) this.ref = [ox, oy];
      // lattice metres -> mercator: m = L · p with L = [[a0, a1], [-a3, -a4]] / C; its inverse
      const l00 = a[0] / C, l01 = a[1] / C, l10 = -a[3] / C, l11 = -a[4] / C;
      const det = l00 * l11 - l01 * l10;
      const inv: [number, number, number, number] = [l11 / det, -l10 / det, -l01 / det, l00 / det]; // column-major
      const rings: [number, number][][] = [];
      for (const poly of outline) for (const ring of poly) rings.push(ring.map(([lng, lat]) => lngLatToMerc(lng, lat)));
      const [w, s, e, n] = held.box;
      const [mx0, my0] = lngLatToMerc(w, n), [mx1, my1] = lngLatToMerc(e, s);
      const had = this.byName.get(held.name);
      if (!had && this.blocks.length >= MAX_BLOCKS) continue;
      const b: SurfBlock = { held, rings, inv, o: [ox, oy], side: enc.side ?? 5, merc: [mx0, my0, mx1, my1], state: stateTexture(held, new Map(), new Map()) };
      if (had) this.blocks[this.blocks.indexOf(had)] = b;
      else this.blocks.push(b);
      this.byName.set(held.name, b);
      const f = this.fbox;
      this.fbox = f ? [Math.min(f[0], mx0), Math.min(f[1], my0), Math.max(f[2], mx1), Math.max(f[3], my1)] : [mx0, my0, mx1, my1];
    }
    if (this.fbox) this.mpm = 1 / (C * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (this.fbox[1] + this.fbox[3]))))));
    this.dirty.mesh = this.dirty.blocks = this.dirty.atlas = true;
    this.map?.triggerRepaint();
  }

  /** ``fine``: triad name → colour (#rrggbb clay tint); ``coarse``: triad name → colour of its whole
   *  hexa, shown when its block is out of focus. Only the colour atlas is rewritten. */
  setColors(fine: Map<string, string>, coarse: Map<string, string>): void {
    const NAME = /^(.*) - Hexa (\d+) - Triad (\d+)$/;
    const per = new Map<SurfBlock, { f: Map<number, [number, number, number]>; c: Map<number, [number, number, number]> }>();
    const slot = (name: string) => {
      const m = NAME.exec(name);
      const b = m ? this.byName.get(m[1]) : undefined;
      const cell = m && b ? b.held.byNo.get(Number(m[2])) : undefined;
      if (!m || !b || cell === undefined) return null;
      if (!per.has(b)) per.set(b, { f: new Map(), c: new Map() });
      return { b, cell, t: Number(m[3]) };
    };
    const to255 = (h: string) => hex3(h).map((v) => Math.round(v * 255)) as [number, number, number];
    for (const [name, col] of coarse) {
      const s = slot(name);
      if (s) per.get(s.b)!.c.set(s.cell, to255(col));
    }
    for (const [name, col] of fine) {
      const s = slot(name);
      if (s && s.t >= 1 && s.t <= 6) per.get(s.b)!.f.set(s.cell * 8 + s.t, to255(col));
    }
    for (const b of this.blocks) {
      const p = per.get(b);
      b.state = stateTexture(b.held, p?.f ?? new Map(), p?.c ?? new Map());
    }
    this.dirty.atlas = true;
    this.map?.triggerRepaint();
  }

  /** The baked map for the whole farm (0) or the sharp tile around the view (1; null clears it). */
  setMapBake(which: 0 | 1, bake: { bitmap: ImageBitmap; box: [number, number, number, number] } | null): void {
    const o = this.osm[which];
    if (o.bitmap && o.bitmap !== bake?.bitmap) o.bitmap.close?.();
    o.bitmap = bake?.bitmap ?? null;
    o.box = bake?.box ?? null;
    o.dirty = !!bake;
    o.t0 = this.reducedMotion ? -1e9 : performance.now();
    this.map?.triggerRepaint();
  }

  /** The OpenStreetMap buildings to raise (footprints and heights). */
  setBuildings(features: OsmFeature[]): void {
    this.buildings.features = features.filter((f) => f.layer === "building");
    this.buildings.dirty = true;
    this.map?.triggerRepaint();
  }

  setVisible(v: { tri: boolean; hexa: boolean }): void {
    this.visible = v;
    this.map?.triggerRepaint();
  }

  /** Drape on ``dem`` (absolute metres) × ``exaggeration``, relative to the farm's lowest point. */
  setTerrain(dem: DemGrid | null, exaggeration: number): void {
    if (dem !== this.dem) {
      this.dem = dem;
      this.dirty.dem = !!dem;
      const r = dem ? demRange(dem) : { lo: 0, hi: 0 };
      this.base = dem ? surfaceBase(dem) : 0;
      this.lo = r.lo - this.base;
      this.span = r.hi - this.base;
    }
    this.ex = dem ? exaggeration : 0;
    this.map?.triggerRepaint();
  }

  get baseM(): number {
    return this.base;
  }

  get blockCount(): number {
    return this.blocks.length;
  }

  /** Ground height (metres above the farm's lowest point, × exaggeration) inside the farm. */
  groundAt(lng: number, lat: number): number {
    if (!this.dem || this.ex <= 0) return 0;
    const h = sampleDem(this.dem, lng, lat);
    return Number.isFinite(h) ? Math.max(h - this.base, 0) * this.ex : 0;
  }

  /** The lng/lat of the ground under a screen point (CSS px), by a ray cast on the DEM (CPU). */
  surfaceAt(x: number, y: number): [number, number] | null {
    const map = this.map;
    const M = this.lastM;
    if (!map || !M) return null;
    const cv = map.getCanvas();
    const inv = invert4(M);
    if (!inv) return null;
    const nx = (x / cv.clientWidth) * 2 - 1, ny = 1 - (y / cv.clientHeight) * 2;
    const un = (z: number) => {
      const v = mul4(inv, [nx, ny, z, 1]);
      return [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
    };
    const a = un(-1), b = un(1);
    const ground = (p: number[]) => {
      const [lng, lat] = mercToLngLat(p[0], p[1]);
      return this.groundAt(lng, lat) * this.mpm;
    };
    const top = this.span * Math.max(this.ex, 0) * this.mpm + 1e-12;
    const at = (z: number) => (Math.abs(b[2] - a[2]) < 1e-18 ? 0 : (z - a[2]) / (b[2] - a[2]));
    const bottom = this.lo * Math.max(this.ex, 0) * this.mpm - 1e-12;
    const tA = Math.max(0, Math.min(1, at(top))), tB = Math.max(0, Math.min(1, at(bottom)));
    const P = (t: number) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    let prev = P(tA);
    for (let i = 1; i <= 64; i++) {
      const p = P(tA + ((tB - tA) * i) / 64);
      if (p[2] - ground(p) <= 0) {
        let lo = prev, hi = p;
        for (let k = 0; k < 20; k++) {
          const m = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
          if (m[2] - ground(m) > 0) lo = m;
          else hi = m;
        }
        return mercToLngLat(hi[0], hi[1]);
      }
      prev = p;
    }
    return null;
  }

  private loc(name: string): WebGLUniformLocation | null {
    let l = this.locs.get(name);
    if (l === undefined) this.locs.set(name, (l = this.gl!.getUniformLocation(this.prog!, name)));
    return l;
  }

  /* ---------- GPU uploads (only when something changed) ---------- */

  private uploadMesh(g: WebGL2RenderingContext): void {
    for (const b of this.mesh.bufs) g.deleteBuffer(b);
    if (this.mesh.vao) g.deleteVertexArray(this.mesh.vao);
    this.mesh = { vao: null, bufs: [], n: 0 };
    const f = this.fbox, ref = this.ref;
    if (!f || !ref) return;
    const mg = APRON_MARGIN_M * this.mpm;
    const x0 = f[0] - mg, y0 = f[1] - mg, x1 = f[2] + mg, y1 = f[3] + mg;
    const step = GRID_STEP_M * this.mpm;
    const nx = Math.max(2, Math.min(GRID_MAX_SIDE, Math.ceil((x1 - x0) / step) + 1));
    const ny = Math.max(2, Math.min(GRID_MAX_SIDE, Math.ceil((y1 - y0) / step) + 1));
    const pts = new Float32Array(nx * ny * 2);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        pts[(j * nx + i) * 2] = x0 + ((x1 - x0) * i) / (nx - 1) - ref[0];
        pts[(j * nx + i) * 2 + 1] = y0 + ((y1 - y0) * j) / (ny - 1) - ref[1];
      }
    const idx = gridIndices(nx, ny);
    const vao = g.createVertexArray()!;
    g.bindVertexArray(vao);
    const vb = g.createBuffer()!;
    g.bindBuffer(g.ARRAY_BUFFER, vb);
    g.bufferData(g.ARRAY_BUFFER, pts, g.STATIC_DRAW);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 8, 0);
    const ib = g.createBuffer()!;
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, ib);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, idx, g.STATIC_DRAW);
    g.bindVertexArray(null);
    this.mesh = { vao, bufs: [vb, ib], n: idx.length };
  }

  /** The block map (ids over the farm box), then the block table and colour atlas. */
  private uploadBlocks(g: WebGL2RenderingContext): void {
    const f = this.fbox!, ref = this.ref!;
    const cell = BLOCK_MAP_M * this.mpm;
    const w = Math.max(1, Math.min(BLOCK_MAP_MAX, Math.ceil((f[2] - f[0]) / cell)));
    const h = Math.max(1, Math.min(BLOCK_MAP_MAX, Math.ceil((f[3] - f[1]) / cell)));
    const sx = w / (f[2] - f[0]), sy = h / (f[3] - f[1]);
    const ids = rasterizeBlocks(
      w,
      h,
      this.blocks.map((b, i) => ({ id: i + 1, rings: b.rings.map((r) => r.map(([x, y]) => [(x - f[0]) * sx, (y - f[1]) * sy] as [number, number])) })),
    );
    this.bmapBox.set([f[0] - ref[0], f[1] - ref[1], f[2] - ref[0], f[3] - ref[1]]);
    this.tex.bmap = this.tex.bmap ?? g.createTexture()!;
    g.activeTexture(g.TEXTURE4);
    g.bindTexture(g.TEXTURE_2D, this.tex.bmap);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texImage2D(g.TEXTURE_2D, 0, g.R8UI, w, h, 0, g.RED_INTEGER, g.UNSIGNED_BYTE, ids);
    texParams(g, g.NEAREST);
    this.uploadTable(g);
  }

  private uploadTable(g: WebGL2RenderingContext): void {
    const ref = this.ref!;
    const packed = packAtlas(this.blocks.map((b) => ({ w: b.state.w, h: b.state.h })));
    const n = Math.max(1, this.blocks.length);
    const tab = new Float32Array(n * 16);
    this.blocks.forEach((b, i) => {
      tab.set(b.inv, i * 16);
      tab.set([b.o[0] - ref[0], b.o[1] - ref[1], b.side, 0], i * 16 + 4);
      tab.set([packed.at[i][0], packed.at[i][1], b.state.w, b.state.h], i * 16 + 8);
      tab.set([b.state.cmin, b.state.rmin, 0, 0], i * 16 + 12);
    });
    this.tex.btab = this.tex.btab ?? g.createTexture()!;
    g.activeTexture(g.TEXTURE5);
    g.bindTexture(g.TEXTURE_2D, this.tex.btab);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA32F, n * 4, 1, 0, g.RGBA, g.FLOAT, tab);
    texParams(g, g.NEAREST);
    const atlas = new Uint8Array(ATLAS_W * packed.height * 4);
    this.blocks.forEach((b, i) => {
      const [ax, ay] = packed.at[i];
      for (let r = 0; r < b.state.h; r++) atlas.set(b.state.data.subarray(r * b.state.w * 4, (r + 1) * b.state.w * 4), ((ay + r) * ATLAS_W + ax) * 4);
    });
    this.tex.atlas = this.tex.atlas ?? g.createTexture()!;
    g.activeTexture(g.TEXTURE6);
    g.bindTexture(g.TEXTURE_2D, this.tex.atlas);
    g.pixelStorei(g.UNPACK_ALIGNMENT, 1);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, ATLAS_W, packed.height, 0, g.RGBA, g.UNSIGNED_BYTE, atlas);
    texParams(g, g.NEAREST);
  }

  private uploadBake(g: WebGL2RenderingContext, which: 0 | 1): void {
    const o = this.osm[which];
    const key = which ? "osm1" : "osm0";
    o.dirty = false;
    if (!o.bitmap) return;
    const t = this.tex[key] ?? g.createTexture()!;
    this.tex[key] = t;
    g.activeTexture(which ? g.TEXTURE8 : g.TEXTURE7);
    g.bindTexture(g.TEXTURE_2D, t);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, false);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, g.RGBA, g.UNSIGNED_BYTE, o.bitmap);
    g.generateMipmap(g.TEXTURE_2D);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR_MIPMAP_LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
  }

  private uploadBuildings(g: WebGL2RenderingContext): void {
    for (const b of this.buildings.bufs) g.deleteBuffer(b);
    if (this.buildings.vao) g.deleteVertexArray(this.buildings.vao);
    this.buildings.dirty = false;
    this.buildings.vao = null;
    this.buildings.bufs = [];
    this.buildings.n = 0;
    if (!this.ref || !this.buildings.features.length) return;
    const mesh = extrudeBuildings(this.buildings.features, this.ref);
    if (!mesh.index.length) return;
    const vao = g.createVertexArray()!;
    g.bindVertexArray(vao);
    const vb = g.createBuffer()!;
    g.bindBuffer(g.ARRAY_BUFFER, vb);
    g.bufferData(g.ARRAY_BUFFER, mesh.data, g.STATIC_DRAW);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 4, g.FLOAT, false, 16, 0);
    const ib = g.createBuffer()!;
    g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, ib);
    g.bufferData(g.ELEMENT_ARRAY_BUFFER, mesh.index, g.STATIC_DRAW);
    g.bindVertexArray(null);
    this.buildings.vao = vao;
    this.buildings.bufs = [vb, ib];
    this.buildings.n = mesh.index.length;
  }

  private bloc(name: string): WebGLUniformLocation | null {
    let l = this.bLocs.get(name);
    if (l === undefined) this.bLocs.set(name, (l = this.gl!.getUniformLocation(this.bprog!, name)));
    return l;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const g = this.gl;
    const map = this.map;
    if (!g || !map || !this.prog || !this.ref || !this.fbox || !this.blocks.length) return;
    const t0 = performance.now();
    const a = args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> }; matrix?: ArrayLike<number> };
    const M = a?.defaultProjectionData?.mainMatrix ?? a?.matrix ?? (Array.isArray(args) ? (args as number[]) : null);
    if (!M || M.length !== 16) return;
    this.lastM = Float64Array.from(M);
    if (this.dirty.dem && this.dem) {
      this.tex.dem = uploadR32F(g, this.dem, this.tex.dem);
      this.tex.grad = uploadGrad(g, this.dem, this.tex.grad);
      this.dirty.dem = false;
    }
    if (this.dirty.mesh) {
      this.uploadMesh(g);
      this.dirty.mesh = false;
    }
    if (this.dirty.blocks) {
      this.uploadBlocks(g);
      this.dirty.blocks = this.dirty.atlas = false;
    } else if (this.dirty.atlas) {
      this.uploadTable(g);
      this.dirty.atlas = false;
    }
    if (!this.mesh.vao) return;
    if (this.osm[0].dirty) this.uploadBake(g, 0);
    if (this.osm[1].dirty) this.uploadBake(g, 1);
    if (this.buildings.dirty) this.uploadBuildings(g);
    const now = performance.now();
    const mix0 = this.tex.osm0 && this.osm[0].box ? easeOut((now - this.osm[0].t0) / MAP_FADE_MS) : 0;
    const mix1 = this.tex.osm1 && this.osm[1].box ? easeOut((now - this.osm[1].t0) / DETAIL_FADE_MS) : 0;
    const fading = (mix0 > 0 && mix0 < 1) || (mix1 > 0 && mix1 < 1);
    const relief = !!this.dem && !!this.tex.dem && this.ex > 0;
    const [rx, ry] = this.ref;
    const m = new Float32Array(16);
    for (let i = 0; i < 12; i++) m[i] = M[i];
    for (let r = 0; r < 4; r++) m[12 + r] = M[r] * rx + M[4 + r] * ry + M[12 + r];
    const focus = mapFocus(map);
    this.focus.fill(0);
    this.blocks.forEach((b, i) => (this.focus[i] = boxInFocus(b.merc, focus) ? 1 : 0));

    g.useProgram(this.prog);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.depthMask(true);
    // MapLibre draws no basemap here; the surface owns the depth from here on (pins and stations
    // drawn after test against it).
    g.clear(g.DEPTH_BUFFER_BIT);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    g.disable(g.CULL_FACE);
    g.disable(g.STENCIL_TEST);
    let haze = { near: 1e30, far: 2e30 };
    try {
      const c = centreMerc(map);
      haze = hazeRange(M, c.xy, c.z);
    } catch {
      /* no haze */
    }
    const f = this.fbox;
    g.uniformMatrix4fv(this.loc("u_m"), false, m);
    g.uniform1f(this.loc("u_mpm"), this.mpm);
    g.uniform3f(this.loc("u_haze"), haze.near, haze.far, haze.near < 1e29 ? HAZE_MAX : 0);
    g.uniform3fv(this.loc("u_hazeCol"), HAZE_RGB);
    g.uniform3fv(this.loc("u_ground"), hex3(groundColor()));
    g.uniform3fv(this.loc("u_line"), hex3(mapIsDark() ? MAP_DARK.line : LINE_GREY));
    const lineBoost = mapIsDark() ? 3.6 : 2.2;
    g.uniform2f(this.loc("u_lineA"), TRI_LINE_OPACITY * lineBoost, HEXA_LINE_OPACITY * lineBoost);
    g.uniform1f(this.loc("u_tri"), this.visible.tri ? 1 : 0);
    g.uniform1f(this.loc("u_hex"), this.visible.hexa ? 1 : 0);
    g.uniform1f(this.loc("u_ex"), relief ? this.ex : 0);
    g.uniform1f(this.loc("u_base"), this.base);
    g.uniform4f(this.loc("u_fbox"), f[0] - rx, f[1] - ry, f[2] - rx, f[3] - ry);
    g.uniform1f(this.loc("u_fmargin"), APRON_MARGIN_M * this.mpm);
    g.uniform4fv(this.loc("u_bmapBox"), this.bmapBox);
    g.uniform4fv(this.loc("u_focus"), this.focus);
    const ref = this.ref;
    const rel = (b: [number, number, number, number] | null) => (b ? [b[0] - ref[0], b[1] - ref[1], b[2] - ref[0], b[3] - ref[1]] : [0, 0, 1, 1]);
    g.uniform4fv(this.loc("u_osm0Box"), rel(this.osm[0].box));
    g.uniform4fv(this.loc("u_osm1Box"), rel(this.osm[1].box));
    g.uniform2f(this.loc("u_osmMix"), mix0, mix1);
    const units: Array<[string, number, WebGLTexture | null]> = [
      ["u_dem", 0, this.tex.dem],
      ["u_grad", 1, this.tex.grad],
      ["u_osm0", 7, this.tex.osm0],
      ["u_osm1", 8, this.tex.osm1],
      ["u_bmap", 4, this.tex.bmap],
      ["u_btab", 5, this.tex.btab],
      ["u_atlas", 6, this.tex.atlas],
    ];
    for (const [name, unit, t] of units) {
      g.activeTexture(g.TEXTURE0 + unit);
      g.bindTexture(g.TEXTURE_2D, t);
      g.uniform1i(this.loc(name), unit);
    }
    if (relief) {
      const n = demScale(this.dem!);
      g.uniform2f(this.loc("u_dem_o"), this.dem!.x0 / n - rx, this.dem!.y0 / n - ry);
      g.uniform1f(this.loc("u_dem_n"), n);
    }
    g.bindVertexArray(this.mesh.vao);
    g.drawElements(g.TRIANGLES, this.mesh.n, g.UNSIGNED_INT, 0);
    // the buildings, standing on the same ground
    if (this.buildings.vao && this.bprog) {
      g.disable(g.BLEND);
      g.useProgram(this.bprog);
      g.uniformMatrix4fv(this.bloc("u_m"), false, m);
      g.uniform1f(this.bloc("u_mpm"), this.mpm);
      g.uniform1f(this.bloc("u_ex"), relief ? this.ex : 0);
      g.uniform1f(this.bloc("u_base"), this.base);
      g.uniform3f(this.bloc("u_haze"), haze.near, haze.far, haze.near < 1e29 ? HAZE_MAX : 0);
      g.uniform3fv(this.bloc("u_hazeCol"), HAZE_RGB);
      g.uniform3fv(this.bloc("u_bcol"), hex3(osmStyle().building));
      g.uniform4f(this.bloc("u_fbox"), f[0] - rx, f[1] - ry, f[2] - rx, f[3] - ry);
      g.uniform1f(this.bloc("u_fmargin"), APRON_MARGIN_M * this.mpm);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, this.tex.dem);
      g.uniform1i(this.bloc("u_dem"), 0);
      if (relief) {
        const n = demScale(this.dem!);
        g.uniform2f(this.bloc("u_dem_o"), this.dem!.x0 / n - rx, this.dem!.y0 / n - ry);
        g.uniform1f(this.bloc("u_dem_n"), n);
      }
      g.bindVertexArray(this.buildings.vao);
      g.drawElements(g.TRIANGLES, this.buildings.n, g.UNSIGNED_INT, 0);
      g.enable(g.BLEND);
    }
    g.bindVertexArray(null);
    if (fading) map.triggerRepaint();
    for (const [, unit] of units) {
      g.activeTexture(g.TEXTURE0 + unit);
      g.bindTexture(g.TEXTURE_2D, null);
    }
    g.activeTexture(g.TEXTURE0);
    this.frameMs = performance.now() - t0;
  }
}

/* ---------- textures ---------- */

function texParams(gl: WebGL2RenderingContext, filter: number): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function uploadR32F(gl: WebGL2RenderingContext, dem: DemGrid, tex: WebGLTexture | null): WebGLTexture {
  const t = tex ?? gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, dem.w, dem.h, 0, gl.RED, gl.FLOAT, dem.data);
  texParams(gl, gl.NEAREST);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

function uploadGrad(gl: WebGL2RenderingContext, dem: DemGrid, tex: WebGLTexture | null): WebGLTexture {
  const t = tex ?? gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, dem.w, dem.h, 0, gl.RG, gl.FLOAT, demGradient(dem));
  texParams(gl, gl.LINEAR);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return t;
}

/* ---------- 4×4 (column-major) ---------- */

function mul4(m: ArrayLike<number>, v: number[]): number[] {
  return [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
}

/** Inverse of a column-major 4×4, or null when singular. */
export function invert4(m: ArrayLike<number>): Float64Array | null {
  const inv = new Float64Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (!det) return null;
  det = 1 / det;
  for (let i = 0; i < 16; i++) inv[i] *= det;
  return inv;
}
