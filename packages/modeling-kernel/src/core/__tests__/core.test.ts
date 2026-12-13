// 出自 LGAsset tests/core.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 内核共用部分（core/）的测试。
// 边界清单（一条一个或一组用例）：
//   报错：字段齐全、message 的顺序（不含错误码和位置）、最接近的名字。
//   生成范围：默认取最细的一档；范围外取范围；嵌套和出错后恢复；分段数显式优先、非法分段数。
//   物体：物体名格式、同一次运行里重名、新的运行里可以再用；用掉后再用；一步里传两次同一个物体且不留半截状态；copy 等不用掉输入；调用位置。
//   调用位置：按 prefix 认源的帧、行号减 lineOffset、V8 和 SpiderMonkey 两种写法、没给认法时为 null。
//   网格：构造时边表从面推出并排好、名字排好去重；各种不合法的数据；名字集合的增删改。
//   数学：固定输入的位模式；和引擎实现的误差；特殊值；度数的整角精确；内核里不调用引擎的超越函数。
//   摘要：内容相同摘要相同、和插入顺序以及 Map/Set 顺序无关；改一个顶点（一位）或一个名字摘要就变；-0 和 0 不同；NaN 统一；算不了的值报错。
import { it as test } from "vitest";
import { assert } from "./assert.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ModelingError, closestName, formatSite } from "../error.js";
import {
  LOD_COUNT,
  LOD_KNOBS,
  knobsForLod,
  makeScope,
  currentScope,
  runInScope,
  circleSegments,
  bevelSegments,
} from "../scope.js";
import {
  assertObjectName,
  declareObjectName,
  newDecl,
  copyDecl,
  newLife,
  newObjectBase,
  opRecord,
  callerSite,
  siteFromStack,
  stackFrames,
  withSites,
  assertUsable,
  consume,
  opConsumesInputs,
} from "../life.js";
import {
  makeMesh,
  validateMesh,
  isValidName,
  qualifyName,
  sortNames,
  addName,
  removeName,
  renameName,
  faceNames,
  edgeNames,
  mapFaceNames,
  mapEdgeNames,
  compareEdges,
} from "../mesh.js";
import {
  PI,
  sqrt,
  sin,
  cos,
  sinDeg,
  cosDeg,
  atan,
  atan2,
  asin,
  acos,
  exp,
  log,
  powInt,
  degToRad,
  cross3,
  dot3,
  normalize3,
  length3,
  IDENTITY_FRAME,
} from "../math.js";
import { meshDigest, digestValue, fnv1a64 } from "../digest.js";
import type { MeshData, ObjectBase } from "../../types.js";

// ---------- 小工具 ----------

function bits(x: number): string {
  const f = new Float64Array([x]);
  return new BigUint64Array(f.buffer)[0]!.toString(16).padStart(16, "0");
}

function fromBits(hex: string): number {
  const b = new BigUint64Array([BigInt("0x" + hex)]);
  return new Float64Array(b.buffer)[0]!;
}

function throwsCode(fn: () => unknown, code: string): ModelingError {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof ModelingError, `应该抛 ModelingError，实际：${String(caught)}`);
  const err = caught as ModelingError;
  assert.equal(err.code, code, err.message);
  return err;
}

const THIS_LINES = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");

// 本文件里第一处包含 text 的行号（从 1 起）。
function lineOfThis(text: string): number {
  const i = THIS_LINES.findIndex((l) => l.includes(text) && !l.includes("lineOfThis"));
  assert.ok(i >= 0, `本文件里找不到「${text}」`);
  return i + 1;
}

function notEqual(a: unknown, b: unknown, message?: string): void {
  assert.ok(a !== b, message ?? `不应相等：${String(a)}`);
}

function matches(s: string, re: RegExp): void {
  assert.ok(re.test(s), `${s} 应当匹配 ${re}`);
}

const scope0 = () => makeScope();

// 一个单位立方体：6 个面，名字 top/bottom/side。
function cubeInput() {
  const positions = [
    [0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1],
    [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1],
  ] as const;
  const quad = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
  const faces = [
    { verts: [0, 1, 2, 3], uvs: quad, names: ["bottom"] },
    { verts: [4, 7, 6, 5], uvs: quad, names: ["top"] },
    { verts: [0, 4, 5, 1], uvs: quad, names: ["side"] },
    { verts: [1, 5, 6, 2], uvs: quad, names: ["side"] },
    { verts: [2, 6, 7, 3], uvs: quad, names: ["side"] },
    { verts: [3, 7, 4, 0], uvs: quad, names: ["side", "box.side"] },
  ];
  return { positions, faces };
}

// ---------- 报错 ----------

test("ModelingError：字段齐全，是 Error，name 是 ModelingError", () => {
  const e = new ModelingError({
    code: "NAME-002",
    site: { file: "props/chest.model.ts", line: 14, column: 9 },
    object: "base",
    step: "bevel(base, 'sides')",
    problem: "base 没有叫 sides 的边",
    validNames: ["top", "bottom", "side"],
    closest: "side",
    fix: "边只能按造它的操作起的名字选",
  });
  assert.ok(e instanceof Error);
  assert.equal(e.name, "ModelingError");
  assert.equal(e.code, "NAME-002");
  assert.equal(e.object, "base");
  assert.deepEqual(e.validNames, ["top", "bottom", "side"]);
  assert.equal(
    e.message,
    "bevel(base, 'sides')：base 没有叫 sides 的边。现有的名字：top、bottom、side。是不是想写 side？改法：边只能按造它的操作起的名字选。",
  );
  assert.deepEqual(e.site, { file: "props/chest.model.ts", line: 14, column: 9 });
  assert.equal("clauses" in e, false);
});

test("ModelingError：带实际值和范围；句子里不写错误码和位置", () => {
  const e = new ModelingError({ code: "GEOM-002", site: { file: "a.model.ts", line: 3, column: 1 }, problem: "分段数不合法", actual: 2, allowed: "不小于 3 的整数", fix: "segments 写一整圈的段数" });
  assert.equal(e.message, "分段数不合法（实际：2；允许：不小于 3 的整数）。改法：segments 写一整圈的段数。");
  assert.equal(formatSite({ file: "props/z.model.ts", line: 3, column: 5 }), "props/z.model.ts:3");
});

test("closestName：按编辑距离找最接近的，平手取字典序靠前的，没有候选返回 undefined", () => {
  assert.equal(closestName("sides", ["top", "bottom", "side"]), "side");
  assert.equal(closestName("ab", ["ac", "aa"]), "aa");
  assert.equal(closestName("x", []), undefined);
});

// ---------- 生成范围 ----------

test("默认的一档：一圈 24 段、细分 2 级、倒角照写的段数", () => {
  assert.equal(LOD_COUNT, 3);
  assert.deepEqual(LOD_KNOBS[0], { circleSegments: 24, subdivisionLevels: 2, bevelSegments: null });
  assert.deepEqual(makeScope(), { lod: 0, knobs: LOD_KNOBS[0] });
  assert.deepEqual(knobsForLod(0), LOD_KNOBS[0]);
});

test("生成范围外取范围报 CODE-002", () => {
  throwsCode(() => currentScope(), "CODE-002");
});

test("runInScope：返回 fn 的值，嵌套时里层看到里层，出来后恢复外层", () => {
  const outer = makeScope();
  const inner = makeScope();
  const out = runInScope(outer, () => {
    assert.equal(currentScope(), outer);
    const got = runInScope(inner, () => {
      assert.equal(currentScope(), inner);
      return "inner";
    });
    assert.equal(got, "inner");
    assert.equal(currentScope(), outer);
    return 42;
  });
  assert.equal(out, 42);
  throwsCode(() => currentScope(), "CODE-002");
});

test("runInScope：fn 抛错后恢复，错误原样往上报", () => {
  const boom = new Error("boom");
  const outer = makeScope();
  runInScope(outer, () => {
    let caught: unknown;
    try {
      runInScope(makeScope(), () => {
        throw boom;
      });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught === boom);
    assert.equal(currentScope(), outer);
  });
  throwsCode(() => currentScope(), "CODE-002");
});

test("circleSegments：显式写的优先，不写取默认的 24 段；非法分段数报 GEOM-002", () => {
  runInScope(makeScope(), () => {
    assert.equal(circleSegments(), 24);
    assert.equal(circleSegments(8), 8);
    for (const n of [2, 3.5, 0, -4, Number.NaN]) throwsCode(() => circleSegments(n), "GEOM-002");
  });
});

test("bevelSegments：照写的段数", () => {
  runInScope(makeScope(), () => assert.equal(bevelSegments(3), 3));
});

// ---------- 物体 ----------

test("物体名格式不对报 CODE-012", () => {
  for (const bad of ["", "Lid", "lid-1", "1lid", "_lid", "lid.top", "盖子"]) throwsCode(() => assertObjectName(bad), "CODE-012");
  assertObjectName("lock_plate");
  assertObjectName("claw_1");
});

test("同一次生成里重名报 CODE-012；新的一次生成可以再用；范围外声明报 CODE-002", () => {
  runInScope(scope0(), () => {
    declareObjectName("lid", null);
    const e = throwsCode(() => declareObjectName("lid", null), "CODE-012");
    matches(e.message, /lid/);
    runInScope(scope0(), () => declareObjectName("lid", null));
  });
  runInScope(scope0(), () => declareObjectName("lid", null));
  throwsCode(() => declareObjectName("lid", null), "CODE-002");
});

function sampleObject(name: string): ObjectBase {
  return newObjectBase(name, opRecord("box", { file: "/p/chest.ts", line: 3 }));
}

test("newObjectBase：摆放是单位框，声明为空，没被用掉", () => {
  const o = sampleObject("base");
  assert.equal(o.name, "base");
  assert.deepEqual(o.placement, IDENTITY_FRAME);
  assert.deepEqual(o.decl, { material: null, joint: null });
  assert.equal(o.life.consumedBy, null);
  assert.deepEqual(o.createdBy, { op: "box", site: { file: "/p/chest.ts", line: 3 } });
});

test("用掉后再用报 CODE-010，报错写着在哪一行被哪个操作用掉", () => {
  const base = sampleObject("base");
  consume(base, opRecord("bevel", { file: "/p/chest.ts", line: 9 }), "bevel(base, \"side\")");
  assert.deepEqual(base.life.consumedBy, { op: "bevel", site: { file: "/p/chest.ts", line: 9 } });
  const e = throwsCode(() => assertUsable(base, "inset(base, \"top\")"), "CODE-010");
  matches(e.message, /chest\.ts:9/);
  matches(e.message, /bevel/);
  throwsCode(() => consume(base, opRecord("inset", null), "inset(base)"), "CODE-010");
});

test("一步里传两次同一个物体报 CODE-010，并且一个都不标用掉", () => {
  const a = sampleObject("a");
  const b = sampleObject("b");
  throwsCode(() => consume([a, b, a], opRecord("union", null), "union(a, b, a)"), "CODE-010");
  assert.equal(a.life.consumedBy, null);
  assert.equal(b.life.consumedBy, null);
  const c = sampleObject("c");
  consume(c, opRecord("bevel", null), "bevel(c)");
  throwsCode(() => consume([a, c], opRecord("union", null), "union(a, c)"), "CODE-010");
  assert.equal(a.life.consumedBy, null);
});

test("copy、取框、声明不用掉输入；编辑、布尔、摆放用掉", () => {
  for (const op of ["copy", "face", "bbox", "local", "material", "joint"] as const) assert.equal(opConsumesInputs(op), false, op);
  for (const op of ["bevel", "inset", "extrudeFaces", "subtract", "union", "at", "mirror", "cage", "subdivide", "assembly"] as const) {
    assert.equal(opConsumesInputs(op), true, op);
  }
});

test("copyDecl 是独立的一份", () => {
  const steel = { kind: "material", name: "steel", defined: false, values: {}, stack: null } as const;
  const brass = { ...steel, name: "brass" };
  const d = newDecl();
  d.material = steel;
  const c = copyDecl(d);
  assert.deepEqual(c, { material: steel, joint: null });
  c.material = brass;
  assert.equal(d.material, steel);
  assert.deepEqual(newLife(), { consumedBy: null });
});

const HERE = path.dirname(fileURLToPath(import.meta.url)) + "/";

test("callerSite：在 withSites 里取到源（这里是本目录的文件）的路径和行号；不在里面为 null", () => {
  const site = withSites({ prefix: HERE, lineOffset: 0 }, () => callerSite());
  assert.deepEqual(site, { file: "core.test.ts", line: lineOfThis("withSites({ prefix: HERE, lineOffset: 0 }, () => callerSite())"), column: site?.column });
  assert.ok(site!.column > 0);
  const shifted = withSites({ prefix: HERE, lineOffset: 2 }, () => callerSite());
  assert.equal(shifted!.line, lineOfThis("withSites({ prefix: HERE, lineOffset: 2 }, () => callerSite())") - 2);
  assert.equal(callerSite(), null);
});

test("调用栈：只认文件名以 prefix 开头的帧，去掉 prefix 得路径，行号减 lineOffset，从里往外", () => {
  const sites = { prefix: "bbsrc:///", lineOffset: 2 };
  const v8 = [
    "Error",
    "    at callerSite (blob:null/3c1a:120:17)",
    "    at box (blob:null/3c1a:880:16)",
    "    at seatPart (bbsrc:///props/my stool.model.ts:14:20)",
    "    at Object.build (bbsrc:///props/my stool.model.ts:9:11)",
    "    at bbsrc:///props/legs.model.ts:5:3",
  ].join("\n");
  assert.deepEqual(siteFromStack(v8, sites), { file: "props/my stool.model.ts", line: 12, column: 20 });
  assert.deepEqual(stackFrames(v8, sites).map((f) => [f.fn, f.file, f.line, f.column]), [
    ["seatPart", "props/my stool.model.ts", 12, 20],
    ["build", "props/my stool.model.ts", 7, 11],
    [null, "props/legs.model.ts", 3, 3],
  ]);
  const spidermonkey = ["box@blob:null/3c1a:880:16", "seatPart@bbsrc:///a.model.ts:14:20", "@bbsrc:///a.model.ts:5:1"].join("\n");
  assert.deepEqual(stackFrames(spidermonkey, sites).map((f) => [f.fn, f.line]), [["seatPart", 12], [null, 3]]);
  assert.equal(siteFromStack(v8, null), null);
  // 名字照 sourceUrlPath 编过码（路径里有空白时 V8 只认这样的）：解回资产库里的路径
  const encoded = "    at Object.build (bbsrc:///%E9%81%93%E5%85%B7/%E5%87%B3%E5%AD%90%20%281%29.model.ts:9:11)";
  assert.deepEqual(siteFromStack(encoded, sites), { file: "道具/凳子 (1).model.ts", line: 7, column: 11 });
  assert.equal(siteFromStack("Error\n    at <anonymous>", sites), null);
  // 行号减了 lineOffset 不到 1 的（new Function 自己加的那两行）不算源
  assert.equal(siteFromStack("    at f (bbsrc:///a.model.ts:2:1)", sites), null);
});

// ---------- 网格 ----------

test("makeMesh：边表从面推出、a<b、按 (a, b) 排好；名字排好去重；边的属性合进去", () => {
  const { positions, faces } = cubeInput();
  const m = makeMesh({
    positions,
    faces: faces.map((f) => ({ ...f, names: [...f.names].reverse().concat(f.names) })),
    edges: [{ a: 5, b: 4, names: ["top", "top"], hard: true, crease: 0.5 }],
  });
  assert.equal(m.edges.length, 12);
  for (let i = 0; i < m.edges.length; i++) {
    const e = m.edges[i]!;
    assert.ok(e.a < e.b);
    if (i > 0) assert.ok(compareEdges(m.edges[i - 1]!, e) < 0);
  }
  assert.deepEqual(m.faces[5]!.names, ["box.side", "side"]);
  const e45 = m.edges.find((e) => e.a === 4 && e.b === 5)!;
  assert.deepEqual(e45, { a: 4, b: 5, names: ["top"], hard: true, crease: 0.5 });
  const e01 = m.edges.find((e) => e.a === 0 && e.b === 1)!;
  assert.deepEqual(e01, { a: 0, b: 1, names: [], hard: false, crease: 0 });
  assert.deepEqual(faceNames(m), ["bottom", "box.side", "side", "top"]);
  assert.deepEqual(edgeNames(m), ["top"]);
  validateMesh(m);
});

test("makeMesh：不合法的数据报 CORE-001", () => {
  const { positions, faces } = cubeInput();
  const ok = { positions, faces };
  const cases: Array<[string, () => unknown]> = [
    ["下标越界", () => makeMesh({ ...ok, faces: [{ verts: [0, 1, 99], uvs: [[0, 0], [1, 0], [1, 1]], names: [] }] })],
    ["面少于 3 个点", () => makeMesh({ ...ok, faces: [{ verts: [0, 1], uvs: [[0, 0], [1, 0]], names: [] }] })],
    ["面里点重复", () => makeMesh({ ...ok, faces: [{ verts: [0, 1, 1], uvs: [[0, 0], [1, 0], [1, 1]], names: [] }] })],
    ["UV 个数对不上", () => makeMesh({ ...ok, faces: [{ verts: [0, 1, 2], uvs: [[0, 0]], names: [] }] })],
    ["坐标不是有限数", () => makeMesh({ positions: [[0, 0, Number.NaN], [1, 0, 0], [0, 0, 1]], faces: [{ verts: [0, 1, 2], uvs: [[0, 0], [1, 0], [1, 1]], names: [] }] })],
    ["UV 不是有限数", () => makeMesh({ ...ok, faces: [{ verts: [0, 1, 2], uvs: [[0, 0], [1, Number.POSITIVE_INFINITY], [1, 1]], names: [] }] })],
    ["名字格式不对", () => makeMesh({ ...ok, faces: [{ verts: [0, 1, 2], uvs: [[0, 0], [1, 0], [1, 1]], names: ["Top"] }] })],
    ["边属性指向不存在的边", () => makeMesh({ ...ok, edges: [{ a: 0, b: 6 }] })],
    ["边的硬度超出 0 到 1", () => makeMesh({ ...ok, edges: [{ a: 0, b: 1, crease: 1.5 }] })],
    ["边属性重复", () => makeMesh({ ...ok, edges: [{ a: 0, b: 1 }, { a: 1, b: 0 }] })],
  ];
  for (const [label, fn] of cases) {
    const e = throwsCode(fn, "CORE-001");
    assert.ok(e.message.length > 0, label);
  }
});

test("validateMesh：手拼的数据边表没排好、少边、多边、名字没排好都报 CORE-001", () => {
  const m = makeMesh(cubeInput());
  const swapped: MeshData = { ...m, edges: [m.edges[1]!, m.edges[0]!, ...m.edges.slice(2)] };
  throwsCode(() => validateMesh(swapped), "CORE-001");
  throwsCode(() => validateMesh({ ...m, edges: m.edges.slice(1) }), "CORE-001");
  throwsCode(() => validateMesh({ ...m, edges: [...m.edges, { a: 0, b: 6, names: [], hard: false, crease: 0 }] }), "CORE-001");
  const reversed = { ...m.edges[0]!, a: m.edges[0]!.b, b: m.edges[0]!.a };
  throwsCode(() => validateMesh({ ...m, edges: [reversed, ...m.edges.slice(1)] }), "CORE-001");
  const badNames = { ...m.faces[5]!, names: ["side", "box.side"] };
  throwsCode(() => validateMesh({ ...m, faces: [...m.faces.slice(0, 5), badNames] }), "CORE-001");
});

test("名字：格式、带物体名的写法、增删改后仍排好去重", () => {
  assert.equal(isValidName("top"), true);
  assert.equal(isValidName("lid.top"), true);
  assert.equal(isValidName("lid.top.x"), false);
  assert.equal(isValidName("Top"), false);
  assert.equal(qualifyName("keyhole", "side"), "keyhole.side");
  assert.deepEqual(sortNames(["top", "side", "top", "box.side"]), ["box.side", "side", "top"]);
  assert.deepEqual(addName(["side", "top"], "rim"), ["rim", "side", "top"]);
  assert.deepEqual(addName(["side"], "side"), ["side"]);
  assert.deepEqual(removeName(["rim", "side"], "rim"), ["side"]);
  assert.deepEqual(removeName(["side"], "rim"), ["side"]);
  assert.deepEqual(renameName(["a", "side", "top"], "top", "cut"), ["a", "cut", "side"]);
  assert.deepEqual(renameName(["cut", "top"], "top", "cut"), ["cut"]);
  throwsCode(() => addName([], "Bad"), "CORE-001");
});

test("mapFaceNames、mapEdgeNames：返回新网格，名字重新排好，原网格不变", () => {
  const m = makeMesh({ ...cubeInput(), edges: [{ a: 4, b: 5, names: ["top"] }] });
  const m2 = mapFaceNames(m, (names, i) => (i === 1 ? renameName(names, "top", "well") : names));
  assert.deepEqual(m2.faces[1]!.names, ["well"]);
  assert.deepEqual(m.faces[1]!.names, ["top"]);
  const m3 = mapEdgeNames(m, (names) => names.map((n) => qualifyName("lid", n)).concat(names));
  assert.deepEqual(m3.edges.find((e) => e.a === 4 && e.b === 5)!.names, ["lid.top", "top"]);
});

// ---------- 数学 ----------

// 固定输入和期望输出的位模式：由 core/math.ts 首次生成后存下；以后任何改动让它们变了，就是结果不再固定。
// 每组 [输入的位, 期望输出的位]。
const GOLDEN: Record<string, ReadonlyArray<readonly [string, string]>> = {
  sin: [
    ["3fe0000000000000", "3fdeaee8744b05f0"],
    ["3ff0000000000000", "3feaed548f090cee"],
    ["4000000000000000", "3fed18f6ead1b446"],
    ["4008000000000000", "3fc210386db6d55b"],
    ["bfe6666666666666", "bfe49d6e694619b8"],
    ["4024000000000000", "bfe1689ef5f34f53"],
    ["4059100000000000", "bfd1bf00980dc35d"],
    ["3e45798ee2308c3a", "3e45798ee2308c3a"],
    ["3fe921fafc8b007a", "3fe6a09e28779cb0"],
    ["4002d97c3d68405b", "3fe6a09f20961527"],
    ["40934a456d5cfaad", "3fb3fa00084ee3dd"],
  ],
  cos: [
    ["3fe0000000000000", "3fec1528065b7d50"],
    ["3ff0000000000000", "3fe14a280fb5068c"],
    ["4000000000000000", "bfdaa22657537205"],
    ["4008000000000000", "bfefae04be85e5d2"],
    ["bfe6666666666666", "3fe87996529f9d93"],
    ["4024000000000000", "bfead9ac890c6b1f"],
    ["4059100000000000", "3feebec72ba6b0ec"],
    ["3e45798ee2308c3a", "3ff0000000000000"],
    ["3fe921fafc8b007a", "3fe6a09ea486da3f"],
    ["4002d97c3d68405b", "bfe6a09dac685c78"],
    ["40934a456d5cfaad", "bfefe7053dc31387"],
  ],
  atan2: [
    ["3fe0000000000000", "3fe2d0ead6066395"],
    ["3ff0000000000000", "3fedac670561bb4f"],
    ["4000000000000000", "3ff3647503caf55c"],
    ["4008000000000000", "3ff5368c951e9cfd"],
    ["bfe6666666666666", "bfe8079c6293aedf"],
    ["4024000000000000", "3ff7ef5b16e8f4a3"],
    ["4059100000000000", "3ff90356c46ce3dd"],
    ["3e45798ee2308c3a", "3e4ca213d840baf8"],
    ["3fe921fafc8b007a", "3fe9decfc8d14780"],
    ["4002d97c3d68405b", "3ff433b892fec2b3"],
    ["40934a456d5cfaad", "3ff91f7e51bbc57d"],
  ],
  acos: [
    ["3fe0000000000000", "3ff92052cdf0ea6c"],
    ["3ff0000000000000", "3ff91eaa47991852"],
    ["4000000000000000", "3ff91b593ac98822"],
    ["4008000000000000", "3ff918082db10111"],
    ["bfe6666666666666", "3ff9244da9ecf658"],
    ["4024000000000000", "3ff900d0be11a692"],
    ["4059100000000000", "3ff7d5205f83f5c1"],
    ["3e45798ee2308c3a", "3ff921fb54439ea6"],
    ["3fe921fafc8b007a", "3ff91f607cc7e935"],
    ["4002d97c3d68405b", "3ff91a2acd88aea8"],
    ["40934a456d5cfaad", "3f9b177abc7cc80b"],
  ],
  asin: [
    ["3fe0000000000000", "3f3a8865342acaa4"],
    ["3ff0000000000000", "3f4a886558a631b4"],
    ["4000000000000000", "3f5a8865ea93d889"],
    ["4008000000000000", "3f63e64d26580f28"],
    ["bfe6666666666666", "bf4292ad4649fae0"],
    ["4024000000000000", "3f80954b194342f2"],
    ["4059100000000000", "3fb4cdaf4c03757b"],
    ["3e45798ee2308c3a", "3da1ce4c998cc9ac"],
    ["3fe921fafc8b007a", "3f44d6bbe21f1d56"],
    ["4002d97c3d68405b", "3f5f421aedf9c1c6"],
    ["40934a456d5cfaad", "3ff8b59d695239f8"],
  ],
  sqrt: [
    ["3fe0000000000000", "3fe6a09e667f3bcd"],
    ["3ff0000000000000", "3ff0000000000000"],
    ["4000000000000000", "3ff6a09e667f3bcd"],
    ["4008000000000000", "3ffbb67ae8584caa"],
    ["bfe6666666666666", "3feac5eb3f7ab2f8"],
    ["4024000000000000", "40094c583ada5b53"],
    ["4059100000000000", "4024066560954a8f"],
    ["3e45798ee2308c3a", "3f1a36e2eb1c432d"],
    ["3fe921fafc8b007a", "3fec5bf86036d4ac"],
    ["4002d97c3d68405b", "3ff88f51925d73b2"],
    ["40934a456d5cfaad", "404191761cc918f0"],
  ],
  exp: [
    ["3fe0000000000000", "3ff067b0d3ebf291"],
    ["3ff0000000000000", "3ff0d201a422a433"],
    ["4000000000000000", "3ff1aec7b35a00d4"],
    ["4008000000000000", "3ff296df80be4122"],
    ["bfe6666666666666", "3feee63d547555ba"],
    ["4024000000000000", "3ffa61298e1e069c"],
    ["4059100000000000", "4062c8f57d009bcc"],
    ["3e45798ee2308c3a", "3ff0000000225c18"],
    ["3fe921fafc8b007a", "3ff0a40cae3609c7"],
    ["4002d97c3d68405b", "3ff2001f74783112"],
    ["40934a456d5cfaad", "45809fe190af6f13"],
  ],
  log: [
    ["3fe0000000000000", "bfe62e42fefa39ef"],
    ["3ff0000000000000", "0000000000000000"],
    ["4000000000000000", "3fe62e42fefa39ef"],
    ["4008000000000000", "3ff193ea7aad030a"],
    ["bfe6666666666666", "bfd6d3c324e13f50"],
    ["4024000000000000", "40026bb1bbb55516"],
    ["4059100000000000", "40126e4046808320"],
    ["3e45798ee2308c3a", "c0326bb1bbb55516"],
    ["3fe921fafc8b007a", "bfceeb976f5a37ae"],
    ["4002d97c3d68405b", "3feb6cef19837829"],
    ["40934a456d5cfaad", "401c7951d51791d7"],
  ],
};
const GOLDEN_INPUTS = [0.5, 1, 2, 3, -0.7, 10, 100.25, 1e-8, 0.785398, 2.356194, 1234.5678];

function goldenFn(name: string): (x: number) => number {
  switch (name) {
    case "sin": return sin;
    case "cos": return cos;
    case "atan2": return (x) => atan2(x, 0.75);
    case "acos": return (x) => acos(x / 1235);
    case "asin": return (x) => asin(x / 1235);
    case "sqrt": return (x) => sqrt(Math.abs(x));
    case "exp": return (x) => exp(x / 20);
    case "log": return (x) => log(Math.abs(x));
    default: throw new Error(name);
  }
}

test("数学：固定输入的输出和存好的位模式逐位相同", () => {
  for (const [name, table] of Object.entries(GOLDEN)) {
    assert.equal(table.length, GOLDEN_INPUTS.length, `${name} 的位模式还没存`);
    const fn = goldenFn(name);
    for (const [inBits, outBits] of table) {
      assert.equal(bits(fn(fromBits(inBits))), outBits, `${name}(${fromBits(inBits)})`);
    }
  }
});

function relClose(actual: number, expected: number, tol: number, label: string): void {
  if (Number.isNaN(expected)) {
    assert.ok(Number.isNaN(actual), label);
    return;
  }
  const err = Math.abs(actual - expected);
  const scale = Math.max(Math.abs(expected), 1e-300);
  assert.ok(err <= tol * scale || err <= 1e-300, `${label}: 实际 ${actual}，期望 ${expected}，相对误差 ${err / scale}`);
}

// 测试里用固定的线性同余序列造输入，不用 Math.random。
function* samples(n: number, lo: number, hi: number): Generator<number> {
  let s = 12345;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    yield lo + ((hi - lo) * s) / 4294967296;
  }
}

test("数学：和引擎实现的相对误差在 1e-12 以内", () => {
  for (const x of samples(4000, -50, 50)) {
    relClose(sin(x), Math.sin(x), 1e-12, `sin(${x})`);
    relClose(cos(x), Math.cos(x), 1e-12, `cos(${x})`);
    relClose(atan(x), Math.atan(x), 1e-12, `atan(${x})`);
    relClose(exp(x), Math.exp(x), 1e-12, `exp(${x})`);
  }
  for (const x of samples(2000, -1, 1)) {
    relClose(asin(x), Math.asin(x), 1e-12, `asin(${x})`);
    relClose(acos(x), Math.acos(x), 1e-12, `acos(${x})`);
  }
  const ys = [...samples(300, -10, 10)];
  for (const [i, x] of [...samples(300, -10, 10)].entries()) {
    relClose(atan2(ys[i]!, x), Math.atan2(ys[i]!, x), 1e-12, `atan2(${ys[i]}, ${x})`);
  }
  for (const x of samples(4000, 1e-6, 1e6)) {
    relClose(log(x), Math.log(x), 1e-12, `log(${x})`);
    relClose(sqrt(x), Math.sqrt(x), 1e-15, `sqrt(${x})`);
  }
  for (const x of [1e-300, 5e-324, 1e300, 1.7e308, 0.5, 2, 4.5]) {
    relClose(sqrt(x), Math.sqrt(x), 1e-15, `sqrt(${x})`);
    relClose(log(x), Math.log(x), 1e-12, `log(${x})`);
  }
  for (const x of [-700, -745, 709, 1e-10, -1e-10]) relClose(exp(x), Math.exp(x), 1e-12, `exp(${x})`);
});

test("数学：特殊值", () => {
  assert.ok(Object.is(sin(0), 0));
  assert.ok(Object.is(sin(-0), -0));
  assert.equal(cos(0), 1);
  for (const f of [sin, cos, sqrt, exp, log, atan, asin, acos]) assert.ok(Number.isNaN(f(Number.NaN)));
  assert.ok(Number.isNaN(sin(Number.POSITIVE_INFINITY)));
  assert.ok(Number.isNaN(cos(Number.NEGATIVE_INFINITY)));
  assert.equal(sqrt(4), 2);
  assert.ok(Object.is(sqrt(0), 0));
  assert.ok(Object.is(sqrt(-0), -0));
  assert.ok(Number.isNaN(sqrt(-1)));
  assert.equal(sqrt(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
  assert.equal(exp(0), 1);
  assert.equal(exp(1000), Number.POSITIVE_INFINITY);
  assert.equal(exp(-1000), 0);
  assert.equal(exp(Number.NEGATIVE_INFINITY), 0);
  assert.ok(Object.is(log(1), 0));
  assert.equal(log(0), Number.NEGATIVE_INFINITY);
  assert.ok(Number.isNaN(log(-1)));
  assert.equal(log(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
  assert.equal(acos(1), 0);
  assert.equal(acos(-1), PI);
  assert.ok(Number.isNaN(acos(1.0000001)));
  assert.ok(Number.isNaN(asin(-1.5)));
  assert.equal(asin(1), PI / 2);
  assert.equal(atan(Number.POSITIVE_INFINITY), PI / 2);
  // atan2 的符号规则照 ECMAScript 规范 Math.atan2。
  assert.ok(Object.is(atan2(0, 1), 0));
  assert.ok(Object.is(atan2(-0, 1), -0));
  assert.ok(Object.is(atan2(0, 0), 0));
  assert.ok(Object.is(atan2(-0, 0), -0));
  assert.equal(atan2(0, -0), PI);
  assert.equal(atan2(-0, -0), -PI);
  assert.equal(atan2(0, -1), PI);
  assert.equal(atan2(-0, -1), -PI);
  assert.equal(atan2(1, 0), PI / 2);
  assert.equal(atan2(-1, 0), -PI / 2);
  assert.equal(atan2(1, Number.POSITIVE_INFINITY), 0);
  assert.equal(atan2(1, Number.NEGATIVE_INFINITY), PI);
  assert.equal(atan2(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY), PI / 4);
  assert.equal(atan2(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY), (3 * PI) / 4);
  assert.equal(atan2(1, 1), PI / 4);
  assert.equal(powInt(2, 10), 1024);
  assert.equal(powInt(3, 0), 1);
  assert.equal(powInt(2, -2), 0.25);
  assert.equal(powInt(-2, 3), -8);
});

test("数学：度数的整角精确，sin(90°)=1、cos(90°)=0", () => {
  assert.equal(sinDeg(90), 1);
  assert.equal(sinDeg(-90), -1);
  assert.equal(sinDeg(180), 0);
  assert.equal(sinDeg(360), 0);
  assert.equal(sinDeg(450), 1);
  assert.equal(cosDeg(90), 0);
  assert.equal(cosDeg(180), -1);
  assert.equal(cosDeg(360), 1);
  assert.equal(cosDeg(-270), 0);
  relClose(sinDeg(30), 0.5, 1e-15, "sin 30°");
  relClose(cosDeg(60), 0.5, 1e-15, "cos 60°");
  relClose(sinDeg(45), Math.SQRT1_2, 1e-15, "sin 45°");
  for (const d of samples(1000, -720, 720)) {
    relClose(sinDeg(d), Math.sin(degToRad(d)), 1e-11, `sinDeg(${d})`);
    relClose(cosDeg(d), Math.cos(degToRad(d)), 1e-11, `cosDeg(${d})`);
  }
});

test("数学：向量", () => {
  assert.deepEqual(cross3([1, 0, 0], [0, 1, 0]), [0, 0, 1]);
  assert.equal(dot3([1, 2, 3], [4, 5, 6]), 32);
  assert.equal(length3([3, 4, 12]), 13);
  assert.deepEqual(normalize3([0, 0, 2]), [0, 0, 1]);
  throwsCode(() => normalize3([0, 0, 0]), "CORE-003");
});

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (fs.statSync(p).isDirectory()) out.push(...listTs(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

// 这条规矩是为了「生成的结果逐位可复现」：参与生成的 core/、geom/、model/、assembly/、api/、run/ 一律用 core/math.ts。
// 各目录的 __tests__/ 不算（测试自己的算术不拿去和内核比位模式）。
const SCAN_DIRS = ["core", "geom", "model", "assembly", "api", "run"];

test("内核里不调用引擎自带的超越函数、开方、指数运算和 Math.random", () => {
  const banned = /\bMath\s*\.\s*(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|sqrt|cbrt|hypot|random)\b/;
  const power = /[\w)\]]\s*\*\*\s*[\w(]/;
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = SCAN_DIRS.flatMap((d) => (fs.existsSync(path.join(root, d)) ? listTs(path.join(root, d)) : [])).filter((f) => !f.includes(`${path.sep}__tests__${path.sep}`));
  assert.ok(files.length >= 8);
  for (const file of files) {
    const lines = new TextDecoder().decode(fs.readFileSync(file)).split("\n");
    lines.forEach((raw: string, i: number) => {
      const code = raw.replace(/\/\/.*$/, "");
      assert.ok(!banned.test(code), `${file}:${i + 1} 调用了引擎自带的函数：${raw.trim()}`);
      assert.ok(!power.test(code), `${file}:${i + 1} 用了 ** 运算：${raw.trim()}`);
    });
  }
});

// ---------- 摘要 ----------

test("fnv1a64：和公开的测试向量一致", () => {
  assert.equal(fnv1a64(new Uint8Array([])), "cbf29ce484222325");
  assert.equal(fnv1a64(new TextEncoder().encode("a")), "af63dc4c8601ec8c");
  assert.equal(fnv1a64(new TextEncoder().encode("foobar")), "85944171f73967e8");
});

test("meshDigest：同一份网格两次相同；属性插入顺序不同也相同；16 位十六进制", () => {
  const a = makeMesh(cubeInput());
  const b = makeMesh(cubeInput());
  matches(meshDigest(a), /^[0-9a-f]{16}$/);
  assert.equal(meshDigest(a), meshDigest(b));
  const reordered: MeshData = {
    edges: a.edges.map((e) => ({ crease: e.crease, hard: e.hard, names: e.names, b: e.b, a: e.a })),
    faces: a.faces.map((f) => ({ names: f.names, uvs: f.uvs, verts: f.verts })),
    positions: a.positions,
  };
  assert.equal(meshDigest(reordered), meshDigest(a));
});

test("meshDigest：改一个顶点的最低一位、改一个名字、改边的硬度，摘要都变", () => {
  const a = makeMesh(cubeInput());
  const base = meshDigest(a);
  const p = a.positions.slice();
  const nudged = fromBits((BigInt("0x" + bits(1)) + 1n).toString(16));
  p[6] = [nudged, 1, 1];
  notEqual(meshDigest({ ...a, positions: p }), base);
  const renamed = mapFaceNames(a, (names, i) => (i === 0 ? renameName(names, "bottom", "base") : names));
  notEqual(meshDigest(renamed), base);
  const edges = a.edges.slice();
  edges[0] = { ...edges[0]!, hard: true };
  notEqual(meshDigest({ ...a, edges }), base);
});

test("digestValue：-0 和 0 不同；NaN 统一成一个；Map、Set 和遍历顺序无关", () => {
  notEqual(digestValue(0), digestValue(-0));
  assert.equal(digestValue(Number.NaN), digestValue(fromBits("7ff8000000000001")));
  assert.equal(digestValue(new Map([["a", 1], ["b", 2]])), digestValue(new Map([["b", 2], ["a", 1]])));
  assert.equal(digestValue(new Set([3, 1, 2])), digestValue(new Set([2, 3, 1])));
  notEqual(digestValue(new Set([1, 2])), digestValue(new Set([1, 3])));
  assert.equal(digestValue({ a: 1, b: undefined }), digestValue({ a: 1 }));
  notEqual(digestValue([1, 2]), digestValue([2, 1]));
  notEqual(digestValue("1"), digestValue(1));
  notEqual(digestValue(new Float32Array([1])), digestValue(new Float64Array([1])));
});

test("digestValue：函数、symbol、循环引用报 CORE-002", () => {
  throwsCode(() => digestValue({ f: () => 1 }), "CORE-002");
  throwsCode(() => digestValue(Symbol("x")), "CORE-002");
  const loop: { self?: unknown } = {};
  loop.self = loop;
  throwsCode(() => digestValue(loop), "CORE-002");
});

test("重名和用掉后再用的改法都写明 copy 要给新名字", () => {
  runInScope(scope0(), () => {
    declareObjectName("handle", null);
    const dup = throwsCode(() => declareObjectName("handle", null), "CODE-012");
    matches(dup.fix, /copy\(物体, 「新名字」\)/);
  });
  const o = sampleObject("handle");
  consume(o, opRecord("mirror", null));
  matches(throwsCode(() => assertUsable(o), "CODE-010").fix, /copy\(原物体, 「新名字」\)/);
});
