/**
 * Pins, strings and the moving cube on the hexa 3D view: one custom MapLibre layer drawn with three.js.
 *
 * One pin per scouted hexa — a thin pole standing on its column (or the ground) with a small head —
 * as two instanced meshes. Each walk is a line through its pins' heads in walking order, in the
 * scout's colour. With the mover on, a small cube in the scout's colour travels along each string in
 * walking order at a steady pace (MOVER_SPEED_MPS), looping, turned to face the way it walks: one
 * instanced mesh, one instance per string, its matrices refilled per frame (no geometry is built
 * per frame). Pins, heads and cubes share one lit material, shaded exactly like the raised triads
 * (ambient + a soft north-west sun on the face normal), so the scene reads as one light.
 *
 * Frames: the layer asks for the next frame only while it is visible, has strings and the mover is
 * on (about 30 per second, not every display frame); otherwise it draws only when the map does.
 * Reduced motion: the cube is parked at the walk's start and nothing animates.
 *
 * ``setRelief(k)`` (0..1) scales everything's height — ground × exaggeration, column and pole —
 * with the terrain while the view eases between the top view and 3D; at 0 nothing is drawn.
 * ``setVisible`` shows / hides pins, strings and cubes together. Both start off.
 */
import * as THREE from "three";
import type maplibregl from "maplibre-gl";
import { MOVER_SPEED_MPS, POLE_M, headMerc, loopOffset, mercPerMetre, mercXY, pointAlong, projectMerc, type PinDatum, type StringDatum } from "./pins-geometry";

export const SCOUT_PINS_LAYER_ID = "scout-pins";
/** Pin ink: the brand ink softened toward the paper, so a forest of poles reads grey, not black. */
export const PIN_INK = "#57534a";
const POLE_R_M = 0.06;
const HEAD_R_M = 0.32;
/** Edge of the moving cube (metres). */
export const CUBE_M = 0.8;
/** Frame interval while the mover runs (ms): ~30 fps is smooth for a walking cube and halves the cost. */
const MOVER_FRAME_MS = 33;
/** String opacity: the scout's colour, a touch see-through so crossings stay calm. */
const STRING_OPACITY = 0.82;

/** The raised triads' sun in this layer's local frame [east, up, south] (theirs is [east, south, up]). */
const SUN = new THREE.Vector3(-0.45, 0.7, -0.55).normalize();

/** One lit material for pins, heads and cubes: per-instance colour (sRGB, as given), flat light. */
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
  private cubes: THREE.InstancedMesh | null = null;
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
  }

  /** The three.js renderer on MapLibre's canvas and context (a seam for tests). */
  protected initRenderer(map: maplibregl.Map, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGLRenderingContext, antialias: true });
    this.renderer.autoClear = false;
  }

  onRemove(): void {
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

  /** The cube actually travels: requested, not reduced motion. */
  private get motion(): boolean {
    return this.mover && !this.reduced;
  }

  setReducedMotion(on: boolean): void {
    this.reduced = on;
    if (!this.motion) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** Pins, their strings and the cubes, shown or hidden together. Hidden: nothing drawn, no frame loop. */
  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    if (!on) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** The moving cube on each string; off = no cube, no animation frames requested. */
  setMover(on: boolean): void {
    if (on === this.mover) return;
    this.mover = on;
    if (!on) this.stopTimer();
    this.map?.triggerRepaint();
  }

  /** @deprecated the pulse became the moving cube: use ``setMover``. */
  setPulse(on: boolean): void {
    this.setMover(on);
  }

  /** Height scale with the terrain (0 = flat top view: nothing drawn, 1 = full 3D). */
  setRelief(k: number): void {
    const v = Math.min(1, Math.max(0, k));
    if (v === this.relief) return;
    this.relief = v;
    this.map?.triggerRepaint();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** The cube is travelling (and so asking for frames). */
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
    if (!m || !canvas || !this.visible || this.relief <= 0) return [];
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const k = this.relief;
    const out: { key: string; xy: [number, number] }[] = [];
    for (const p of this.pins) {
      const [x, y, z] = headMerc(p);
      const xy = projectMerc(m, [x, y, z * k], w, h);
      if (xy) out.push({ key: p.key, xy });
    }
    return out;
  }

  /** Where each string's cube is (local metres) at time ``tSec``: walk start when not moving. */
  moverPositions(tSec: number): [number, number, number][] {
    return this.walks.map((w) => pointAlong(w.pts, w.cum, this.motion ? loopOffset(tSec, w.len, MOVER_SPEED_MPS) : 0).p);
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const raw: ArrayLike<number> | undefined = Array.isArray(args)
      ? args
      : (args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> } } | undefined)?.defaultProjectionData?.mainMatrix;
    if (!raw || raw.length !== 16 || !this.visible || this.relief <= 0) return;
    this.matrix = Array.from(raw);
    if (this.cubes) {
      this.cubes.visible = this.mover;
      if (this.mover) this.placeCubes(((typeof performance !== "undefined" ? performance.now() : 0) - this.t0) / 1000);
    }
    if (this.renderer && this.pins.length) {
      // Local frame: metres east, up, south of the anchor (as TreesLayer), heights × relief.
      const world = new THREE.Matrix4()
        .makeTranslation(this.anchor[0], this.anchor[1], 0)
        .scale(new THREE.Vector3(this.meter, -this.meter, this.meter))
        .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2))
        .multiply(new THREE.Matrix4().makeScale(1, this.relief, 1));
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

  private placeCubes(tSec: number): void {
    const c = this.cubes!;
    const { m, q, p, s, up } = this.tmp;
    this.walks.forEach((w, i) => {
      const at = pointAlong(w.pts, w.cum, this.motion ? loopOffset(tSec, w.len, MOVER_SPEED_MPS) : 0);
      p.set(at.p[0], at.p[1], at.p[2]);
      // face the way it walks (turn about the vertical only, so it never tips)
      q.setFromAxisAngle(up, Math.atan2(at.dir[0], at.dir[2]));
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
    this.cubes = null;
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
    const ink = rgb(PIN_INK);
    const n = this.pins.length;
    const poleGeo = new THREE.CylinderGeometry(POLE_R_M, POLE_R_M, POLE_M, 6);
    poleGeo.translate(0, POLE_M / 2, 0);
    poleGeo.setAttribute("a_col", colorAttr(n, () => ink));
    const headGeo = new THREE.SphereGeometry(HEAD_R_M, 12, 8);
    headGeo.setAttribute("a_col", colorAttr(n, () => ink));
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
    const cubeCols: [number, number, number][] = [];
    for (const s of this.strings) {
      const pts = s.keys.map((k) => byKey.get(k)).filter((v): v is THREE.Vector3 => !!v);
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
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: new THREE.Color(s.color), transparent: true, opacity: STRING_OPACITY }));
      line.frustumCulled = false;
      this.group.add(line);
      this.lines++;
      this.walks.push({ pts: pos, cum, len });
      cubeCols.push(rgb(s.color));
    }
    if (this.walks.length) {
      const cubeGeo = new THREE.BoxGeometry(CUBE_M, CUBE_M, CUBE_M);
      cubeGeo.setAttribute("a_col", colorAttr(cubeCols.length, (i) => cubeCols[i]));
      const cubes = new THREE.InstancedMesh(cubeGeo, litMaterial(), this.walks.length);
      cubes.frustumCulled = false;
      cubes.visible = false;
      this.cubes = cubes;
      this.placeCubes(0);
      this.group.add(cubes);
    }
  }

  /** How many strings are drawn (tests, legend). */
  get stringCount(): number {
    return this.lines;
  }
}
