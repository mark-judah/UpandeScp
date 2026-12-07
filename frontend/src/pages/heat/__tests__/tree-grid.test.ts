import { describe, expect, it } from "vitest";
import { treeGridEdges, rowsOf, wireFromTrees, type TreePoint } from "../tree-grid";

/** rows x cols orchard, row gap `gy` and in-row step `gx`; optional half-step stagger. */
function orchard(rows: number, cols: number, gx = 5, gy = 8, stagger = false, skip: (r: number, c: number) => boolean = () => false): TreePoint[] {
  const out: TreePoint[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (skip(r, c)) continue;
      out.push({ name: `R${r}-T${c + 1}`, x: c * gx + (stagger && r % 2 ? gx / 2 : 0), y: r * gy });
    }
  return out;
}

describe("tree grid edges", () => {
  it("groups trees into rows by name prefix, in number order", () => {
    const t: TreePoint[] = [
      { name: "R1-T2", x: 5, y: 0 },
      { name: "R1-T1", x: 0, y: 0 },
      { name: "R2-T1", x: 0, y: 8 },
      { name: "R2-T2", x: 5, y: 8 },
    ];
    expect(rowsOf(t)).toEqual([[1, 0], [2, 3]]);
  });

  it("a 4 x 5 orchard: 4*4 row edges and 3*5 across edges, spacing read back", () => {
    const e = treeGridEdges(orchard(4, 5));
    expect(e.along).toHaveLength(16);
    expect(e.across).toHaveLength(15);
    expect(e.rowStep).toBeCloseTo(5);
    expect(e.rowGap).toBeCloseTo(8);
  });

  it("never joins diagonally and draws each edge once", () => {
    const t = orchard(3, 4);
    const e = treeGridEdges(t);
    for (const [a, b] of [...e.along, ...e.across]) {
      expect(a).toBeLessThan(b);
      const dx = Math.abs(t[a].x - t[b].x), dy = Math.abs(t[a].y - t[b].y);
      expect(dx === 0 || dy === 0).toBe(true);
    }
    const keys = new Set([...e.along, ...e.across].map(([a, b]) => `${a}-${b}`));
    expect(keys.size).toBe(e.along.length + e.across.length);
  });

  it("a missing tree leaves a gap in the row but the rows beside still join across it", () => {
    const t = orchard(3, 5, 5, 8, false, (r, c) => r === 1 && (c === 2 || c === 3));
    const e = treeGridEdges(t);
    // row 1 keeps trees c0,c1 and c4: c1->c4 is 15 m, beyond 2.5 steps: not bridged
    const row1 = t.map((p, i) => [p, i] as const).filter(([p]) => p.name.startsWith("R1-")).map(([, i]) => i);
    const bridges = e.along.filter(([a, b]) => row1.includes(a) && row1.includes(b));
    expect(bridges).toHaveLength(1);
  });

  it("a staggered planting joins each tree to both half-step trees on each side", () => {
    const t = orchard(3, 5, 5, 8, true);
    const e = treeGridEdges(t);
    const mid = t.map((p, i) => [p, i] as const).find(([p]) => p.name === "R1-T3")![1];
    const touching = e.across.filter(([a, b]) => a === mid || b === mid);
    expect(touching).toHaveLength(4);
    for (const [a, b] of touching) {
      const o = a === mid ? b : a;
      expect(Math.abs(t[o].x - t[mid].x)).toBeCloseTo(2.5);
    }
  });

  it("names that do not form rows give no edges", () => {
    const t: TreePoint[] = [0, 1, 2, 3].map((i) => ({ name: `x${i}-y`, x: i * 5, y: 0 }));
    const e = treeGridEdges(t);
    expect(e.along).toHaveLength(0);
    expect(e.across).toHaveLength(0);
  });
});

describe("wire from the tree grid", () => {
  it("is cut to the piece length: row edges in the strong set, cross edges in the faint one", () => {
    const t = orchard(2, 3);
    const e = treeGridEdges(t);
    const w = wireFromTrees(t, e, 100);
    expect(w.kind).toBe("trees");
    expect(w.hexa.length / 4).toBe(4); // 2 rows x 2 edges
    expect(w.triad.length / 4).toBe(3);
    const fine = wireFromTrees(t, e, 2.5); // 5 m -> 2 pieces, 8 m -> 4 pieces
    expect(fine.hexa.length / 4).toBe(8);
    expect(fine.triad.length / 4).toBe(12);
  });

  it("every end of an edge is a tree position", () => {
    const t = orchard(2, 3);
    const w = wireFromTrees(t, treeGridEdges(t), 100);
    const at = new Set(t.map((p) => `${p.x},${p.y}`));
    for (let i = 0; i < w.hexa.length; i += 2) expect(at.has(`${w.hexa[i]},${w.hexa[i + 1]}`)).toBe(true);
  });

  it("a huge orchard stays under the segment cap and builds fast", () => {
    const t = orchard(120, 160); // 19 200 trees
    const t0 = performance.now();
    const e = treeGridEdges(t);
    const w = wireFromTrees(t, e, 1.5, 90_000);
    const ms = performance.now() - t0;
    expect(e.along.length).toBeGreaterThan(19000);
    expect((w.hexa.length + w.triad.length) / 4).toBeLessThanOrEqual(90_000);
    expect(ms).toBeLessThan(8000); // ~370 ms idle; the bound only has to survive a loaded CI box
    console.log(`tree grid 19.2k trees: ${e.along.length + e.across.length} edges, ${(w.hexa.length + w.triad.length) / 4} segments, ${ms.toFixed(0)} ms`);
  });
});
