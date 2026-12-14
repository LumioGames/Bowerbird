// 出自 LGAsset tests/model-cage.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 控制笼和细分：cage、pull、crease、subdivide（model/），以及整组操作的结果固定。
// 边界清单：
//   cage：网格和名字不变，变成 ControlCage；点数超过 64 报 MODEL-003；
//     控制笼上的编辑把点数做超了也报 MODEL-003；收 ControlCage 报 MODEL-004；用掉输入。
//   pull：平移选中面上的点、以这块面的中心缩放，名字不变；收 Solid 报 MODEL-004；scale 不是正数、什么都没写、
//     又写平移又写缩放报 GEOM-002；面名不存在报 NAME-001；用掉输入。
//   crease：只改选中的边的硬度；硬度不在 0 到 1 报 MODEL-005；收 Solid 报 MODEL-004；边名不存在报 NAME-002；用掉输入。
//   subdivide：细分两级，立方体的面数 96；面名、边名传下去；结果是 Solid；
//     硬度 1 的边细分后仍是硬边、位置不收缩；没设硬度的立方体细分后收进去；收 Solid 报 MODEL-004；用掉输入。
//   火把头那一串（cage → loopCut → pull scale → subdivide）走得通，面数 320。
//   细分的结果经 bevel、inset、extrudeFaces、loopCut、at、copy、mirror 以后仍带「来自细分」的标记，做布尔报 GEOM-007。
//   两次生成摘要相同：同一进程里两遍 meshDigest 相同。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { meshDigest } from "../../core/digest.js";
import { validateMesh } from "../../core/mesh.js";
import type { ControlCage, Solid } from "../../types.js";
import { bevel, cage, crease, extrudeFaces, inset, loopCut, pull, subdivide, modelOps } from "../index.js";
import { at, box as geomBox, copy, local, mirror, subtract } from "../../geom/index.js";
import { box, cylinder, inLod } from "./fixtures.js";
import { assertClosed, bounds, edgesNamed, expectCode, facesNamed, near } from "./fixtures.js";

describe("cage", () => {
  it("网格、名字都不变，变成 ControlCage；用掉输入", () => {
    inLod(0, () => {
      const cup = cylinder("cup", 0.2, 0.3, 8);
      const before = meshDigest(cup.mesh);
      const c = cage(cup);
      assert.equal(c.kind, "cage");
      assert.equal(c.name, "cup");
      assert.equal(c.uvKey, "cup");
      assert.equal(meshDigest(c.mesh), before);
      expectCode(() => cage(cup), "CODE-010");
    });
  });

  it("点数超过 64 报 MODEL-003；64 个正好可以", () => {
    inLod(0, () => {
      cage(cylinder("ok", 0.2, 0.3, 32));
      const e = expectCode(() => cage(cylinder("big", 0.2, 0.3, 33)), "MODEL-003");
      assert.ok(String(e.actual).includes("66"), e.message);
    });
  });

  it("控制笼上的编辑把点数做超了报 MODEL-003", () => {
    inLod(0, () => {
      const c = cage(cylinder("cup", 0.2, 0.3, 16));
      const ok = loopCut(c, "side", { count: 1 });
      assert.equal(ok.mesh.positions.length, 48);
      const full = extrudeFaces(ok, "top", 0.05);
      assert.equal(full.mesh.positions.length, 64);
      const e = expectCode(() => extrudeFaces(full, "top", 0.05), "MODEL-003");
      assert.ok(String(e.actual).includes("80"), e.message);
    });
  });

  it("收 ControlCage 报 MODEL-004", () => {
    inLod(0, () => {
      const c = cage(box("base", 1, 1, 1));
      expectCode(() => cage(c as unknown as Solid), "MODEL-004");
    });
  });
});

describe("pull", () => {
  it("平移选中面上的点，名字不变", () => {
    inLod(0, () => {
      const c = pull(cage(box("base", 1, 1, 1)), "top", { y: 0.2, x: 0.1 });
      assert.equal(c.kind, "cage");
      const top = c.mesh.faces.find((f) => f.names.includes("top"))!;
      for (const v of top.verts) near(c.mesh.positions[v]![1], 1.2);
      near(bounds(c.mesh).max[0], 0.6);
      near(bounds(c.mesh).min[0], -0.5);
      assert.equal(facesNamed(c.mesh, "top"), 1);
      assert.equal(edgesNamed(c.mesh, "side"), 4);
    });
  });

  it("以这块面的中心缩放", () => {
    inLod(0, () => {
      const c = pull(cage(cylinder("cup", 0.2, 0.3, 8)), "top", { scale: 1.4 });
      const top = c.mesh.faces.find((f) => f.names.includes("top"))!;
      for (const v of top.verts) {
        const p = c.mesh.positions[v]!;
        near(Math.hypot(p[0], p[2]), 0.14, 1e-12);
        near(p[1], 0.3);
      }
      const bottom = c.mesh.faces.find((f) => f.names.includes("bottom"))!;
      for (const v of bottom.verts) near(Math.hypot(c.mesh.positions[v]![0], c.mesh.positions[v]![2]), 0.1, 1e-12);
    });
  });

  it("收 Solid 报 MODEL-004", () => {
    inLod(0, () => {
      expectCode(() => pull(box("base", 1, 1, 1) as unknown as ControlCage, "top", { y: 1 }), "MODEL-004");
    });
  });

  it("推法不合法报 GEOM-002；面名不存在报 NAME-001；用掉输入", () => {
    inLod(0, () => {
      expectCode(() => pull(cage(box("a", 1, 1, 1)), "top", { scale: 0 }), "GEOM-002");
      expectCode(() => pull(cage(box("b", 1, 1, 1)), "top", {}), "GEOM-002");
      expectCode(() => pull(cage(box("c", 1, 1, 1)), "top", { x: 1, scale: 2 } as unknown as { scale: number }), "GEOM-002");
      expectCode(() => pull(cage(box("d", 1, 1, 1)), "top", { y: Number.POSITIVE_INFINITY }), "GEOM-002");
      const c = cage(box("e", 1, 1, 1));
      expectCode(() => pull(c, "tpo", { y: 1 }), "NAME-001");
      pull(c, "top", { y: 1 });
      expectCode(() => pull(c, "top", { y: 1 }), "CODE-010");
    });
  });
});

describe("crease", () => {
  it("只改选中的边的硬度", () => {
    inLod(0, () => {
      const c = crease(cage(box("base", 1, 1, 1)), "top", 0.75);
      for (const e of c.mesh.edges) assert.equal(e.crease, e.names.includes("top") ? 0.75 : 0);
      validateMesh(c.mesh);
    });
  });

  it("硬度不在 0 到 1 报 MODEL-005；收 Solid 报 MODEL-004；边名不存在报 NAME-002；用掉输入", () => {
    inLod(0, () => {
      expectCode(() => crease(cage(box("a", 1, 1, 1)), "top", 1.5), "MODEL-005");
      expectCode(() => crease(cage(box("b", 1, 1, 1)), "top", -0.1), "MODEL-005");
      expectCode(() => crease(cage(box("c", 1, 1, 1)), "top", Number.NaN), "MODEL-005");
      expectCode(() => crease(box("d", 1, 1, 1) as unknown as ControlCage, "top", 1), "MODEL-004");
      const c = cage(box("e", 1, 1, 1));
      const e = expectCode(() => crease(c, "tops", 1), "NAME-002");
      assert.equal(e.closest, "top");
      crease(c, "top", 1);
      expectCode(() => crease(c, "top", 1), "CODE-010");
    });
  });
});

describe("subdivide", () => {
  it("细分两级：立方体 96 面", () => {
    assert.equal(inLod(0, () => subdivide(cage(box("base", 1, 1, 1))).mesh.faces.length), 96);
  });

  it("面名、边名传下去；结果是 Solid；网格合法且封闭", () => {
    inLod(0, () => {
      const s = subdivide(cage(box("base", 1, 1, 1)));
      validateMesh(s.mesh);
      assertClosed(s.mesh);
      assert.equal(s.kind, "solid");
      assert.equal(s.name, "base");
      assert.equal(facesNamed(s.mesh, "top"), 16);
      assert.equal(facesNamed(s.mesh, "base.top"), 16);
      assert.equal(facesNamed(s.mesh, "side"), 64);
      assert.equal(edgesNamed(s.mesh, "top"), 16);
      assert.equal(edgesNamed(s.mesh, "side"), 16);
      assert.ok(s.mesh.edges.every((e) => e.crease === 0));
    });
  });

  it("没设硬度的立方体细分后收进去；硬度 1 的边仍是硬边、位置不收缩", () => {
    inLod(0, () => {
      const soft = subdivide(cage(box("soft", 1, 1, 1)));
      assert.ok(bounds(soft.mesh).max[1] < 0.99);
      assert.ok(soft.mesh.edges.every((e) => !e.hard));
      const hard = subdivide(crease(cage(box("hard", 1, 1, 1)), ["top", "bottom", "side"], 1));
      const b = bounds(hard.mesh);
      near(b.max[1], 1);
      near(b.min[1], 0);
      near(b.max[0], 0.5);
      assert.equal(hard.mesh.edges.filter((e) => e.hard).length, 48);
      assert.ok(hard.mesh.edges.filter((e) => e.hard).every((e) => e.names.length > 0));
    });
  });

  it("收 Solid 报 MODEL-004；用掉输入", () => {
    inLod(0, () => {
      expectCode(() => subdivide(box("a", 1, 1, 1) as unknown as ControlCage), "MODEL-004");
      const c = cage(box("b", 1, 1, 1));
      subdivide(c);
      expectCode(() => subdivide(c), "CODE-010");
    });
  });

  it("火把头：cage → loopCut → pull scale → subdivide，面数 320", () => {
    inLod(0, () => {
      let cup = cage(cylinder("cup", 0.2, 0.3, 8));
      cup = loopCut(cup, "side", { count: 1 });
      cup = pull(cup, "top", { scale: 1.4 });
      const head = subdivide(cup);
      assertClosed(head.mesh);
      assert.equal(head.mesh.faces.length, 320);
      assert.ok(facesNamed(head.mesh, "top") > 0);
      assert.ok(edgesNamed(head.mesh, "loop") > 0);
    });
  });
});

// 细分的结果再编辑、摆放、复制、镜像以后，仍带「来自细分」的标记，拿去做布尔照旧报 GEOM-007（LGAsset 修过的问题）。
describe("细分结果编辑以后仍不许做布尔", () => {
  it("subdivide → bevel → subtract：报 GEOM-007", () => {
    inLod(0, () => {
      const blob = subdivide(crease(cage(box("blob", 1, 1, 1)), ["top", "bottom", "side"], 1));
      const edited = bevel(blob, "top", 0.05);
      const e = expectCode(() => subtract(edited, geomBox("tool", 0.2, 0.2, 0.2)), "GEOM-007");
      assert.ok(e.message.includes("细分"), e.message);
    });
  });

  it("经 inset、extrudeFaces、loopCut、at、copy、mirror 一路传下去，每一步的结果做布尔都报 GEOM-007", () => {
    // 用内部最粗的一档（细分 0 级）：网格还是方盒，loopCut 能在四周的面带上加线。这里只查标记传下去，不查档位本身。
    inLod(2, () => {
      let cur: Solid = subdivide(cage(box("blob", 1, 1, 1)));
      const steps: [string, (s: Solid) => Solid][] = [
        ["inset", (s) => inset(s, "top", 0.1)],
        ["extrude", (s) => extrudeFaces(s, "top", 0.1)],
        ["loop", (s) => loopCut(s, "side")],
        ["bevel", (s) => bevel(s, "bottom", 0.05)],
        ["at", (s) => at(s, local(s, { y: 1 }))],
        ["copy", (s) => copy(s, "blob_copy")],
        ["mirror", (s) => mirror(s, "x")],
      ];
      for (const [name, step] of steps) {
        cur = step(cur);
        expectCode(() => subtract(copy(cur, `probe_${name}`), geomBox(`tool_${name}`, 0.2, 0.2, 0.2)), "GEOM-007");
      }
      // 不是细分来的：方盒倒角以后做布尔的目标照常可以。
      const plain = bevel(box("plain", 1, 1, 1), "top", 0.05);
      assert.doesNotThrow(() => subtract(plain, geomBox("hole", 0.2, 2, 0.2)));
    });
  });
});

describe("结果固定", () => {
  it("modelOps 对象带全部 8 个操作", () => {
    assert.deepEqual(Object.keys(modelOps).sort(), ["bevel", "cage", "crease", "extrudeFaces", "inset", "loopCut", "pull", "subdivide"]);
  });

  it("同一进程里两遍生成，meshDigest 相同", () => {
    const run = () =>
      inLod(0, () => {
        let cup = cage(cylinder("cup", 0.2, 0.3, 8));
        cup = loopCut(cup, "side");
        cup = crease(cup, "bottom", 1);
        cup = pull(cup, "top", { scale: 1.4 });
        return meshDigest(subdivide(cup).mesh);
      });
    assert.equal(run(), run());
  });

});
