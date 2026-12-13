// 出自 LGAsset plugin/framework/model/subdivide.ts（feat/lga-v6 e1e41bd）
// 细分 subdivide：控制笼按 Catmull-Clark 细分成光滑的 Solid。级数不由源代码写，按当前档位的旋钮取（固定用的最细一档是两级）。
// 规则搬自 LGAsset 更早的 legacy/src/lga/bmesh.ts 的 catmullClarkBMesh：
//   - 硬度换成「还能硬几级」：硬度 × 4（硬度 1 在四级之内一直是硬的，0.25 只硬第一级），每细分一级减 1，子边继承剩下的；
//   - 边点：在光滑位置（两端点加两个面点的平均）和中点之间按 min(剩下的级数, 1) 插值；
//   - 原来的点：挨着三条以上硬边按角点处理（往原位置拉），两条按折线规则（3/4 原位置 + 两邻点各 1/8），一条以下按光滑规则；
//   - 开口边按硬边处理（控制笼一般是封闭的，这条只为不崩）。
// 名字：子面带父面的名字，父边分出的两段带父边的名字，面里新连的边不起名。
// 软硬：父边硬度为 1 的那一串细分后是硬边，其余是软边；结果的硬度一律为 0（Solid 不再细分）。

import type { ControlCage, MeshData, Name, Solid, Vec2, Vec3 } from "../types.js";
import { assertUsable, callerSite, consume, copyDecl, newObjectBase, opRecord } from "../core/life.js";
import { makeMesh } from "../core/mesh.js";
import type { EdgeInput } from "../core/mesh.js";
import { currentScope } from "../core/scope.js";
import { add3, clamp, lerp, scale3 } from "../core/math.js";
import { edgeKey, requireKind, stepContext } from "./common.js";

// 硬度 1 换成能硬几级（旧代码的约定）。
const SHARP_LEVELS = 4;

interface WorkEdge {
  readonly names: readonly Name[];
  readonly sharp: number;
  readonly hard: boolean;
}

interface WorkFace {
  readonly verts: readonly number[];
  readonly uvs: readonly Vec2[];
  readonly names: readonly Name[];
}

interface Work {
  readonly positions: readonly Vec3[];
  readonly faces: readonly WorkFace[];
  readonly edges: ReadonlyMap<string, WorkEdge>;
}

function mix3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function mid2(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
}

function center(points: readonly Vec3[]): Vec3 {
  let c: Vec3 = [0, 0, 0];
  for (const p of points) c = add3(c, p);
  return scale3(c, 1 / points.length);
}

// 细分一级。新点的次序：原来的点、每个面一个面点、每条边一个边点（边按 a、b 排好的次序）。
function step(w: Work): Work {
  const V = w.positions;
  const facePts = w.faces.map((f) => center(f.verts.map((v) => V[v]!)));
  const edgeFaces = new Map<string, number[]>();
  const vertFaces: number[][] = V.map(() => []);
  const vertEdges: string[][] = V.map(() => []);
  w.faces.forEach((f, fi) => {
    f.verts.forEach((v, i) => {
      vertFaces[v]!.push(fi);
      const key = edgeKey(v, f.verts[(i + 1) % f.verts.length]!);
      const list = edgeFaces.get(key);
      if (list === undefined) edgeFaces.set(key, [fi]);
      else list.push(fi);
    });
  });
  const keys = [...edgeFaces.keys()].sort((x, y) => {
    const [xa, xb] = x.split(":").map(Number) as [number, number];
    const [ya, yb] = y.split(":").map(Number) as [number, number];
    return xa !== ya ? xa - ya : xb - yb;
  });
  for (const key of keys) for (const v of key.split(":").map(Number)) vertEdges[v]!.push(key);

  const out: Vec3[] = [...V];
  const faceBase = out.length;
  out.push(...facePts);
  const edgePt = new Map<string, number>();
  const nextEdges = new Map<string, WorkEdge>();
  const info = (key: string): WorkEdge => w.edges.get(key) ?? { names: [], sharp: 0, hard: false };
  for (const key of keys) {
    const [a, b] = key.split(":").map(Number) as [number, number];
    const adj = edgeFaces.get(key)!;
    const e = info(key);
    const mid = mix3(V[a]!, V[b]!, 0.5);
    const smooth = adj.length === 2 ? scale3(add3(add3(V[a]!, V[b]!), add3(facePts[adj[0]!]!, facePts[adj[1]!]!)), 0.25) : mid;
    const alpha = adj.length < 2 ? 1 : clamp(e.sharp, 0, 1);
    const id = out.length;
    out.push(mix3(smooth, mid, alpha));
    edgePt.set(key, id);
    const child: WorkEdge = { names: e.names, sharp: Math.max(0, e.sharp - 1), hard: e.hard };
    nextEdges.set(edgeKey(a, id), child);
    nextEdges.set(edgeKey(b, id), child);
  }

  for (let v = 0; v < V.length; v++) {
    const inc = vertEdges[v]!;
    const incF = vertFaces[v]!;
    if (inc.length === 0) continue;
    const orig = V[v]!;
    const open: number[] = [];
    const sharp: { nb: number; s: number }[] = [];
    for (const key of inc) {
      const [a, b] = key.split(":").map(Number) as [number, number];
      const nb = a === v ? b : a;
      if (edgeFaces.get(key)!.length < 2) open.push(nb);
      const s = info(key).sharp;
      if (s > 0) sharp.push({ nb, s });
    }
    if (open.length >= 2) {
      out[v] = open.length > 2 ? orig : add3(scale3(orig, 0.75), scale3(add3(V[open[0]!]!, V[open[1]!]!), 0.125));
      continue;
    }
    const n = incF.length;
    const fAvg = center(incF.map((fi) => facePts[fi]!));
    const rAvg = center(inc.map((key) => {
      const [a, b] = key.split(":").map(Number) as [number, number];
      return mix3(V[a]!, V[b]!, 0.5);
    }));
    const smoothV = scale3(add3(add3(fAvg, scale3(rAvg, 2)), scale3(orig, n - 3)), 1 / n);
    if (sharp.length >= 3) {
      let s = 0;
      for (const x of sharp) s += x.s;
      out[v] = mix3(smoothV, orig, clamp(s / sharp.length, 0, 1));
    } else if (sharp.length === 2) {
      const creaseV = add3(scale3(orig, 0.75), scale3(add3(V[sharp[0]!.nb]!, V[sharp[1]!.nb]!), 0.125));
      out[v] = mix3(smoothV, creaseV, clamp((sharp[0]!.s + sharp[1]!.s) * 0.5, 0, 1));
    } else {
      out[v] = smoothV;
    }
  }

  const faces: WorkFace[] = [];
  const inner: WorkEdge = { names: [], sharp: 0, hard: false };
  w.faces.forEach((f, fi) => {
    const k = f.verts.length;
    const fp = faceBase + fi;
    let su = 0;
    let sv = 0;
    for (const uv of f.uvs) {
      su += uv[0];
      sv += uv[1];
    }
    const fpUv: Vec2 = [su / k, sv / k];
    for (let i = 0; i < k; i++) {
      const prev = f.verts[(i - 1 + k) % k]!;
      const cur = f.verts[i]!;
      const nxt = f.verts[(i + 1) % k]!;
      const ePrev = edgePt.get(edgeKey(prev, cur))!;
      const eNext = edgePt.get(edgeKey(cur, nxt))!;
      const uvPrev = f.uvs[(i - 1 + k) % k]!;
      const uvCur = f.uvs[i]!;
      const uvNext = f.uvs[(i + 1) % k]!;
      faces.push({ verts: [cur, eNext, fp, ePrev], uvs: [uvCur, mid2(uvCur, uvNext), fpUv, mid2(uvPrev, uvCur)], names: f.names });
      nextEdges.set(edgeKey(eNext, fp), inner);
    }
  });
  return { positions: out, faces, edges: nextEdges };
}

function fromCage(mesh: MeshData): Work {
  const edges = new Map<string, WorkEdge>();
  for (const e of mesh.edges) edges.set(`${e.a}:${e.b}`, { names: e.names, sharp: e.crease * SHARP_LEVELS, hard: e.crease >= 1 });
  return { positions: mesh.positions, faces: mesh.faces, edges };
}

// 控制笼细分成 Solid：级数按当前档位取；用掉控制笼。
export function subdivide(c: ControlCage): Solid {
  const ctx = stepContext("subdivide", c, [], callerSite());
  assertUsable(c, ctx.step);
  requireKind(c, "cage", ctx);
  const levels = currentScope().knobs.subdivisionLevels;
  let w = fromCage(c.mesh);
  for (let i = 0; i < levels; i++) w = step(w);
  const edges: EdgeInput[] = [];
  for (const [key, e] of w.edges) {
    const [a, b] = key.split(":").map(Number) as [number, number];
    edges.push({ a, b, names: e.names, hard: e.hard, crease: 0 });
  }
  const mesh = makeMesh({ positions: w.positions, faces: w.faces, edges });
  const base = newObjectBase(c.name, opRecord("subdivide", ctx.site), c.placement);
  const res: Solid = { ...base, decl: copyDecl(c.decl), kind: "solid", mesh, uvKey: c.uvKey };
  consume(c, opRecord("subdivide", ctx.site), ctx.step);
  return res;
}
