// 出自 LGAsset plugin/framework/geom/place.ts（feat/lga-v6 e1e41bd）
// 取框、摆放、重复和分布器：face、bbox、local、at、copy、mirror、grid、ring、along。
// 取框的结果都在物体的父级空间里（带上物体自己的摆放），所以拿来 at 兄弟部件时直接对得上。

import type {
  AnchorDecl, Assembly, BboxPoint, Direction, Editable, FaceSelector, Frame, FrameData, Joint, MeshData, Name, ObjectBase, ObjectName,
  Offset3, OpRecord, Path, Placeable, Rotation3, Solid, Vec3,
} from "../types.js";
import { ModelingError, quote } from "../core/error.js";
import {
  assertObjectName, assertUsable, callerSite, consume, copyDecl, declareObjectName, holderOf, holdLooseParts, newLife, opRecord,
} from "../core/life.js";
import { makeMesh, mapEdgeNames, mapFaceNames } from "../core/mesh.js";
import { add3, cosDeg, cross3, dot3, length3, normalize3, PI, scale3, sinDeg, sub3 } from "../core/math.js";
import { isDirection, selectFaces } from "../core/select.js";
import { frameData, frameToParent, makeFrame, mirrorFrame, mirrorVec, pointToParent, type MirrorPlane } from "./frame.js";
import { arcPoint, assertCount, assertPositive, geomError, pathGeometry } from "./profile.js";
import { setShapeOrigin, shapeOriginOf } from "./solid.js";

const IDENTITY: FrameData = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

// ===================== face =====================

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

function notOnePlane(obj: ObjectBase, step: string, site: ReturnType<typeof callerSite>, why: string): ModelingError {
  return new ModelingError({
    code: "NAME-005",
    site: site ?? undefined,
    object: obj.name,
    step,
    problem: `选到的不是一整块平面（${why}）`,
    fix: "换一个只指一块平面的名字或方向",
  });
}

// 取面上的框：原点在面积中心，+Y 是外法线；面朝 ±Y 时 +X 是物体的 +X，其余是从外面正对这块面时的右手方向；+Z 按右手定则。
// 选到几块面时，它们必须共面、法线相同、连成一片（布尔后被切开的顶面算一整块）。
export function face(obj: Editable, selector: FaceSelector): Frame {
  const site = callerSite();
  const step = `face(${obj?.name ?? String(obj)}, ${typeof selector === "string" ? quote(selector) : Array.isArray(selector) ? `[${selector.map((s) => quote(String(s))).join(", ")}]` : String(selector)})`;
  assertUsable(obj, step);
  const mesh = obj.mesh;
  const picked = selectFaces(mesh, selector, { object: obj.name, step, site });
  const normals = picked.map((fi) => normalize3(newell(mesh, mesh.faces[fi]!.verts)));
  const n = normals[0]!;
  const p0 = mesh.positions[mesh.faces[picked[0]!]!.verts[0]!]!;
  let size = 0;
  for (const fi of picked) for (const v of mesh.faces[fi]!.verts) size = Math.max(size, length3(sub3(mesh.positions[v]!, p0)));
  const tol = 1e-9 * Math.max(1, size);
  for (let k = 0; k < picked.length; k++) {
    if (length3(sub3(normals[k]!, n)) > 1e-9) throw notOnePlane(obj, step, site, "几块面的朝向不同");
    for (const v of mesh.faces[picked[k]!]!.verts) {
      if (Math.abs(dot3(sub3(mesh.positions[v]!, p0), n)) > tol) throw notOnePlane(obj, step, site, "几块面不在一个平面上");
    }
  }
  // 连成一片：共用点的面并到一起。
  const group = picked.map((_, k) => k);
  const root = (k: number): number => (group[k] === k ? k : (group[k] = root(group[k]!)));
  const owner = new Map<number, number>();
  picked.forEach((fi, k) => {
    for (const v of mesh.faces[fi]!.verts) {
      const o = owner.get(v);
      if (o === undefined) owner.set(v, k);
      else group[root(k)] = root(o);
    }
  });
  if (picked.some((_, k) => root(k) !== root(0))) throw notOnePlane(obj, step, site, "几块面没有连成一片");
  // 面积中心：每块面按扇形拆三角形，按面积加权。
  let area = 0;
  let c: Vec3 = [0, 0, 0];
  for (const fi of picked) {
    const vs = mesh.faces[fi]!.verts;
    const a = mesh.positions[vs[0]!]!;
    for (let i = 1; i + 1 < vs.length; i++) {
      const b = mesh.positions[vs[i]!]!;
      const d = mesh.positions[vs[i + 1]!]!;
      const w = dot3(cross3(sub3(b, a), sub3(d, a)), n) / 2;
      area += w;
      c = add3(c, scale3(add3(add3(a, b), d), w / 3));
    }
  }
  const origin = scale3(c, 1 / area);
  const side = cross3(scale3(n, -1), [0, 1, 0]);
  const x = length3(side) > 1e-9 ? normalize3(side) : normalize3(sub3([1, 0, 0], scale3(n, n[0])));
  const local: FrameData = { origin, x, y: n, z: cross3(x, n) };
  return makeFrame(frameToParent(obj.placement, local));
}

// ===================== bbox、local =====================

// 物体自己空间里的包围盒；Assembly 取各部件按摆放换过来的点。
function localPoints(obj: Placeable): Vec3[] {
  if (obj.kind !== "assembly") return obj.mesh.positions.map((p) => [p[0], p[1], p[2]]);
  const out: Vec3[] = [];
  for (const part of obj.parts) for (const p of localPoints(part)) out.push(pointToParent(part.placement, p));
  return out;
}

function badPoint(step: string, point: string): ModelingError {
  return new ModelingError({
    code: "NAME-004",
    step,
    problem: `取点的写法不对：${point}`,
    allowed: "一到三个方向连写，每根轴最多一次，如 +Y、+Y-Z、-X+Y+Z",
    fix: "写成 bbox(物体, '+Y') 或 bbox(物体, '+Y-Z') 这样",
  });
}

// 取包围盒上的框：一个方向是那一面的中心，两个是棱的中点，三个是角；轴和物体自己的轴相同。
export function bbox(obj: Placeable, point: BboxPoint): Frame {
  const step = `bbox(${obj?.name ?? String(obj)}, ${quote(String(point))})`;
  assertUsable(obj, step);
  const text = String(point);
  if (text.length === 0 || text.length % 2 !== 0 || text.length > 6) throw badPoint(step, text);
  const dirs: Direction[] = [];
  for (let i = 0; i < text.length; i += 2) {
    const d = text.slice(i, i + 2);
    if (!isDirection(d)) throw badPoint(step, text);
    if (dirs.some((e) => e[1] === d[1])) throw badPoint(step, text);
    dirs.push(d);
  }
  const pts = localPoints(obj);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i]!, p[i]!); hi[i] = Math.max(hi[i]!, p[i]!); }
  const at = [0, 1, 2].map((i) => (lo[i]! + hi[i]!) / 2);
  for (const d of dirs) {
    const axis = d[1] === "X" ? 0 : d[1] === "Y" ? 1 : 2;
    at[axis] = d[0] === "+" ? hi[axis]! : lo[axis]!;
  }
  return makeFrame(obj.placement).move({ x: at[0], y: at[1], z: at[2] });
}

// 物体自己空间里的一点，按给的角度转（先平移，再按 rx、ry、rz 转）。
export function local(obj: Placeable, at?: Offset3 & Rotation3): Frame {
  assertUsable(obj, `local(${obj?.name ?? String(obj)})`);
  return makeFrame(obj.placement).move(at ?? {}).turn(at ?? {});
}

// ===================== 复制、换名、镜像的共用部分 =====================

// 把带物体名的写法从 from 换成 to（rename 也用它）。导入的网格的面只叫 mesh，没有带物体名的写法，原样返回。
export function renameMesh(mesh: MeshData, from: ObjectName, to: ObjectName): MeshData {
  if (from === to || mesh.imported !== undefined) return mesh;
  const prefix = `${from}.`;
  const swap = (names: readonly Name[]): Name[] => names.map((n) => (n.startsWith(prefix) ? `${to}.${n.slice(prefix.length)}` : n));
  return mapEdgeNames(mapFaceNames(mesh, swap), swap);
}

// 整件交回一个新的装配体时（at、copy、rename），旧装配体里还能单独用的部件各换成一份新的：声明是独立的副本，没被用掉，
// 里层的装配体也一样；已经用掉的部件（用 assembly 装起来的）照旧共用。这样新装配体的部件是它自己的（ADR-130），
// 旧装配体用掉时跟着用掉的是旧的那些。新装配体由调用方用 holdLooseParts 记下。
export function freshParts(asm: Assembly): readonly (Solid | Assembly)[] {
  return Object.freeze(asm.parts.map((p) => (holderOf(p) === asm ? freshPart(p) : p)));
}

function freshPart<T extends Solid | Assembly>(p: T): T {
  const base = { ...p, decl: copyDecl(p.decl), life: newLife() };
  const out = (p.kind === "assembly" ? { ...base, parts: freshParts(p as Assembly) } : base) as T;
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(p));
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  return out;
}

// 一份新物体：名字、摆放、造出它的那一步可以换；声明是独立的副本；没被用掉；网格的带物体名写法跟着换名；
// 装配体里还能单独用的部件换成新的一份（freshParts）。
function clone<T extends Placeable>(obj: T, name: ObjectName, placement: FrameData, createdBy: OpRecord): T {
  const decl = copyDecl(obj.decl);
  const base = { ...obj, name, placement: frameData(placement), decl, life: newLife(), createdBy };
  const out = (obj.kind === "assembly" ? { ...base, parts: freshParts(obj as Assembly) } : { ...base, mesh: renameMesh((obj as { mesh: MeshData }).mesh, obj.name, name) }) as T;
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(obj));
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  return out;
}

function list<T>(v: T | readonly T[]): readonly T[] {
  return Array.isArray(v) ? (v as readonly T[]) : [v as T];
}

function isFrameList(v: unknown): v is readonly FrameData[] {
  return Array.isArray(v);
}

// ===================== at =====================

function atImpl(objs: Placeable | readonly Placeable[], frames: FrameData | readonly FrameData[], offset?: Offset3): Placeable | Placeable[] {
  const site = callerSite();
  const record = opRecord("at", site);
  const many = list(objs);
  const step = `at(${many.map((o) => o?.name ?? String(o)).join(", ")})`;
  if (isFrameList(frames)) {
    if (frames.length === 0) throw geomError("GEOM-002", step, "给的一组框是空的", "分布器的个数要是正整数");
    for (const o of many) assertUsable(o, step);
    const out: Placeable[] = [];
    for (const o of many) {
      frames.forEach((f, i) => {
        const name = `${o.name}_${i + 1}`;
        declareObjectName(name, site, step);
        out.push(clone(o, name, makeFrame(f).move(offset ?? {}), o.createdBy));
      });
    }
    consume(many, record, step);
    return out;
  }
  const target = makeFrame(frames).move(offset ?? {});
  for (const o of many) assertUsable(o, step);
  const out = many.map((o) => clone(o, o.name, target, o.createdBy));
  consume(many, record, step);
  return Array.isArray(objs) ? out : out[0]!;
}

// ===================== copy =====================

function copyImpl(objs: Placeable | readonly Placeable[], names: ObjectName | readonly ObjectName[]): Placeable | Placeable[] {
  const site = callerSite();
  const record = opRecord("copy", site);
  const many = list(objs);
  const newNames = list(names);
  const step = `copy(${many.map((o) => o?.name ?? String(o)).join(", ")})`;
  if (Array.isArray(objs) !== Array.isArray(names) || many.length !== newNames.length) {
    throw geomError("GEOM-002", step, "新名字的个数和物体的个数不同", "一组物体给一组同样个数的新名字", { actual: `${newNames.length} 个名字对 ${many.length} 个物体` });
  }
  for (const o of many) assertUsable(o, step);
  for (const n of newNames) assertObjectName(n, "物体名", step);
  const out = many.map((o, i) => {
    declareObjectName(newNames[i]!, site, step);
    return clone(o, newNames[i]!, o.placement, record);
  });
  return Array.isArray(objs) ? out : out[0]!;
}

// ===================== mirror =====================

function mirrorDirection(d: Direction, plane: MirrorPlane): Direction {
  const flips = (plane === "x" && d[1] === "X") || (plane === "z" && d[1] === "Z");
  return flips ? ((d[0] === "+" ? "-" : "+") + d[1]) as Direction : d;
}

function negate(d: Direction): Direction {
  return ((d[0] === "+" ? "-" : "+") + d[1]) as Direction;
}

// 转轴跟着翻：支点镜像；slide 的轴取镜像，hinge 的轴是绕向（轴向量），镜像后再反向，转的方向才对称。
function mirrorJoint(j: Joint, plane: MirrorPlane): Joint {
  const axis = mirrorDirection(j.axis, plane);
  return { ...j, pivot: mirrorFrame(j.pivot, plane), axis: j.kind === "hinge" ? negate(axis) : axis };
}

// 网格在物体自己的空间里按同一根轴镜像，面的点序反过来保持朝外；UV 原样。导入的网格带着的法线跟着镜像、跟着反序。
function mirrorMesh(mesh: MeshData, plane: MirrorPlane): MeshData {
  const out = makeMesh({
    positions: mesh.positions.map((p) => {
      const q = mirrorVec(p, plane);
      return [q[0] === 0 ? 0 : q[0], q[1], q[2] === 0 ? 0 : q[2]];
    }),
    faces: mesh.faces.map((f) => ({ verts: [...f.verts].reverse(), uvs: [...f.uvs].reverse(), names: f.names })),
    edges: mesh.edges.map((e) => ({ a: e.a, b: e.b, names: e.names, hard: e.hard, crease: e.crease })),
  });
  if (mesh.imported === undefined) return out;
  const flip = (n: Vec3): Vec3 => {
    const q = mirrorVec(n, plane);
    return Object.freeze([q[0] === 0 ? 0 : q[0], q[1], q[2] === 0 ? 0 : q[2]] as const) as Vec3;
  };
  const normals = mesh.imported.normals.map((ns) => Object.freeze([...ns].reverse().map(flip)));
  return Object.freeze({ ...out, imported: Object.freeze({ normals: Object.freeze(normals) }) });
}

function mirrorOne<T extends Placeable>(obj: T, plane: MirrorPlane, record: OpRecord): T {
  const decl = copyDecl(obj.decl);
  if (decl.joint !== null) decl.joint = mirrorJoint(decl.joint, plane);
  const base = { ...obj, placement: mirrorFrame(obj.placement, plane), decl, life: newLife(), createdBy: obj.createdBy };
  let out: T;
  if (obj.kind === "assembly") {
    const asm = obj as Assembly;
    const anchors: AnchorDecl[] = asm.anchors.map((a) => ({ name: a.name, frame: mirrorFrame(a.frame, plane) }));
    out = { ...base, parts: asm.parts.map((p) => mirrorOne(p, plane, record)), anchors } as unknown as T;
  } else {
    out = { ...base, mesh: mirrorMesh((obj as { mesh: MeshData }).mesh, plane) } as T;
  }
  Object.freeze(out);
  setShapeOrigin(out, shapeOriginOf(obj));
  // 镜像出的装配体，部件都是新的、能单独用的（ADR-130）。
  if (out.kind === "assembly") holdLooseParts(out as Assembly);
  return out;
}

function mirrorImpl(objs: Placeable | readonly Placeable[], plane: "x" | "z"): Placeable | Placeable[] {
  const site = callerSite();
  const record = opRecord("mirror", site);
  const many = list(objs);
  const step = `mirror(${many.map((o) => o?.name ?? String(o)).join(", ")}, ${quote(String(plane))})`;
  if (plane !== "x" && plane !== "z") throw geomError("GEOM-002", step, "镜像平面只能是 x 或 z", "写 \"x\"（X=0 平面）或 \"z\"（Z=0 平面）", { actual: String(plane) });
  for (const o of many) assertUsable(o, step);
  const out = many.map((o) => mirrorOne(o, plane, record));
  consume(many, record, step);
  return Array.isArray(objs) ? out : out[0]!;
}

export const at = atImpl as unknown as import("../types.js").AtFn;
export const copy = copyImpl as unknown as import("../types.js").CopyFn;
export const mirror = mirrorImpl as unknown as import("../types.js").MirrorFn;

// ===================== 分布器 =====================

// 父级 XZ 平面上 nx × nz 的网格，中心在原点；先沿 X 排，再沿 Z。
export function grid(nx: number, nz: number, px: number, pz: number): Frame[] {
  assertCount(nx, "nx", "grid");
  assertCount(nz, "nz", "grid");
  assertPositive(px, "间距 px", "grid");
  assertPositive(pz, "间距 pz", "grid");
  const out: Frame[] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      out.push(makeFrame({ ...IDENTITY, origin: [(i - (nx - 1) / 2) * px, 0, (j - (nz - 1) / 2) * pz] }));
    }
  }
  return out;
}

// XZ 平面上半径 r 的圆上均分 n 个，第一个在 +X，按右手绕 +Y 排（第二个往 -Z 走）；每个框是父级的框绕 +Y 转过去，+X 朝外。
export function ring(n: number, r: number): Frame[] {
  assertCount(n, "个数 n", "ring");
  assertPositive(r, "半径 r", "ring");
  const out: Frame[] = [];
  for (let k = 0; k < n; k++) {
    const deg = (360 * k) / n;
    const c = cosDeg(deg);
    const s = sinDeg(deg);
    out.push(makeFrame({ origin: [r * c, 0, -r * s], x: [c, 0, -s], y: [0, 1, 0], z: [s, 0, c] }));
  }
  return out;
}

// 沿路径等距排：按个数时含两头（1 个就在起点），按间距时从起点每隔 pitch 一个；倒圆按真圆弧量长度。框的轴和父级相同。
export function along(path: Path, spacing: { readonly count: number } | { readonly pitch: number }): Frame[] {
  const pieces = pathGeometry(path, "along");
  const total = pieces.reduce((s, p) => s + p.len, 0);
  const ds: number[] = [];
  if ("count" in spacing) {
    assertCount(spacing.count, "个数 count", "along");
    if (spacing.count === 1) ds.push(0);
    else for (let i = 0; i < spacing.count; i++) ds.push((total * i) / (spacing.count - 1));
  } else {
    assertPositive(spacing.pitch, "间距 pitch", "along");
    for (let k = 0; k * spacing.pitch <= total * (1 + 1e-12); k++) ds.push(k * spacing.pitch);
  }
  const pointAt = (d: number): Vec3 => {
    let acc = 0;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i]!;
      const last = i === pieces.length - 1;
      if (p.kind === "corner") continue;
      if (d <= acc + p.len || last) {
        const t = Math.min(d - acc, p.len);
        if (p.kind === "seg") return t >= p.len ? p.b : add3(p.a, scale3(p.dir, t));
        return arcPoint(p, (t / p.r) * (180 / PI)).p;
      }
      acc += p.len;
    }
    return path.points[path.points.length - 1]!;
  };
  return ds.map((d) => makeFrame({ ...IDENTITY, origin: pointAt(d) }));
}
