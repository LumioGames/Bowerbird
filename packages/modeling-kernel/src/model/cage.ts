// 出自 LGAsset plugin/framework/model/cage.ts（feat/lga-v6 e1e41bd）
// 控制笼：cage、pull、crease。
// 三个操作都不改名字；推拉点只在控制笼上做，所以 pull、crease 只收 ControlCage。

import type { ControlCage, EdgeSelector, FaceSelector, PullMove, Solid, Vec3 } from "../types.js";
import { assertUsable, callerSite, consume, copyDecl, newObjectBase, opRecord } from "../core/life.js";
import { makeMesh } from "../core/mesh.js";
import { selectEdges, selectFaces } from "../core/select.js";
import { add3, scale3, sub3 } from "../core/math.js";
import { checkCagePoints, fail, requireKind, stepContext } from "./common.js";
import type { StepContext } from "./common.js";

function cageResult(from: ControlCage | Solid, mesh: ControlCage["mesh"], op: "cage" | "pull" | "crease", ctx: StepContext): ControlCage {
  const base = newObjectBase(from.name, opRecord(op, ctx.site), from.placement);
  return { ...base, decl: copyDecl(from.decl), kind: "cage", mesh, uvKey: from.uvKey };
}

// 粗的 Solid 变成控制笼：网格和名字原样。点数超过 64 报 MODEL-003。
// （LGAsset 里带「不写段数、按 LOD 取」的圆还报 MODEL-006；这里段数固定，不再有这条。）
export function cage(obj: Solid): ControlCage {
  const ctx = stepContext("cage", obj, [], callerSite());
  assertUsable(obj, ctx.step);
  requireKind(obj, "solid", ctx);
  checkCagePoints(obj.mesh, ctx);
  const res = cageResult(obj, obj.mesh, "cage", ctx);
  consume(obj, opRecord("cage", ctx.site), ctx.step);
  return res;
}

function badMove(ctx: StepContext, problem: string, actual?: string): never {
  throw fail(ctx, {
    code: "GEOM-002",
    problem,
    actual,
    allowed: "{ x, y, z } 里写一到三个有限数，或者只写 { scale }（大于 0 的有限数）",
    fix: "平移和缩放分两步写",
  });
}

// 平移选中面上的点（物体自己的轴上，单位米），或以这些点的中心（各点的平均）缩放。
export function pull(c: ControlCage, faces: FaceSelector, move: PullMove): ControlCage {
  const ctx = stepContext("pull", c, [faces, move], callerSite());
  assertUsable(c, ctx.step);
  requireKind(c, "cage", ctx);
  const keys = move !== null && typeof move === "object" ? Object.keys(move).filter((k) => (move as Record<string, unknown>)[k] !== undefined) : [];
  const isScale = keys.includes("scale");
  if (keys.length === 0) badMove(ctx, "推法什么都没写");
  if (isScale && keys.length > 1) badMove(ctx, "推法里平移和缩放写在了一起", keys.join("、"));
  if (keys.some((k) => !["x", "y", "z", "scale"].includes(k))) badMove(ctx, "推法里有不认识的项", keys.join("、"));
  for (const k of keys) {
    const v = (move as Record<string, unknown>)[k];
    if (typeof v !== "number" || !Number.isFinite(v) || (k === "scale" && v <= 0)) badMove(ctx, `推法的 ${k} 不合法`, String(v));
  }
  const mesh = c.mesh;
  const selected = selectFaces(mesh, faces, ctx);
  const verts = [...new Set(selected.flatMap((fi) => mesh.faces[fi]!.verts))].sort((a, b) => a - b);
  const moved = new Set(verts);
  let at: (p: Vec3) => Vec3;
  if (isScale) {
    const s = (move as { readonly scale: number }).scale;
    let center: Vec3 = [0, 0, 0];
    for (const v of verts) center = add3(center, mesh.positions[v]!);
    center = scale3(center, 1 / verts.length);
    at = (p) => add3(center, scale3(sub3(p, center), s));
  } else {
    const o = move as { readonly x?: number; readonly y?: number; readonly z?: number };
    const d: Vec3 = [o.x ?? 0, o.y ?? 0, o.z ?? 0];
    at = (p) => add3(p, d);
  }
  const positions = mesh.positions.map((p, i) => (moved.has(i) ? at(p) : p));
  const next = makeMesh({ positions, faces: mesh.faces, edges: mesh.edges });
  const res = cageResult(c, next, "pull", ctx);
  consume(c, opRecord("pull", ctx.site), ctx.step);
  return res;
}

// 给选中的边设硬度 0 到 1；1 是细分后仍是硬边。
export function crease(c: ControlCage, edges: EdgeSelector, hardness: number): ControlCage {
  const ctx = stepContext("crease", c, [edges, hardness], callerSite());
  assertUsable(c, ctx.step);
  requireKind(c, "cage", ctx);
  if (typeof hardness !== "number" || !(hardness >= 0 && hardness <= 1)) {
    throw fail(ctx, {
      code: "MODEL-005",
      problem: "硬度不在 0 到 1",
      actual: String(hardness),
      allowed: "0 到 1，1 是细分后仍是硬边",
      fix: "改到范围内",
    });
  }
  const mesh = c.mesh;
  const picked = new Set(selectEdges(mesh, edges, ctx));
  const next = makeMesh({
    positions: mesh.positions,
    faces: mesh.faces,
    edges: mesh.edges.map((e, i) => (picked.has(i) ? { ...e, crease: hardness } : e)),
  });
  const res = cageResult(c, next, "crease", ctx);
  consume(c, opRecord("crease", ctx.site), ctx.step);
  return res;
}
