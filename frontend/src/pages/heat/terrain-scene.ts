/**
 * One block as a terrain, as a three.js scene in the block's own metres (x along the long side, y
 * across, heights up): the pressure as a smooth surface over the block's outline, a skirt hanging
 * its edge down to the ground, the outline in gold, contour lines stepping up the surface at the
 * legend's ticks, threshold rings at their heights, the scouted spots on the surface as dots, and
 * the Hexa / Triad or tree-grid wire draped on it.
 *
 * This file builds and animates the scene only; it has no renderer and no camera. BlockTerrainLayer
 * draws it inside the map (a MapLibre custom layer), so the block's flat extrusion on the farm view
 * and this surface are one object: the surface starts as the extrusion (its height and colour, the
 * `plateau`) and then deforms into the concentration. Text (the scale, the peak, the thresholds) is
 * handed back as label definitions for the host to place on screen.
 *
 * Morphs are interruptible: a new target continues from the heights on screen. Reduced motion
 * writes the target at once.
 */
import * as THREE from "three";
import { mapIsDark } from "@/lib/map-theme";
import gsap from "gsap";
import type { WireSegments } from "./block-wire";
import {
  boundaryEdges,
  contours,
  fmtValue,
  ticks,
  kernelAt,
  lerpInto,
  plateauHeights,
  rampColor,
  reach,
  sampleShown,
  type HeightField,
  type LocalPoly,
  type Sample,
  type XY,
} from "./block-field";

export type TerrainView = "iso" | "top" | "left" | "right";

export interface BandLine {
  label: string;
  value: number;
  color: string;
}

/** What the block looked like on the farm view: the flat height (metres) and colour it rises from. */
export interface Plateau {
  h: number;
  /** "#rrggbb" */
  color: string;
}

export interface TerrainModel {
  /** identity of the geometry (the block): same key = morph, new key = rebuild */
  key: string;
  polys: LocalPoly[];
  field: HeightField;
  samples: Sample[];
  /** value at the top of the scale */
  scaleMax: number;
  /** contour levels (values) */
  levels: number[];
  bands: BandLine[];
  /** north as a unit vector in the block's turned frame */
  north: XY;
  /** what the heights mean ("per visit"), written beside the top of the side-view scale */
  unit?: string;
  /** the block's Hexa / Triad lattice, draped on the surface (absent until it is known) */
  wire?: WireSegments;
  /** the farm view's block: the flat height and colour the surface rises from */
  plateau?: Plateau;
}

export interface TerrainHover {
  x: number;
  y: number;
  value: number;
  conf: number;
}

/** A piece of text to place at a point of the scene (scene axes: x, height, -y), anchored by (ax, ay) in 0..1. */
export interface LabelDef {
  text: string;
  color: string;
  pos: [number, number, number];
  ax: number;
  ay: number;
  /** "axis": the value scale, shown in the side views; "dyn": rides in with the concentration; "ground": rides with the plinth and disc */
  kind: "axis" | "dyn" | "ground";
}

/** Motion tokens. The reveal (plateau to the real concentration) and a change of selection are one
 *  deliberate morph: strong ease-out, long enough to watch the hills grow, interruptible. Going back
 *  is shorter (an exit is 20-30% quicker than its entrance). */
export const MORPH_MS = 750;
export const FLATTEN_MS = 520;
const MORPH_EASE = "power3.out";
const FLATTEN_EASE = "power2.inOut";
const DYN_FADE_MS = 180;
const GROUND_MS = 380; // the plinth and disc rising in
const PLINTH = 0.06; // of the long side
/** A hair toward the camera in clip space (of w), for the wire over the surface it is draped on. */
const WIRE_CLIP_BIAS = 0.00004;
const WIRE_LIFT = 0.003; // of the long side: clear of the surface, so no z-fighting

const RELIEF = 0.34; // tallest surface, of the long side
const GOLD = 0xd9a514;
const INK = 0x2a2a26;
const CLEAN = 0x4f8a5b; // a scouted spot where nothing was found

const reduced = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;

/** The scene for one block at a time. `onChange` asks the host for a repaint. */
/** What the scene paints with besides the data ramp: ink, the plinth and disc, the labels. */
const TONES = {
  light: { ink: INK, clean: CLEAN, plinth: 0xe9e5da, plinthEdge: 0x9a9486, plinthEdgeA: 0.7, plate: 0x000000, plateA: 0.05, label: "#6b675e", peak: "#8c1219", ground: 0xd8d2c4 },
  dark: { ink: 0xdcd9ce, clean: 0x6cbd7b, plinth: 0x2b2b27, plinthEdge: 0x77746a, plinthEdgeA: 0.8, plate: 0xffffff, plateA: 0.05, label: "#9a978c", peak: "#ff7a6e", ground: 0x6f6c63 },
} as const;

export function createTerrainScene(onChange: () => void, paperHex = "#f4f3ef") {
  const request = onChange;
  const scene = new THREE.Scene();
  // bright, soft light: the ramp's colours are the data, shading only models the relief
  let T: (typeof TONES)["light"] | (typeof TONES)["dark"] = mapIsDark() ? TONES.dark : TONES.light;
  const hemi = new THREE.HemisphereLight(0xffffff, T.ground, 2.1);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(0.4, 1, 0.55);
  scene.add(key);
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
  fillLight.position.set(-0.6, 0.5, -0.4);
  scene.add(fillLight);

  const labelDefs: LabelDef[] = [];
  let axisSide: "left" | "right" | null = null;
  let dynK = 0;
  let groundK = 0;
  let groundTween: gsap.core.Tween | null = null;
  let ground = new THREE.Group();
  let plinthH = 0;
  const paper = new THREE.Color("#f4f3ef");
  try {
    paper.setStyle(paperHex);
  } catch {
    /* keep the default paper */
  }
    // the block's world: rebuilt per model key
    let world = new THREE.Group();
    scene.add(world);
    let dyn = new THREE.Group();
    world.add(dyn);
    let L = 1;
    let relief = 1;
    let center = new THREE.Vector3();
    let size = new THREE.Vector3(1, 1, 1);
    let current: TerrainModel | null = null;
    let surface: { geo: THREE.BufferGeometry; heights: Float32Array; colors: Float32Array; rim: Array<[number, number]>; skirt: THREE.BufferGeometry } | null = null;
    let morph: gsap.core.Tween | null = null;
    let fade: gsap.core.Tween | null = null;
    let wireGroup = new THREE.Group();
    // the wire's line sets: fixed x/y, heights that follow the surface
    let wire: Array<{ geo: THREE.BufferGeometry; xy: Float32Array; cur: Float32Array }> = [];
    let surfaceMesh: THREE.Mesh | null = null;
    let axis: THREE.Group | null = null;

    const disposeGroup = (g: THREE.Object3D) =>
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else if (mat) {
          (mat as THREE.SpriteMaterial).map?.dispose?.();
          mat.dispose();
        }
      });

    const heightOf = (v: number, max: number) => (max > 0 ? (Math.max(0, v) / max) * relief : 0);
    const tmp = new THREE.Color();
    const colorInto = (out: Float32Array, i: number, v: number, conf: number, max: number) => {
      const c = rampColor(max > 0 ? v / max : 0);
      tmp.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace); // the ramp is sRGB; vertex colours are linear
      // ground far from any scouted spot washes toward the paper (and lies flat): it recedes
      const wash = 0.35 + 0.65 * reach(conf);
      out[i * 3] = tmp.r * wash + paper.r * (1 - wash);
      out[i * 3 + 1] = tmp.g * wash + paper.g * (1 - wash);
      out[i * 3 + 2] = tmp.b * wash + paper.b * (1 - wash);
    };
    const targetsOf = (m: TerrainModel) => {
      const f = m.field;
      const n = f.kind.length;
      const h = new Float32Array(n), col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        if (!f.kind[i]) continue;
        h[i] = heightOf(f.shown[i], m.scaleMax);
        colorInto(col, i, f.value[i], f.conf[i], m.scaleMax);
      }
      return { h, col };
    };
    /** The overview's block: one flat height and its one colour over the whole outline. */
    const plateauTargets = (m: TerrainModel) => {
      const n = m.field.kind.length;
      const h = plateauHeights(m.field.kind, m.plateau?.h ?? 0);
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(m.plateau?.color ?? (mapIsDark() ? "#3a3a35" : "#cdc8bb")); // sRGB hex in, linear out
      for (let i = 0; i < n; i++)
        if (m.field.kind[i]) {
          col[i * 3] = c.r;
          col[i * 3 + 1] = c.g;
          col[i * 3 + 2] = c.b;
        }
      return { h, col };
    };
    const plateauWire = (m: TerrainModel): Float32Array[] =>
      wireTargets(m).map((a) => a.fill((m.plateau?.h ?? 0) + L * WIRE_LIFT));
    const writeSurface = (h: Float32Array, col: Float32Array) => {
      if (!surface) return;
      const pos = surface.geo.attributes.position as THREE.BufferAttribute;
      const ca = surface.geo.attributes.color as THREE.BufferAttribute;
      for (let i = 0; i < h.length; i++) pos.setY(i, h[i]);
      (ca.array as Float32Array).set(col);
      pos.needsUpdate = true;
      ca.needsUpdate = true;
      surface.geo.computeVertexNormals();
      surface.heights = h;
      surface.colors = col;
      // the skirt's top edge follows the rim
      const sp = surface.skirt.attributes.position as THREE.BufferAttribute;
      const sc = surface.skirt.attributes.color as THREE.BufferAttribute;
      surface.rim.forEach(([a, b], k) => {
        const o = k * 4;
        sp.setY(o, h[a]);
        sp.setY(o + 1, h[b]);
        for (const [vi, src] of [[o, a], [o + 1, b], [o + 2, b], [o + 3, a]] as const) {
          const dark = vi >= o + 2 ? 0.62 : 0.8;
          sc.setXYZ(vi, col[src * 3] * dark, col[src * 3 + 1] * dark, col[src * 3 + 2] * dark);
        }
      });
      sp.needsUpdate = true;
      sc.needsUpdate = true;
    };

    /** Per wire vertex, the height of the surface under it (lifted a hair). */
    const wireTargets = (m: TerrainModel): Float32Array[] =>
      m.wire
        ? [m.wire.hexa, m.wire.triad].map((seg) => {
            const n = seg.length / 2;
            const h = new Float32Array(n);
            for (let i = 0; i < n; i++) h[i] = heightOf(sampleShown(m.field, seg[i * 2], seg[i * 2 + 1]), m.scaleMax) + L * WIRE_LIFT;
            return h;
          })
        : [];
    const writeWire = (hs: Float32Array[]) => {
      wire.forEach((w, k) => {
        const pos = w.geo.attributes.position as THREE.BufferAttribute | undefined;
        if (!pos || !hs[k]) return;
        for (let i = 0; i < hs[k].length; i++) pos.setY(i, hs[k][i]);
        w.cur = hs[k];
        pos.needsUpdate = true;
      });
    };
    /** (Re)make the wire's line sets, standing at heights `init`. Hexa outlines read stronger. */
    const buildWire = (m: TerrainModel, init: Float32Array[]) => {
      for (const c of [...wireGroup.children]) {
        wireGroup.remove(c);
        disposeGroup(c);
      }
      wire = [];
      if (!m.wire) return;
      [[m.wire.hexa, 0.5], [m.wire.triad, 0.2]].forEach(([seg, opacity], k) => {
        const xy = seg as Float32Array;
        const n = xy.length / 2;
        if (!n) {
          wire.push({ geo: new THREE.BufferGeometry(), xy, cur: new Float32Array(0) });
          return;
        }
        const pos = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          pos[i * 3] = xy[i * 2];
          pos[i * 3 + 1] = init[k]?.[i] ?? 0;
          pos[i * 3 + 2] = -xy[i * 2 + 1];
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        const wireMat = new THREE.LineBasicMaterial({ color: T.ink, transparent: true, opacity: opacity as number, depthWrite: false });
        // Lines get no polygon offset, and a chord between two wire vertices dips under a convex surface:
        // nudge the wire a hair toward the camera in clip space so it stays on top of the hills it is draped on.
        wireMat.onBeforeCompile = (sh) => {
          sh.vertexShader = sh.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>\n  gl_Position.z -= ${WIRE_CLIP_BIAS} * gl_Position.w;`);
        };
        const lines = new THREE.LineSegments(geo, wireMat);
        lines.renderOrder = 3;
        lines.frustumCulled = false;
        wireGroup.add(lines);
        wire.push({ geo, xy, cur: init[k] ?? new Float32Array(n) });
      });
    };
    /** The plinth and disc: 0 = gone (sunk a little, transparent), 1 = standing. */
    const setGround = (k: number) => {
      groundK = k;
      ground.visible = k > 0;
      ground.position.y = -(1 - k) * plinthH * 0.6;
      ground.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
        if (!mat || Array.isArray(mat)) return;
        mat.userData.base ??= mat.opacity;
        mat.opacity = (mat.userData.base as number) * k;
      });
    };
    const groundTo = (k: number, ms = GROUND_MS) => {
      groundTween?.kill();
      if (reduced() || ms <= 0) {
        setGround(k);
        request();
        return;
      }
      const o = { k: groundK };
      groundTween = gsap.to(o, { k, duration: ms / 1000, ease: k > groundK ? "power3.out" : "power2.inOut", onUpdate: () => { setGround(o.k); request(); } });
    };
    /** Everything the surface carries that is not the surface: contours, spots, labels, scale. */
    const setDynOpacity = (k: number) => {
      dynK = k;
      dyn.visible = k > 0;
      dyn.traverse((o) => {
        const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
        if (!mat || Array.isArray(mat)) return;
        mat.userData.base ??= mat.opacity;
        mat.opacity = (mat.userData.base as number) * k;
      });
    };

    const buildDynamic = (m: TerrainModel) => {
      world.remove(dyn);
      // the concentration's own text goes; the ground's (the N) stays with the plinth
      for (let i = labelDefs.length - 1; i >= 0; i--) if (labelDefs[i].kind !== "ground") labelDefs.splice(i, 1);
      disposeGroup(dyn);
      dyn = new THREE.Group();
      world.add(dyn);
      const f = m.field;
      const lift = L * 0.002;
      // contours: ink lines stepping up the surface, strong at the scale's ticks, faint between
      const majors = m.levels.filter((l) => l > 0 && l < m.scaleMax * 1.001);
      const steps = Math.max(1, m.levels.length - 1);
      const minors = ticks(m.scaleMax, steps * 2).filter((_, i) => i % 2 === 1);
      for (const [set, opacity] of [[majors, 0.34], [minors, 0.12]] as const) {
        const cs = contours(f, set);
        const cpos: number[] = [];
        for (const c of cs) {
          const y = heightOf(c.level, m.scaleMax) + lift;
          for (let i = 0; i < c.segs.length; i += 4) cpos.push(c.segs[i], y, -c.segs[i + 1], c.segs[i + 2], y, -c.segs[i + 3]);
        }
        if (cpos.length) {
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", new THREE.Float32BufferAttribute(cpos, 3));
          const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: T.ink, transparent: true, opacity, depthWrite: false }));
          lines.renderOrder = 4;
          dyn.add(lines);
        }
      }
      // scouted spots on the surface: ink where something was found, green where it was clean
      const spotAt = (s: Sample) => {
        const k = kernelAt(m.samples, f.bandwidth, s.x, s.y);
        return heightOf(k.v * reach(k.conf), m.scaleMax) + lift * 2;
      };
      for (const [found, color] of [[true, T.ink], [false, T.clean]] as const) {
        const list = m.samples.filter((s) => s.v > 0 === found);
        if (!list.length) continue;
        const p = new Float32Array(list.length * 3);
        list.forEach((s, i) => {
          p[i * 3] = s.x;
          p[i * 3 + 1] = spotAt(s);
          p[i * 3 + 2] = -s.y;
        });
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(p, 3));
        const pts = new THREE.Points(g, new THREE.PointsMaterial({ color, size: 5, sizeAttenuation: false, transparent: true, opacity: 0.85, depthWrite: false }));
        pts.renderOrder = 5;
        dyn.add(pts);
      }
      // name the peak
      const top = m.samples.reduce<Sample | null>((b, s) => (!b || s.v > b.v ? s : b), null);
      if (top && top.v > 0) {
        labelDefs.push({ text: `Peak ${fmtValue(top.v)}`, color: T.peak, pos: [top.x, spotAt(top), -top.y], ax: 0.5, ay: 1.25, kind: "dyn" });
      }
      // threshold rings at their heights, labelled at the block's right end
      for (const b of m.bands) {
        if (!(b.value > 0) || b.value > m.scaleMax * 1.001) continue;
        const y = heightOf(b.value, m.scaleMax);
        for (const poly of m.polys) {
          const ring = poly[0];
          if (!ring?.length) continue;
          const g = new THREE.BufferGeometry().setFromPoints(ring.map(([x, yy]) => new THREE.Vector3(x, y, -yy)));
          const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: b.color, dashSize: L * 0.02, gapSize: L * 0.012, transparent: true, opacity: 0.9, depthWrite: false }));
          line.computeLineDistances();
          line.renderOrder = 6;
          dyn.add(line);
        }
        labelDefs.push({ text: b.label, color: b.color, pos: [size.x / 2 + center.x + L * 0.02, y, center.z], ax: 0, ay: 0.5, kind: "dyn" });
      }
    };

    /**
     * The value scale for the side views: an exact height ruler (the views are orthographic) standing at one
     * end of the block, a vertical rule from the ground to the top of the scale, a tick and a value at each
     * level. `axisSide` is the end of the block's long axis it stands at ("left" = x min); none = no scale.
     */
    const buildAxis = (m: TerrainModel) => {
      if (axis) {
        world.remove(axis);
        disposeGroup(axis);
        axis = null;
      }
      for (let i = labelDefs.length - 1; i >= 0; i--) if (labelDefs[i].kind === "axis") labelDefs.splice(i, 1);
      if (!axisSide) return;
      axis = new THREE.Group();
      const right = axisSide === "right";
      // the corner at the camera's end, on the near (local -y, scene +z) long side; the ruler stands just outside it
      const out = L * 0.03;
      const ex = (right ? center.x + size.x / 2 : center.x - size.x / 2) + (right ? out : -out);
      const ez = center.z + size.z / 2 + out;
      const seg: number[] = [ex, 0, ez, ex, heightOf(m.scaleMax, m.scaleMax), ez];
      const tick = right ? out * 0.6 : -out * 0.6;
      m.levels.forEach((lv, i) => {
        const y = heightOf(lv, m.scaleMax);
        seg.push(ex, y, ez, ex + tick, y, ez);
        labelDefs.push({
          text: i === m.levels.length - 1 && m.unit ? `${fmtValue(lv)} ${m.unit}` : fmtValue(lv),
          color: T.label,
          pos: [ex + tick * 1.5, y, ez],
          ax: 1, // the ruler stands at the screen-left end of the profile: its values read to the left
          ay: 0.5,
          kind: "axis",
        });
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(seg, 3));
      const rule = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: T.ink, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }));
      rule.renderOrder = 7;
      axis.add(rule);
      world.add(axis);
    };

    const buildWorld = (m: TerrainModel) => {
      morph?.kill();
      labelDefs.length = 0;
      scene.remove(world);
      disposeGroup(world);
      world = new THREE.Group();
      scene.add(world);
      dyn = new THREE.Group();
      world.add(dyn);
      wireGroup = new THREE.Group();
      world.add(wireGroup);
      const f = m.field;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of m.polys)
        for (const [x, y] of p[0] || []) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
      L = Math.max(maxX - minX, maxY - minY, 1);
      relief = L * RELIEF;
      const plinth = L * PLINTH;
      plinthH = plinth;
      center = new THREE.Vector3((minX + maxX) / 2, (relief - plinth) / 2, -(minY + maxY) / 2);
      size = new THREE.Vector3(maxX - minX, relief + plinth, maxY - minY);

      // surface
      const n = f.kind.length;
      const pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        pos[i * 3] = f.px[i];
        pos[i * 3 + 2] = -f.py[i];
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      geo.setIndex(new THREE.BufferAttribute(f.index, 1));
      surfaceMesh = new THREE.Mesh(
        geo,
        new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
      );
      surfaceMesh.renderOrder = 2;
      world.add(surfaceMesh);

      // skirt: the surface's rim hung down to the plinth top (y = 0)
      const rim = boundaryEdges(f.index);
      const sPos = new Float32Array(rim.length * 4 * 3);
      const sIdx: number[] = [];
      rim.forEach(([a, b], k) => {
        const o = k * 4;
        const put = (vi: number, src: number) => {
          sPos[vi * 3] = f.px[src];
          sPos[vi * 3 + 2] = -f.py[src];
        };
        put(o, a);
        put(o + 1, b);
        put(o + 2, b);
        put(o + 3, a);
        sIdx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      });
      const skirt = new THREE.BufferGeometry();
      skirt.setAttribute("position", new THREE.BufferAttribute(sPos, 3));
      skirt.setAttribute("color", new THREE.BufferAttribute(new Float32Array(rim.length * 12), 3));
      skirt.setIndex(sIdx);
      const skirtMesh = new THREE.Mesh(skirt, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      skirtMesh.renderOrder = 1;
      world.add(skirtMesh);


      // the ground it stands on: the block polygon extruded down (the plinth, its walls cream), and a soft
      // disc under it with "N" beside. They rise in under the block and go before it flattens.
      ground = new THREE.Group();
      world.add(ground);
      const shapes = m.polys
        .filter((p) => (p[0]?.length ?? 0) > 2)
        .map((p) => {
          const sh = new THREE.Shape(p[0].map(([x, y]) => new THREE.Vector2(x, y)));
          for (let h = 1; h < p.length; h++) sh.holes.push(new THREE.Path(p[h].map(([x, y]) => new THREE.Vector2(x, y))));
          return sh;
        });
      if (shapes.length) {
        const pg = new THREE.ExtrudeGeometry(shapes, { depth: plinth, bevelEnabled: false });
        pg.rotateX(-Math.PI / 2);
        // a hair below the surface's datum, so flat ground and the plinth top never z-fight
        pg.translate(0, -plinth - L * 0.004, 0);
        ground.add(new THREE.Mesh(pg, new THREE.MeshLambertMaterial({ color: T.plinth, transparent: true })));
        ground.add(new THREE.LineSegments(new THREE.EdgesGeometry(pg, 30), new THREE.LineBasicMaterial({ color: T.plinthEdge, transparent: true, opacity: T.plinthEdgeA })));
      }
      const plate = new THREE.Mesh(
        new THREE.CircleGeometry(L * 0.78, 64),
        new THREE.MeshBasicMaterial({ color: T.plate, transparent: true, opacity: T.plateA, depthWrite: false }),
      );
      plate.rotateX(-Math.PI / 2);
      plate.position.set(center.x, -plinth - L * 0.001, center.z);
      ground.add(plate);
      labelDefs.push({ text: "N", color: T.label, pos: [center.x + m.north[0] * L * 0.72, -plinth, center.z - m.north[1] * L * 0.72], ax: 0.5, ay: 0.5, kind: "ground" });
      setGround(groundK);

      surface = { geo, heights: new Float32Array(n), colors: new Float32Array(n * 3), rim, skirt };
      // the surface starts as the plateau the block stood at in the overview
      const pl = plateauTargets(m);
      writeSurface(pl.h, pl.col);
      buildWire(m, plateauWire(m));
      buildDynamic(m);
      buildAxis(m);
      setDynOpacity(0);
    };

    const setModel = (m: TerrainModel) => {
      const prev = current;
      current = m;
      morph?.kill();
      fade?.kill();
      const same = !!prev && prev.key === m.key && !!surface && surface.heights.length === m.field.kind.length;
      if (!same) {
        buildWorld(m);
      } else {
        // a lattice that arrives late joins at the surface's height; a new selection rebuilds the extras
        if (prev!.wire !== m.wire) buildWire(m, wireTargets(m));
        buildDynamic(m);
        buildAxis(m);
        setDynOpacity(0);
      }
      // after buildWorld: the wire's heights need this block's relief (set there), not the last block's
      const toW = wireTargets(m);
      const to = targetsOf(m);
      const fromH = surface!.heights.slice(), fromC = surface!.colors.slice();
      const fromW = wire.map((w) => w.cur.slice());
      const reveal = () => {
        fade?.kill();
        if (reduced()) {
          setDynOpacity(1);
          request();
          return;
        }
        const o = { k: 0 };
        fade = gsap.to(o, { k: 1, duration: DYN_FADE_MS / 1000, ease: "none", onUpdate: () => { setDynOpacity(o.k); request(); } });
      };
      if (reduced()) {
        writeSurface(to.h, to.col);
        writeWire(toW);
        reveal();
        request();
        return;
      }
      const h = new Float32Array(to.h.length), c = new Float32Array(to.col.length);
      const w = toW.map((a) => new Float32Array(a.length));
      const s = { k: 0 };
      morph = gsap.to(s, {
        k: 1,
        duration: MORPH_MS / 1000,
        ease: MORPH_EASE,
        onUpdate: () => {
          lerpInto(h, fromH, to.h, s.k);
          lerpInto(c, fromC, to.col, s.k);
          writeSurface(h, c);
          w.forEach((arr, i) => lerpInto(arr, fromW[i] ?? toW[i], toW[i], s.k));
          writeWire(w);
          request();
        },
        onComplete: reveal,
      });
      request();
    };


    /** Back to the flat block the farm view showed: the surface and the wire sink to the plateau. */
    const flatten = (onDone?: () => void) => {
      const m = current;
      if (!m || !surface) {
        onDone?.();
        return;
      }
      morph?.kill();
      fade?.kill();
      setDynOpacity(0);
      groundTo(0, FLATTEN_MS);
      const to = plateauTargets(m);
      const toW = plateauWire(m);
      const fromH = surface.heights.slice(), fromC = surface.colors.slice();
      const fromW = wire.map((w) => w.cur.slice());
      const finish = () => {
        writeSurface(to.h, to.col);
        writeWire(toW);
        request();
        onDone?.();
      };
      if (reduced()) return finish();
      const h = new Float32Array(to.h.length), c = new Float32Array(to.col.length);
      const w = toW.map((a) => new Float32Array(a.length));
      const s = { k: 0 };
      morph = gsap.to(s, {
        k: 1,
        duration: FLATTEN_MS / 1000,
        ease: FLATTEN_EASE,
        onUpdate: () => {
          lerpInto(h, fromH, to.h, s.k);
          lerpInto(c, fromC, to.col, s.k);
          writeSurface(h, c);
          w.forEach((arr, i) => lerpInto(arr, fromW[i] ?? toW[i], toW[i], s.k));
          writeWire(w);
          request();
        },
        onComplete: finish,
      });
      request();
    };

    /** The estimate where a ray (scene axes) meets the surface, or null. */
    const ray = new THREE.Raycaster();
    const probe = (origin: THREE.Vector3, dir: THREE.Vector3): { value: number; conf: number } | null => {
      if (!surfaceMesh || !current) return null;
      ray.set(origin, dir);
      const hit = ray.intersectObject(surfaceMesh, false)[0];
      if (!hit) return null;
      const k = kernelAt(current.samples, current.field.bandwidth, hit.point.x, -hit.point.z);
      return { value: k.v, conf: k.conf };
    };

    /** The value scale for a corner view (which end the camera is at), or none (null). */
    const setAxis = (side: "left" | "right" | null) => {
      axisSide = side;
      if (current && surface) buildAxis(current);
      request();
    };

    /** The theme flipped: repaint every tone, and rebuild the block's world in them (colours are baked
     *  into vertex colours, line materials and label defs). The block stays as it stands: same
     *  surface, wire and extras, same opacities. */
    const retheme = (paperHex: string) => {
      T = mapIsDark() ? TONES.dark : TONES.light;
      try {
        paper.setStyle(paperHex);
      } catch {
        /* keep the paper */
      }
      hemi.groundColor.setHex(T.ground);
      const m = current;
      if (!m || !surface) return request();
      morph?.kill();
      fade?.kill();
      const k = dynK;
      buildWorld(m);
      const to = targetsOf(m);
      writeSurface(to.h, to.col);
      writeWire(wireTargets(m));
      setDynOpacity(k);
      request();
    };

    const dispose = () => {
      morph?.kill();
      fade?.kill();
      groundTween?.kill();
      disposeGroup(scene);
    };

    return {
      scene,
      setModel,
      flatten,
      retheme,
      probe,
      setAxis,
      groundTo,
      dispose,
      labels: labelDefs,
      get axisOn() {
        return axisSide !== null;
      },
      get dynK() {
        return dynK;
      },
      get groundK() {
        return groundK;
      },
      /** the block's size (metres) and the scene point at the middle of its box */
      get box() {
        return { L, center: center.clone(), size: size.clone() };
      },
      get hasModel() {
        return !!current && !!surface;
      },
    };
  }

export type TerrainScene = ReturnType<typeof createTerrainScene>;
