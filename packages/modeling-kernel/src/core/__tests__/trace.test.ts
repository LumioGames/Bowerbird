// 出自 LGAsset tests/core-trace.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 跟踪（core/trace.ts）：runModel 的步骤记录、回放、「每块面是哪一步造的」和报错定位靠它。
// 和 LGAsset 不同：宝箱那份资产代码（tests/fixtures/assembly/chest-painted.ts）没有一起导出来，这里在本文件里现写一个小箱子
// （没有贴图，材质用 defineMaterial 和名字）；不分 LOD；结果比各部件网格的摘要。调用栈解析的用例在 core.test.ts。
// 边界清单：
//   不开跟踪：生成结果一位不差；跟踪结束后（包括出错后）关掉；嵌套的跟踪各记各的。
//   开着：箱子 19 步，操作名、作用的物体、调用处（文件和行号）、所在的部件函数、写法都对；只取值的操作（face、bbox……）不算一步。
//   每一步之后的「活着的物体」= 只执行前 N 步、没被用掉的物体（逐步对照独立执行的结果）。
//   新造的面：造形那一步全部是新的；inset 只有新的那几块；at 挪位置、声明不出新面；每块面记着是哪一步造的。
//   只做到第 N 步（stopAfter）：做完那一步就停，后面的操作不再做，源代码接住停止信号也照样停；没有报错。
//   出错：写错边名时停在出错那一步，记下 ModelingError（错误码、现有的名字）和调用处；不是 ModelingError 的异常原样记下，不算哪个操作。
import { describe, it } from "vitest";
import { assert } from "./assert.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Assembly, Placeable, Solid } from "../../types.js";
import { ModelingError } from "../error.js";
import { digestValue, meshDigest } from "../digest.js";
import { withSites } from "../life.js";
import { makeScope, runInScope } from "../scope.js";
import { isTracing, recordTrace, type BuildTrace, type TraceStep } from "../trace.js";
import { at, bbox, box, copy, face, mirror } from "../../geom/index.js";
import { bevel, extrudeFaces, inset } from "../../model/index.js";
import { assembly, joint, material } from "../../assembly/index.js";
import { defineMaterial } from "../../api/define.js";
import { sourceUrlPath } from "../../static/source-url.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.basename(fileURLToPath(import.meta.url));
const SITES = { prefix: HERE + "/", lineOffset: 0 };
const THIS_LINES = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");

// 本文件里第一处包含 text 的行号（从 1 起）。
function lineOf(text: string): number {
  const i = THIS_LINES.findIndex((l) => l.includes(text));
  assert.ok(i >= 0, `找不到「${text}」`);
  return i + 1;
}

// ===================== 小箱子 =====================

const oak = defineMaterial("oak", { color: "#8a5a2b", roughness: 0.7 });

function chestBase(): Solid {
  let base = box("base", 0.8, 0.36, 0.5);
  base = inset(base, "top", 0.03, { as: "rim" });
  base = extrudeFaces(base, "top", -0.33, { as: "well" });
  material(base, oak);
  return base;
}

function lockPlate(): Solid {
  const lock = box("lock", 0.1, 0.12, 0.02);
  material(lock, "steel");
  return lock;
}

function lidStrap(): Solid {
  const strap = box("strap", 0.04, 0.01, 0.5);
  material(strap, "steel");
  return strap;
}

function chestLid(): Assembly {
  let lid = box("lid", 0.8, 0.12, 0.5);
  lid = bevel(lid, "side", 0.008, { segments: 3 });
  material(lid, oak);
  const left = at(lidStrap(), bbox(lid, "+Y"), { x: -0.2 });
  const right = mirror(copy(left, "strap_right"), "x");
  return assembly("lid_set", [lid, left, right]);
}

const chest = {
  build(): Assembly {
    const base = chestBase();
    const lock = at(lockPlate(), bbox(base, "+Z"));
    const hinge = bbox(base, "+Y-Z");
    const lid = at(chestLid(), hinge, { z: 0.25 });
    joint("lid_hinge", lid, hinge, { kind: "hinge", axis: "-X", range: [0, 110] });
    return assembly("chest", [base, lock, lid]);
  },
};

function buildChest(): Assembly {
  return runInScope(makeScope(), () => chest.build());
}

// 整个装配体的摘要：每个 Solid 的名字、摆放和网格。
function chestDigest(a: Assembly): string {
  const parts: string[] = [];
  const visit = (p: Solid | Assembly): void => {
    parts.push(`${p.name}:${digestValue(p.placement)}`);
    if (p.kind === "assembly") p.parts.forEach(visit);
    else parts.push(meshDigest(p.mesh));
  };
  visit(a);
  return parts.join("|");
}

// 物体（含装配体里的各部件）的面数。
function faceCount(obj: Placeable): number {
  if (obj.kind === "assembly") return obj.parts.reduce((n, p) => n + faceCount(p), 0);
  return obj.mesh.faces.length;
}

function liveFaces(step: TraceStep): number {
  return step.live.reduce((n, o) => n + faceCount(o.object), 0);
}

function traceChest(): BuildTrace {
  const run = withSites(SITES, () => recordTrace(buildChest));
  assert.equal(run.trace.error, null, String(run.trace.error?.error));
  return run.trace;
}

describe("不开跟踪时什么都不变", () => {
  it("开和不开，箱子各部件的网格和摆放逐位相同；跟踪过以后再生成也一样", () => {
    const plain = chestDigest(buildChest());
    const run = withSites(SITES, () => recordTrace(buildChest));
    assert.ok(run.value !== undefined);
    assert.equal(chestDigest(run.value!), plain);
    assert.equal(chestDigest(buildChest()), plain);
  });

  it("跟踪只在 recordTrace 里开着；结束后（包括出错后）关掉", () => {
    assert.equal(isTracing(), false);
    recordTrace(() => assert.equal(isTracing(), true));
    assert.equal(isTracing(), false);
    const run = recordTrace(() => {
      throw new RangeError("boom");
    });
    assert.ok(run.trace.error !== null);
    assert.equal(isTracing(), false);
  });

  it("嵌套的跟踪各记各的：里层的步骤不进外层", () => {
    const outer = recordTrace(() =>
      runInScope(makeScope(), () => {
        box("outer_a", 1, 1, 1);
        const inner = recordTrace(() => runInScope(makeScope(), () => box("inner_a", 1, 1, 1)));
        assert.deepEqual(inner.trace.steps.map((s) => s.objects), [["inner_a"]]);
        box("outer_b", 1, 1, 1);
      }),
    );
    assert.deepEqual(outer.trace.steps.map((s) => s.objects), [["outer_a"], ["outer_b"]]);
  });
});

describe("箱子的步骤", () => {
  const trace = traceChest();

  it("19 步，操作名和作用的物体照源代码的顺序", () => {
    assert.deepEqual(
      trace.steps.map((s) => `${s.op}:${s.objects.join("+")}`),
      [
        "box:base", "inset:base", "extrudeFaces:base", "material:base",
        "box:lock", "material:lock", "at:lock",
        "box:lid", "bevel:lid", "material:lid",
        "box:strap", "material:strap", "at:strap", "copy:strap_right", "mirror:strap_right",
        "assembly:lid_set", "at:lid_set", "joint:lid_set", "assembly:chest",
      ],
    );
    assert.deepEqual(trace.steps.map((s) => s.index), trace.steps.map((_, i) => i));
  });

  it("调用处是这个文件里的那一行", () => {
    for (const s of trace.steps) {
      assert.ok(s.site !== null, `第 ${s.index} 步没有调用处`);
      assert.equal(s.site.file, FILE);
      assert.ok(s.site.column > 0);
    }
    assert.equal(trace.steps[0]!.site!.line, lineOf('let base = box("base"'));
    assert.equal(trace.steps[8]!.site!.line, lineOf('lid = bevel(lid, "side"'));
    assert.equal(trace.steps[6]!.site!.line, lineOf("const lock = at(lockPlate("));
    // 一行两步：mirror(copy(...)) 两步在同一行。
    assert.equal(trace.steps[13]!.site!.line, trace.steps[14]!.site!.line);
    assert.equal(trace.steps[18]!.site!.line, lineOf('return assembly("chest"'));
  });

  it("每一步记着在哪个部件函数里；直接写在 build 里的记 build", () => {
    assert.equal(trace.steps[0]!.part, "chestBase");
    assert.equal(trace.steps[4]!.part, "lockPlate");
    assert.equal(trace.steps[6]!.part, "build");
    assert.equal(trace.steps[10]!.part, "lidStrap");
    assert.equal(trace.steps[12]!.part, "chestLid");
    assert.equal(trace.steps[18]!.part, "build");
  });

  it("每一步有一句看得懂的写法：字符串用单引号，defineMaterial 的结果写它的名字", () => {
    assert.equal(trace.steps[0]!.label, "box('base', 0.8, 0.36, 0.5)");
    assert.equal(trace.steps[8]!.label, "bevel(lid, 'side', 0.008, {segments: 3})");
    assert.equal(trace.steps[3]!.label, "material(base, oak)");
    assert.equal(trace.steps[5]!.label, "material(lock, 'steel')");
  });

  it("最后一步之后只剩整个模型这一个物体", () => {
    const last = trace.steps[trace.steps.length - 1]!;
    assert.deepEqual(last.live.map((o) => o.name), ["chest"]);
    assert.equal((last.live[0]!.object as Assembly).kind, "assembly");
    assert.ok(liveFaces(last) > 0);
  });

  it("第 N 步时：还没造出来的不出现，已经被用掉的不出现", () => {
    assert.deepEqual(trace.steps[0]!.live.map((o) => o.name), ["base"]);
    assert.deepEqual(trace.steps[4]!.live.map((o) => o.name), ["base", "lock"]);
    // copy 不用掉输入，mirror 用掉 copy 出来的那个、换成镜像后的同名物体。
    assert.deepEqual(trace.steps[14]!.live.map((o) => o.name).sort(), ["base", "lid", "lock", "strap", "strap_right"]);
    // 收进装配体的部件被用掉了，只剩装配体。
    assert.deepEqual(trace.steps[15]!.live.map((o) => o.name).sort(), ["base", "lid_set", "lock"]);
  });

  it("新造的面：造形那一步全是新的；inset 只有新的几块；at、声明不出新面", () => {
    const s0 = trace.steps[0]!;
    const base0 = s0.live[0]!.object as Solid;
    assert.deepEqual(s0.newFaces["base"], base0.mesh.faces.map((_, i) => i));
    assert.equal(trace.steps[1]!.newFaces["base"]!.length, 5, "inset 顶面：新的顶面加一圈 4 块");
    assert.deepEqual(trace.steps[3]!.newFaces, {});
    assert.deepEqual(trace.steps[6]!.newFaces, {});
    // 每块面记着是哪一步造的：inset 之后，没动过的 5 块是第 0 步造的。
    const base1 = trace.steps[1]!.live.find((o) => o.name === "base")!.object as Solid;
    const born = trace.faceSteps(base1.mesh)!;
    assert.equal(born.length, base1.mesh.faces.length);
    assert.equal(born.filter((b) => b === 0).length, 5);
    assert.equal(born.filter((b) => b === 1).length, 5);
  });
});

// ===================== 只看前 N 步：和独立执行的结果逐步对照 =====================

// 一组一步一个的操作：每个闭包是源代码里的一行。
type Vars = Record<string, Placeable>;
const SEQUENCE: readonly ((v: Vars) => void)[] = [
  (v) => (v["a"] = box("a", 1, 1, 1)),
  (v) => (v["a"] = inset(v["a"] as Solid, "top", 0.1)),
  (v) => (v["a"] = extrudeFaces(v["a"] as Solid, "top", 0.2)),
  (v) => (v["b"] = box("b", 0.2, 0.2, 0.2)),
  (v) => material(v["b"] as Solid, "steel"),
  (v) => (v["b"] = at(v["b"] as Solid, face(v["a"] as Solid, "+Z"))),
  (v) => (v["c"] = copy(v["b"] as Solid, "c")),
  (v) => (v["c"] = mirror(v["c"] as Solid, "z")),
  (v) => (v["a"] = bevel(v["a"] as Solid, "side", 0.02)),
  (v) => (v["x"] = assembly("x", [v["a"] as Solid, v["b"] as Solid])),
];

// 只执行前 n 步，数还能用（没被用掉）的物体的面数——不经过跟踪。
function facesAfter(n: number): number {
  return runInScope(makeScope(), () => {
    const v: Vars = {};
    for (let i = 0; i < n; i++) SEQUENCE[i]!(v);
    const alive = new Set(Object.values(v).filter((o) => o.life.consumedBy === null));
    return [...alive].reduce((s, o) => s + faceCount(o), 0);
  });
}

function runSequence(): void {
  runInScope(makeScope(), () => {
    const v: Vars = {};
    for (const step of SEQUENCE) step(v);
  });
}

describe("路径里带空白的源", () => {
  it("源在调用栈里的名字是 prefix + sourceUrlPath(路径)：这一步的记录里 site.file 是原来的路径，行号对", () => {
    const file = "道具/凳子 (1).model.ts";
    const sites = { prefix: "bbsrc:///", lineOffset: 2 };
    // 和沙箱一样用 new Function 起一份源：它自己在正文前加 2 行，所以正文第 3 行在栈里是第 5 行
    const source = new Function("box", "// 一\n// 二\nreturn box(\"seat\", 1, 1, 1);\n//# sourceURL=" + sites.prefix + sourceUrlPath(file)) as (b: typeof box) => Solid;
    const run = withSites(sites, () => recordTrace(() => runInScope(makeScope(), () => source(box))));
    assert.equal(run.trace.error, null, String(run.trace.error?.error));
    const step = run.trace.steps[0]!;
    assert.equal(step.op, "box");
    assert.ok(step.site !== null, "这一步没有调用处");
    assert.equal(step.site.file, file);
    assert.equal(step.site.line, 3);
    assert.ok(step.site.column > 0);
  });
});

describe("只看前 N 步", () => {
  it("每一步之后，跟踪给的面数等于只执行前 N 步时还能用的物体的面数", () => {
    const run = recordTrace(runSequence);
    assert.equal(run.trace.error, null);
    assert.equal(run.trace.steps.length, SEQUENCE.length);
    run.trace.steps.forEach((s, i) => assert.equal(liveFaces(s), facesAfter(i + 1), `第 ${i + 1} 步`));
  });

  it("stopAfter：做完那一步就停，记下的步骤和不停时的前几步相同，没有报错", () => {
    const full = recordTrace(runSequence).trace;
    for (const n of [0, 3, SEQUENCE.length - 2]) {
      const run = recordTrace(runSequence, { stopAfter: n });
      assert.equal(run.trace.stopped, true, `第 ${n} 步`);
      assert.equal(run.trace.error, null);
      assert.equal(run.value, undefined);
      assert.deepEqual(run.trace.steps.map((s) => s.label), full.steps.slice(0, n + 1).map((s) => s.label));
      assert.equal(liveFaces(run.trace.steps[n]!), facesAfter(n + 1));
    }
    // 最后一步之后不再有操作：照常跑完，不算停下。
    const last = recordTrace(runSequence, { stopAfter: SEQUENCE.length - 1 });
    assert.equal(last.trace.stopped, false);
    assert.equal(last.trace.steps.length, SEQUENCE.length);
  });

  it("源代码接住了停止信号再接着调操作，也照样停", () => {
    const run = recordTrace(
      () =>
        runInScope(makeScope(), () => {
          box("first", 1, 1, 1);
          try {
            box("second", 1, 1, 1);
          } catch {
            // 源代码自己接住了
          }
          box("third", 1, 1, 1);
        }),
      { stopAfter: 0 },
    );
    assert.equal(run.trace.stopped, true);
    assert.equal(run.trace.error, null);
    assert.deepEqual(run.trace.steps.map((s) => s.objects), [["first"]]);
  });
});

// ===================== 出错 =====================

function typoPart(): Solid {
  let a = box("a", 1, 1, 1);
  a = bevel(a, "sidee", 0.01); // 故意写错的边名
  material(a, "oak");
  return a;
}

const typo = {
  build(): Assembly {
    const a = typoPart();
    return assembly("typo", [a]);
  },
};

const thrower = {
  build(): Assembly {
    box("a", 1, 1, 1);
    throw new RangeError("源代码自己抛的");
  },
};

describe("出错", () => {
  it("写错边名：停在出错那一步，记下 ModelingError 和那一行", () => {
    const run = withSites(SITES, () => recordTrace(() => runInScope(makeScope(), () => typo.build())));
    assert.equal(run.value, undefined);
    const err = run.trace.error!;
    assert.ok(err !== null);
    assert.equal(run.trace.steps.length, 1);
    assert.equal(err.index, 1);
    assert.equal(err.op, "bevel");
    assert.equal(err.part, "typoPart");
    assert.ok(err.error instanceof ModelingError);
    const e = err.error as ModelingError;
    assert.match(e.code, /^NAME-00[12]$/);
    assert.ok(e.validNames?.includes("side"), String(e.validNames));
    assert.equal(e.closest, "side");
    assert.equal(err.site?.line, lineOf('a = bevel(a, "sidee"'));
    assert.equal(err.site?.file, FILE);
  });

  it("不是 ModelingError 的异常原样记下，不算哪个操作的；位置取它的调用栈", () => {
    const run = withSites(SITES, () => recordTrace(() => runInScope(makeScope(), () => thrower.build())));
    const err = run.trace.error!;
    assert.ok(err.error instanceof RangeError);
    assert.equal(err.op, null);
    assert.equal(err.index, 1);
    assert.equal(err.site?.line, lineOf('throw new RangeError("源代码自己抛的")'));
  });

  it("没有出错时 error 是 null", () => {
    assert.equal(traceChest().error, null);
  });
});
