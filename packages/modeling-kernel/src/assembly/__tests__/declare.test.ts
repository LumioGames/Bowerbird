// 出自 LGAsset tests/assembly-declare.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 装配和声明的三个操作：material、assembly、joint（assembly/declare.ts）。
// 边界清单：
//   material：一个或一组；写进声明、不用掉物体；收 defineMaterial 的结果或只给名字（defined 为假）；
//     材质名是空的、第二个参数不是材质、数值不对（键不认识、颜色写法、粗糙度和金属度越界、贴图路径）报 MAT-001，
//     位置指回 defineMaterial 那一行；用掉的物体报 CODE-010；控制笼报 MODEL-004。
//   assembly：部件可以是一组；用掉部件（再用报 CODE-010）；挂点存成冻结的框；挂点名不合法、和套在里面的装配体重复报 ASM-001；
//     装配体名重复报 CODE-012；一个部件都没有报 GEOM-002；收控制笼报 MODEL-004。
//   joint：写进子部件的声明；一个部件两个转轴报 ASM-002；转轴名不合法报 ASM-002；种类不认识报 ASM-003；
//     范围不含 0、上限不大于下限报 ASM-004；轴不是方向写法报 NAME-004；子部件的轴和支点的不同报 ASM-005；
//     at 带偏移摆放（轴相同）可以；mirror 带着转轴一起翻、at 不动转轴。
import { describe, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "../../core/__tests__/assert.js";

import { at, bbox, box, copy, cylinder, mirror } from "../../geom/index.js";
import { cage } from "../../model/index.js";
import { makeScope, runInScope } from "../../core/scope.js";
import { withSites } from "../../core/life.js";
import { ModelingError } from "../../core/error.js";
import type { MaterialRef, Solid } from "../../types.js";
import { defineMaterial } from "../../api/define.js";
import { assembly, assemblyOps, joint, material, materialSpec } from "../index.js";

const inLod = <T>(fn: () => T): T => runInScope(makeScope(), fn);
const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c;

describe("material", () => {
  it("一个或一组都能声明，不用掉物体", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      const b = box("b", 1, 1, 1);
      const oak = defineMaterial("oak", { color: "#8A5A2B", roughness: 0.7 });
      material(a, oak);
      assert.equal(a.decl.material, oak);
      material([a, b], "steel");
      assert.deepEqual(a.decl.material, { kind: "material", name: "steel", defined: false, values: {}, stack: null });
      assert.equal(b.decl.material!.name, "steel");
      assert.equal(a.life.consumedBy, null);
    });
  });
  it("查好的数值：颜色换成小写，不写的取默认值（#8c8c8c、0.8、0），只给名字的 defined 为假", () => {
    const oak = materialSpec(defineMaterial("oak", { color: "#8A5A2B", roughness: 0.7, colorMap: "./oak.png" }));
    assert.deepEqual([oak.name, oak.defined, oak.color, oak.roughness, oak.metallic, oak.colorMap, oak.normalMap], ["oak", true, "#8a5a2b", 0.7, 0, "./oak.png", null]);
    const bare = materialSpec(defineMaterial("bare"));
    assert.deepEqual([bare.defined, bare.color, bare.roughness, bare.metallic], [true, "#8c8c8c", 0.8, 0]);
    inLod(() => {
      const a = box("a", 1, 1, 1);
      material(a, "steel");
      const s = materialSpec(a.decl.material as MaterialRef);
      assert.deepEqual([s.name, s.defined, s.color, s.roughness, s.metallic, s.site], ["steel", false, "#8c8c8c", 0.8, 0, null]);
    });
  });
  it("材质名是空的、第二个参数不是材质、数值不对报 MAT-001", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      assert.throws(() => material(a, ""), code("MAT-001"));
      assert.throws(() => material(a, 3 as never), code("MAT-001"));
      assert.throws(() => material(a, defineMaterial("")), code("MAT-001"));
      for (const values of [{ color: "red" }, { color: "#12345" }, { roughness: 1.5 }, { metallic: -0.1 }, { roughness: Number.NaN }, { colorMap: "" }, { normalMap: 3 }]) {
        assert.throws(() => material(a, defineMaterial("m", values as never)), code("MAT-001"), JSON.stringify(values));
      }
      assert.equal(a.decl.material, null, "报错的一步不写声明");
    });
  });
  it("键不认识报 MAT-001，列出能写的键和最接近的一个", () => {
    inLod(() => {
      const e = (() => {
        try {
          material(box("a", 1, 1, 1), defineMaterial("m", { metalness: 1 } as never));
        } catch (err) {
          return err as ModelingError;
        }
        throw new Error("没有报错");
      })();
      assert.equal(e.code, "MAT-001");
      assert.deepEqual(e.validNames, ["color", "colorMap", "metallic", "normalMap", "roughness"]);
      assert.equal(e.closest, "metallic");
      assert.match(e.message, /metalness/);
    });
  });
  it("数值不对时位置指回 defineMaterial 那一行", () => {
    const file = fileURLToPath(import.meta.url);
    const sites = { prefix: path.dirname(file) + "/", lineOffset: 0 };
    const bad = withSites(sites, () => defineMaterial("m", { roughness: 2 })); // 越界的粗糙度
    const line = fs.readFileSync(file, "utf8").split("\n").findIndex((l) => l.includes("// 越界的粗糙度")) + 1;
    const e = withSites(sites, () => {
      try {
        inLod(() => material(box("a", 1, 1, 1), bad));
      } catch (err) {
        return err as ModelingError;
      }
      throw new Error("没有报错");
    });
    assert.equal(e.code, "MAT-001");
    assert.deepEqual([e.site?.file, e.site?.line], [path.basename(file), line]);
  });
  it("用掉的物体报 CODE-010", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      at(a, bbox(a, "+Y"));
      assert.throws(() => material(a, "steel"), code("CODE-010"));
    });
  });
  it("控制笼报 MODEL-004", () => {
    inLod(() => {
      const c = cage(box("a", 1, 1, 1));
      assert.throws(() => material(c as unknown as Solid, "steel"), code("MODEL-004"));
    });
  });
});

describe("assembly", () => {
  it("收一组部件，用掉它们；挂点是冻结的框", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      const legs = at(box("leg", 0.1, 0.1, 0.1), [bbox(a, "+X"), bbox(a, "-X")]);
      const asm = assembly("thing", [a, legs], { anchors: { top: bbox(a, "+Y") } });
      assert.equal(asm.kind, "assembly");
      assert.deepEqual(asm.parts.map((p) => p.name), ["a", "leg_1", "leg_2"]);
      assert.deepEqual(asm.anchors.map((x) => x.name), ["top"]);
      assert.deepEqual([...asm.anchors[0]!.frame.origin], [0, 1, 0]);
      assert.ok(Object.isFrozen(asm.anchors[0]!.frame));
      assert.equal(a.life.consumedBy?.op, "assembly");
      assert.throws(() => assembly("again", [a]), code("CODE-010"));
    });
  });
  it("挂点名不合法报 ASM-001", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      assert.throws(() => assembly("thing", [a], { anchors: { Top: bbox(a, "+Y") } }), code("ASM-001"));
    });
  });
  it("挂点名和套在里面的装配体重复报 ASM-001", () => {
    inLod(() => {
      const a = box("a", 1, 1, 1);
      const inner = assembly("inner", [a], { anchors: { grip: bbox(a, "+Y") } });
      const b = box("b", 1, 1, 1);
      assert.throws(() => assembly("outer", [inner, b], { anchors: { grip: bbox(b, "+Y") } }), code("ASM-001"));
    });
  });
  it("镜像出来的一对装配体带着同名挂点，收进同一个装配体报 ASM-001", () => {
    inLod(() => {
      const a = box("handle", 0.1, 0.1, 0.1);
      const left = assembly("handle_set", [a], { anchors: { grip: bbox(a, "+Y") } });
      const right = mirror(copy(left, "handle_set_right"), "x");
      assert.throws(() => assembly("chest", [left, right]), code("ASM-001"));
    });
  });
  it("装配体名重复报 CODE-012；一个部件都没有报 GEOM-002；收控制笼报 MODEL-004", () => {
    inLod(() => {
      assert.throws(() => assembly("a", [box("a", 1, 1, 1)]), code("CODE-012"));
      assert.throws(() => assembly("empty", []), code("GEOM-002"));
      const c = cage(box("c", 1, 1, 1));
      assert.throws(() => assembly("x", [c as unknown as Solid]), code("MODEL-004"));
    });
  });
});

describe("joint", () => {
  const range = [0, 110] as const;
  it("写进子部件的声明：支点是冻结的框，轴、范围原样", () => {
    inLod(() => {
      const base = box("base", 1, 0.5, 1);
      const hinge = bbox(base, "+Y-Z");
      const lid = at(box("lid", 1, 0.2, 1), hinge, { z: 0.5 });
      joint("lid_hinge", lid, hinge, { kind: "hinge", axis: "-X", range });
      const j = lid.decl.joint!;
      assert.equal(j.name, "lid_hinge");
      assert.equal(j.child, "lid");
      assert.deepEqual([...j.pivot.origin], [0, 0.5, -0.5]);
      assert.equal(j.axis, "-X");
      assert.deepEqual([...j.range], [0, 110]);
      assert.ok(Object.isFrozen(j.pivot));
      assert.equal(lid.life.consumedBy, null, "声明不用掉物体");
    });
  });
  it("一个部件两个转轴、转轴名不合法报 ASM-002", () => {
    inLod(() => {
      const lid = box("lid", 1, 0.2, 1);
      const f = bbox(lid, "-Y");
      const placed = at(lid, f);
      joint("a_hinge", placed, f, { kind: "hinge", axis: "+X", range });
      assert.throws(() => joint("b_hinge", placed, f, { kind: "hinge", axis: "+X", range }), code("ASM-002"));
      const other = at(box("other", 1, 1, 1), f);
      assert.throws(() => joint("Bad", other, f, { kind: "hinge", axis: "+X", range }), code("ASM-002"));
    });
  });
  it("种类不认识 ASM-003；范围不对 ASM-004；轴不是方向写法 NAME-004", () => {
    inLod(() => {
      const f = bbox(box("ref", 1, 1, 1), "+Y");
      const p = at(box("p", 1, 1, 1), f);
      assert.throws(() => joint("j", p, f, { kind: "ball" as never, axis: "+X", range }), code("ASM-003"));
      for (const r of [[10, 90], [-30, -10], [0, 0], [5, -5]] as const) {
        assert.throws(() => joint("j", p, f, { kind: "hinge", axis: "+X", range: r }), code("ASM-004"), `范围 ${r}`);
      }
      assert.throws(() => joint("j", p, f, { kind: "slide", axis: "X" as never, range: [0, 0.3] }), code("NAME-004"));
      joint("j", p, f, { kind: "slide", axis: "+Z", range: [-0.1, 0.3] });
      assert.equal(p.decl.joint!.kind, "slide");
    });
  });
  it("子部件的轴和支点的不同报 ASM-005；带偏移的 at（轴相同）可以", () => {
    inLod(() => {
      const f = bbox(box("ref", 1, 1, 1), "+Y");
      const turned = at(box("t", 1, 1, 1), f.turn({ ry: 90 }));
      assert.throws(() => joint("j", turned, f, { kind: "hinge", axis: "+X", range }), code("ASM-005"));
      const unplaced = box("u", 1, 1, 1);
      joint("k", unplaced, f.move({ x: 2 }), { kind: "hinge", axis: "+X", range }); // 单位框的轴和 f 相同，只是原点不同
      const shifted = at(box("s", 1, 1, 1), f, { x: 0.3, z: -0.2 });
      joint("m", shifted, f, { kind: "hinge", axis: "+X", range });
    });
  });
  it("mirror 带着转轴一起翻，at 不动已经声明的转轴", () => {
    inLod(() => {
      const f = bbox(box("ref", 1, 1, 1), "+X+Y");
      const door = at(box("door", 0.1, 1, 0.5), f);
      joint("door_hinge", door, f, { kind: "hinge", axis: "+Y", range: [0, 90] });
      const right = mirror(copy(door, "door_right"), "x");
      assert.deepEqual([...right.decl.joint!.pivot.origin], [-0.5, 1, 0]);
      assert.equal(right.decl.joint!.axis, "-Y");
      const moved = at(door, f.move({ y: 3 }));
      assert.deepEqual([...moved.decl.joint!.pivot.origin], [0.5, 1, 0]);
    });
  });
});

describe("assemblyOps", () => {
  it("三个操作都在表里", () => {
    assert.deepEqual(Object.keys(assemblyOps).sort(), ["assembly", "joint", "material"]);
    inLod(() => assert.ok(cylinder("c", 1, 1).kind === "solid"));
  });
});
