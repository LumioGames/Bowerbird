// model 测试共用的形体和检查。LGAsset 的 tests/fixtures/model/solids.ts、helpers.ts 没有一起导出来，
// 这里照用到它们的测试的说法重写：形体用 geom 的造形操作造，检查用 geom 测试的小工具。

import { assert } from "../../core/__tests__/assert.js";
import { mapEdgeNames, validateMesh } from "../../core/mesh.js";
import { makeScope, runInScope } from "../../core/scope.js";
import { box as geomBox, cylinder as geomCylinder, extrude, poly } from "../../geom/index.js";
import type { MeshData, Solid } from "../../types.js";
import { assertClosedManifold, assertUvOriented, countEdges, countFaces, faceNormal } from "../../geom/__tests__/helpers.js";

export { assertSound, bounds, expectCode, near } from "../../geom/__tests__/helpers.js";

// 在第 lod 档的生成范围里跑 fn。运行模型固定用最细的一档（0）；粗档只是内部实现，测试只在个别地方借用。
export function inLod<T>(lod: number, fn: () => T): T {
  return runInScope(makeScope(lod), fn);
}

// 方盒：中心在 X、Z 的原点，Y 从 0 到 h；面 top/bottom/side，边 top/bottom/side。
export function box(name: string, w: number, h: number, d: number): Solid {
  return geomBox(name, w, h, d);
}

// 圆柱：直径 d、高 h，一圈 segments 段。
export function cylinder(name: string, d: number, h: number, segments?: number): Solid {
  return segments === undefined ? geomCylinder(name, d, h) : geomCylinder(name, d, h, { segments });
}

// 方盒，顶面靠 +Z 的那条边另起名 front，靠 +X 的那条另起名 right（都带物体名的写法）。
export function boxFrontRight(name: string, w: number, h: number, d: number): Solid {
  const b = geomBox(name, w, h, d);
  const m = b.mesh;
  const mesh = mapEdgeNames(m, (names, e) => {
    const pa = m.positions[e.a]!;
    const pb = m.positions[e.b]!;
    const on = (i: number, v: number): boolean => pa[i] === v && pb[i] === v;
    if (on(1, h) && on(2, d / 2)) return [...names, "front", `${name}.front`];
    if (on(1, h) && on(0, w / 2)) return [...names, "right", `${name}.right`];
    return names;
  });
  return { ...b, mesh };
}

// L 形挤出体：外框 w × d、高 h，+X+Z 那一角缺一块（顶面是六边形）。
export function lBlock(name: string, w: number, h: number, d: number): Solid {
  const x = w / 2;
  const z = d / 2;
  return extrude(name, poly([[-x, -z], [x, -z], [x, 0], [0, 0], [0, z], [-x, z]]), h);
}

// 带某个名字的面、边有几个。
export const facesNamed = countFaces;
export const edgesNamed = countEdges;

// 封闭的流形，网格合法，每个面的 UV 从正面看不镜像。
export function assertClosed(mesh: MeshData): void {
  validateMesh(mesh);
  assertClosedManifold(mesh);
  assertUvOriented(mesh);
}

// 每个面的 UV 从正面看不镜像（UV 面积为正）。
export function assertUvWinding(mesh: MeshData): void {
  assertUvOriented(mesh);
}

// 软硬按两侧面的夹角：超过 30° 的是硬边，不到的是软边（离 30° 不到 0.5° 的不判）。
export function assertHardByAngle(mesh: MeshData): void {
  const sides = new Map<string, number[]>();
  mesh.faces.forEach((f, i) => {
    f.verts.forEach((v, k) => {
      const w = f.verts[(k + 1) % f.verts.length]!;
      const key = v < w ? `${v}:${w}` : `${w}:${v}`;
      sides.set(key, [...(sides.get(key) ?? []), i]);
    });
  });
  for (const e of mesh.edges) {
    const fs = sides.get(`${e.a}:${e.b}`) ?? [];
    if (fs.length !== 2) continue;
    const n1 = faceNormal(mesh, fs[0]!);
    const n2 = faceNormal(mesh, fs[1]!);
    const deg = (Math.acos(Math.max(-1, Math.min(1, n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]))) * 180) / Math.PI;
    if (Math.abs(deg - 30) < 0.5) continue;
    assert.equal(e.hard, deg > 30, `边 ${e.a}:${e.b}（${e.names.join(",")}）两侧夹角 ${deg.toFixed(2)}°，hard 应为 ${deg > 30}`);
  }
}
