// 出自 LGAsset tests/model-bevel.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 倒角 bevel（model/）。
// 边界清单：
//   倒一条边、一圈边、全部 12 条边，段数 1 和多段；被倒掉的边名字消失，倒角面和带两侧的边叫标签（默认 bevel，as 可改）；
//   没倒的边缩短后名字不变；结果是封闭的流形；倒角宽度准确（方盒的直角棱）；
//   段数照写的；
//   边名不存在报 NAME-002 并列出现有的边名、给出最接近的一个；空的一组报 NAME-003；
//   宽度不是正数、segments 不是正整数报 GEOM-002；宽度太大报 MODEL-001 并写允许的最大值；
//   宝箱箱体那三步（inset、extrudeFaces、bevel side）走得通，箱膛的竖边 well 不受影响；用掉输入。
//   倒角边的端点上还连着不倒的边（只倒相邻的两条顶边；内插后倒竖边，顶角连着斜边；内插后倒相邻两条顶边）：
//     原来的角点不留，不补和旁边重叠的面；段数 1 时每块面都是平的。
//   每个倒角用例都过 assertSound：封闭、每条边正好两个朝向相反的面、没有面积为 0 的面、没有背靠背重叠的面。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { mapEdgeNames, validateMesh } from "../../core/mesh.js";
import type { MeshData, Solid } from "../../types.js";
import { extrude, poly } from "../../geom/index.js";
import { triangulateFace } from "../../assembly/triangulate.js";
import { bevel, cage, extrudeFaces, inset } from "../index.js";
import { box, boxFrontRight, cylinder, inLod } from "./fixtures.js";
import { assertPlanar } from "../../geom/__tests__/helpers.js";
import { assertHardByAngle, assertSound, bounds, edgesNamed, expectCode, facesNamed, near } from "./fixtures.js";

describe("bevel", () => {
  it("方盒的四条竖边倒角一段：4 条倒角带，顶面变八边形，side 边消失", () => {
    inLod(0, () => {
      const out = bevel(box("base", 1, 0.5, 0.8), "side", 0.05);
      assertHardByAngle(out.mesh);
      const m = out.mesh;
      validateMesh(m);
      assertSound(m);
      assert.equal(m.faces.length, 10);
      assert.equal(m.positions.length, 16);
      assert.equal(facesNamed(m, "bevel"), 4);
      assert.equal(facesNamed(m, "base.bevel"), 4);
      assert.equal(edgesNamed(m, "side"), 0);
      // 带两侧 8 条、两头 8 条。
      assert.equal(edgesNamed(m, "bevel"), 16);
      assert.equal(edgesNamed(m, "top"), 4);
      assert.equal(edgesNamed(m, "bottom"), 4);
      const top = m.faces.find((f) => f.names.includes("top"))!;
      assert.equal(top.verts.length, 8);
      // 包围盒不变，棱上各切掉 0.05。
      const b = bounds(m);
      near(b.max[0], 0.5);
      near(b.max[2], 0.4);
      const corner = top.verts.map((v) => m.positions[v]!).filter((p) => Math.abs(p[2] - 0.4) < 1e-9);
      assert.equal(corner.length, 2);
      near(Math.max(...corner.map((p) => p[0])), 0.45);
    });
  });

  it("as 改标签；倒一圈顶边，相邻两条倒角带在角上斜接", () => {
    inLod(0, () => {
      const out = bevel(box("base", 1, 1, 1), "top", 0.1, { as: "chamfer" });
      assertSound(out.mesh);
      assert.equal(facesNamed(out.mesh, "chamfer"), 4);
      assert.equal(facesNamed(out.mesh, "bevel"), 0);
      assert.equal(edgesNamed(out.mesh, "top"), 0);
      assert.equal(out.mesh.faces.length, 10);
    });
  });

  it("12 条边全倒：一段时角上补三角形，两段时角上补成一圈", () => {
    inLod(0, () => {
      const one = bevel(box("a", 1, 1, 1), ["top", "bottom", "side"], 0.1);
      assertSound(one.mesh);
      assert.equal(one.mesh.faces.length, 6 + 12 + 8);
      const two = bevel(box("b", 1, 1, 1), ["top", "bottom", "side"], 0.1, { segments: 2 });
      assertSound(two.mesh);
      validateMesh(two.mesh);
      assert.equal(facesNamed(two.mesh, "bevel"), 24 + 8 * 6);
      const b = bounds(two.mesh);
      near(b.max[0], 0.5);
      near(b.min[1], 0);
    });
  });

  it("多段倒角是圆弧：中间的点到圆心的距离等于宽度", () => {
    inLod(0, () => {
      const out = bevel(box("base", 1, 1, 1), "side", 0.1, { segments: 4 });
      assertSound(out.mesh);
      assert.equal(facesNamed(out.mesh, "bevel"), 16);
      // +X+Z 那条竖棱：圆心在 (0.4, y, 0.4)。
      const pts = out.mesh.positions.filter((p) => p[0] > 0.39 && p[2] > 0.39);
      assert.ok(pts.length >= 10);
      for (const p of pts) {
        const r = Math.hypot(p[0] - 0.4, p[2] - 0.4);
        near(r, 0.1, 1e-9, `点 ${p.join(",")} 到圆心的距离`);
      }
    });
  });

  it("宝箱箱体：inset → extrudeFaces → bevel side，箱膛竖边 well 不动", () => {
    inLod(0, () => {
      let base = box("base", 0.8, 0.36, 0.5);
      base = inset(base, "top", 0.03, { as: "rim" });
      base = extrudeFaces(base, "top", -(0.36 - 0.03), { as: "well" });
      base = bevel(base, "side", 0.008);
      const m = base.mesh;
      validateMesh(m);
      assertSound(m);
      assert.equal(edgesNamed(m, "side"), 0);
      assert.equal(edgesNamed(m, "well"), 4);
      assert.equal(facesNamed(m, "well"), 4);
      assert.ok(facesNamed(m, "bevel") >= 4);
    });
  });

  it("多段倒角时挨着倒角带一头的面沿圆弧走：顶面的角变圆，箱体三段倒角仍封闭", () => {
    inLod(0, () => {
      const out = bevel(box("a", 1, 1, 1), "side", 0.1, { segments: 3 });
      assertSound(out.mesh);
      assert.equal(out.mesh.faces.length, 6 + 12);
      const top = out.mesh.faces.find((f) => f.names.includes("top"))!;
      assert.equal(top.verts.length, 16);
      let base = box("base", 0.8, 0.36, 0.5);
      base = inset(base, "top", 0.03, { as: "rim" });
      base = extrudeFaces(base, "top", -(0.36 - 0.03), { as: "well" });
      base = bevel(base, "side", 0.008, { segments: 3 });
      validateMesh(base.mesh);
      assertSound(base.mesh);
    });
  });

  it("ControlCage 上也能倒角，柱子的棱（top 一圈）", () => {
    inLod(0, () => {
      const out = bevel(cage(cylinder("cup", 0.2, 0.3, 8)), "top", 0.01);
      assert.equal(out.kind, "cage");
      assertSound(out.mesh);
      assert.equal(facesNamed(out.mesh, "bevel"), 8);
    });
  });

  it("边名不存在报 NAME-002，列出现有的边名，给出最接近的一个", () => {
    inLod(0, () => {
      const e = expectCode(() => bevel(box("base", 1, 1, 1), "sides", 0.1), "NAME-002");
      assert.deepEqual([...e.validNames!].filter((n) => !n.includes(".")), ["bottom", "side", "top"]);
      assert.equal(e.closest, "side");
      assert.ok(e.message.includes("是不是想写 side"), e.message);
      assert.ok(e.step !== undefined && e.step.includes("bevel(base"), e.message);
    });
  });

  it("空的一组报 NAME-003", () => {
    inLod(0, () => {
      expectCode(() => bevel(box("base", 1, 1, 1), [], 0.1), "NAME-003");
    });
  });

  it("宽度、段数不合法报 GEOM-002；宽度太大报 MODEL-001 并写允许的最大值", () => {
    inLod(0, () => {
      expectCode(() => bevel(box("a", 1, 1, 1), "side", 0), "GEOM-002");
      expectCode(() => bevel(box("b", 1, 1, 1), "side", 0.1, { segments: 0 }), "GEOM-002");
      expectCode(() => bevel(box("c", 1, 1, 1), "side", 0.1, { segments: 2.5 }), "GEOM-002");
      const e = expectCode(() => bevel(box("d", 1, 1, 0.6), "side", 0.3), "MODEL-001");
      assert.ok(e.allowed !== undefined && e.allowed.includes("0.3"), e.message);
    });
  });

  it("用掉输入", () => {
    inLod(0, () => {
      const base = box("base", 1, 1, 1);
      bevel(base, "side", 0.1);
      expectCode(() => bevel(base, "side", 0.1), "CODE-010");
    });
  });
});

// 多段倒角的角块和端头的面（LGAsset 修过的问题）：
//   方盒一个角三条边同宽三段倒圆：角上补的曲面片（照 Blender 角上的「顶点网格」：按段数细分的格子）上的点都在倒圆的球面上
//   （球心在角往里各退一个宽度，半径是宽度），差不到 0.1 毫米；挨着倒角带的原来那几块平面三角化以后仍共面（法线夹角不到 0.01°）。
//   倒角边和端头那块面不垂直（平行四边形柱子的一条顶边）：多段时端头的面沿圆弧走，仍落在原来的平面上。
describe("bevel：多段倒角的角块和端头的面", () => {
  // 方盒 (+X, 顶, +Z) 那个角上的三条边各起一个名字：顶面前边 front、顶面右边 right、竖边 post。
  function cornerBox(name: string): Solid {
    const b = box(name, 1, 1, 1);
    const m = b.mesh;
    const mesh = mapEdgeNames(m, (names, e) => {
      const pa = m.positions[e.a]!;
      const pb = m.positions[e.b]!;
      const on = (i: number, v: number) => pa[i] === v && pb[i] === v;
      if (on(1, 1) && on(2, 0.5)) return [...names, "front", `${name}.front`];
      if (on(1, 1) && on(0, 0.5)) return [...names, "right", `${name}.right`];
      if (on(0, 0.5) && on(2, 0.5)) return [...names, "post", `${name}.post`];
      return names;
    });
    return { ...b, mesh };
  }
  // 不是倒角面的每块面：三角化以后每个三角形的法线和原来的平面法线的夹角（度）的最大值。
  function worstTilt(mesh: MeshData, expected: (fi: number) => readonly [number, number, number]): number {
    let worst = 0;
    mesh.faces.forEach((f, fi) => {
      if (f.names.includes("bevel")) return;
      const n0 = expected(fi);
      const tris = triangulateFace(mesh, f, "test", fi);
      for (let t = 0; t < tris.length; t += 3) {
        const a = mesh.positions[f.verts[tris[t]!]!]!;
        const b = mesh.positions[f.verts[tris[t + 1]!]!]!;
        const c = mesh.positions[f.verts[tris[t + 2]!]!]!;
        const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
        const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
        const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
        const len = Math.hypot(n[0]!, n[1]!, n[2]!);
        const cos = (n[0]! * n0[0] + n[1]! * n0[1] + n[2]! * n0[2]) / len / Math.hypot(n0[0], n0[1], n0[2]);
        worst = Math.max(worst, (Math.acos(Math.min(1, cos)) * 180) / Math.PI);
      }
    });
    return worst;
  }

  it("方盒一个角三条边同宽三段倒圆：角块上的点到球心的距离差不到 0.1 毫米；挨着倒角带的原来的平面仍共面（不到 0.01°）", () => {
    inLod(0, () => {
      const before = cornerBox("a");
      const normals = before.mesh.faces.map((f) => {
        const p = f.verts.map((v) => before.mesh.positions[v]!);
        const u = [p[1]![0] - p[0]![0], p[1]![1] - p[0]![1], p[1]![2] - p[0]![2]];
        const v = [p[2]![0] - p[0]![0], p[2]![1] - p[0]![1], p[2]![2] - p[0]![2]];
        return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!] as const;
      });
      const out = bevel(before, ["front", "right", "post"], 0.1, { segments: 3 });
      const m = out.mesh;
      assertSound(m);
      validateMesh(m);
      // 球心 (0.4, 0.9, 0.4)、半径 0.1：角上那一块（三个坐标都不小于球心的）里的点都在球面上：
      // 三个角点、三条圆弧中间各 2 个点、角块里面 3 个点。
      const corner = m.positions.filter((p) => p[0] > 0.4 - 1e-9 && p[1] > 0.9 - 1e-9 && p[2] > 0.4 - 1e-9);
      assert.equal(corner.length, 3 + 3 * 2 + 3, `角块和三条圆弧上的点：${corner.length}`);
      let worst = 0;
      for (const p of corner) worst = Math.max(worst, Math.abs(Math.hypot(p[0] - 0.4, p[1] - 0.9, p[2] - 0.4) - 0.1));
      assert.ok(worst < 1e-4, `离球面最多 ${worst} 米`);
      // 原来的面（名字没变）在倒角前后一一对应、先后相同。
      const tilt = worstTilt(m, (fi) => normals[fi]!);
      assert.ok(tilt < 0.01, `原来的平面三角化以后最多歪了 ${tilt}°`);
      // 倒角带 3 条 × 3 段；角块按段数细分：三段时每个角点一格（球面上不平，拆成两个三角形）、两两之间一条一格宽的带
      // （左右对称的梯形，是平的，留四边形）、中间一个三角形，没有扇形。
      assert.equal(facesNamed(m, "bevel"), 3 * 3 + 3 * 2 + 3 + 1);
      assert.equal(m.faces.filter((f) => f.names.includes("bevel") && f.verts.length === 3).length, 3 * 2 + 1);
    });
  });

  it("倒角边和端头那块面不垂直（平行四边形柱子的一条顶边），三段倒圆：端头的面三角化以后仍在原来的平面上", () => {
    inLod(0, () => {
      // 平行四边形截面，顶面靠 +Z 的那条边起名 lip；它两头的侧墙和它斜着相交（60°）。
      const base = extrude("p", poly([[-0.5, -0.3], [0.3, -0.3], [0.5, 0.3], [-0.3, 0.3]]), 0.6);
      const m0 = base.mesh;
      const named = {
        ...base,
        mesh: mapEdgeNames(m0, (names, e) => {
          const pa = m0.positions[e.a]!;
          const pb = m0.positions[e.b]!;
          return pa[1] === 0.6 && pb[1] === 0.6 && pa[2] === 0.3 && pb[2] === 0.3 ? [...names, "lip", "p.lip"] : names;
        }),
      };
      const normals = named.mesh.faces.map((f) => {
        const p = f.verts.map((v) => named.mesh.positions[v]!);
        const u = [p[1]![0] - p[0]![0], p[1]![1] - p[0]![1], p[1]![2] - p[0]![2]];
        const v = [p[2]![0] - p[0]![0], p[2]![1] - p[0]![1], p[2]![2] - p[0]![2]];
        return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!] as const;
      });
      const out = bevel(named, "lip", 0.05, { segments: 3 });
      assertSound(out.mesh);
      validateMesh(out.mesh);
      assertPlanar({ ...out.mesh, faces: out.mesh.faces.filter((f) => !f.names.includes("bevel")) }, 1e-12);
      const tilt = worstTilt(out.mesh, (fi) => normals[fi]!);
      assert.ok(tilt < 0.01, `端头的面三角化以后最多歪了 ${tilt}°`);
      // 端头的侧墙确实沿圆弧走（多了圆弧上的点）。
      assert.ok(out.mesh.faces.filter((f) => f.names.includes("side") && f.verts.length > 4).length === 2);
    });
  });
});

// 倒角边的端点上还连着别的不倒的边（宝箱箱口那一圈在顶角处的斜边）：角点要真的削掉，倒角带在这一头正确收口。
describe("bevel：端点上还有不倒的边", () => {
  const hasPoint = (mesh: { readonly positions: readonly (readonly number[])[] }, x: number, y: number, z: number): boolean =>
    mesh.positions.some((p) => Math.abs(p[0]! - x) < 1e-12 && Math.abs(p[1]! - y) < 1e-12 && Math.abs(p[2]! - z) < 1e-12);

  it("只倒顶面相邻的两条边：角上两条倒角带斜接，封闭、不重叠", () => {
    for (const segments of [1, 3]) {
      inLod(0, () => {
        const out = bevel(boxFrontRight(`a${segments}`, 1, 1, 1), ["front", "right"], 0.1, { segments });
        assertSound(out.mesh);
        validateMesh(out.mesh);
        if (segments === 1) assertPlanar(out.mesh);
        assert.equal(hasPoint(out.mesh, 0.5, 1, 0.5), false);
        assert.equal(facesNamed(out.mesh, "bevel"), 2 * segments);
        assert.equal(edgesNamed(out.mesh, "front"), 0);
        assert.equal(edgesNamed(out.mesh, "top"), 2);
      });
    }
  });

  it("内插顶面后倒竖边：顶角连着内插的斜边，角点削掉，斜边接到倒角带的端头上", () => {
    for (const segments of [1, 3]) {
      inLod(0, () => {
        let base = box(`b${segments}`, 1, 0.5, 0.8);
        base = inset(base, "top", 0.1, { as: "rim" });
        const out = bevel(base, "side", 0.05, { segments });
        assertSound(out.mesh);
        validateMesh(out.mesh);
        if (segments === 1) assertPlanar(out.mesh);
        for (const [x, z] of [[0.5, 0.4], [-0.5, 0.4], [0.5, -0.4], [-0.5, -0.4]] as const) assert.equal(hasPoint(out.mesh, x, 0.5, z), false);
        // 倒角面只有倒角带，不补三角面；rim 四块、斜边 4 条名字照旧。
        assert.equal(facesNamed(out.mesh, "bevel"), 4 * segments);
        assert.equal(facesNamed(out.mesh, "rim"), 4);
        assert.equal(edgesNamed(out.mesh, "rim"), 4);
        assert.equal(edgesNamed(out.mesh, "side"), 0);
      });
    }
  });

  it("内插顶面后只倒顶面相邻的两条边：远端的角上连着两条不倒的边，也正确收口", () => {
    for (const segments of [1, 2]) {
      inLod(0, () => {
        let base = boxFrontRight(`c${segments}`, 1, 1, 1);
        base = inset(base, "top", 0.2, { as: "rim" });
        const out = bevel(base, ["front", "right"], 0.05, { segments });
        assertSound(out.mesh);
        validateMesh(out.mesh);
        if (segments === 1) assertPlanar(out.mesh);
        for (const [x, z] of [[0.5, 0.5], [-0.5, 0.5], [0.5, -0.5]] as const) assert.equal(hasPoint(out.mesh, x, 1, z), false);
        assert.equal(edgesNamed(out.mesh, "rim"), 4);
      });
    }
  });
});
