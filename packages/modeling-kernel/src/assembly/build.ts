// 出自 LGAsset plugin/framework/assembly/build.ts（feat/lga-v6 e1e41bd）
// 展开装配树：查 build 的返回值，把 Assembly、Solid、挂点、转轴排成一列节点（父节点在前），各带相对父节点和模型空间里的框。
// 转轴在子部件和它的父级之间插一个节点，框是支点；子部件的框换到支点的空间里（模型空间里的位置不变）。
// 挂点挂在它跟着动的刚体的节点下：声明它的装配体最近的一层带转轴的子部件，都没有就是根。
// LGAsset 的这一份还管三角面预算、材质表、合图、贴图和多级 LOD，这里只留装配树；网格和材质由 run/to-built.ts 转成 BuiltModel。

import type { Anchor, Assembly, ControlCage, FrameData, Joint, Name, Placeable, Solid, SourceSite } from "../types.js";
import { ModelingError } from "../core/error.js";
import { assertUsable } from "../core/life.js";
import { IDENTITY_FRAME } from "../core/math.js";
import { frameToLocal, frameToParent } from "../geom/frame.js";

export type TreeNodeKind = "group" | "part" | "anchor" | "joint";

// 展开后的一个节点。
export interface TreeNode {
  readonly name: string;
  // 点号连的全名：根就是自己的名字，根下面的从根的子节点起连（如 lid.band）。
  readonly path: string;
  readonly parent: number | null;
  readonly kind: TreeNodeKind;
  // 相对父节点的框。
  readonly local: FrameData;
  // 模型空间里的框（静止姿态）。
  readonly world: FrameData;
  // group、part 对应的物体（part 是 Solid，回放时也可能是控制笼）；anchor、joint 为 null。
  readonly object: Solid | ControlCage | Assembly | null;
  // joint 节点的转轴。
  readonly joint: Joint | null;
}

interface Walk {
  readonly nodes: TreeNode[];
  // 转轴名 → 它带着动的子部件的节点。
  readonly bodies: Map<Name, number>;
  readonly joints: Joint[];
  readonly anchors: { readonly anchor: Anchor; readonly body: number }[];
}

// build 的返回值必须是 assembly(...)，否则抛 CODE-001；还要能整件用：已经用掉的、拆开了的（ADR-130）抛 CODE-010。site 是 defineModel 那一行。
export function rootAssembly(value: unknown, modelName: string, site: SourceSite | null): Assembly {
  if (typeof value !== "object" || value === null || (value as { kind?: unknown }).kind !== "assembly") {
    const kind = typeof value === "object" && value !== null ? (value as { kind?: unknown }).kind : undefined;
    throw new ModelingError({
      code: "CODE-001",
      site: site ?? undefined,
      object: modelName,
      step: "build",
      problem: "build 没有返回 assembly(...)",
      actual: kind === "solid" ? "一个 Solid" : kind === undefined ? String(value) : String(kind),
      fix: "build 最后返回 assembly(名, [部件...])；只有一个部件也包一层",
    });
  }
  assertUsable(value as Assembly, "build", site);
  return value as Assembly;
}

function join(parentPath: string, name: string): string {
  return parentPath === "" ? name : `${parentPath}.${name}`;
}

function push(w: Walk, node: TreeNode): number {
  w.nodes.push(Object.freeze(node));
  return w.nodes.length - 1;
}

// 展开一个物体和它下面的全部。parentPath 是它的父节点用来连全名的前缀（根的子节点为 ""）；
// body 是它跟着动的刚体的节点（根为 0）；ownJoint 为假时不看它自己身上的转轴（回放里还没装配的物体）。
function walk(w: Walk, obj: Solid | ControlCage | Assembly, parent: number, parentPath: string, parentWorld: FrameData, body: number, ownJoint: boolean): void {
  let at = parent;
  let atWorld = parentWorld;
  let local = obj.placement;
  const j = ownJoint && obj.kind !== "cage" ? obj.decl.joint : null;
  if (j !== null) {
    if (w.joints.some((e) => e.name === j.name)) {
      throw new ModelingError({
        code: "ASM-002",
        object: obj.name,
        step: "assembly",
        problem: `转轴名 ${j.name} 在这个模型里重复了（复制带转轴的部件会带着同名转轴）`,
        validNames: w.joints.map((e) => e.name),
        fix: "改名；要复制的部件先复制、再各自声明转轴",
      });
    }
    w.joints.push(j);
    const jw = frameToParent(parentWorld, j.pivot);
    at = push(w, { name: j.name, path: join(parentPath, j.name), parent, kind: "joint", local: j.pivot, world: jw, object: null, joint: j });
    atWorld = jw;
    local = frameToLocal(j.pivot, obj.placement);
  }
  const world = frameToParent(atWorld, local);
  const path = join(parentPath, obj.name);
  const kind = obj.kind === "assembly" ? "group" : "part";
  const me = push(w, { name: obj.name, path, parent: at, kind, local, world, object: obj, joint: null });
  const myBody = j !== null ? me : body;
  if (j !== null) w.bodies.set(j.name, me);
  if (obj.kind !== "assembly") return;
  collectAnchors(w, obj, world, myBody);
  for (const p of obj.parts) walk(w, p, me, path, world, myBody, true);
}

function collectAnchors(w: Walk, a: Assembly, world: FrameData, body: number): void {
  for (const x of a.anchors) {
    if (w.anchors.some((b) => b.anchor.name === x.name)) {
      throw new ModelingError({
        code: "ASM-001",
        object: a.name,
        step: "assembly",
        problem: `挂点名 ${x.name} 重复了`,
        validNames: w.anchors.map((b) => b.anchor.name),
        fix: "改名",
      });
    }
    // 挂点跟着声明它的装配体所在的刚体动；坐标框照旧是静止姿态下模型空间里的。
    w.anchors.push({ anchor: Object.freeze({ name: x.name, frame: frameToParent(world, x.frame), part: w.nodes[body]!.name }), body });
  }
}

// 挂点节点排在最后，挂在各自的刚体节点下，框换到那个节点的空间里。
function placeAnchors(w: Walk): void {
  for (const { anchor, body } of w.anchors) {
    const b = w.nodes[body]!;
    const path = body === 0 ? anchor.name : `${b.path}.${anchor.name}`;
    push(w, { name: anchor.name, path, parent: body, kind: "anchor", local: frameToLocal(b.world, anchor.frame), world: anchor.frame, object: null, joint: null });
  }
}

// 同一个父节点下不能有两个同名的子节点（部件、挂点、转轴的名字各自不重复，但互相之间可能撞上）：撞上的报错。
// 从第 from 个节点查起（回放时的根是借模型名起的，不和物体比）。
function checkPaths(nodes: readonly TreeNode[], from: number): void {
  const seen = new Map<string, TreeNode>();
  for (const n of nodes.slice(from)) {
    const prev = seen.get(n.path);
    if (prev === undefined) {
      seen.set(n.path, n);
      continue;
    }
    const what = (k: TreeNodeKind): string => (k === "anchor" ? "挂点" : k === "joint" ? "转轴" : "部件");
    throw new ModelingError({
      code: n.kind === "anchor" ? "ASM-001" : n.kind === "joint" ? "ASM-002" : "CODE-012",
      object: n.name,
      step: "assembly",
      problem: `${what(prev.kind)} ${prev.path} 和${what(n.kind)} ${n.path} 同名，模型里分不开`,
      fix: `给其中一个改名，如 ${n.name}_${n.kind}`,
    });
  }
}

// 展开整个模型：根是 build 返回的装配体，不能带转轴（它没有父级）。
export function expandTree(top: Assembly): readonly TreeNode[] {
  if (top.decl.joint !== null) {
    throw new ModelingError({
      code: "ASM-002",
      object: top.name,
      step: "assembly",
      problem: "整个模型（build 返回的装配体）不能带转轴：它没有父级",
      fix: "转轴声明在会动的部件上",
    });
  }
  const w: Walk = { nodes: [], bodies: new Map(), joints: [], anchors: [] };
  const world = top.placement;
  push(w, { name: top.name, path: top.name, parent: null, kind: "group", local: top.placement, world, object: top, joint: null });
  collectAnchors(w, top, world, 0);
  for (const p of top.parts) walk(w, p, 0, "", world, 0, true);
  placeAnchors(w);
  checkPaths(w.nodes, 0);
  return w.nodes;
}

// 回放时的模型：根是一个以模型名命名的空组，那一步之后还在的物体各挂在根下面（自己身上的转轴不算，还没装配）。
export function expandLive(modelName: string, objects: readonly Placeable[]): readonly TreeNode[] {
  const w: Walk = { nodes: [], bodies: new Map(), joints: [], anchors: [] };
  push(w, { name: modelName, path: modelName, parent: null, kind: "group", local: IDENTITY_FRAME, world: IDENTITY_FRAME, object: null, joint: null });
  for (const o of objects) walk(w, o, 0, "", IDENTITY_FRAME, 0, false);
  placeAnchors(w);
  checkPaths(w.nodes, 1);
  return w.nodes;
}
