// 出自 LGAsset tests/geom-boolean.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// geom 的布尔（geom/boolean.ts）的测试。
// 边界清单：
//   subtract：通孔、盲孔、切角；结果是干净的封闭网格、体积对；目标原有的面名边名不变；
//             工具留下的面叫 cut 并保留带物体名的写法、去掉工具的普通名；切口的边叫 cut 并带上工具的物体名；
//             一次多个工具（含一组）各自带名字；工具没碰到目标报 GEOM-004（切空）；工具把目标整个包住报 GEOM-005。
//   union：各自保留带物体名的写法，普通名合在一起；接缝边叫 weld（带两侧物体名的写法、硬边）；体积对；不相交的两块也收成一个物体。
//   intersect：留共同的部分；没有共同部分报 GEOM-004。
//   用掉输入：目标和工具都用掉，再用报 CODE-010；同一个物体在一步里传两次报 CODE-010；失败的布尔不用掉输入。
//   限制：工具面数超过 64、不是 box/cylinder/extrude 造的、是细分结果报 GEOM-007；第 9 次布尔报 GEOM-006。
//   摆放：工具按自己的摆放换到目标的空间里；结果沿用目标的物体名、摆放、uvKey、声明。
//   UV：工具留下的面的 UV 挪到目标 UV 的旁边，不和目标的重叠。
//   同一段代码两次生成，摘要相同。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { meshDigest } from "../../core/digest.js";
import { validateMesh } from "../../core/mesh.js";
import { at, bbox, box, cylinder, extrude, intersect, local, poly, rect, revolve, ring, subtract, union } from "../index.js";
import type { MeshData, Solid } from "../../types.js";
import {
  allFaceNames, assertClosedManifold, assertPlanar, assertUvOriented, bounds, countEdges, countFaces, expectCode, inScope,
  near, nearVec, signedVolume,
} from "./helpers.js";

function assertClean(s: Solid): MeshData {
  validateMesh(s.mesh);
  assertClosedManifold(s.mesh);
  assertPlanar(s.mesh, 1e-9);
  assertUvOriented(s.mesh);
  return s.mesh;
}

function polyArea(n: number, r: number): number {
  return (n / 2) * r * r * Math.sin((2 * Math.PI) / n);
}

// 1×0.2×1 的板，中间一个直径 0.2、8 段的通孔工具。
function plateWithHoleTool(): { plate: Solid; hole: Solid } {
  const plate = box("plate", 1, 0.2, 1);
  const hole = at(cylinder("hole", 0.2, 0.4, { segments: 8 }), bbox(plate, "-Y"), { y: -0.1 });
  return { plate, hole };
}

describe("subtract", () => {
  it("通孔：封闭、体积对，名字照起名的规矩", () => {
    const r = inScope(() => {
      const { plate, hole } = plateWithHoleTool();
      return subtract(plate, hole);
    });
    const m = assertClean(r);
    near(signedVolume(m), 0.2 - polyArea(8, 0.1) * 0.2, 1e-12);
    assert.equal(r.name, "plate");
    assert.equal(r.kind, "solid");
    assert.equal(r.createdBy.op, "subtract");
    // 目标原有的名字还在
    assert.ok(countFaces(m, "top") >= 1);
    assert.ok(countFaces(m, "bottom") >= 1);
    assert.equal(countFaces(m, "side"), 4);
    assert.equal(countEdges(m, "top"), 4);
    assert.equal(countEdges(m, "bottom"), 4);
    assert.equal(countEdges(m, "side"), 4);
    // 工具留下的面：cut 加带物体名的写法，没有工具的普通名
    assert.equal(countFaces(m, "cut"), 8);
    assert.equal(countFaces(m, "hole.side"), 8);
    for (const f of m.faces.filter((f) => f.names.includes("hole.side"))) assert.deepEqual(f.names, ["cut", "hole.side"]);
    assert.ok(!allFaceNames(m).includes("hole.top"));
    // 切口的边：cut 加工具的物体名，是硬边
    assert.equal(countEdges(m, "cut"), 16);
    assert.equal(countEdges(m, "hole"), 16);
    for (const e of m.edges.filter((e) => e.names.includes("cut"))) {
      assert.deepEqual(e.names, ["cut", "hole"]);
      assert.equal(e.hard, true);
    }
    // 顶面、底面都在 y=0.2、y=0 上
    for (const f of m.faces.filter((f) => f.names.includes("top"))) assert.ok(f.verts.every((v) => Math.abs(m.positions[v]![1] - 0.2) < 1e-12));
  });

  it("盲孔：工具的底留在结果上，叫 cut 和 pocket.bottom；工具自己的边去掉普通名", () => {
    const r = inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const pocket = at(box("pocket", 0.4, 0.2, 0.4), bbox(plate, "+Y"), { y: -0.1 });
      return subtract(plate, pocket);
    });
    const m = assertClean(r);
    near(signedVolume(m), 0.2 - 0.4 * 0.4 * 0.1, 1e-12);
    const floor = m.faces.filter((f) => f.names.includes("pocket.bottom"));
    assert.equal(floor.length, 1);
    assert.deepEqual(floor[0]!.names, ["cut", "pocket.bottom"]);
    assert.equal(countFaces(m, "pocket.side"), 4);
    // 坑底的四条边和竖边是工具自己的边：只留带物体名的写法
    assert.equal(countEdges(m, "pocket.bottom"), 4);
    assert.equal(countEdges(m, "pocket.side"), 4);
    for (const e of m.edges.filter((e) => e.names.includes("pocket.bottom"))) assert.deepEqual(e.names, ["pocket.bottom"]);
    // 坑口一圈是切口
    assert.equal(countEdges(m, "cut"), 4);
    assert.equal(countEdges(m, "pocket"), 4);
  });

  it("切掉一个角：跨三个面，封闭", () => {
    const r = inScope(() => {
      const b = box("b", 1, 1, 1);
      const corner = at(box("notch", 0.5, 0.5, 0.5), local(b, { x: 0.5, y: 0.75, z: 0.5 }));
      return subtract(b, corner);
    });
    const m = assertClean(r);
    near(signedVolume(m), 1 - 0.25 * 0.25 * 0.25, 1e-12);
    assert.equal(countFaces(m, "cut"), 3);
  });

  it("一次多个工具（含一组）：每个工具的切口带各自的名字", () => {
    const r = inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const a = at(cylinder("hole_a", 0.1, 0.4, { segments: 8 }), local(plate, { x: -0.25, y: -0.1 }));
      const b = at(cylinder("hole_b", 0.1, 0.4, { segments: 8 }), local(plate, { x: 0.25, y: -0.1 }));
      const c = at(cylinder("hole_c", 0.1, 0.4, { segments: 8 }), local(plate, { z: 0.25, y: -0.1 }));
      return subtract(plate, a, [b, c]);
    });
    const m = assertClean(r);
    near(signedVolume(m), 0.2 - 3 * polyArea(8, 0.05) * 0.2, 1e-12);
    for (const n of ["hole_a", "hole_b", "hole_c"]) {
      assert.equal(countEdges(m, n), 16, n);
      assert.equal(countFaces(m, `${n}.side`), 8, n);
    }
    assert.equal(countEdges(m, "cut"), 48);
  });

  it("工具没碰到目标报 GEOM-004（切空）；把目标整个包住报 GEOM-005", () => {
    expectCode(() => inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const far = at(box("far", 0.1, 0.1, 0.1), local(plate, { x: 5 }));
      return subtract(plate, far);
    }), "GEOM-004");
    expectCode(() => inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const big = at(box("big", 2, 2, 2), local(plate, { y: -1 }));
      return subtract(plate, big);
    }), "GEOM-005");
  });

  it("目标和工具都用掉；再用报 CODE-010；传两次报 CODE-010；失败的布尔不用掉输入", () => {
    inScope(() => {
      const { plate, hole } = plateWithHoleTool();
      const r = subtract(plate, hole);
      assert.equal(plate.life.consumedBy?.op, "subtract");
      assert.equal(hole.life.consumedBy?.op, "subtract");
      assert.equal(r.life.consumedBy, null);
      expectCode(() => subtract(plate, box("x", 1, 1, 1)), "CODE-010");
      expectCode(() => subtract(r, hole), "CODE-010");
      const t = at(box("t", 0.1, 1, 0.1), local(r, { y: -0.2 }));
      expectCode(() => subtract(r, t, t), "CODE-010");
      assert.equal(r.life.consumedBy, null);
      const far = at(box("far", 0.1, 0.1, 0.1), local(r, { x: 5 }));
      expectCode(() => subtract(r, far), "GEOM-004");
      assert.equal(r.life.consumedBy, null);
      assert.equal(far.life.consumedBy, null);
    });
  });

  it("结果沿用目标的摆放、uvKey、声明", () => {
    inScope(() => {
      const plate = at(box("plate", 1, 0.2, 1), local(box("ref", 1, 1, 1), { x: 3, ry: 90 }));
      plate.decl.material = "oak_wood";
      const hole = at(cylinder("hole", 0.2, 0.4), local(plate, { y: -0.1 }));
      const r = subtract(plate, hole);
      assert.deepEqual(r.placement, plate.placement);
      assert.equal(r.uvKey, "plate");
      assert.equal(r.decl.material, "oak_wood");
      assert.notEqual(r.decl, plate.decl);
      // 工具在目标的空间里：孔在目标自己的原点上
      const m = assertClean(r);
      near(signedVolume(m), 0.2 - polyArea(24, 0.1) * 0.2, 1e-12);
      const holeFace = m.faces.filter((f) => f.names.includes("cut")).flatMap((f) => f.verts.map((v) => m.positions[v]!));
      for (const p of holeFace) near(Math.hypot(p[0], p[2]), 0.1, 1e-12, "孔壁到目标原点的距离");
    });
  });

  it("工具留下的面的 UV 不和目标的重叠", () => {
    const r = inScope(() => {
      const { plate, hole } = plateWithHoleTool();
      return subtract(plate, hole);
    });
    const m = r.mesh;
    const range = (pred: (names: readonly string[]) => boolean) => {
      let lo = Infinity, hi = -Infinity;
      for (const f of m.faces.filter((f) => pred(f.names))) for (const uv of f.uvs) { lo = Math.min(lo, uv[0]); hi = Math.max(hi, uv[0]); }
      return [lo, hi] as const;
    };
    const target = range((n) => !n.includes("cut"));
    const tool = range((n) => n.includes("cut"));
    assert.ok(tool[0] >= target[1], `工具 UV [${tool}] 应在目标 UV [${target}] 右边`);
  });
});

describe("union", () => {
  it("两块相交：普通名合在一起，各自带物体名；体积对", () => {
    const r = inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = at(box("b", 1, 1, 1), local(a, { x: 0.5, y: 0.5, z: 0.5 }));
      return union(a, b);
    });
    const m = assertClean(r);
    near(signedVolume(m), 2 - 0.125, 1e-12);
    const names = allFaceNames(m);
    for (const n of ["a.top", "b.top", "a.side", "b.side", "top", "side", "bottom"]) assert.ok(names.includes(n), n);
    assert.ok(!names.includes("cut"));
    assert.equal(r.name, "a");
  });

  it("接缝处的边叫 weld，带两侧物体名的写法（a.weld、b.weld），是硬边；按名字选得到", () => {
    const r = inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = at(box("b", 1, 1, 1), local(a, { x: 0.5, y: 0.5, z: 0.5 }));
      return union(a, b);
    });
    const m = assertClean(r);
    const seams = m.edges.filter((e) => e.names.includes("weld"));
    // b 的一角插进 a 的一角：接缝是 a 的三块面和 b 的三块面交出的六段线。
    assert.equal(seams.length, 6);
    for (const e of seams) {
      assert.ok(e.names.includes("a.weld") && e.names.includes("b.weld"), e.names.join(","));
      assert.equal(e.hard, true);
    }
    assert.equal(countEdges(m, "a.weld"), 6);
    assert.ok(!m.edges.some((e) => e.names.includes("cut")));
    // 两块不相交时没有接缝。
    const apart = inScope(() => {
      const c = box("c", 1, 1, 1);
      const d = at(box("d", 1, 1, 1), local(c, { x: 3 }));
      return union(c, d);
    });
    assert.equal(countEdges(apart.mesh, "weld"), 0);
  });

  it("不相交的两块也收成一个物体；一组也收", () => {
    const r = inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = at(box("b", 1, 1, 1), local(a, { x: 3 }));
      const c = at(box("c", 1, 1, 1), local(a, { x: -3 }));
      return union(a, [b, c]);
    });
    const m = assertClean(r);
    near(signedVolume(m), 3, 1e-12);
    assert.equal(m.faces.length, 18);
  });
});

describe("intersect", () => {
  it("留共同的部分，名字照 subtract 的规矩", () => {
    const r = inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = at(cylinder("b", 0.9, 2, { segments: 8 }), local(a, { y: -0.5 }));
      return intersect(a, b);
    });
    const m = assertClean(r);
    near(signedVolume(m), polyArea(8, 0.45), 1e-12);
    assert.equal(countFaces(m, "b.side"), 8);
    assert.ok(countFaces(m, "top") >= 1);
    assert.ok(countEdges(m, "cut") > 0);
  });

  it("没有共同部分报 GEOM-004", () => {
    expectCode(() => inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = at(box("b", 1, 1, 1), local(a, { x: 5 }));
      return intersect(a, b);
    }), "GEOM-004");
  });
});

describe("布尔的限制", () => {
  it("工具超过 64 个面报 GEOM-007", () => {
    expectCode(() => inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      return subtract(plate, at(cylinder("hole", 0.2, 0.4, { segments: 63 }), local(plate, { y: -0.1 })));
    }), "GEOM-007");
    assert.doesNotThrow(() => inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      return subtract(plate, at(cylinder("hole", 0.2, 0.4, { segments: 62 }), local(plate, { y: -0.1 })));
    }));
  });

  it("工具不是 box、cylinder、extrude 造的报 GEOM-007", () => {
    expectCode(() => inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const knob = at(revolve("knob", poly([[0, 0], [0.1, 0], [0.1, 0.4], [0, 0.4]]), { segments: 8 }), local(plate, { y: -0.1 }));
      return subtract(plate, knob);
    }), "GEOM-007");
  });

  it("目标或工具是细分结果报 GEOM-007", () => {
    inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const smooth: Solid = { ...plate, name: "smooth", createdBy: { op: "subdivide", site: null }, life: { consumedBy: null } };
      const t = at(extrude("t", poly([[0, 0], [0.1, 0], [0, 0.1]]), 0.4), local(plate, { y: -0.1 }));
      expectCode(() => subtract(smooth, t), "GEOM-007");
    });
  });

  it("一个模型第 9 次布尔报 GEOM-006；一组工具按个数算", () => {
    expectCode(() => inScope(() => {
      let plate = box("plate", 2, 0.2, 2);
      const tools: Solid[] = [];
      for (let i = 0; i < 9; i++) tools.push(at(box(`t${i}`, 0.05, 0.4, 0.05), local(plate, { x: -0.8 + i * 0.2, y: -0.1 })));
      plate = subtract(plate, tools.slice(0, 8));
      return subtract(plate, tools[8]!);
    }), "GEOM-006");
    assert.doesNotThrow(() => inScope(() => {
      const plate = box("plate", 2, 0.2, 2);
      const tools: Solid[] = [];
      for (let i = 0; i < 8; i++) tools.push(at(box(`t${i}`, 0.05, 0.4, 0.05), local(plate, { x: -0.8 + i * 0.2, y: -0.1 })));
      return subtract(plate, tools);
    }));
  });
});

describe("布尔的稳健性（曾经出过错的情况）", () => {
  it("圆角板上一圈 8 个孔：一次给齐和一次一个，结果都封闭、体积相同", () => {
    const once = inScope(() => {
      const p = extrude("p", rect(1, 1, { r: 0.1 }), 0.05);
      return subtract(p, at(cylinder("h", 0.05, 0.2), ring(8, 0.35).map((f) => f.move({ y: -0.05 }))));
    });
    const seq = inScope(() => {
      let p = extrude("p", rect(1, 1, { r: 0.1 }), 0.05);
      for (const h of at(cylinder("h", 0.05, 0.2), ring(8, 0.35).map((f) => f.move({ y: -0.05 })))) p = subtract(p, h);
      return p;
    });
    assertClean(once);
    assertClean(seq);
    near(signedVolume(once.mesh), signedVolume(seq.mesh), 1e-12);
    assert.equal(countEdges(once.mesh, "cut"), 8 * 48);
    assert.equal(countEdges(once.mesh, "h_8"), 48);
  });

  it("工具和目标的面平齐、工具之间相互重叠：仍是干净的封闭网格", () => {
    const flush = inScope(() => {
      const p = box("p", 1, 0.2, 1);
      return subtract(p, cylinder("h", 0.2, 0.2, { segments: 8 }));
    });
    near(signedVolume(assertClean(flush)), 0.2 - polyArea(8, 0.1) * 0.2, 1e-12);
    const overlap = inScope(() => {
      const p = box("p", 1, 0.2, 1);
      const a = at(cylinder("a", 0.3, 0.4, { segments: 8 }), local(p, { y: -0.1 }));
      const b = at(cylinder("b", 0.3, 0.4, { segments: 8 }), local(p, { x: 0.15, y: -0.1 }));
      return subtract(p, a, b);
    });
    assertClean(overlap);
    assert.ok(countEdges(overlap.mesh, "a") > 0 && countEdges(overlap.mesh, "b") > 0);
  });

  it("工具把目标挖出一个空腔（不碰外表面）：两层壳都在", () => {
    const r = inScope(() => {
      const p = box("p", 1, 1, 1);
      return subtract(p, at(box("void", 0.2, 0.2, 0.2), local(p, { y: 0.4 })));
    });
    near(signedVolume(assertClean(r)), 1 - 0.008, 1e-12);
    assert.equal(countFaces(r.mesh, "cut"), 6);
  });
});

describe("布尔结果固定", () => {
  it("同一段代码两次生成，摘要相同", () => {
    const make = () => inScope(() => {
      const { plate, hole } = plateWithHoleTool();
      const a = subtract(plate, hole);
      const b = at(box("b", 0.3, 0.3, 0.3), local(a, { x: 0.5, y: 0.1 }));
      return meshDigest(union(a, b).mesh);
    });
    assert.equal(make(), make());
  });

  it("结果的包围盒和目标一致（通孔不改外形）", () => {
    const r = inScope(() => {
      const { plate, hole } = plateWithHoleTool();
      return subtract(plate, hole);
    });
    const bb = bounds(r.mesh);
    nearVec(bb.min, [-0.5, 0, -0.5]);
    nearVec(bb.max, [0.5, 0.2, 0.5]);
  });
});
