// 出自 LGAsset tests/geom-slope.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 斜面上按方向选面、取框、摆放。
// 边界清单：
//   上小下大的 loft：face(物体, "+Z") 选到前面的斜面；框的 +Y 是这块面的法线、+X 水平、+Z 在面内、原点在面中心；
//   薄板 at 到这个框上，底面各顶点到斜面的距离在容差内；
//   正对着棱的方向（两组面夹角相同）报 NAME-005，并列出各组法线；
//   夹角超过 45 度的仍报 NAME-003；
//   平的方盒行为不变；两个全新进程摘要相同。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { at, box, face, loft, rect, station } from "../index.js";
import { selectFaces } from "../../core/select.js";
import { makeMesh } from "../../core/mesh.js";
import { expectCode, inScope } from "./helpers.js";
import type { Vec3 } from "../../types.js";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) <= tol;

// 上小下大的箱盖：底 1×0.6，顶 0.6×0.3，高 0.4。前面（+Z）的斜面法线 (0, 0.15, 0.4) 方向。
function taperedLid() {
  return loft("lid", [station(0, rect(1, 0.6)), station(0.4, rect(0.6, 0.3))]);
}

const FRONT_NORMAL: Vec3 = (() => {
  const l = Math.hypot(0.15, 0.4);
  return [0, 0.15 / l, 0.4 / l];
})();

describe("斜面按方向选面", () => {
  it("上小下大的 loft：+Z 选到前面的斜面，框的 +Y 是法线、+X 水平、原点在面中心", () => {
    inScope(() => {
      const lid = taperedLid();
      const picked = selectFaces(lid.mesh, "+Z");
      assert.equal(picked.length, 1);
      const f = face(lid, "+Z");
      for (let i = 0; i < 3; i++) assert.ok(near(f.y[i]!, FRONT_NORMAL[i]!), `+Y ${f.y} 应为 ${FRONT_NORMAL}`);
      assert.ok(near(f.x[1], 0) && near(f.x[0], 1), `+X ${f.x} 应水平朝 +X`);
      assert.ok(near(dot(f.z, f.y), 0) && near(dot(f.z, f.x), 0));
      // 梯形面积中心：底边 z=0.3、顶边 z=0.15；高度按梯形重心 h(b+2a)/(3(a+b))，a=0.6 顶，b=1 底。
      const yc = (0.4 * (1 + 2 * 0.6)) / (3 * 1.6);
      assert.ok(near(f.origin[0], 0) && near(f.origin[1], yc) && near(f.origin[2], 0.3 - (0.15 * yc) / 0.4), `原点 ${f.origin}`);
    });
  });

  it("薄板 at 到斜面框上，底面贴着斜面", () => {
    inScope(() => {
      const lid = taperedLid();
      const frame = face(lid, "+Z");
      const plate = at(box("plate", 0.2, 0.01, 0.1), frame);
      const p0 = lid.mesh.positions[lid.mesh.faces[selectFaces(lid.mesh, "+Z")[0]!]!.verts[0]!]!;
      let touching = 0;
      for (const p of plate.mesh.positions) {
        const q: Vec3 = [
          plate.placement.origin[0] + plate.placement.x[0] * p[0] + plate.placement.y[0] * p[1] + plate.placement.z[0] * p[2],
          plate.placement.origin[1] + plate.placement.x[1] * p[0] + plate.placement.y[1] * p[1] + plate.placement.z[1] * p[2],
          plate.placement.origin[2] + plate.placement.x[2] * p[0] + plate.placement.y[2] * p[1] + plate.placement.z[2] * p[2],
        ];
        const dist = dot(sub(q, p0), FRONT_NORMAL);
        if (p[1] === 0) {
          assert.ok(near(dist, 0, 1e-9), `底面的点离斜面 ${dist}`);
          touching++;
        } else {
          assert.ok(near(dist, 0.01, 1e-9), `顶面的点离斜面 ${dist}`);
        }
      }
      assert.equal(touching, 4);
    });
  });

  it("正对着棱的方向（两组面夹角相同）报 NAME-005，列出各组法线", () => {
    const e = expectCode(() => selectFaces(ridge(0.5), "+Y"), "NAME-005");
    assert.match(e.message, /歧义/);
    assert.equal((e.message.match(/\[[^\]]+\]/g) ?? []).length >= 2, true, e.message);
    // 别的方向不受影响：-Y 是底面，+Z 是一整块山墙。
    assert.deepEqual(selectFaces(ridge(0.5), "-Y"), [0]);
    assert.deepEqual(selectFaces(ridge(0.5), "+Z"), [4]);
  });

  it("夹角超过 45 度的仍报 NAME-003", () => {
    // 屋脊高 2：两块屋面和 +Y 的夹角约 63 度。
    expectCode(() => selectFaces(ridge(2), "+Y"), "NAME-003");
  });

  it("平的方盒行为不变：六个方向各选到一块面", () => {
    inScope(() => {
      const b = box("b", 1, 0.5, 0.3);
      for (const d of ["+X", "-X", "+Y", "-Y", "+Z", "-Z"] as const) assert.equal(selectFaces(b.mesh, d).length, 1, d);
      const top = face(b, "+Y");
      assert.deepEqual([...top.y], [0, 1, 0]);
      assert.deepEqual([...top.x], [1, 0, 0]);
    });
  });

});

// 三棱柱：截面是底宽 2、高 h 的等腰三角形（在 XY 平面），沿 Z 从 0 到 1。面 0 底、1 左屋面、2 右屋面、3 后山墙、4 前山墙。
function ridge(h: number) {
  const positions: Vec3[] = [[-1, 0, 0], [1, 0, 0], [0, h, 0], [-1, 0, 1], [1, 0, 1], [0, h, 1]];
  const q: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const t: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [1, 1]];
  return makeMesh({
    positions,
    faces: [
      { verts: [0, 1, 4, 3], uvs: q, names: ["bottom"] },
      { verts: [0, 3, 5, 2], uvs: q, names: ["side"] },
      { verts: [1, 2, 5, 4], uvs: q, names: ["side"] },
      { verts: [0, 2, 1], uvs: t, names: ["end"] },
      { verts: [3, 4, 5], uvs: t, names: ["end"] },
    ],
  });
}
