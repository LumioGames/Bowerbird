// 出自 LGAsset tests/model-edit.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 传统建模的编辑操作：extrudeFaces、inset、loopCut（model/）。
// 边界清单：
//   extrudeFaces：正常往外挤、往里压；新侧墙叫标签（默认 extrude，as 可改），带物体名的写法也有；被选的面留原名；
//     竖边叫标签，挨着被选面的新边叫被选面的名字，原来的边名字不变；按方向选；Solid 进 Solid 出、ControlCage 进 ControlCage 出；
//     距离为 0 或不是有限数报 GEOM-002；往里压穿了报 MODEL-001 并写允许的最大值；
//     面名不存在报 NAME-001（带现有的名字、最接近的一个）；空的一组报 NAME-003；as 不是合法名字报 NAME-006；用掉输入。
//   inset：收出来的一圈叫标签、中间的面留原名；斜边叫标签、内圈边叫被选面的名字；宽度不是正数报 GEOM-002；
//     宽度太大报 MODEL-001 并写允许的最大值；选不到报错；用掉输入。
//   loopCut：一圈四边形面带加 count 圈线，切开的面留原名，新线叫 loop（as 可改），被切开的横边名字传下去；
//     不成一圈、不是四边形、count 不是正整数报 MODEL-002 / GEOM-002；用掉输入。
//   每个操作的结果都是封闭的流形，网格经 validateMesh 校验；每个面的 UV 从正面看不镜像（assertClosed 里顺带查）。
//   挤出以后两侧面变了的边按夹角重新定软硬（内插后往里挤，箱口那圈是硬边）；侧墙 UV 朝里朝外都不镜像、大小和三维一致。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { validateMesh } from "../../core/mesh.js";
import { extrudeFaces, inset, loopCut, cage } from "../index.js";
import { box, cylinder, inLod, lBlock } from "./fixtures.js";
import { assertClosed, assertHardByAngle, assertUvWinding, bounds, edgesNamed, expectCode, facesNamed, near } from "./fixtures.js";

describe("extrudeFaces", () => {
  it("顶面往外挤：新侧墙叫 extrude，顶面留原名并抬高，边按起名的规矩起名", () => {
    inLod(0, () => {
      const base = box("base", 1, 0.5, 0.8);
      const out = extrudeFaces(base, "top", 0.2);
      const m = out.mesh;
      validateMesh(m);
      assertClosed(m);
      assert.equal(out.kind, "solid");
      assert.equal(out.name, "base");
      assert.equal(m.faces.length, 10);
      assert.equal(m.positions.length, 12);
      assert.equal(facesNamed(m, "extrude"), 4);
      assert.equal(facesNamed(m, "base.extrude"), 4);
      assert.equal(facesNamed(m, "top"), 1);
      assert.equal(facesNamed(m, "side"), 4);
      // 竖边 4 条叫 extrude；顶面一圈新边叫 top；原来挨着顶的 4 条还叫 top。
      assert.equal(edgesNamed(m, "extrude"), 4);
      assert.equal(edgesNamed(m, "top"), 8);
      assert.equal(edgesNamed(m, "side"), 4);
      near(bounds(m).max[1], 0.7);
      const top = m.faces.find((f) => f.names.includes("top"))!;
      for (const v of top.verts) near(m.positions[v]![1], 0.7);
    });
  });

  it("as 改标签；按方向选面", () => {
    inLod(0, () => {
      const out = extrudeFaces(box("base", 1, 0.5, 0.8), "+X", 0.1, { as: "knob" });
      assert.equal(facesNamed(out.mesh, "knob"), 4);
      assert.equal(facesNamed(out.mesh, "base.knob"), 4);
      assert.equal(facesNamed(out.mesh, "extrude"), 0);
      near(bounds(out.mesh).max[0], 0.6);
      assertClosed(out.mesh);
    });
  });

  it("往里压：内插后中间的顶面往下压出箱膛，竖边叫 well", () => {
    inLod(0, () => {
      let base = box("base", 0.8, 0.36, 0.5);
      base = inset(base, "top", 0.03, { as: "rim" });
      base = extrudeFaces(base, "top", -(0.36 - 0.03), { as: "well" });
      const m = base.mesh;
      validateMesh(m);
      assertClosed(m);
      assert.equal(facesNamed(m, "well"), 4);
      assert.equal(facesNamed(m, "rim"), 4);
      assert.equal(facesNamed(m, "top"), 1);
      assert.equal(edgesNamed(m, "well"), 4);
      assert.equal(edgesNamed(m, "side"), 4);
      const top = m.faces.find((f) => f.names.includes("top"))!;
      for (const v of top.verts) near(m.positions[v]![1], 0.03, 1e-12);
    });
  });

  it("L 形块的顶面往外挤，凹角也封闭", () => {
    inLod(0, () => {
      const out = extrudeFaces(lBlock("block", 1, 0.4, 1), "top", 0.1);
      assertClosed(out.mesh);
      assert.equal(facesNamed(out.mesh, "extrude"), 6);
    });
  });

  it("相邻的两块面一起挤：只在外圈起墙，两块面各自沿法线走出 distance", () => {
    inLod(0, () => {
      const out = extrudeFaces(box("base", 1, 1, 1), ["top", "+X"], 0.1);
      assertClosed(out.mesh);
      // 外圈 6 条边各起一面墙。
      assert.equal(facesNamed(out.mesh, "extrude"), 6);
      const b = bounds(out.mesh);
      near(b.max[1], 1.1);
      near(b.max[0], 0.6);
    });
  });

  it("ControlCage 进 ControlCage 出", () => {
    inLod(0, () => {
      const c = cage(cylinder("cup", 0.2, 0.3, 8));
      const out = extrudeFaces(c, "top", 0.05);
      assert.equal(out.kind, "cage");
      assert.equal(facesNamed(out.mesh, "extrude"), 8);
    });
  });

  it("距离为 0 或不是有限数报 GEOM-002", () => {
    inLod(0, () => {
      expectCode(() => extrudeFaces(box("a", 1, 1, 1), "top", 0), "GEOM-002");
      expectCode(() => extrudeFaces(box("b", 1, 1, 1), "top", Number.NaN), "GEOM-002");
    });
  });

  it("往里压穿了报 MODEL-001，写着允许的最大值", () => {
    inLod(0, () => {
      const e = expectCode(() => extrudeFaces(box("a", 1, 0.5, 1), "top", -0.6), "MODEL-001");
      assert.ok(e.allowed !== undefined && e.allowed.includes("0.5"), e.message);
    });
  });

  it("面名不存在报 NAME-001，列出现有的面名和最接近的一个", () => {
    inLod(0, () => {
      const e = expectCode(() => extrudeFaces(box("base", 1, 1, 1), "tops", 0.1), "NAME-001");
      assert.ok(e.validNames!.includes("top") && e.validNames!.includes("side"), e.message);
      assert.equal(e.closest, "top");
      assert.equal(e.object, "base");
      assert.ok(e.step !== undefined && e.step.startsWith("extrudeFaces(base"), e.message);
    });
  });

  it("空的一组报 NAME-003", () => {
    inLod(0, () => {
      expectCode(() => extrudeFaces(box("base", 1, 1, 1), [], 0.1), "NAME-003");
    });
  });

  it("as 不是小写英文加下划线报 NAME-006", () => {
    inLod(0, () => {
      expectCode(() => extrudeFaces(box("base", 1, 1, 1), "top", 0.1, { as: "Bad Name" }), "NAME-006");
    });
  });

  it("用掉输入：再用原物体报 CODE-010；出错时不用掉", () => {
    inLod(0, () => {
      const base = box("base", 1, 1, 1);
      expectCode(() => extrudeFaces(base, "nope", 0.1), "NAME-001");
      assert.equal(base.life.consumedBy, null);
      const out = extrudeFaces(base, "top", 0.1);
      assert.equal((base.life as { consumedBy: { op: string } | null }).consumedBy?.op, "extrudeFaces");
      expectCode(() => extrudeFaces(base, "top", 0.1), "CODE-010");
      assert.equal(out.life.consumedBy, null);
    });
  });
});

// 挤出以后，两侧面因为这一步变了的边要按夹角重新定软硬；侧墙的 UV 朝里朝外都不镜像。
describe("extrudeFaces：软硬和 UV 绕向", () => {
  it("内插后往里挤：箱口那圈边（rim 和 well 之间，90°）是硬边，别的边按夹角", () => {
    inLod(0, () => {
      let base = box("base", 0.8, 0.36, 0.5);
      base = inset(base, "top", 0.03, { as: "rim" });
      assertHardByAngle(base.mesh);
      base = extrudeFaces(base, "top", -0.2, { as: "well" });
      const m = base.mesh;
      const rimWell = m.edges.filter((e) => {
        const owners = m.faces.filter((f) => f.verts.includes(e.a) && f.verts.includes(e.b));
        return owners.some((f) => f.names.includes("rim")) && owners.some((f) => f.names.includes("well"));
      });
      assert.equal(rimWell.length, 4);
      assert.ok(rimWell.every((e) => e.hard), "箱口那圈边应该是硬边");
      assertHardByAngle(m);
    });
  });

  it("往外挤：顶面原来的棱两侧都换了面，也按夹角重新定", () => {
    inLod(0, () => {
      let base = inset(box("base", 1, 1, 1), "top", 0.1);
      base = extrudeFaces(base, "top", 0.2);
      assertHardByAngle(base.mesh);
    });
  });

  it("侧墙的 UV 从正面看不镜像：往外挤、往里挤都一样", () => {
    for (const d of [0.2, -0.2]) {
      inLod(0, () => {
        const out = extrudeFaces(inset(box(`b${d > 0 ? 1 : 2}`, 1, 0.5, 0.8), "top", 0.1), "top", d);
        assertUvWinding(out.mesh);
        // 墙在 UV 里和三维里一样大（单位米）。
        for (const f of out.mesh.faces.filter((x) => x.names.includes("extrude"))) {
          let a = 0;
          for (let k = 0; k < 4; k++) a += f.uvs[k]![0] * f.uvs[(k + 1) % 4]![1] - f.uvs[(k + 1) % 4]![0] * f.uvs[k]![1];
          const p = f.verts.map((v) => out.mesh.positions[v]!);
          const len = Math.hypot(p[1]![0] - p[0]![0], p[1]![2] - p[0]![2]);
          near(a / 2, len * 0.2, 1e-12, "墙的 UV 面积");
        }
      });
    }
  });
});

describe("inset", () => {
  it("顶面向内收一圈：一圈叫 inset，中间留 top；斜边叫 inset，内圈边叫 top", () => {
    inLod(0, () => {
      const out = inset(box("base", 1, 0.5, 0.8), "top", 0.1);
      assertHardByAngle(out.mesh);
      const m = out.mesh;
      validateMesh(m);
      assertClosed(m);
      assert.equal(m.faces.length, 10);
      assert.equal(facesNamed(m, "inset"), 4);
      assert.equal(facesNamed(m, "base.inset"), 4);
      assert.equal(facesNamed(m, "top"), 1);
      assert.equal(edgesNamed(m, "inset"), 4);
      assert.equal(edgesNamed(m, "top"), 8);
      const top = m.faces.find((f) => f.names.includes("top"))!;
      const xs = top.verts.map((v) => m.positions[v]![0]);
      const zs = top.verts.map((v) => m.positions[v]![2]);
      near(Math.max(...xs), 0.4);
      near(Math.max(...zs), 0.3);
      for (const v of top.verts) near(m.positions[v]![1], 0.5);
    });
  });

  it("as 改标签；L 形块的凹角也能收", () => {
    inLod(0, () => {
      const out = inset(lBlock("block", 1, 0.4, 1), "top", 0.05, { as: "rim" });
      assertClosed(out.mesh);
      assert.equal(facesNamed(out.mesh, "rim"), 6);
    });
  });

  it("宽度不是正数报 GEOM-002；太大报 MODEL-001 并写允许的最大值", () => {
    inLod(0, () => {
      expectCode(() => inset(box("a", 1, 1, 0.8), "top", 0), "GEOM-002");
      expectCode(() => inset(box("b", 1, 1, 0.8), "top", -0.1), "GEOM-002");
      const e = expectCode(() => inset(box("c", 1, 1, 0.8), "top", 0.4), "MODEL-001");
      assert.ok(e.allowed !== undefined && e.allowed.includes("0.4"), e.message);
    });
  });

  it("面名不存在报 NAME-001；用掉输入", () => {
    inLod(0, () => {
      const base = box("base", 1, 1, 1);
      const e = expectCode(() => inset(base, "topp", 0.1), "NAME-001");
      assert.equal(e.closest, "top");
      inset(base, "top", 0.1);
      expectCode(() => inset(base, "top", 0.1), "CODE-010");
    });
  });
});

describe("loopCut", () => {
  it("方盒四周加一圈线：切开的面留 side，新线叫 loop，竖边一分为二还叫 side", () => {
    inLod(0, () => {
      const out = loopCut(box("base", 1, 1, 1), "side");
      assertHardByAngle(out.mesh);
      const m = out.mesh;
      validateMesh(m);
      assertClosed(m);
      assert.equal(m.faces.length, 10);
      assert.equal(m.positions.length, 12);
      assert.equal(facesNamed(m, "side"), 8);
      assert.equal(edgesNamed(m, "loop"), 4);
      assert.equal(edgesNamed(m, "base.loop"), 4);
      assert.equal(edgesNamed(m, "side"), 8);
      assert.equal(edgesNamed(m, "top"), 4);
      // 新线在半高处。
      for (const e of m.edges.filter((x) => x.names.includes("loop"))) {
        near(m.positions[e.a]![1], 0.5);
        near(m.positions[e.b]![1], 0.5);
      }
    });
  });

  it("count 2、as 改标签；柱子侧面一圈", () => {
    inLod(0, () => {
      const out = loopCut(cylinder("cup", 0.2, 0.3, 8), "side", { count: 2, as: "ring" });
      assertClosed(out.mesh);
      assert.equal(facesNamed(out.mesh, "side"), 24);
      assert.equal(edgesNamed(out.mesh, "ring"), 16);
      assert.equal(edgesNamed(out.mesh, "loop"), 0);
    });
  });

  it("选的面连不成一圈四边形面带报 MODEL-002", () => {
    inLod(0, () => {
      expectCode(() => loopCut(box("a", 1, 1, 1), "top"), "MODEL-002");
      expectCode(() => loopCut(box("b", 1, 1, 1), ["side", "top"]), "MODEL-002");
      // 柱子的顶面是八边形。
      expectCode(() => loopCut(cylinder("c", 1, 1, 8), "top"), "MODEL-002");
    });
  });

  it("count 不是正整数报 GEOM-002；面名不存在报 NAME-001；用掉输入", () => {
    inLod(0, () => {
      expectCode(() => loopCut(box("a", 1, 1, 1), "side", { count: 0 }), "GEOM-002");
      expectCode(() => loopCut(box("b", 1, 1, 1), "side", { count: 1.5 }), "GEOM-002");
      const base = box("base", 1, 1, 1);
      expectCode(() => loopCut(base, "sides"), "NAME-001");
      loopCut(base, "side");
      expectCode(() => loopCut(base, "side"), "CODE-010");
    });
  });
});
