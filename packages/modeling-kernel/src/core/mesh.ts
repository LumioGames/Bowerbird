// 出自 LGAsset plugin/framework/core/mesh.ts（feat/lga-v6 e1e41bd）
// MeshData 的构造、校验、名字集合的增删改、稳定排序。
// geom、model、tex、assembly 共用这一套网格数据，不另起一套；造出来的网格一律经 makeMesh，保证边表完整、排好、名字排好。
// 数据不合法说明内核自己算错了（源代码碰不到顶点），一律抛 CORE-001。

import type { MeshData, MeshEdge, MeshFace, Name, Vec2, Vec3 } from "../types.js";
import { ModelingError } from "./error.js";

// 面名、边名的普通写法（`top`）；带物体名的写法是「物体名.普通名」（`lid.top`）。
export const PLAIN_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
const QUALIFIED_NAME_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

function invalid(problem: string, actual?: string | number): ModelingError {
  return new ModelingError({
    code: "CORE-001",
    problem: `网格数据不合法：${problem}`,
    actual,
    fix: "这是内核的 bug，不是源代码写错：带着报错、物体名和这一步上报；源代码这边可以先检查这一步的尺寸是不是退化（为 0 或太小）",
  });
}

// 是不是合法的面名或边名（普通写法或带物体名的写法）。
export function isValidName(name: string): boolean {
  return PLAIN_NAME_PATTERN.test(name) || QUALIFIED_NAME_PATTERN.test(name);
}

// 带物体名的写法：qualifyName("keyhole", "side") 得 "keyhole.side"。
export function qualifyName(objectName: string, plain: Name): Name {
  return `${objectName}.${plain}`;
}

function assertName(name: string): void {
  if (typeof name !== "string" || !isValidName(name)) throw invalid("面名或边名格式不对", String(name));
}

// 名字集合的标准形：去重、按 UTF-16 码元的字典序排好（和 Array.prototype.sort 的默认次序相同，各引擎一致）。
// 名字格式不对抛 CORE-001。
export function sortNames(names: Iterable<Name>): readonly Name[] {
  const set = new Set<Name>();
  for (const n of names) {
    assertName(n);
    set.add(n);
  }
  return Object.freeze([...set].sort());
}

// 加一个名字，结果仍是标准形。
export function addName(names: readonly Name[], name: Name): readonly Name[] {
  return sortNames([...names, name]);
}

// 去掉一个名字（没有就原样返回标准形）。
export function removeName(names: readonly Name[], name: Name): readonly Name[] {
  return sortNames(names.filter((n) => n !== name));
}

// 把名字 from 改成 to（没有 from 就原样返回标准形；改完和已有的重了就合成一个）。
export function renameName(names: readonly Name[], from: Name, to: Name): readonly Name[] {
  return sortNames(names.map((n) => (n === from ? to : n)));
}

// 边的稳定次序：先比 a，再比 b。
export function compareEdges(e1: { readonly a: number; readonly b: number }, e2: { readonly a: number; readonly b: number }): number {
  return e1.a !== e2.a ? e1.a - e2.a : e1.b - e2.b;
}

// 边的键：两个端点从小到大。
function edgeKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

// 构造网格时，边的属性：没列出的边名字为空、软边、硬度 0。端点不分先后。
export interface EdgeInput {
  readonly a: number;
  readonly b: number;
  readonly names?: readonly Name[];
  readonly hard?: boolean;
  readonly crease?: number;
}

export interface FaceInput {
  readonly verts: readonly number[];
  readonly uvs: readonly Vec2[];
  readonly names: readonly Name[];
}

export interface MeshInput {
  readonly positions: readonly Vec3[];
  readonly faces: readonly FaceInput[];
  readonly edges?: readonly EdgeInput[];
}

function assertFinite(v: number, what: string): void {
  if (typeof v !== "number" || !Number.isFinite(v)) throw invalid(`${what}不是有限数`, String(v));
}

function checkPositions(positions: readonly Vec3[]): void {
  positions.forEach((p, i) => {
    if (p.length !== 3) throw invalid(`第 ${i} 个点不是 [x, y, z]`);
    for (const c of p) assertFinite(c, `第 ${i} 个点的坐标`);
  });
}

// 检查一个面：至少 3 个点、下标在范围内且是整数、不重复，每个角一个有限的 UV。
function checkFace(face: FaceInput, index: number, vertexCount: number): void {
  const n = face.verts.length;
  if (n < 3) throw invalid(`第 ${index} 个面少于 3 个点`, n);
  const seen = new Set<number>();
  for (const v of face.verts) {
    if (!Number.isInteger(v) || v < 0 || v >= vertexCount) throw invalid(`第 ${index} 个面的顶点下标越界`, v);
    if (seen.has(v)) throw invalid(`第 ${index} 个面里同一个点出现了两次`, v);
    seen.add(v);
  }
  if (face.uvs.length !== n) throw invalid(`第 ${index} 个面的 UV 个数和点数不同`, `${face.uvs.length} 对 ${n}`);
  for (const uv of face.uvs) {
    if (uv.length !== 2) throw invalid(`第 ${index} 个面的 UV 不是 [u, v]`);
    assertFinite(uv[0], `第 ${index} 个面的 UV`);
    assertFinite(uv[1], `第 ${index} 个面的 UV`);
  }
}

function checkCrease(crease: number, key: string): void {
  if (typeof crease !== "number" || !(crease >= 0 && crease <= 1)) throw invalid(`边 ${key} 的硬度不在 0 到 1`, String(crease));
}

// 面里出现的全部边的键，按出现先后。
function faceEdgeKeys(faces: readonly FaceInput[]): Set<string> {
  const keys = new Set<string>();
  for (const f of faces) {
    for (let i = 0; i < f.verts.length; i++) keys.add(edgeKey(f.verts[i]!, f.verts[(i + 1) % f.verts.length]!));
  }
  return keys;
}

// 构造网格：查点、面、UV、名字；边表从面推出（每条边恰好一行，a < b，按 (a, b) 排好），再把给了的边属性合进去；
// 名字一律排好去重；结果冻结。任何一处不合法抛 CORE-001。
export function makeMesh(input: MeshInput): MeshData {
  checkPositions(input.positions);
  input.faces.forEach((f, i) => checkFace(f, i, input.positions.length));
  const attrs = new Map<string, EdgeInput>();
  const keys = faceEdgeKeys(input.faces);
  for (const e of input.edges ?? []) {
    const key = edgeKey(e.a, e.b);
    if (!keys.has(key)) throw invalid(`边属性指向的边 ${key} 不在任何面上`);
    if (attrs.has(key)) throw invalid(`边 ${key} 的属性给了两次`);
    if (e.crease !== undefined) checkCrease(e.crease, key);
    attrs.set(key, e);
  }
  const edges: MeshEdge[] = [];
  for (const key of keys) {
    const [a, b] = key.split(":").map(Number) as [number, number];
    const attr = attrs.get(key);
    edges.push(Object.freeze({ a, b, names: sortNames(attr?.names ?? []), hard: attr?.hard ?? false, crease: attr?.crease ?? 0 }));
  }
  edges.sort(compareEdges);
  const faces: MeshFace[] = input.faces.map((f) =>
    Object.freeze({
      verts: Object.freeze([...f.verts]),
      uvs: Object.freeze(f.uvs.map((uv) => Object.freeze([uv[0], uv[1]] as const))),
      names: sortNames(f.names),
    }),
  );
  const positions = Object.freeze(input.positions.map((p) => Object.freeze([p[0], p[1], p[2]] as const)));
  return Object.freeze({ positions, faces: Object.freeze(faces), edges: Object.freeze(edges) });
}

function assertSortedNames(names: readonly Name[], where: string): void {
  for (let i = 0; i < names.length; i++) {
    assertName(names[i]!);
    if (i > 0 && !(names[i - 1]! < names[i]!)) throw invalid(`${where}的名字没排好或有重复`, names.join("、"));
  }
}

// 校验一份已经拼好的网格（比如别的模块手拼的、或改过的）：makeMesh 查的全部，加上边表必须正好是面上的全部边、
// 每条 a < b、按 (a, b) 严格递增，名字是标准形。不合法抛 CORE-001。
export function validateMesh(mesh: MeshData): void {
  checkPositions(mesh.positions);
  mesh.faces.forEach((f, i) => {
    checkFace(f, i, mesh.positions.length);
    assertSortedNames(f.names, `第 ${i} 个面`);
  });
  const keys = faceEdgeKeys(mesh.faces);
  if (mesh.edges.length !== keys.size) throw invalid("边表和面上的边数不同", `${mesh.edges.length} 对 ${keys.size}`);
  mesh.edges.forEach((e, i) => {
    const key = `${e.a}:${e.b}`;
    if (!(e.a < e.b)) throw invalid(`第 ${i} 条边的端点不是从小到大`, key);
    if (!keys.has(key)) throw invalid(`第 ${i} 条边不在任何面上`, key);
    if (i > 0 && !(compareEdges(mesh.edges[i - 1]!, e) < 0)) throw invalid(`边表没按 (a, b) 排好或有重复`, key);
    if (typeof e.hard !== "boolean") throw invalid(`第 ${i} 条边的 hard 不是布尔值`);
    checkCrease(e.crease, key);
    assertSortedNames(e.names, `第 ${i} 条边`);
  });
}

// 网格上全部面名，标准形。给报错列「现有的面」用。
export function faceNames(mesh: MeshData): readonly Name[] {
  return sortNames(mesh.faces.flatMap((f) => f.names));
}

// 网格上全部边名，标准形。给报错列「现有的边」用。
export function edgeNames(mesh: MeshData): readonly Name[] {
  return sortNames(mesh.edges.flatMap((e) => e.names));
}

// 逐个面改名字，返回新网格（原网格不变），名字重新排成标准形。
export function mapFaceNames(mesh: MeshData, fn: (names: readonly Name[], faceIndex: number) => readonly Name[]): MeshData {
  const faces = mesh.faces.map((f, i) => Object.freeze({ ...f, names: sortNames(fn(f.names, i)) }));
  return Object.freeze({ ...mesh, faces: Object.freeze(faces) });
}

// 逐条边改名字，返回新网格（原网格不变），名字重新排成标准形。
export function mapEdgeNames(mesh: MeshData, fn: (names: readonly Name[], edge: MeshEdge) => readonly Name[]): MeshData {
  const edges = mesh.edges.map((e) => Object.freeze({ ...e, names: sortNames(fn(e.names, e)) }));
  return Object.freeze({ ...mesh, edges: Object.freeze(edges) });
}
