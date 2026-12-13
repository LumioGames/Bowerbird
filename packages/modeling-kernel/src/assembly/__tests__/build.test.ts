// 出自 LGAsset tests/assembly-build.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 装配树展开成 BuiltModel（assembly/build.ts、run/to-built.ts），经 runModel 跑。
// 和 LGAsset 不同：buildAsset 换成 runModel，结果是节点树（contract.ts 的 BuiltModel），不再按刚体合网格；
// 宝箱、纯色方盒两份资产代码没有一起导出来，用到它们的用例（各级 LOD 的面数、贴图和合图、摘要）随多级 LOD、贴图、面数预算一起不搬；
// 物体没声明材质不再报错（material 为 null）。
// 边界清单：
//   build 只调用一次，在最细的一档里跑。参数没声明、超出范围报 CODE-006；不传用默认值，结果里带着参数值。
//   build 没返回装配体报 CODE-001，位置是 defineModel 那一行。
//   节点：组、部件、转轴、挂点，父节点在前，全名用点号连；转轴插在子部件和它的父级之间，矩阵是支点，子部件换到支点的空间里，
//     模型空间里的位置不变；转轴的轴写在转轴节点自己的空间里；套在里面的转轴挂在外面那个转轴带着的子树里。
//   挂点挂在它跟着动的刚体的节点下（声明它的装配体最近的带转轴的那一层，没有就是根），模型空间里的位置不变。
//   转轴名重复报 ASM-002；部件、挂点、转轴同一层同名报错。
//   网格：索引不越界、没有退化三角形、法线单位长且和三角形朝向一致；硬边断开（方盒 24 个点）、软边平滑（圆柱侧面共用点）。
//   材质：按名字合并、按第一次用到的先后编号；只给名字的和定义的同名时用定义的；同名定义两次数值不同报 MAT-002；没声明的为 null。
//   贴图：相对 defineMaterial 所在的那份源解析，按文件头认 PNG、JPEG、WebP，同一张只放一次；取不到报 missing-file，句子里有材质名和路径。
//   回放：做到第 N 步时，那一步之后还在的物体各挂在根下面（装配体是组、控制笼是部件），自己身上的转轴不算。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { BuiltMesh, BuiltModel, ModelError, Vec3 } from "../../contract.js";
import { transformPoint, worldMatrix } from "../../contract-util.js";
import { currentScope } from "../../core/scope.js";
import { assembly, at, bbox, box, cage, copy, cylinder, defineMaterial, defineModel, joint, material } from "../../index.js";
import { runModel } from "../../run/run-model.js";
import { brass } from "./shared/materials.js";

const FILE_PATH = fileURLToPath(import.meta.url);
const FILE = path.basename(FILE_PATH);
const SITES = { prefix: path.dirname(FILE_PATH) + "/", lineOffset: 0 };
const LINES = fs.readFileSync(FILE_PATH, "utf8").split("\n");

function lineOf(text: string): number {
  const i = LINES.findIndex((l) => l.includes(text));
  assert.ok(i >= 0, `找不到「${text}」`);
  return i + 1;
}

const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}：${a} 对 ${b}`);
const nearVec = (a: ArrayLike<number>, b: ArrayLike<number>, tol: number, what: string) => {
  for (let i = 0; i < 3; i++) near(a[i]!, b[i]!, tol, `${what}[${i}]`);
};

function run(model: unknown, opts: { params?: Record<string, number>; files?: Record<string, Uint8Array>; untilStep?: number } = {}) {
  return runModel(model, { entry: FILE, files: opts.files ?? {}, sites: SITES, ...(opts.params ? { params: opts.params } : {}), ...(opts.untilStep === undefined ? {} : { untilStep: opts.untilStep }) });
}

function built(model: unknown, opts: Parameters<typeof run>[1] = {}): BuiltModel {
  const r = run(model, opts);
  if (!r.ok) throw new Error(`${r.error.code} ${r.error.message}`);
  return r.model;
}

function failure(model: unknown, opts: Parameters<typeof run>[1] = {}): ModelError {
  const r = run(model, opts);
  if (r.ok) throw new Error("应当报错，却跑通了");
  return r.error;
}

function vert(m: BuiltMesh, i: number): Vec3 {
  return [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
}

function nodeIndex(m: BuiltModel, path: string): number {
  const i = m.nodes.findIndex((n) => n.path === path);
  assert.ok(i >= 0, `没有节点 ${path}`);
  return i;
}

// 节点在模型空间里的原点和一个方向（节点自己空间里的 d）。
function worldOrigin(m: BuiltModel, path: string): Vec3 {
  return transformPoint(worldMatrix(m, nodeIndex(m, path)), [0, 0, 0]);
}
function worldDir(m: BuiltModel, path: string, d: Vec3): Vec3 {
  const w = worldMatrix(m, nodeIndex(m, path));
  const o = transformPoint(w, [0, 0, 0]);
  const p = transformPoint(w, d);
  return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
}

const crate = defineModel({
  name: "crate",
  params: { size: { default: 0.4, min: 0.1, max: 1 } },
  build(p) {
    const b = box("crate", p.size!, p.size!, p.size!);
    material(b, "plastic");
    return assembly("crate_asset", [b]);
  },
});

describe("只生成一遍，在最细的一档", () => {
  it("build 只调用一次，生成范围是第 0 档", () => {
    const calls: number[] = [];
    const probe = defineModel({
      name: "probe",
      build() {
        calls.push(currentScope().lod);
        const b = box("b", 0.2, 0.2, 0.2);
        return assembly("probe", [b]);
      },
    });
    built(probe);
    assert.deepEqual(calls, [0]);
  });
});

describe("参数", () => {
  it("参数没声明、超出范围报 CODE-006；不传用默认值，结果里带着参数值", () => {
    assert.equal(failure(crate, { params: { width: 1 } }).code, "CODE-006");
    assert.equal(failure(crate, { params: { size: 2 } }).code, "CODE-006");
    assert.deepEqual(built(crate).params, { size: 0.4 });
    const big = built(crate, { params: { size: 0.8 } });
    assert.deepEqual(big.params, { size: 0.8 });
    near(big.bounds.max[1], 0.8, 1e-6, "方盒的最高点");
  });
  it("参数表不合法报 CODE-006，位置是 defineModel 那一行", () => {
    const bad = defineModel({ name: "bad_params", params: { size: { default: 2, min: 0, max: 1 } }, build: () => assembly("x", [box("x", 1, 1, 1)]) });
    const e = failure(bad);
    assert.equal(e.code, "CODE-006");
    assert.deepEqual([e.site?.file, e.site?.line], [FILE, lineOf('name: "bad_params"')]);
  });
});

describe("build 的返回值和材质", () => {
  it("build 没返回装配体报 CODE-001，位置是 defineModel 那一行", () => {
    const solidOnly = defineModel({ name: "solid_only", build: () => box("b", 0.1, 0.1, 0.1) });
    const e = failure(solidOnly);
    assert.equal(e.code, "CODE-001");
    assert.deepEqual([e.site?.file, e.site?.line], [FILE, lineOf('name: "solid_only"')]);
  });
  it("物体没声明材质不报错，部件的 material 为 null", () => {
    const bare = defineModel({ name: "bare", build: () => assembly("bare", [box("b", 0.1, 0.1, 0.1)]) });
    const m = built(bare);
    assert.deepEqual(m.materials, []);
    assert.equal(m.nodes[1]!.material, null);
  });
});

describe("装配后的转轴和挂点", () => {
  // 柜子：柜门（带转轴和挂点）收成 door_set；整个 door_set 转 90 度、挪到 (0.7, 0.4, 0.5)。门里还有一个滑动的小抽屉，套在门的转轴里。
  function doorSet() {
    const frame = box("frame", 0.4, 0.6, 0.02);
    material(frame, "pine_wood");
    const hingeAt = bbox(frame, "-X+Z");
    const door = at(box("door", 0.4, 0.6, 0.02), hingeAt, { x: 0.2 });
    material(door, "pine_wood");
    joint("door_hinge", door, hingeAt, { kind: "hinge", axis: "+Y", range: [0, 90] });
    const drawer = at(box("drawer", 0.1, 0.05, 0.1), bbox(frame, "+Y"));
    material(drawer, "pine_wood");
    joint("drawer_slide", drawer, bbox(frame, "+Y"), { kind: "slide", axis: "+Z", range: [0, 0.08] });
    const inner = assembly("inner", [door, drawer]);
    joint("inner_hinge", inner, bbox(frame, "+X"), { kind: "hinge", axis: "+Y", range: [-45, 45] });
    return assembly("door_set", [frame, inner], { anchors: { knob: bbox(frame, "+Z") } });
  }
  const cabinet = defineModel({
    name: "cabinet",
    build() {
      const body = box("body", 0.6, 0.8, 0.4);
      material(body, "pine_wood");
      const placed = at(doorSet(), bbox(body, "+X").move({ x: 0.4, z: 0.5 }).turn({ ry: 90 }));
      return assembly("cabinet", [body, placed]);
    },
  });
  const m = built(cabinet);
  // door_set 的框：原点 (0.3 + 0.4, 0.4, 0.5)，绕 +Y 转 90 度：x → (0, 0, -1)，z → (1, 0, 0)。
  const toModel = (p: Vec3): Vec3 => [0.7 + p[2], 0.4 + p[1], 0.5 - p[0]];

  it("节点：父节点在前，全名用点号连，转轴插在子部件和它的父级之间，挂点在最后", () => {
    assert.deepEqual(
      m.nodes.map((n) => [n.path, n.kind, n.parent === null ? null : m.nodes[n.parent]!.path]),
      [
        ["cabinet", "group", null],
        ["body", "part", "cabinet"],
        ["door_set", "group", "cabinet"],
        ["door_set.frame", "part", "door_set"],
        ["door_set.inner_hinge", "joint", "door_set"],
        ["door_set.inner", "group", "door_set.inner_hinge"],
        ["door_set.inner.door_hinge", "joint", "door_set.inner"],
        ["door_set.inner.door", "part", "door_set.inner.door_hinge"],
        ["door_set.inner.drawer_slide", "joint", "door_set.inner"],
        ["door_set.inner.drawer", "part", "door_set.inner.drawer_slide"],
        ["knob", "anchor", "cabinet"],
      ],
    );
    m.nodes.forEach((n, i) => {
      if (n.parent !== null) assert.ok(n.parent < i, `${n.path} 的父节点排在后面`);
      assert.equal(n.matrix.length, 16);
      assert.equal(n.mesh !== null, n.kind === "part", n.path);
      assert.equal(n.joint !== null, n.kind === "joint", n.path);
    });
  });
  it("转轴节点的矩阵是支点：原点换算到模型空间，轴写在转轴节点自己的空间里，范围原样", () => {
    nearVec(worldOrigin(m, "door_set.inner.door_hinge"), toModel([-0.2, 0.3, 0.01]), 1e-12, "door_hinge 的支点");
    nearVec(worldOrigin(m, "door_set.inner.drawer_slide"), toModel([0, 0.6, 0]), 1e-12, "drawer_slide 的支点");
    nearVec(worldOrigin(m, "door_set.inner_hinge"), toModel([0.2, 0.3, 0]), 1e-12, "inner_hinge 的支点");
    nearVec(worldDir(m, "door_set.inner_hinge", [1, 0, 0]), [0, 0, -1], 1e-12, "支点的 x 轴跟着转");
    const j = (p: string) => m.nodes[nodeIndex(m, p)]!.joint!;
    assert.deepEqual([j("door_set.inner.door_hinge").kind, [...j("door_set.inner.door_hinge").range]], ["hinge", [0, 90]]);
    assert.deepEqual([j("door_set.inner.drawer_slide").kind, [...j("door_set.inner.drawer_slide").range]], ["slide", [0, 0.08]]);
    nearVec(worldDir(m, "door_set.inner.door_hinge", j("door_set.inner.door_hinge").axis), [0, 1, 0], 1e-12, "door_hinge 的轴");
    nearVec(worldDir(m, "door_set.inner.drawer_slide", j("door_set.inner.drawer_slide").axis), [1, 0, 0], 1e-12, "drawer_slide 的轴（door_set 的 +Z 转到模型的 +X）");
  });
  it("子部件换到支点的空间里以后，模型空间里的位置不变", () => {
    nearVec(worldOrigin(m, "door_set.inner.door"), toModel([0, 0.3, 0.01]), 1e-12, "门的原点");
    nearVec(worldOrigin(m, "door_set.inner.drawer"), toModel([0, 0.6, 0]), 1e-12, "抽屉的原点");
    nearVec(worldOrigin(m, "door_set.inner"), toModel([0, 0, 0]), 1e-12, "inner 没摆过，和 door_set 同一个原点");
  });
  it("挂点在它跟着动的刚体下：door_set 自己不带转轴，knob 在根下；位置换算到模型空间", () => {
    nearVec(worldOrigin(m, "knob"), toModel([0, 0.3, 0.01]), 1e-12, "knob");
  });
  it("挂点声明在套在带转轴的装配体里的装配体上，跟着带转轴的那一层", () => {
    const nested = defineModel({
      name: "nested",
      build() {
        const body = box("body", 0.4, 0.4, 0.4);
        material(body, "pine_wood");
        const top = bbox(body, "+Y");
        const leaf = at(box("leaf", 0.4, 0.02, 0.4), top);
        material(leaf, "pine_wood");
        // 挂点声明在没带转轴的 leaf_inner 上，leaf_inner 收在带转轴的 leaf_set 里：跟着 leaf_set 动。
        const edge = bbox(leaf, "+Z");
        const inner = assembly("leaf_inner", [leaf], { anchors: { grip: bbox(leaf, "+Y") } });
        const set = assembly("leaf_set", [inner], { anchors: { edge } });
        joint("leaf_hinge", set, top, { kind: "hinge", axis: "+X", range: [0, 90] });
        return assembly("nested", [body, set], { anchors: { foot: bbox(body, "-Y") } });
      },
    });
    const b = built(nested);
    const anchors = b.nodes.filter((n) => n.kind === "anchor");
    assert.deepEqual(anchors.map((n) => [n.path, b.nodes[n.parent!]!.path]), [["foot", "nested"], ["leaf_set.edge", "leaf_set"], ["leaf_set.grip", "leaf_set"]]);
    nearVec(worldOrigin(b, "foot"), [0, 0, 0], 1e-12, "foot");
    nearVec(worldOrigin(b, "leaf_set.edge"), [0, 0.41, 0.2], 1e-12, "edge");
    nearVec(worldOrigin(b, "leaf_set.grip"), [0, 0.42, 0], 1e-12, "grip");
  });
  it("转轴名重复报 ASM-002（复制带转轴的部件会带着同名转轴）", () => {
    const twin = defineModel({
      name: "twin",
      build() {
        const f = bbox(box("ref", 0.1, 0.1, 0.1), "+Y");
        const a = at(box("flap", 0.1, 0.1, 0.1), f);
        joint("flap_hinge", a, f, { kind: "hinge", axis: "+X", range: [0, 90] });
        const b = at(box("base_box", 0.1, 0.1, 0.1), f);
        return assembly("twin", [a, b]);
      },
    });
    assert.ok(run(twin).ok);
    const dup = defineModel({
      name: "dup",
      build() {
        const f = bbox(box("ref", 0.1, 0.1, 0.1), "+Y");
        const a = at(box("flap", 0.1, 0.1, 0.1), f);
        joint("flap_hinge", a, f, { kind: "hinge", axis: "+X", range: [0, 90] });
        const b = at(a, f.move({ x: 0.3 }));
        const c = at(box("flap_b", 0.1, 0.1, 0.1), f);
        joint("flap_hinge", c, f, { kind: "hinge", axis: "+X", range: [0, 90] });
        return assembly("dup", [b, c]);
      },
    });
    assert.equal(failure(dup).code, "ASM-002");
  });
  it("整个模型带转轴报 ASM-002；部件和挂点同一层同名报 ASM-001", () => {
    const rooted = defineModel({
      name: "rooted",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        const foot = bbox(a, "-Y");
        const root = assembly("rooted", [a]);
        joint("root_hinge", root, foot, { kind: "hinge", axis: "+X", range: [0, 90] });
        return root;
      },
    });
    assert.equal(failure(rooted).code, "ASM-002");
    const clash = defineModel({
      name: "clash",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        const b = box("b", 0.1, 0.1, 0.1);
        return assembly("clash", [a, b], { anchors: { a: bbox(b, "+Y") } });
      },
    });
    assert.equal(failure(clash).code, "ASM-001");
  });
});

describe("网格", () => {
  function checkMesh(m: BuiltMesh, what: string) {
    const n = m.positions.length / 3;
    assert.equal(m.normals.length, n * 3);
    assert.equal(m.uvs.length, n * 2);
    assert.equal(m.triFace.length, m.indices.length / 3);
    assert.equal(m.edges.length, m.edgeNames.length * 6);
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [m.indices[t]!, m.indices[t + 1]!, m.indices[t + 2]!];
      assert.ok(a < n && b < n && c < n, `${what}：索引越界`);
      assert.ok(m.triFace[t / 3]! < m.faces.length, `${what}：triFace 越界`);
      const p = vert(m, a), q = vert(m, b), r = vert(m, c);
      const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], e2 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
      const cr = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const len = Math.hypot(cr[0]!, cr[1]!, cr[2]!);
      assert.ok(len > 1e-10, `${what}：第 ${t / 3} 个三角形退化`);
      for (const v of [a, b, c]) {
        const nn = [m.normals[v * 3]!, m.normals[v * 3 + 1]!, m.normals[v * 3 + 2]!];
        near(Math.hypot(nn[0]!, nn[1]!, nn[2]!), 1, 1e-6, `${what}：法线长度`);
        assert.ok((nn[0]! * cr[0]! + nn[1]! * cr[1]! + nn[2]! * cr[2]!) / len > 0.3, `${what}：第 ${t / 3} 个三角形和它的法线反了`);
      }
    }
  }
  it("硬边断开：方盒 6 块面 12 个三角形、24 个点，每个点的法线是面的法线；12 条边一条不落", () => {
    const m = built(crate).nodes[1]!.mesh!;
    checkMesh(m, "方盒");
    assert.equal(m.indices.length, 36);
    assert.equal(m.positions.length / 3, 24);
    assert.equal(m.faces.length, 6);
    assert.equal(m.edgeNames.length, 12);
    assert.deepEqual([...m.triFace], [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    for (let i = 0; i < 24; i++) {
      const nn = [m.normals[i * 3]!, m.normals[i * 3 + 1]!, m.normals[i * 3 + 2]!].map(Math.abs).sort();
      assert.deepEqual(nn, [0, 0, 1]);
    }
  });
  it("软边平滑：圆柱侧面相邻的面共用点，侧面的法线沿半径", () => {
    const tube = defineModel({
      name: "tube",
      build() {
        const c = cylinder("tube", 0.2, 0.5, { segments: 8 });
        return assembly("tube_asset", [c]);
      },
    });
    const m = built(tube).nodes[1]!.mesh!;
    checkMesh(m, "圆柱");
    const side: string[] = [];
    for (let i = 0; i < m.positions.length / 3; i++) {
      const [x, y, z] = vert(m, i);
      if (Math.abs(m.normals[i * 3 + 1]!) < 1e-9) {
        side.push(`${x},${y},${z}`);
        near(m.normals[i * 3]! * z - m.normals[i * 3 + 2]! * x, 0, 1e-6, "侧面的法线沿半径");
      }
    }
    // 侧面上下两圈各 8 个位置；相邻两段共用点，只有 UV 接缝那一条竖线上多一对。
    assert.equal(new Set(side).size, 16);
    assert.ok(side.length <= 18, `侧面有 ${side.length} 个点`);
  });
  it("faces 照面的顺序，带着名字和造出它的那一步", () => {
    const m = built(crate);
    const mesh = m.nodes[1]!.mesh!;
    assert.deepEqual(mesh.faces.map((f) => f.step), [0, 0, 0, 0, 0, 0]);
    assert.ok(mesh.faces.some((f) => f.names.includes("top") && f.names.includes("crate.top")));
  });
});

describe("材质和贴图", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);

  it("按名字合并，按第一次用到的先后编号；只给名字的遇到同名的定义，用定义的数值", () => {
    const oak = defineMaterial("oak", { color: "#8A5A2B", roughness: 0.7 });
    const mixed = defineModel({
      name: "mixed",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        material(a, "steel");
        const b = at(box("b", 0.1, 0.1, 0.1), bbox(a, "+X"));
        material(b, "oak");
        const c = at(box("c", 0.1, 0.1, 0.1), bbox(b, "+X"));
        material(c, oak);
        const d = at(box("d", 0.1, 0.1, 0.1), bbox(c, "+X"));
        material(d, defineMaterial("steel"));
        return assembly("mixed", [a, b, c, d]);
      },
    });
    const m = built(mixed);
    assert.deepEqual(m.materials, [
      { name: "steel", color: "#8c8c8c", roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: true },
      { name: "oak", color: "#8a5a2b", roughness: 0.7, metallic: 0, colorImage: null, normalImage: null, defined: true },
    ]);
    assert.deepEqual(m.nodes.slice(1).map((n) => n.material), [0, 1, 1, 0]);
  });
  it("只给了名字的 defined 为假，数值是默认的", () => {
    const m = built(crate);
    assert.deepEqual(m.materials, [{ name: "plastic", color: "#8c8c8c", roughness: 0.8, metallic: 0, colorImage: null, normalImage: null, defined: false }]);
  });
  it("同名定义两次：数值相同合成一个，不同报 MAT-002", () => {
    const twice = (second: { color: string }) =>
      defineModel({
        name: "twice",
        build() {
          const a = box("a", 0.1, 0.1, 0.1);
          material(a, defineMaterial("paint", { color: "#ff0000" }));
          const b = at(box("b", 0.1, 0.1, 0.1), bbox(a, "+X"));
          material(b, defineMaterial("paint", second));
          return assembly("twice", [a, b]);
        },
      });
    assert.equal(built(twice({ color: "#FF0000" })).materials.length, 1);
    assert.equal(failure(twice({ color: "#00ff00" })).code, "MAT-002");
  });
  it("贴图相对 defineMaterial 所在的那份源；按文件头认图片种类；同一张只放一次", () => {
    const wood = defineMaterial("wood", { colorMap: "tex/wood.jpg", normalMap: "./tex/wood_n.webp" });
    const wood2 = defineMaterial("wood2", { colorMap: "./tex/wood.jpg" });
    const textured = defineModel({
      name: "textured",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        material(a, wood);
        const b = at(box("b", 0.1, 0.1, 0.1), bbox(a, "+X"));
        material(b, brass);
        const c = at(box("c", 0.1, 0.1, 0.1), bbox(b, "+X"));
        material(c, wood2);
        return assembly("textured", [a, b, c]);
      },
    });
    const files = { "tex/wood.jpg": JPEG, "tex/wood_n.webp": WEBP, "tex/brass.png": PNG, "tex/unused.png": PNG };
    const m = built(textured, { files });
    assert.deepEqual(m.images.map((i) => [i.path, i.mime]), [["tex/wood.jpg", "image/jpeg"], ["tex/wood_n.webp", "image/webp"], ["tex/brass.png", "image/png"]]);
    assert.equal(m.images[2]!.data, PNG);
    assert.deepEqual(m.materials.map((x) => [x.name, x.colorImage, x.normalImage]), [["wood", 0, 1], ["brass", 2, null], ["wood2", 0, null]]);
  });
  it("贴图取不到报 missing-file：句子里有材质名和路径，位置是 defineMaterial 那一行", () => {
    const lost = defineMaterial("lost", { colorMap: "./tex/missing.png" });
    const model = defineModel({
      name: "lost_model",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        material(a, lost);
        return assembly("lost_model", [a]);
      },
    });
    const e = failure(model);
    assert.equal(e.code, "missing-file");
    assert.match(e.message, /lost/);
    assert.match(e.message, /tex\/missing\.png/);
    assert.deepEqual([e.site?.file, e.site?.line], [FILE, lineOf('const lost = defineMaterial("lost"')]);
    // 跑出资产库的路径也算取不到。
    const escape = defineModel({
      name: "escape",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        material(a, defineMaterial("far", { colorMap: "../../../../../../../../../../../../etc/x.png" }));
        return assembly("escape", [a]);
      },
    });
    assert.equal(failure(escape).code, "missing-file");
  });
  it("不是 PNG、JPEG、WebP 的文件报 MAT-001", () => {
    const odd = defineModel({
      name: "odd",
      build() {
        const a = box("a", 0.1, 0.1, 0.1);
        material(a, defineMaterial("odd", { colorMap: "./tex/odd.png" }));
        return assembly("odd", [a]);
      },
    });
    assert.equal(failure(odd, { files: { "tex/odd.png": new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) } }).code, "MAT-001");
  });
});

describe("回放", () => {
  const replay = defineModel({
    name: "replay",
    build() {
      const a = box("a", 0.2, 0.2, 0.2);
      material(a, "steel");
      const b = at(box("b", 0.1, 0.1, 0.1), bbox(a, "+Y"));
      const f = bbox(a, "+X");
      const lid = at(box("lid", 0.1, 0.02, 0.1), f);
      joint("lid_hinge", lid, f, { kind: "hinge", axis: "+Z", range: [0, 90] });
      const pair = assembly("pair", [b, lid]);
      cage(copy(a, "knob")); // 控制笼留着不用：回放里看得到，最后的模型里没有
      return assembly("replay", [pair, a]);
    },
  });
  it("做到第 N 步：那一步之后还在的物体各挂在根下面；装配体是组，控制笼是部件，自己身上的转轴不算", () => {
    const steps = (run(replay) as { steps: readonly { op: string; parts: readonly string[] }[] }).steps;
    // 步骤里的部件写的是最后的模型里的全名（lid 在 pair 里，是 pair.lid）。
    assert.deepEqual(steps.find((s) => s.op === "joint")!.parts, ["pair.lid"]);
    const at = (op: string, part: string) => steps.findIndex((s) => s.op === op && s.parts.some((p) => p === part || p.endsWith("." + part)));
    // 声明了转轴以后：lid 带着转轴，但还没装配，不出转轴节点。
    const j = at("joint", "lid");
    const mj = built(replay, { untilStep: j });
    assert.deepEqual(mj.nodes.map((n) => [n.path, n.kind, n.parent]), [["replay", "group", null], ["a", "part", 0], ["b", "part", 0], ["lid", "part", 0]]);
    // 收成 pair 以后：pair 是组，lid 的转轴在 pair 里出来。
    const p = at("assembly", "pair");
    const mp = built(replay, { untilStep: p });
    assert.deepEqual(mp.nodes.map((n) => [n.path, n.kind]), [["replay", "group"], ["a", "part"], ["pair", "group"], ["pair.b", "part"], ["pair.lid_hinge", "joint"], ["pair.lid", "part"]]);
    // 控制笼：是部件，带着网格。
    const c = at("cage", "knob");
    const mc = built(replay, { untilStep: c });
    const knob = mc.nodes[nodeIndex(mc, "knob")]!;
    assert.equal(knob.kind, "part");
    assert.equal(knob.mesh!.faces.length, 6);
    assert.equal(knob.material, 0, "copy 带着材质声明");
  });
});
