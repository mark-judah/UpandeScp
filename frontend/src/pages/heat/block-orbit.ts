/**
 * The open block as an object you orbit: a three.js renderer, camera and OrbitControls on a canvas laid
 * over the map, drawing the same scene graph as before (terrain-scene.ts: surface, wire, plinth, disc,
 * "N", ruler). The map is not the camera here: its camera rotates and tilts around a ground-level point,
 * so a raised block swings. This camera's `target` is the middle of the block's box (the point the plinth
 * and disc are built around), so rotating and tilting keep that point fixed on screen.
 *
 * Hand-off. The fly-in is the map's (the flat extrusion). When it lands, `show(pose)` builds this camera
 * from the map camera's exact pose (same position, same direction, the map's padding as the principal
 * point), so nothing moves. `mapPose()` goes the other way for Back.
 *
 * Views. 3D is the perspective camera. Top, Left and Right are orthographic: the same camera, with the
 * projection blended (`k`) from the perspective matrix to an orthographic one sized to the target's
 * distance, so a view change is one pose move plus a continuous projection blend, and dollying zooms
 * both. Rotating by hand in an orthographic view returns to 3D. Pan is held inside the block's box.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import gsap from "gsap";
import type { LocalFrame } from "./block-field";
import { metresPerPixel, type Padding, type Region } from "./fit-camera";
import { createTerrainScene, type TerrainHover, type TerrainModel, type TerrainScene } from "./terrain-scene";
import { BLEND_IN, BLEND_OUT, EASE_MOVE, type CamView } from "./scene-motion";

/** MapLibre's vertical field of view. */
export const FOV_DEG = 36.8699;
const TAN_HALF = Math.tan((FOV_DEG * Math.PI) / 360);
const M_PER_DEG = 111_320; // the block frame's own metres per degree

/** The map camera's pose: what the fly-in ends on and Back starts from. */
export interface MapPose {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
  padding: Padding;
}

/** Where a view looks from, around the target: azimuth (0 = from the block's local -y side) and polar from straight up. */
export function viewAngles(view: CamView): { azimuth: number; polar: number } {
  switch (view) {
    case "top":
      return { azimuth: 0, polar: 0.001 };
    case "right":
      return { azimuth: 0, polar: Math.PI / 2 };
    case "left":
      return { azimuth: Math.PI, polar: Math.PI / 2 };
    default:
      return { azimuth: -Math.PI / 4, polar: (58 * Math.PI) / 180 }; // the isometric corner: left end, near side
  }
}

/** What a view needs: distance from the target, and where on screen the target sits (principal point offset, px). */
export interface ViewFit {
  dist: number;
  off: { x: number; y: number };
  /** the zoom limits as distances: in to a quarter, out to where the block and its disc fill `minFill` */
  minDist: number;
  maxDist: number;
}

/**
 * The fit of a view: the block's box (and its relief) as projected from that view fills `region`.
 * Pure over the box and the canvas size. `free` is the free area (the disc has to fill 40% of it at most).
 */
export function fitView(
  view: CamView,
  box: { center: THREE.Vector3; size: THREE.Vector3; L: number },
  W: number,
  H: number,
  region: Region,
  free: Region,
  minFill = 0.4,
  maxIn = 4,
): ViewFit {
  const { azimuth, polar } = viewAngles(view);
  // the camera's basis in the scene, from the angles: it looks from `dir` towards the target
  const dir = new THREE.Vector3(Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth));
  const fwd = dir.clone().negate();
  const right = new THREE.Vector3(Math.cos(azimuth), 0, -Math.sin(azimuth));
  const up = new THREE.Vector3().crossVectors(right, fwd);
  let ex = 0, ey = 0;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const p = new THREE.Vector3((sx * box.size.x) / 2, (sy * box.size.y) / 2, (sz * box.size.z) / 2);
        ex = Math.max(ex, Math.abs(p.dot(right)));
        ey = Math.max(ey, Math.abs(p.dot(up)));
      }
  const rw = Math.max(1, region.x1 - region.x0), rh = Math.max(1, region.y1 - region.y0);
  // metres per pixel at the target so that the block's box fills the region
  const mpp = Math.max((2 * ex) / rw, (2 * ey) / rh);
  const dist = (mpp * H) / (2 * TAN_HALF);
  const off = { x: (region.x0 + region.x1) / 2 - W / 2, y: (region.y0 + region.y1) / 2 - H / 2 };
  // the disc (diameter 1.56 L) at the fitted size is 1.56 L / mpp px wide; out until it is `minFill` of the free width
  const discPx = (1.56 * box.L) / mpp;
  const maxDist = dist * Math.max(1.25, discPx / (minFill * Math.max(1, free.x1 - free.x0)));
  return { dist, off, minDist: dist / maxIn, maxDist };
}

/**
 * The orthographic projection with the same scale at the target as the perspective camera at `dist`
 * (so a blend between them is continuous there), and the principal-point offset `off` (px). No perspective:
 * equal heights are equal on screen at any depth, so a ruler beside the block is exact.
 */
export function orthoProjection(dist: number, W: number, H: number, off: { x: number; y: number }, near: number, far: number): THREE.Matrix4 {
  const mpp = (2 * dist * TAN_HALF) / H;
  return new THREE.Matrix4().makeOrthographic(-(W / 2 + off.x) * mpp, (W / 2 - off.x) * mpp, (H / 2 + off.y) * mpp, -(H / 2 - off.y) * mpp, near, far);
}

const shortest = (from: number, to: number) => {
  let d = (to - from) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return from + d;
};

const LABEL_CSS =
  "position:absolute;left:0;top:0;white-space:nowrap;pointer-events:none;font:600 11px/1 Poppins,ui-sans-serif,system-ui,sans-serif;" +
  "font-variant-numeric:tabular-nums;text-shadow:0 0 3px var(--bhm-halo,rgba(244,243,239,.95)),0 0 3px var(--bhm-halo,rgba(244,243,239,.95));will-change:transform;";

const reducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

/** The camera for a map pose: where it stands (scene axes) and the principal-point offset that keeps `target` where the map showed it. */
export function poseToCamera(
  frame: LocalFrame,
  target: THREE.Vector3,
  W: number,
  H: number,
  pose: MapPose,
): { position: THREE.Vector3; off: { x: number; y: number }; ground: THREE.Vector3 } {
  const b = (pose.bearing * Math.PI) / 180, p = (pose.pitch * Math.PI) / 180;
  const dx = (pose.center[0] - frame.lng0) * frame.mx, dy = (pose.center[1] - frame.lat0) * frame.my;
  const gx = dx * frame.cos + dy * frame.sin, gy = -dx * frame.sin + dy * frame.cos;
  const G = new THREE.Vector3(gx, 0, -gy);
  const dist = (H / 2 / TAN_HALF) * metresPerPixel(pose.zoom, pose.center[1]);
  // offset from the ground point to the camera, east / north / up, then to the scene's axes
  const E = -Math.sin(b) * Math.sin(p) * dist, N = -Math.cos(b) * Math.sin(p) * dist, U = Math.cos(p) * dist;
  const position = new THREE.Vector3(frame.cos * E + frame.sin * N + G.x, U, frame.sin * E - frame.cos * N + G.z);
  const ox = ((pose.padding.left ?? 0) - (pose.padding.right ?? 0)) / 2, oy = ((pose.padding.top ?? 0) - (pose.padding.bottom ?? 0)) / 2;
  const tmp = new THREE.PerspectiveCamera(FOV_DEG, W / H, 1, 1e5);
  tmp.position.copy(position);
  tmp.lookAt(G);
  tmp.setViewOffset(W, H, -ox, -oy, W, H);
  tmp.updateMatrixWorld(true);
  tmp.updateProjectionMatrix();
  const v = target.clone().project(tmp);
  return { position, off: { x: (v.x * 0.5 + 0.5) * W - W / 2, y: (-v.y * 0.5 + 0.5) * H - H / 2 }, ground: G };
}

/** The map pose that shows what a camera (at `position`, looking at `target`, principal point `off`) shows. */
export function cameraToPose(
  frame: LocalFrame,
  target: THREE.Vector3,
  position: THREE.Vector3,
  W: number,
  H: number,
  off: { x: number; y: number },
): MapPose {
  // the map looks at the ground under the target, so its bearing and pitch are the camera's seen from there
  const o = new THREE.Vector3().subVectors(position, new THREE.Vector3(target.x, 0, target.z));
  const E = frame.cos * o.x + frame.sin * o.z, N = frame.sin * o.x - frame.cos * o.z, U = o.y;
  const d = Math.hypot(E, N, U) || 1;
  const bearing = (Math.atan2(-E, -N) * 180) / Math.PI;
  const pitch = Math.min(85, (Math.acos(Math.min(1, Math.max(-1, U / d))) * 180) / Math.PI);
  // the map looks at the ground under the target; its padding must put that point where it shows now
  const G = new THREE.Vector3(target.x, 0, target.z);
  const lx = target.x, ly = -target.z;
  const center: [number, number] = [frame.lng0 + (lx * frame.cos - ly * frame.sin) / frame.mx, frame.lat0 + (lx * frame.sin + ly * frame.cos) / frame.my];
  const dist = position.distanceTo(G);
  const mpp = (2 * dist * TAN_HALF) / H;
  const zoom = Math.log2((78271.517 * Math.cos((center[1] * Math.PI) / 180)) / mpp);
  const cam = new THREE.PerspectiveCamera(FOV_DEG, W / H, 1, 1e5);
  cam.position.copy(position);
  cam.lookAt(target);
  cam.setViewOffset(W, H, -off.x, -off.y, W, H);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  const v = G.clone().project(cam);
  const px = (v.x * 0.5 + 0.5) * W - W / 2, py = (-v.y * 0.5 + 0.5) * H - H / 2;
  return { center, zoom, bearing, pitch, padding: { left: Math.max(0, 2 * px), right: Math.max(0, -2 * px), top: Math.max(0, 2 * py), bottom: Math.max(0, -2 * py) } };
}

export class BlockOrbit {
  private host: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: TerrainScene | null = null;
  private camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 1, 1e5);
  private controls: OrbitControls | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private labelHost: HTMLDivElement | null = null;
  private pool: HTMLDivElement[] = [];
  private frame: LocalFrame | null = null;
  private target = new THREE.Vector3();
  private W = 1;
  private H = 1;
  /** where the target sits on screen: its offset from the middle of the canvas, px */
  private off = { x: 0, y: 0 };
  /** 0 = the perspective camera, 1 = orthographic */
  private k = 0;
  private visible = false;
  private raf = 0;
  private tween: gsap.core.Tween | null = null;
  /** true while WE move the camera (a view tween): the controls' change events are ours, not the user's hands */
  private busy = false;
  private ro: ResizeObserver | null = null;
  private lastAngles = { az: 0, polar: 0 };
  private clampBox: { x0: number; x1: number; z0: number; z1: number } | null = null;
  private hoverEv: PointerEvent | null = null;
  private hoverRaf = 0;
  onHover: ((h: TerrainHover | null) => void) | null = null;
  /** called when the user rotates by hand while an orthographic view is on (the page returns to 3D) */
  onLeaveOrtho: (() => void) | null = null;

  constructor(host: HTMLElement) {
    this.host = host;
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      this.renderer = null; // no WebGL: the page's panels still read
      return;
    }
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.setClearColor(0x000000, 0);
    const c = r.domElement;
    c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:none;z-index:900;touch-action:none;";
    c.setAttribute("aria-hidden", "true");
    host.appendChild(c);
    this.canvas = c;
    const lh = document.createElement("div");
    lh.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:901;display:none;";
    lh.setAttribute("aria-hidden", "true");
    host.appendChild(lh);
    this.labelHost = lh;

    this.scene = createTerrainScene(() => this.request(), getComputedStyle(host).getPropertyValue("--sd-bg").trim() || "#f4f3ef");
    const ctl = new OrbitControls(this.camera, c);
    ctl.enableDamping = false;
    ctl.screenSpacePanning = true;
    ctl.maxPolarAngle = Math.PI / 2; // a side-on view looks along the ground; the map under it is the page colour
    ctl.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    ctl.addEventListener("change", this.onChange);
    this.controls = ctl;
    c.addEventListener("dblclick", this.recentre);
    c.addEventListener("pointermove", this.onMove);
    c.addEventListener("pointerleave", this.onLeave);
    try {
      if (typeof localStorage !== "undefined" && localStorage.getItem("bhm.debug")) (window as unknown as { __bhmOrbit?: BlockOrbit }).__bhmOrbit = this;
    } catch {
      /* no storage */
    }
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  // ---------------------------------------------------------------- the page's handle
  get ok() {
    return !!this.renderer;
  }
  get hasModel() {
    return !!this.scene?.hasModel;
  }
  get isVisible() {
    return this.visible;
  }
  get projectionK() {
    return this.k;
  }
  get distance() {
    return this.camera.position.distanceTo(this.target);
  }
  setFrame(f: LocalFrame | null) {
    this.frame = f;
  }
  setModel(m: TerrainModel) {
    this.scene?.setModel(m);
    this.syncTarget();
  }
  /** The theme flipped: the scene repaints in its tones (the page colour is read again). */
  retheme() {
    this.scene?.retheme(getComputedStyle(this.host).getPropertyValue("--sd-bg").trim() || "#f4f3ef");
  }
  setAxis(side: "left" | "right" | null) {
    this.scene?.setAxis(side);
  }
  flatten(done?: () => void) {
    if (!this.scene) return done?.();
    this.scene.flatten(done);
  }
  /** The target and the pan box, from the scene (the middle of the block's box). */
  private syncTarget() {
    const sc = this.scene;
    if (!sc?.hasModel) return;
    const b = sc.box;
    this.target.copy(b.center);
    const m = b.L * 0.25; // pan margin
    this.clampBox = { x0: b.center.x - b.size.x / 2 - m, x1: b.center.x + b.size.x / 2 + m, z0: b.center.z - b.size.z / 2 - m, z1: b.center.z + b.size.z / 2 + m };
  }
  get box() {
    return this.scene?.box ?? null;
  }

  /** Show the canvas with the camera on the map's pose; the ground rises in. */
  show(pose: MapPose) {
    if (!this.renderer || !this.scene || !this.controls || !this.frame) return;
    this.syncTarget();
    this.busy = false;
    this.setFromMapPose(pose);
    this.visible = true;
    this.k = 0;
    this.canvas!.style.display = "block";
    this.labelHost!.style.display = "block";
    this.scene.groundTo(0, 0);
    this.scene.groundTo(1);
    this.request();
  }
  hide() {
    this.tween?.kill();
    this.busy = false;
    this.visible = false;
    if (this.canvas) this.canvas.style.display = "none";
    if (this.labelHost) this.labelHost.style.display = "none";
    this.scene?.groundTo(0, 0);
  }

  // ---------------------------------------------------------------- pose <-> map camera
  /** Camera from the map's pose: same position and direction; the map's padding is the principal point. */
  private setFromMapPose(pose: MapPose) {
    const r = poseToCamera(this.frame!, this.target, this.W, this.H, pose);
    this.off = r.off;
    this.camera.position.copy(r.position);
    this.controls!.target.copy(this.target);
    this.limitsFor(r.position.distanceTo(this.target));
    this.applyCamera();
    this.noteAngles();
  }
  /** The map camera that matches what this camera shows (for Back), padding included. */
  mapPose(): MapPose | null {
    if (!this.frame) return null;
    return cameraToPose(this.frame, this.target, this.camera.position, this.W, this.H, this.off);
  }

  // ---------------------------------------------------------------- views
  /** Move to a view's pose around the same target (the old orbit's tween), blending the projection in or out. */
  setView(view: CamView, fit: ViewFit, ms: number) {
    const ctl = this.controls;
    if (!ctl) return;
    this.tween?.kill();
    const ortho = view !== "iso";
    const { azimuth, polar } = viewAngles(view);
    const off = this.camera.position.clone().sub(this.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    const from = { az: sph.theta, polar: sph.phi, dist: sph.radius, ox: this.off.x, oy: this.off.y, k: this.k };
    const to = { az: shortest(from.az, azimuth), polar, dist: fit.dist, ox: fit.off.x, oy: fit.off.y, k: ortho ? 1 : 0 };
    // open the limits while the camera travels, tighten on arrival
    ctl.minDistance = 0;
    ctl.maxDistance = Infinity;
    this.busy = true;
    const finish = () => {
      this.set(to.az, to.polar, to.dist, to.ox, to.oy, to.k);
      ctl.minDistance = fit.minDist;
      ctl.maxDistance = fit.maxDist;
      this.noteAngles();
      this.busy = false;
    };
    if (reducedMotion() || ms <= 0) return finish();
    const s = { t: 0 };
    const [ia, ib] = ortho ? BLEND_IN : BLEND_OUT;
    this.tween = gsap.to(s, {
      t: 1,
      duration: ms / 1000,
      ease: EASE_MOVE,
      onUpdate: () => {
        const e = s.t;
        const kk = Math.min(1, Math.max(0, (e - ia) / (ib - ia)));
        this.set(
          from.az + (to.az - from.az) * e,
          from.polar + (to.polar - from.polar) * e,
          from.dist + (to.dist - from.dist) * e,
          from.ox + (to.ox - from.ox) * e,
          from.oy + (to.oy - from.oy) * e,
          from.k + (to.k - from.k) * kk,
        );
      },
      onComplete: finish,
    });
  }
  /** Ease the projection back to perspective, keeping the pose (a hand-rotate in an orthographic view; Back). */
  blendOut(ms = 280) {
    if (this.k <= 0) return;
    this.tween?.kill();
    if (reducedMotion() || ms <= 0) {
      this.k = 0;
      return this.request();
    }
    const s = { k: this.k };
    this.tween = gsap.to(s, { k: 0, duration: ms / 1000, ease: "power2.out", onUpdate: () => { this.k = s.k; this.request(); }, onComplete: () => { this.k = 0; this.request(); } });
  }
  /** Set the zoom limits for the current view (distances). */
  setLimits(fit: Pick<ViewFit, "minDist" | "maxDist">) {
    if (!this.controls) return;
    this.controls.minDistance = fit.minDist;
    this.controls.maxDistance = fit.maxDist;
  }
  private limitsFor(d: number) {
    if (!this.controls) return;
    this.controls.minDistance = d / 4;
    this.controls.maxDistance = d * 2.6;
  }
  /** Zoom by a factor (the zoom pill): 2 = twice as close. */
  zoomBy(factor: number, ms = 250) {
    const ctl = this.controls;
    if (!ctl) return;
    const d = Math.min(ctl.maxDistance, Math.max(ctl.minDistance, this.distance / factor));
    const dir = this.camera.position.clone().sub(this.target).normalize();
    const from = this.distance;
    if (reducedMotion() || ms <= 0) {
      this.camera.position.copy(this.target).addScaledVector(dir, d);
      return this.request();
    }
    const s = { d: from };
    gsap.to(s, { d, duration: ms / 1000, ease: "power2.out", onUpdate: () => { this.camera.position.copy(this.target).addScaledVector(dir, s.d); this.request(); } });
  }
  /** Spherical + principal point + projection blend, written to the camera. */
  private set(az: number, polar: number, dist: number, ox: number, oy: number, k: number) {
    const v = new THREE.Vector3().setFromSpherical(new THREE.Spherical(dist, polar, az));
    this.camera.position.copy(this.target).add(v);
    this.off = { x: ox, y: oy };
    this.k = k;
    this.applyCamera();
  }
  private applyCamera() {
    const c = this.camera;
    c.near = Math.max(0.5, this.distance * 0.04);
    c.far = this.distance * 30;
    c.aspect = this.W / this.H;
    c.setViewOffset(this.W, this.H, -this.off.x, -this.off.y, this.W, this.H);
    this.controls?.update();
    this.request();
  }
  private noteAngles() {
    if (!this.controls) return;
    this.lastAngles = { az: this.controls.getAzimuthalAngle(), polar: this.controls.getPolarAngle() };
  }

  // ---------------------------------------------------------------- the user's hands
  private onChange = () => {
    const ctl = this.controls;
    if (!ctl || !this.visible) return;
    // pan stays within the block's footprint
    const b = this.clampBox;
    if (b) {
      const t = ctl.target;
      const x = Math.min(b.x1, Math.max(b.x0, t.x)), z = Math.min(b.z1, Math.max(b.z0, t.z));
      if (x !== t.x || z !== t.z) {
        const dx = x - t.x, dz = z - t.z;
        t.x = x;
        t.z = z;
        this.camera.position.x += dx;
        this.camera.position.z += dz;
        this.target.copy(t);
        ctl.update();
      } else this.target.copy(t);
    }
    // rotating or tilting by hand in an orthographic view returns to 3D
    if (this.k > 0.5 && !this.busy) {
      const az = ctl.getAzimuthalAngle(), po = ctl.getPolarAngle();
      if (Math.abs(shortest(this.lastAngles.az, az) - this.lastAngles.az) > 0.02 || Math.abs(po - this.lastAngles.polar) > 0.02) this.onLeaveOrtho?.();
    }
    this.request();
  };
  /** Double-click: the target back to the middle of the block. */
  private recentre = () => {
    const ctl = this.controls, sc = this.scene;
    if (!ctl || !sc?.hasModel) return;
    const c = sc.box.center;
    const delta = c.clone().sub(ctl.target);
    if (delta.length() < 1e-6) return;
    this.tween?.kill();
    const from = { t: 0 };
    const start = this.camera.position.clone();
    const startT = ctl.target.clone();
    gsap.to(from, {
      t: 1,
      duration: reducedMotion() ? 0 : 0.3,
      ease: "power2.out",
      onUpdate: () => {
        ctl.target.copy(startT).addScaledVector(delta, from.t);
        this.camera.position.copy(start).addScaledVector(delta, from.t);
        this.target.copy(ctl.target);
        ctl.update();
        this.request();
      },
    });
  };

  // ---------------------------------------------------------------- hover
  private onMove = (e: PointerEvent) => {
    if (!this.visible || !this.onHover) return;
    this.hoverEv = e;
    if (!this.hoverRaf) this.hoverRaf = requestAnimationFrame(this.probe);
  };
  private onLeave = () => this.onHover?.(null);
  private probe = () => {
    this.hoverRaf = 0;
    const ev = this.hoverEv, sc = this.scene, c = this.canvas;
    if (!ev || !sc || !c || !this.visible) return;
    const rect = c.getBoundingClientRect();
    const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1, ny = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.camera.updateMatrixWorld(true);
    const near = new THREE.Vector3(nx, ny, -1).unproject(this.camera);
    const far = new THREE.Vector3(nx, ny, 1).unproject(this.camera);
    const hit = sc.probe(near, far.sub(near).normalize());
    this.onHover?.(hit ? { x: ev.clientX - rect.left, y: ev.clientY - rect.top, value: hit.value, conf: hit.conf } : null);
  };

  // ---------------------------------------------------------------- drawing
  request() {
    if (!this.raf && this.visible) this.raf = requestAnimationFrame(this.render);
  }
  private resize() {
    const r = this.renderer;
    if (!r) return;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.W = w;
    this.H = h;
    r.setSize(w, h, false);
    if (this.visible) this.applyCamera();
  }
  private orthoMatrix(): THREE.Matrix4 {
    return orthoProjection(this.distance, this.W, this.H, this.off, this.camera.near, this.camera.far);
  }
  private render = () => {
    this.raf = 0;
    const r = this.renderer, sc = this.scene;
    if (!r || !sc || !this.visible) return;
    const cam = this.camera;
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    if (this.k > 0) {
      const O = this.orthoMatrix();
      if (this.k >= 1) cam.projectionMatrix.copy(O);
      else {
        const a = cam.projectionMatrix.elements, b = O.elements;
        for (let i = 0; i < 16; i++) a[i] = a[i] * (1 - this.k) + b[i] * this.k;
      }
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    }
    r.render(sc.scene, cam);
    this.placeLabels();
  };
  private placeLabels() {
    const sc = this.scene, host = this.labelHost;
    if (!sc || !host) return;
    const defs = sc.labels;
    while (this.pool.length < defs.length) {
      const el = document.createElement("div");
      el.style.cssText = LABEL_CSS;
      host.appendChild(el);
      this.pool.push(el);
    }
    const v = new THREE.Vector3();
    defs.forEach((d, i) => {
      const el = this.pool[i];
      const on = d.kind === "axis" ? sc.axisOn : d.kind === "ground" ? sc.groundK > 0 : sc.dynK > 0;
      v.set(d.pos[0], d.pos[1], d.pos[2]).project(this.camera);
      if (!on || !Number.isFinite(v.x) || Math.abs(v.z) > 1.5) {
        el.style.display = "none";
        return;
      }
      if (el.textContent !== d.text) el.textContent = d.text;
      if (el.style.color !== d.color) el.style.color = d.color;
      el.style.display = "block";
      el.style.opacity = d.kind === "axis" ? "1" : String(d.kind === "ground" ? sc.groundK : sc.dynK);
      const x = (v.x * 0.5 + 0.5) * this.W, y = (-v.y * 0.5 + 0.5) * this.H;
      el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(${-d.ax * 100}%,${-d.ay * 100}%)`;
    });
    for (let i = defs.length; i < this.pool.length; i++) this.pool[i].style.display = "none";
  }

  /** For the Playwright pivot check (enabled with localStorage "bhm.debug"): where the block's middle and its ground point show on screen. */
  debugProbe() {
    this.camera.updateMatrixWorld(true);
    const shot = (p: THREE.Vector3) => {
      const v = p.clone().project(this.camera);
      return { x: (v.x * 0.5 + 0.5) * this.W, y: (-v.y * 0.5 + 0.5) * this.H };
    };
    const c = this.scene?.box;
    return {
      target: shot(this.target),
      ground: c ? shot(new THREE.Vector3(c.center.x, 0, c.center.z)) : null,
      canvas: { w: this.W, h: this.H },
      azimuth: this.controls?.getAzimuthalAngle(),
      polar: this.controls?.getPolarAngle(),
      distance: this.distance,
      k: this.k,
      visible: this.visible,
    };
  }

  dispose() {
    this.tween?.kill();
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.hoverRaf) cancelAnimationFrame(this.hoverRaf);
    this.ro?.disconnect();
    this.canvas?.removeEventListener("dblclick", this.recentre);
    this.canvas?.removeEventListener("pointermove", this.onMove);
    this.canvas?.removeEventListener("pointerleave", this.onLeave);
    this.controls?.dispose();
    this.scene?.dispose();
    this.renderer?.dispose();
    this.canvas?.remove();
    this.labelHost?.remove();
    this.renderer = null;
  }
}
