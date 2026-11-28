/**
 * Pins, strings and pulse on the hexa 3D view: one custom MapLibre layer drawn with three.js.
 *
 * One pin per scouted hexa — a thin ink pole standing on its column (or the ground) with a small
 * head — as two instanced meshes. Each walk is a line through its pins' heads in walking order, in
 * the scout's colour; a brighter pulse slides along it in the walking direction (a ``u_t`` offset
 * in metres read by the fragment shader). Geometry is built in ``setData`` only, never per frame;
 * the layer asks for the next frame only while it is visible, has strings and the pulse is on.
 * ``setVisible`` shows / hides pins and strings together; ``setPulse(false)`` leaves the strings
 * static with no frame loop. Both start off: a new layer draws nothing until it is shown.
 */
import * as THREE from "three";
import type maplibregl from "maplibre-gl";
import { POLE_M, PULSE_LEN_M, headMerc, mercPerMetre, mercXY, projectMerc, pulseOffset, type PinDatum, type StringDatum } from "./pins-geometry";

export const SCOUT_PINS_LAYER_ID = "scout-pins";
export const PIN_INK = "#2A2A26";
const POLE_R_M = 0.07;
const HEAD_R_M = 0.35;
const PULSE_SPEED_MPS = 6;

const LINE_VS = `
attribute float a_d;
varying float v_d;
void main() { v_d = a_d; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const LINE_FS = `
uniform vec3 u_col; uniform float u_t; uniform float u_len; uniform float u_pulse; uniform float u_on;
varying float v_d;
void main() {
  float ahead = mod(u_t - v_d + u_len, u_len); // metres the pulse head is past this point
  float k = u_on * step(ahead, u_pulse) * (1.0 - ahead / u_pulse);
  gl_FragColor = vec4(mix(u_col, vec3(1.0), 0.75 * k), 1.0);
}`;

interface StringMesh {
  line: THREE.Line;
  mat: THREE.ShaderMaterial;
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
  private meshes: StringMesh[] = [];
  /** Anchor (mercator) and metres → mercator scale of the local frame the meshes are built in. */
  private anchor: [number, number] = [0, 0];
  private meter = 1;
  /** pulse requested (setPulse) and allowed (not reduced motion) */
  private pulse = false;
  private reduced = false;
  private visible = false;
  private matrix: number[] | null = null;
  private t0 = typeof performance !== "undefined" ? performance.now() : 0;

  constructor(reducedMotion = false) {
    this.reduced = reducedMotion;
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const sun = new THREE.DirectionalLight(0xffffff, 0.8);
    sun.position.set(0.4, 1, 0.6);
    this.scene.add(sun);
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

  private get motion(): boolean {
    return this.pulse && !this.reduced;
  }

  private applyMotion(): void {
    for (const s of this.meshes) s.mat.uniforms.u_on.value = this.motion ? 1 : 0;
    this.map?.triggerRepaint();
  }

  setReducedMotion(on: boolean): void {
    this.reduced = on;
    this.applyMotion();
  }

  /** Pins and their strings, shown or hidden together. Hidden: nothing drawn, no frame loop. */
  setVisible(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    this.map?.triggerRepaint();
  }

  /** The travelling pulse on the strings; off = static strings, no animation frames requested. */
  setPulse(on: boolean): void {
    if (on === this.pulse) return;
    this.pulse = on;
    this.applyMotion();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  get isPulsing(): boolean {
    return this.motion && this.visible && this.meshes.length > 0;
  }

  /** Each pin head's screen position (CSS px) in the last frame drawn, for hover picking. */
  projectedPins(): { key: string; xy: [number, number] }[] {
    const m = this.matrix;
    const canvas = this.map?.getCanvas();
    if (!m || !canvas || !this.visible) return [];
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const out: { key: string; xy: [number, number] }[] = [];
    for (const p of this.pins) {
      const xy = projectMerc(m, headMerc(p), w, h);
      if (xy) out.push({ key: p.key, xy });
    }
    return out;
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    const raw: ArrayLike<number> | undefined = Array.isArray(args)
      ? args
      : (args as { defaultProjectionData?: { mainMatrix?: ArrayLike<number> } } | undefined)?.defaultProjectionData?.mainMatrix;
    if (!raw || raw.length !== 16 || !this.visible) return;
    this.matrix = Array.from(raw);
    const t = ((typeof performance !== "undefined" ? performance.now() : 0) - this.t0) / 1000;
    for (const s of this.meshes) s.mat.uniforms.u_t.value = this.motion ? pulseOffset(t, s.len, PULSE_SPEED_MPS) : 0;
    if (this.renderer && this.pins.length) {
      // Local frame: metres east, up, south of the anchor (as TreesLayer).
      const world = new THREE.Matrix4()
        .makeTranslation(this.anchor[0], this.anchor[1], 0)
        .scale(new THREE.Vector3(this.meter, -this.meter, this.meter))
        .multiply(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      this.camera.projectionMatrix = new THREE.Matrix4().fromArray(this.matrix).multiply(world);
      this.renderer.resetState();
      this.renderer.render(this.scene, this.camera);
    }
    if (this.motion && this.meshes.length) this.map?.triggerRepaint();
  }

  /* ---------- building ---------- */

  private clear(): void {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    }
    this.meshes = [];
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
    const ink = new THREE.Color(PIN_INK);
    const n = this.pins.length;
    const poleGeo = new THREE.CylinderGeometry(POLE_R_M, POLE_R_M, POLE_M, 6);
    poleGeo.translate(0, POLE_M / 2, 0);
    const poles = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: ink }), n);
    const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(HEAD_R_M, 12, 8), new THREE.MeshLambertMaterial({ color: ink }), n);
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
    this.group.add(poles, heads);
    for (const s of this.strings) {
      const pts = s.keys.map((k) => byKey.get(k)).filter((v): v is THREE.Vector3 => !!v);
      if (pts.length < 2) continue;
      const pos = new Float32Array(pts.length * 3);
      const dist = new Float32Array(pts.length);
      let len = 0;
      pts.forEach((v, i) => {
        if (i) len += v.distanceTo(pts[i - 1]);
        pos.set([v.x, v.y, v.z], i * 3);
        dist[i] = len;
      });
      if (!(len > 0)) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("a_d", new THREE.BufferAttribute(dist, 1));
      const c = new THREE.Color(s.color);
      const mat = new THREE.ShaderMaterial({
        vertexShader: LINE_VS,
        fragmentShader: LINE_FS,
        uniforms: {
          u_col: { value: new THREE.Vector3(c.r, c.g, c.b) },
          u_t: { value: 0 },
          u_len: { value: len },
          u_pulse: { value: Math.min(PULSE_LEN_M, len) },
          u_on: { value: this.motion ? 1 : 0 },
        },
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.group.add(line);
      this.meshes.push({ line, mat, len });
    }
    poles.frustumCulled = false;
    heads.frustumCulled = false;
  }

  /** How many strings are drawn (tests, legend). */
  get stringCount(): number {
    return this.meshes.length;
  }
}
