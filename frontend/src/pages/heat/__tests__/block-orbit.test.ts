import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { cameraToPose, fitView, orthoProjection, poseToCamera, viewAngles, FOV_DEG, type MapPose } from "../block-orbit";
import type { LocalFrame } from "../block-field";

const frame = (theta: number): LocalFrame => ({ lng0: 35, lat0: 1, mx: 111320, my: 111320, theta, cos: Math.cos(theta), sin: Math.sin(theta) });
const W = 1200, H = 800;
const TARGET = new THREE.Vector3(12, 30, -7); // the middle of the block's box: off the frame's origin, raised

function cameraAt(position: THREE.Vector3, off: { x: number; y: number }) {
  const cam = new THREE.PerspectiveCamera(FOV_DEG, W / H, 1, 1e6);
  cam.position.copy(position);
  cam.lookAt(TARGET);
  cam.setViewOffset(W, H, -off.x, -off.y, W, H);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}
const px = (p: THREE.Vector3, cam: THREE.Camera) => {
  const v = p.clone().project(cam);
  return { x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H };
};

describe("hand-off from the map camera", () => {
  const pose: MapPose = { center: [35.0004, 1.0002], zoom: 17.2, bearing: 33, pitch: 58, padding: { top: 90, bottom: 0, left: 0, right: 40 } };

  it("the orbit camera shows the block's middle exactly where it sits at its principal point, whatever the pose", () => {
    const { position, off } = poseToCamera(frame(0.3), TARGET, W, H, pose);
    const cam = cameraAt(position, off);
    const t = px(TARGET, cam);
    expect(t.x).toBeCloseTo(W / 2 + off.x, 3); // the orbit pivot is fixed at the principal point
    expect(t.y).toBeCloseTo(H / 2 + off.y, 3);
  });

  it("the picture does not move: the ground point the map looked at shows where the map showed it", () => {
    const { position, off, ground } = poseToCamera(frame(0.3), TARGET, W, H, pose);
    const cam = cameraAt(position, off);
    const g = px(ground, cam);
    // the map's pivot: the middle of the padded viewport
    // (looking at the block's middle instead of the ground point is a small turn the principal point absorbs: a pixel or two)
    expect(Math.abs(g.x - (W / 2 + (pose.padding.left - pose.padding.right) / 2))).toBeLessThan(2);
    expect(Math.abs(g.y - (H / 2 + (pose.padding.top - pose.padding.bottom) / 2))).toBeLessThan(2);
  });

  it("going to a pose and back returns the pose (bearing, pitch, zoom, centre), when the map looked at the ground under the block's middle", () => {
    const f = frame(0.3);
    // the ground under the block's middle (scene x 12, z -7 = local x 12, y 7)
    const centre: [number, number] = [35 + (12 * f.cos - 7 * f.sin) / f.mx, 1 + (12 * f.sin + 7 * f.cos) / f.my];
    const p2: MapPose = { ...pose, center: centre };
    const { position, off } = poseToCamera(f, TARGET, W, H, p2);
    const back = cameraToPose(f, TARGET, position, W, H, off);
    expect(back.bearing).toBeCloseTo(p2.bearing, 3);
    expect(back.pitch).toBeCloseTo(p2.pitch, 3);
    expect(back.zoom).toBeCloseTo(p2.zoom, 3);
    expect(back.center[0]).toBeCloseTo(centre[0], 9);
    expect(back.center[1]).toBeCloseTo(centre[1], 9);
    // and the padding puts the ground point where it showed
    expect(Math.abs(back.padding.left - back.padding.right - (p2.padding.left - p2.padding.right))).toBeLessThan(2);
    expect(Math.abs(back.padding.top - back.padding.bottom - (p2.padding.top - p2.padding.bottom))).toBeLessThan(2);
  });

  it("rotating the camera around the target leaves the target where it was on screen", () => {
    const { position, off } = poseToCamera(frame(0), TARGET, W, H, pose);
    const sph = new THREE.Spherical().setFromVector3(position.clone().sub(TARGET));
    const before = px(TARGET, cameraAt(position, off));
    for (const [dAz, dPolar] of [[0.7, 0], [-1.2, 0.2], [2.4, -0.3]]) {
      const s = new THREE.Spherical(sph.radius, sph.phi + dPolar, sph.theta + dAz);
      const p = TARGET.clone().add(new THREE.Vector3().setFromSpherical(s));
      const after = px(TARGET, cameraAt(p, off));
      expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
      expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
    }
  });
});

describe("views", () => {
  it("3D looks from the left front corner; Top straight down; Right and Left side-on from opposite sides", () => {
    expect(viewAngles("iso").azimuth).toBeCloseTo(-Math.PI / 4);
    expect(viewAngles("iso").polar).toBeCloseTo((58 * Math.PI) / 180);
    expect(viewAngles("top").polar).toBeLessThan(0.01);
    expect(viewAngles("right").polar).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(viewAngles("left").azimuth - viewAngles("right").azimuth)).toBeCloseTo(Math.PI);
  });

  const box = { center: new THREE.Vector3(0, 20, 0), size: new THREE.Vector3(300, 140, 160), L: 300 };
  const region = { x0: 300, x1: 900, y0: 200, y1: 700 };
  const free = { x0: 16, x1: 1136, y0: 60, y1: 640 };

  it("a view's fit puts the block's box inside the region it was asked to fill, centred on it", () => {
    for (const view of ["iso", "top", "left", "right"] as const) {
      const fit = fitView(view, box, W, H, region, free);
      const { azimuth, polar } = viewAngles(view);
      const pos = box.center.clone().add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(fit.dist, polar, azimuth)));
      const cam = new THREE.PerspectiveCamera(FOV_DEG, W / H, 1, 1e6);
      cam.position.copy(pos);
      cam.lookAt(box.center);
      cam.setViewOffset(W, H, -fit.off.x, -fit.off.y, W, H);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const q = px(box.center.clone().add(new THREE.Vector3((sx * box.size.x) / 2, (sy * box.size.y) / 2, (sz * box.size.z) / 2)), cam);
        x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
      }
      // perspective makes the near corners larger than the flat estimate: inside the region, give or take a few percent
      expect((x0 + x1) / 2).toBeGreaterThan(region.x0);
      expect((x0 + x1) / 2).toBeLessThan(region.x1);
      expect(x1 - x0).toBeGreaterThan((region.x1 - region.x0) * 0.6);
      expect(x1 - x0).toBeLessThan((region.x1 - region.x0) * 1.25);
      expect(fit.minDist).toBeCloseTo(fit.dist / 4);
      expect(fit.maxDist).toBeGreaterThan(fit.dist);
    }
  });

  it("zoom out stops where the block and its disc fill about 40% of the free area, in at a quarter of the distance", () => {
    const fit = fitView("iso", box, W, H, region, free);
    // at maxDist the disc (1.56 L) is 40% of the free width
    const mppFit = (2 * fit.dist * Math.tan((FOV_DEG * Math.PI) / 360)) / H;
    const discAtMax = (1.56 * box.L) / (mppFit * (fit.maxDist / fit.dist));
    expect(discAtMax).toBeCloseTo(0.4 * (free.x1 - free.x0), 0);
    expect(fit.dist / fit.minDist).toBeCloseTo(4);
  });
});

describe("orthographic projection", () => {
  const tan = Math.tan((FOV_DEG * Math.PI) / 360);
  it("equal heights are equal on screen however far away (a ruler beside the block is exact), and it matches the perspective scale at the target", () => {
    const dist = 800;
    const O = orthoProjection(dist, W, H, { x: 0, y: 0 }, 1, 5000);
    // view space: x right, y up, z forward negative; two points of the same height at different depths
    const near = new THREE.Vector3(30, 60, -dist + 300).applyMatrix4(O), far = new THREE.Vector3(30, 60, -dist - 900).applyMatrix4(O);
    expect(far.x).toBeCloseTo(near.x, 9);
    expect(far.y).toBeCloseTo(near.y, 9);
    // at the target's plane it is the perspective camera's scale: 60 m up is 60 / mpp px
    const mpp = (2 * dist * tan) / H;
    const atTarget = new THREE.Vector3(0, 60, -dist).applyMatrix4(O);
    expect(atTarget.y * (H / 2)).toBeCloseTo(60 / mpp, 6);
    const P = new THREE.PerspectiveCamera(FOV_DEG, W / H, 1, 5000).projectionMatrix;
    const persp = new THREE.Vector3(0, 60, -dist).applyMatrix4(P);
    expect(atTarget.y).toBeCloseTo(persp.y, 6);
  });
  it("the principal-point offset puts the target where the perspective one does", () => {
    const off = { x: 90, y: -40 };
    const O = orthoProjection(800, W, H, off, 1, 5000);
    const t = new THREE.Vector3(0, 0, -800).applyMatrix4(O);
    expect((t.x * W) / 2 + W / 2).toBeCloseTo(W / 2 + off.x, 6);
    expect((-t.y * H) / 2 + H / 2).toBeCloseTo(H / 2 + off.y, 6);
  });
});
