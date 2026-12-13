// 出自 LGAsset tests/core-select.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// 选面选边（core/select.ts）的测试。
// 边界清单：
//   按名字选面（普通名、带物体名的写法）；按方向选面（最远的那块平面，共面的几块一起选上）；一组取并集、去重、下标升序；
//   面名不存在报 NAME-001 且带现有的名字和最接近的一个；方向写法不对报 NAME-004；
//   方向上没有正对它的平面、或一组是空的报 NAME-003；
//   边只按名字选；边名不存在、或写了方向报 NAME-002；报错带物体名和这一步。
import { describe, it } from "vitest";
import { assert } from "./assert.js";

import { ModelingError } from "../error.js";
import { makeMesh } from "../mesh.js";
import { isDirection, directionVector, selectFaces, selectEdges } from "../select.js";
import type { MeshData, Vec2, Vec3 } from "../../types.js";

function expectCode(fn: () => unknown, code: string): ModelingError {
  let caught: unknown;
  assert.throws(fn, (e) => {
    caught = e;
    return e instanceof ModelingError && e.code === code;
  });
  return caught as ModelingError;
}

const quad: readonly Vec2[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

// 单位立方体，顶面切成两块共面的面（top 和 lid.top），底面一块，四周 side。
function cube(): MeshData {
  const positions: Vec3[] = [
    [0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1],
    [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1],
    [0.5, 1, 0], [0.5, 1, 1],
  ];
  return makeMesh({
    positions,
    faces: [
      { verts: [0, 1, 2, 3], uvs: quad, names: ["bottom"] },
      { verts: [4, 7, 9, 8], uvs: quad, names: ["top"] },
      { verts: [8, 9, 6, 5], uvs: quad, names: ["lid.top", "top"] },
      { verts: [0, 4, 8, 5, 1], uvs: [...quad, [0, 0]], names: ["side"] },
      { verts: [1, 5, 6, 2], uvs: quad, names: ["side"] },
      { verts: [2, 6, 9, 7, 3], uvs: [...quad, [0, 0]], names: ["side"] },
      { verts: [3, 7, 4, 0], uvs: quad, names: ["side"] },
    ],
    edges: [
      { a: 4, b: 7, names: ["top"] },
      { a: 5, b: 6, names: ["top"] },
      { a: 0, b: 4, names: ["side"] },
      { a: 1, b: 5, names: ["side"] },
    ],
  });
}

describe("方向写法", () => {
  it("认得六个方向，别的都不是方向", () => {
    for (const d of ["+X", "-X", "+Y", "-Y", "+Z", "-Z"]) assert.equal(isDirection(d), true, d);
    for (const d of ["X", "+x", "top", "+Y-Z", ""]) assert.equal(isDirection(d), false, d);
    assert.deepEqual(directionVector("-Z"), [0, 0, -1]);
  });
});

describe("selectFaces", () => {
  it("按普通名选到所有带这个名字的面，下标升序", () => {
    assert.deepEqual(selectFaces(cube(), "top"), [1, 2]);
    assert.deepEqual(selectFaces(cube(), "side"), [3, 4, 5, 6]);
  });

  it("按带物体名的写法选", () => {
    assert.deepEqual(selectFaces(cube(), "lid.top"), [2]);
  });

  it("按方向选最远的那块平面，共面的几块一起选上", () => {
    const m = cube();
    assert.deepEqual(selectFaces(m, "+Y"), [1, 2]);
    assert.deepEqual(selectFaces(m, "-Y"), [0]);
    assert.deepEqual(selectFaces(m, "+X"), [4]);
    assert.deepEqual(selectFaces(m, "-Z"), [3]);
  });

  it("一组取并集，去重，下标升序", () => {
    assert.deepEqual(selectFaces(cube(), ["-Y", "top", "lid.top"]), [0, 1, 2]);
  });

  it("面名不存在报 NAME-001，带现有的名字和最接近的一个", () => {
    const e = expectCode(() => selectFaces(cube(), "tops", { object: "base", step: 'inset(base, "tops")' }), "NAME-001");
    assert.deepEqual(e.validNames, ["bottom", "lid.top", "side", "top"]);
    assert.equal(e.closest, "top");
    assert.equal(e.object, "base");
    assert.match(e.message, /inset\(base, "tops"\)/);
  });

  it("方向写法不对报 NAME-004", () => {
    expectCode(() => selectFaces(cube(), "+y"), "NAME-004");
    expectCode(() => selectFaces(cube(), "-Q"), "NAME-004");
    expectCode(() => selectFaces(cube(), "+Y-Z"), "NAME-004");
  });

  it("方向上没有正对它的平面报 NAME-003", () => {
    // 一个尖顶：+Y 方向最远的只有一个点，没有一整块平面贴着它。
    const tent = makeMesh({
      positions: [[0, 0, 0], [1, 0, 0], [0.5, 1, 0.5], [0.5, 0, 1]],
      faces: [
        { verts: [0, 2, 1], uvs: [[0, 0], [1, 0], [1, 1]], names: ["side"] },
        { verts: [1, 2, 3], uvs: [[0, 0], [1, 0], [1, 1]], names: ["side"] },
        { verts: [3, 2, 0], uvs: [[0, 0], [1, 0], [1, 1]], names: ["side"] },
        { verts: [0, 1, 3], uvs: [[0, 0], [1, 0], [1, 1]], names: ["bottom"] },
      ],
    });
    expectCode(() => selectFaces(tent, "+Y"), "NAME-003");
    assert.deepEqual(selectFaces(tent, "-Y"), [3]);
  });

  it("一组是空的报 NAME-003", () => {
    expectCode(() => selectFaces(cube(), []), "NAME-003");
  });
});

describe("selectEdges", () => {
  it("按名字选，一组取并集，下标升序", () => {
    const m = cube();
    const top = selectEdges(m, "top");
    assert.equal(top.length, 2);
    for (const i of top) assert.deepEqual(m.edges[i]!.names, ["top"]);
    const both = selectEdges(m, ["side", "top"]);
    assert.equal(both.length, 4);
    assert.deepEqual([...both].sort((a, b) => a - b), both);
  });

  it("边名不存在报 NAME-002，带现有的边名和最接近的一个", () => {
    const e = expectCode(() => selectEdges(cube(), "sides", { object: "base", step: 'bevel(base, "sides")' }), "NAME-002");
    assert.deepEqual(e.validNames, ["side", "top"]);
    assert.equal(e.closest, "side");
  });

  it("边写了方向报 NAME-002：边只按名字选", () => {
    const e = expectCode(() => selectEdges(cube(), "+Y"), "NAME-002");
    assert.match(e.message, /边不能按方向选/);
  });

  it("一组是空的报 NAME-003", () => {
    expectCode(() => selectEdges(cube(), []), "NAME-003");
  });
});
