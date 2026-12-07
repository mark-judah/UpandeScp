/**
 * Pins, strings and the moving marker on the hexa 3D view: one custom MapLibre layer drawn with three.js.
 *
 * One pin per scouted hexa — a thin pole standing on its column (or the ground) with a small head —
 * as two instanced meshes. Each walk is a line through its pins' heads in walking order, in the
 * scout's colour. With the mover on, a small solid ball in the scout's colour replays each walk: it
 * moves from station to station in the time the scout took (REPLAY_SPEED times real time, so a fast
 * scout hurries and a slow one lingers), rests at the end and starts over. One instanced mesh, one
 * instance per string, its matrices refilled per frame (no geometry is built per frame). Pins, heads
 * and balls share one lit material (ambient + a soft north-west sun on the face normal).
 *
 * Frames: the layer asks for the next frame only while it is visible, has strings and the mover is
 * on (about 30 per second, not every display frame); otherwise it draws only when the map does.
 * Reduced motion: the marker is parked at the walk's start and nothing animates.
 *
 * ``setRelief(k)`` (0..1) scales everything's height — ground × exaggeration, column and pole —
 * with the terrain while the view eases between the top view and 3D; at 0 nothing is drawn.
 * ``setVisible`` shows / hides pins, strings and the marker together. Both start off.
 */
import * as THREE from "three";
import type maplibregl from "maplibre-gl";
import { mapIsDark } from "@/lib/map-theme";
import { BASEMAP_EVENT } from "./basemaps";
import { POLE_M, headMerc, mercPerMetre, mercXY, projectMerc, replayAt, type PinDatum, type StringDatum } from "./pins-geometry";

/** Heights × relief, never quite 0: in the top view the scene is squashed onto the ground (heads
 *  become discs at their triad centres, strings run between them) instead of disappearing. */
export const FLAT_RELIEF = 0.01;
export function flatK(relief: number): number {
  return Math.max(FLAT_RELIEF, Math.min(1, relief));
}

export const SCOUT_PINS_LAYER_ID = "scout-pins";
/** Pin ink: the brand ink softened toward the paper, so a forest of poles reads grey, not black. */
export const PIN_INK = "#57534a";
const POLE_R_M = 0.06;
const HEAD_R_M = 0.32;
/** Radius of the moving ball (metres). */
export const ORB_R_M = 0.5;
/** Frame interval while the mover runs (ms): ~30 fps is smooth for a walking marker and halves the cost. */
const MOVER_FRAME_MS = 33;
/** String opacity: the scout's colour, a touch see-through so crossings stay calm. */
const STRING_OPACITY = 0.82;
/** Walk strings are a shade of the scout's colour, not the full colour: this far toward the paper
 *  and toward their own grey (the full colour stays on the pin heads and the marker). */
export const STRING_SHADE = { toPaper: 0.38, toGrey: 0.3 };
/** On the dark map the poles are light grey and the strings fade towards the charcoal, not the paper. */
const PIN_INK_DARK = "#b9b6ab";
const PAPER_LIGHT_RGB: [number, number, number] = [0xf4 / 255, 0xf3 / 255, 0xef / 255];
const PAPER_DARK_RGB: [number, number, number] = [0x1c / 255, 0x1c / 255, 0x19 / 255];
const paperRgb = () => (mapIsDark() ? PAPER_DARK_RGB : PAPER_LIGHT_RGB);

/** A calmer shade of a colour for the walk strings (0..1 RGB). Pure. */
export function stringShade(rgb: [number, number, number]): [number, number, number] {
  const l = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const P = paperRgb();
  return rgb.map((v, i) => {
    const d = v + (l - v) * STRING_SHADE.toGrey;
    return d + (P[i] - d) * STRING_SHADE.toPaper;
  }) as [number, number, number];
}

/** The raised triads' sun in this layer's local frame [east, up, south] (theirs is [east, south, up]). */
const SUN = new THREE.Vector3(-0.45, 0.7, -0.55).normalize();

/** One lit material for pins and heads: per-instance colour (sRGB, as given), flat light. */
const LIT_VS = `
attribute vec3 a_col;
uniform vec3 u_sun;
varying vec3 v_col;
void main() {
  vec3 n = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  float lit = 0.66 + 0.34 * max(dot(n, u_sun), 0.0);
  v_col = a_col * lit;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;
const LIT_FS = `
varying vec3 v_col;
void main() { gl_FragColor = vec4(v_col, 1.0); }`;


function litMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ vertexShader: LIT_VS, fragmentShader: LIT_FS, uniforms: { u_sun: { value: SUN } } });
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const v = parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h.slice(0, 6), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** A per-instance colour attribute filled with one colour, or with each instance's own. */
function colorAttr(n: number, col: (i: number) => [number, number, number]): THREE.InstancedBufferAttribute {
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set(col(i), i * 3);
  return new THREE.InstancedBufferAttribute(a, 3);
}

interface Walk {
  /** points (local metres, flat xyz) and cumulative distance */
  pts: Float32Array;
  cum: Float32Array;
  len: number;
  /** each point's capture time, seconds after the walk's start (NaN unknown) */
  times: Float64Array;
}

/** Where the replayed marker is on a walk at ``tSec`` (local metres); the walk start when parked. */
function markerAt(w: Walk, tSec: number, moving: boolean): [number, number, number] {
  const { seg, f } = moving ? replayAt(w.times, tSec) : { seg: 0, f: 0 };
  const a = seg * 3;
  const b = Math.min(seg + 1, w.times.length - 1) * 3;
  return [0, 1, 2].map((k) => w.pts[a + k] + (w.pts[b + k] - w.pts[a + k]) * f) as [number, number, number];
}

export class ScoutPinsLayer implements maplibregl.CustomLayerInterface {
  id = SCOUT_PINS_LAYER_ID;
  type = "custom" as const;
  renderingMode = "3d" as const;

  protected map: maplibregl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private group = new THREE.Group();
  private pins: PinDatum[] = [];
  private strings: StringDatum[] = [];
  private walks: Walk[] = [];
  private lines = 0;
  /** the moving ball, one instance per walk */
  private orbs: THREE.InstancedMesh | null = null;
  /** Anchor (mercator) and metres → mercator scale of the local frame the meshes are built in. */
  private anchor: [number, number] = [0, 0];
  private meter = 1;
  /** mover requested (setMover) and allowed (not reduced motion) */
  private mover = false;
  private reduced = false;
  private visible = false;
  private relief = 1;
  private matrix: number[] | null = null;
  private t0 = typeof performance !== "undefined" ? performance.now() : 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3(1, 1, 1), up: new THREE.Vector3(0, 1, 0) };

  constructor(reducedMotion = false) {
    this.reduced = reducedMotion;
    this.scene.add(this.group);
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.map = map;
    this.initRenderer(map, gl);
    this.build();
    map.on?.(BASEMAP_EVENT as never, this.onTheme);
  }

  /** The theme flipped: pole ink and string shades are re-derived. */
  private onTheme = (): void => {
    this.build();
    this.map?.triggerRepaint();
  };

  /** The three.js renderer on MapLibre's canvas and context (a seam for tests). */
  protected initRenderer(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGLRenderingContext, antialias: true });
    this.renderer.autoClear = false;
  }

  onRemove(): void {
    this.map?.off?.(BASEMAP_EVENT as never, this.onTheme);
    this.stopTimer();
    this.clear();
    this.renderer = null;
    this.map = null;
  }

  /** Pins (one per scouted hexa) and strings (one per walk). Rebuilds the meshes once. */
  setData(pins: PinDatum[], strings: StringDatum[]): void {
    this.pins = pins;
    this.strings = strings;
    this.build();
    this.map?.triggerRepaint();
  }

  /** The marker actually travels: requested, not reduced motion. */
  private get motion(): boolean {
    return this.mover && !this.reduced;
  }

  setReducedMotion(on: boolean): void {
    this.reduced = on;
    if (!this.motion) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** Pins, their strings and the marker, shown or hidden together. Hidden: nothing drawn, no frame loop. */
  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (!on) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** The moving marker on each string; off = no marker, no animation frames requested. */
  setMover(on: boolean): void {
    if (on === this.mover) return;
    this.mover = on;
    if (!on) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** @deprecated the pulse became the moving marker: use ``setMover``. */
  setPulse(on: boolean): void {
    this.setMover(on);
  }

  /** Height scale with the terrain (0 = top view: pins and strings laid flat on the map, each
   *  string ending at its station's triad centre; 1 = full 3D). */
  setRelief(k: number): void {
    const v = Math.min(1, Math.max(0, k));
    if (v === this.relief) return;
    this.relief = v;
    this.map?.triggerRepaint();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** The marker is travelling (and so asking for frames). */
  get isMoving(): boolean {
    return this.motion && this.visible && this.walks.length > 0 && this.relief > 0;
  }

  /** @deprecated see ``isMoving``. */
  get isPulsing(): boolean {
    return this.isMoving;
  }

  /** Each pin head's screen position (CSS px) in the last frame drawn, for hover picking. */
  projectedPins(): { key: string; xy: [number, number] }[] {
    const m = this.matrix;
    const canvas = this.map?.getCanvas();
    if (!m || !canvas || !this.visible) return [];
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const k = flatK(this.relief);
    const out: { key: string; xy: [number, number] }[] = [];
    for (const p of this.pins) {
      const [x, y, z] = headMerc(p);
      const xy = projectMerc(m, [x, y, z * k], w, h);
      if (xy) out.push({ key: p.key, xy });
    }
    return out;
  }

  /** Where each string's marker is (local metres) at time ``tSec``: walk start when not moving. */
  moverPositions(tSec: number): [number, number, number][] {
    return this.walks.map((w) => markerAt(w, tSec, this.motion));
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const raw: ArrayLike<number> | undefined = Array.isArray(args)
      ? args
      : (args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> } } | undefined)?.defaultProjectionData?.mainMatrix;
    if (!raw || raw.length !== 16 || !this.visible) return;
    this.matrix = Array.from(raw);
    if (this.orbs) {
      this.orbs.visible = this.mover;
      if (this.mover) this.placeOrbs(((typeof performance !== "undefined" ? performance.now() : 0) - this.t0) / 1000);
    }
    if (this.renderer && this.pins.length) {
      // Local frame: metres east, up, south of the anchor (as TreesLayer), heights × relief.
      const world = new THREE.Matrix4()
        .makeTranslation(this.anchor[0], this.anchor[1], 0)
        .scale(new THREE.Vector3(this.meter, -this.meter, this.meter))
        .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2))
        .multiply(new THREE.Matrix4().makeScale(1, flatK(this.relief), 1));
      this.camera.projectionMatrix = new THREE.Matrix4().fromArray(this.matrix).multiply(world);
      this.renderer.resetState();
      this.renderer.render(this.scene, this.camera);
    }
    if (this.motion && this.walks.length) this.scheduleFrame();
  }

  private scheduleFrame(): void {
    if (this.timer !== null || !this.map) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.isMoving) this.map?.triggerRepaint();
    }, MOVER_FRAME_MS);
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private placeOrbs(tSec: number): void {
    const c = this.orbs!;
    const { m, q, p, s, up } = this.tmp;
    this.walks.forEach((w, i) => {
      const at = markerAt(w, tSec, this.motion);
      // sits on the string, a little above it so it never cuts into it
      p.set(at[0], at[1] + ORB_R_M * 0.6, at[2]);
      q.setFromAxisAngle(up, 0);
      m.compose(p, q, s);
      c.setMatrixAt(i, m);
    });
    c.instanceMatrix.needsUpdate = true;
  }

  /* ---------- building ---------- */

  private clear(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    }
    this.walks = [];
    this.lines = 0;
    this.orbs = null;
  }

  /** LngLat + height → local metres [east, up, south]. */
  private local(lng: number, lat: number, upM: number): THREE.Vector3 {
    const [x, y] = mercXY(lng, lat);
    return new THREE.Vector3((x - this.anchor[0]) / this.meter, upM, (y - this.anchor[1]) / this.meter);
  }

  private build(): void {
    this.clear();
    if (!this.pins.length) return;
    const [lng0, lat0] = this.pins[0].lngLat;
    this.anchor = mercXY(lng0, lat0);
    this.meter = mercPerMetre(lat0);
    const ink = rgb(mapIsDark() ? PIN_INK_DARK : PIN_INK);
    const n = this.pins.length;
    const poleGeo = new THREE.CylinderGeometry(POLE_R_M, POLE_R_M, POLE_M, 6);
    poleGeo.translate(0, POLE_M / 2, 0);
    poleGeo.setAttribute("a_col", colorAttr(n, () => ink));
    const headGeo = new THREE.SphereGeometry(HEAD_R_M, 12, 8);
    // the head in the colour of the scout who stood there (as their area, string and ball); the pole stays ink
    const pinCols = this.pins.map((p) => (p.color ? rgb(p.color) : ink));
    headGeo.setAttribute("a_col", colorAttr(n, (i) => pinCols[i]));
    const poles = new THREE.InstancedMesh(poleGeo, litMaterial(), n);
    const heads = new THREE.InstancedMesh(headGeo, litMaterial(), n);
    const m = new THREE.Matrix4();
    const byKey = new Map<string, THREE.Vector3>();
    this.pins.forEach((p, i) => {
      const base = this.local(p.lngLat[0], p.lngLat[1], p.topM);
      m.makeTranslation(base.x, base.y, base.z);
      poles.setMatrixAt(i, m);
      m.makeTranslation(base.x, base.y + POLE_M, base.z);
      heads.setMatrixAt(i, m);
      byKey.set(p.key, new THREE.Vector3(base.x, base.y + POLE_M, base.z));
    });
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    poles.frustumCulled = false;
    heads.frustumCulled = false;
    this.group.add(poles, heads);
    const orbCols: [number, number, number][] = [];
    // Every walk's string goes into ONE LineSegments (per-vertex colour): one draw call, not one per walk.
    const segPos: number[] = [];
    const segCol: number[] = [];
    for (const s of this.strings) {
      const pts: THREE.Vector3[] = [];
      const ts: number[] = [];
      s.keys.forEach((k, i) => {
        const v = byKey.get(k);
        if (!v) return;
        pts.push(v);
        ts.push(s.secs?.[i] ?? NaN);
      });
      if (pts.length < 2) continue;
      const pos = new Float32Array(pts.length * 3);
      const cum = new Float32Array(pts.length);
      let len = 0;
      pts.forEach((v, i) => {
        if (i) len += v.distanceTo(pts[i - 1]);
        pos.set([v.x, v.y, v.z], i * 3);
        cum[i] = len;
      });
      if (!(len > 0)) continue;
      const c0 = new THREE.Color(s.color);
      const [cr, cg, cb] = stringShade([c0.r, c0.g, c0.b]);
      const c = { r: cr, g: cg, b: cb };
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        segPos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        segCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      this.lines++;
      this.walks.push({ pts: pos, cum, len, times: Float64Array.from(ts) });
      orbCols.push(rgb(s.color));
    }
    if (segPos.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(segPos, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(segCol, 3));
      const strings = new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: STRING_OPACITY }),
      );
      strings.frustumCulled = false;
      this.group.add(strings);
    }
    if (this.walks.length) {
      const geo = new THREE.IcosahedronGeometry(ORB_R_M, 2);
      geo.setAttribute("a_col", colorAttr(orbCols.length, (i) => orbCols[i]));
      const orbs = new THREE.InstancedMesh(geo, litMaterial(), this.walks.length);
      orbs.frustumCulled = false;
      orbs.visible = false;
      this.orbs = orbs;
      this.placeOrbs(0);
      this.group.add(orbs);
    }
  }

  /** How many strings are drawn (tests, legend). */
  get stringCount(): number {
    return this.lines;
  }
}
