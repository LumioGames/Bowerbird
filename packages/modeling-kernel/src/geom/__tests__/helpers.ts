// 出自 LGAsset tests/geom-helpers.ts（feat/lga-v6 e1e41bd），改写成 vitest
// geom 测试共用的小工具：包生成范围、按错误码断言、查网格是不是干净的封闭网格。
// 只在测试里用；查网格用的算术是测试自己的，不拿去和内核比位模式。
// assertSound 原在 LGAsset 的 tests/fixtures/model/helpers.ts（那份没有一起导出来），这里照用到它的测试的说法重写。

import { assert } from "../../core/__tests__/assert.js";

import { ModelingError } from "../../core/error.js";
import { makeScope, runInScope } from "../../core/scope.js";
import type { MeshData, Name, Vec3 } from "../../types.js";

// 在生成范围（最细的一档）里跑 fn。
export function inScope<T>(fn: () => T): T {
  return runInScope(makeScope(), fn);
}

// fn 必须抛带这个错误码的 ModelingError；返回抓到的报错。
export function expectCode(fn: () => unknown, code: string): ModelingError {
  let caught: unknown;
  assert.throws(fn, (e) => {
    caught = e;
    return e instanceof ModelingError && e.code === code;
  }, `应当报 ${code}`);
  return caught as ModelingError;
}

// 每条边正好被两个面用、方向相反（封闭、二维流形、朝向一致）。
export function assertClosedManifold(mesh: MeshData): void {
  const uses = new Map<string, number>();
  for (const f of mesh.faces) {
    for (let i = 0; i < f.verts.length; i++) {
      const a = f.verts[i]!;
      const b = f.verts[(i + 1) % f.verts.length]!;
      const key = `${a}>${b}`;
      assert.ok(!uses.has(key), `有向边 ${key} 出现了两次（朝向不一致或非流形）`);
      uses.set(key, 1);
    }
  }
  for (const key of uses.keys()) {
    const [a, b] = key.split(">");
    assert.ok(uses.has(`${b}>${a}`), `边 ${key} 只有一侧有面（网格没封闭）`);
  }
  // 没有用不到的点。
  const used = new Set(mesh.faces.flatMap((f) => f.verts));
  assert.equal(used.size, mesh.positions.length, "有没被任何面用到的点");
}

// 有向体积：面朝外时为正。
export function signedVolume(mesh: MeshData): number {
  let v = 0;
  for (const f of mesh.faces) {
    const p0 = mesh.positions[f.verts[0]!]!;
    for (let i = 1; i + 1 < f.verts.length; i++) {
      const p1 = mesh.positions[f.verts[i]!]!;
      const p2 = mesh.positions[f.verts[i + 1]!]!;
      v += (p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0]) + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0])) / 6;
    }
  }
  return v;
}

function newell(mesh: MeshData, verts: readonly number[]): Vec3 {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < verts.length; i++) {
    const p = mesh.positions[verts[i]!]!;
    const q = mesh.positions[verts[(i + 1) % verts.length]!]!;
    nx += (p[1] - q[1]) * (p[2] + q[2]);
    ny += (p[2] - q[2]) * (p[0] + q[0]);
    nz += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return [nx, ny, nz];
}

// 面的单位法线（Newell 法）。
export function faceNormal(mesh: MeshData, faceIndex: number): Vec3 {
  const n = newell(mesh, mesh.faces[faceIndex]!.verts);
  const len = Math.hypot(n[0], n[1], n[2]);
  return [n[0] / len, n[1] / len, n[2] / len];
}

// 每个面是平的：所有点到面平面的距离不超过 tol。
export function assertPlanar(mesh: MeshData, tol = 1e-9): void {
  mesh.faces.forEach((f, i) => {
    const n = faceNormal(mesh, i);
    const p0 = mesh.positions[f.verts[0]!]!;
    for (const v of f.verts) {
      const p = mesh.positions[v]!;
      const d = (p[0] - p0[0]) * n[0] + (p[1] - p0[1]) * n[1] + (p[2] - p0[2]) * n[2];
      assert.ok(Math.abs(d) <= tol, `第 ${i} 个面不平：偏离 ${d}`);
    }
  });
}

// 每个面的 UV 不退化，且从外面看和三维的绕向一致（UV 面积为正）。
export function assertUvOriented(mesh: MeshData): void {
  mesh.faces.forEach((f, i) => {
    let a = 0;
    for (let k = 0; k < f.uvs.length; k++) {
      const p = f.uvs[k]!;
      const q = f.uvs[(k + 1) % f.uvs.length]!;
      a += p[0] * q[1] - q[0] * p[1];
    }
    assert.ok(a > 0, `第 ${i} 个面的 UV 面积不是正的：${a}`);
  });
}

// 带某个名字的面有几个。
export function countFaces(mesh: MeshData, name: Name): number {
  return mesh.faces.filter((f) => f.names.includes(name)).length;
}

// 带某个名字的边有几条。
export function countEdges(mesh: MeshData, name: Name): number {
  return mesh.edges.filter((e) => e.names.includes(name)).length;
}

// 网格上全部面名、边名（去重、排好）。
export function allFaceNames(mesh: MeshData): string[] {
  return [...new Set(mesh.faces.flatMap((f) => f.names))].sort();
}

export function allEdgeNames(mesh: MeshData): string[] {
  return [...new Set(mesh.edges.flatMap((e) => e.names))].sort();
}

// 两个数在容差内相等。
export function near(actual: number, expected: number, tol = 1e-9, what = ""): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${what} 实际 ${actual}，应为 ${expected}（容差 ${tol}）`);
}

export function nearVec(actual: Vec3, expected: Vec3, tol = 1e-9, what = ""): void {
  for (let i = 0; i < 3; i++) near(actual[i]!, expected[i]!, tol, `${what}[${i}]`);
}

// 包围盒。
export function bounds(mesh: MeshData): { min: Vec3; max: Vec3 } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of mesh.positions) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i]!, p[i]!);
      max[i] = Math.max(max[i]!, p[i]!);
    }
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 };
}

// 结实的网格：封闭（每条有向边只出现一次，反方向的也在）、没有面积为 0 的面、没有背靠背重叠的面（点集相同的两块面）。
export function assertSound(mesh: MeshData): void {
  const directed = new Set<string>();
  for (const f of mesh.faces) {
    for (let i = 0; i < f.verts.length; i++) {
      const key = `${f.verts[i]}>${f.verts[(i + 1) % f.verts.length]}`;
      assert.ok(!directed.has(key), `有向边 ${key} 出现了两次（朝向不一致或非流形）`);
      directed.add(key);
    }
  }
  for (const key of directed) {
    const [a, b] = key.split(">");
    assert.ok(directed.has(`${b}>${a}`), `边 ${key} 只有一侧有面（网格没封闭）`);
  }
  const seen = new Map<string, number>();
  mesh.faces.forEach((f, i) => {
    const n = newell(mesh, f.verts);
    assert.ok(Math.hypot(n[0], n[1], n[2]) > 1e-14, `第 ${i} 块面（${f.names.join(",")}）面积为 0`);
    const key = [...f.verts].sort((x, y) => x - y).join(",");
    assert.ok(!seen.has(key), `第 ${i} 块面和第 ${seen.get(key)} 块面背靠背重叠`);
    seen.set(key, i);
  });
}
