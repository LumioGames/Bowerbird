// 出自 LGAsset tests/geom-place.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// geom 的取框、摆放、重复和分布器（geom/frame.ts、place.ts）的测试。
// 边界清单：
//   Frame：move、turn 在框自己的轴上算，角度是度，整角精确；是值，不会被用掉。
//   face：原点在面中心、+Y 是外法线；面朝 ±Y 时 +X 是物体的 +X，其余是从外面正对时的右手方向；按名字或方向选；
//         名字不存在报 NAME-001 并列出现有的名字；方向写法不对报 NAME-004；选到的不是一整块平面报 NAME-005；
//         框在父级空间里（带上物体的摆放）；不用掉物体；用掉的物体报 CODE-010。
//   bbox：一个方向是面中心、两个是棱中点、三个是角；轴同物体自己的轴；同轴重复、超过三个报 NAME-004。
//   local：物体空间里的一点按给的角度转。
//   at：物体的原点放到框上，偏移在框的轴上；用掉输入，名字不变；一组框得 `<名>_<序号>` 的副本，带物体名的写法跟着换，
//       uvKey 和声明跟着原件；一组物体放到同一个框（每个都按自己的原点落到框上）；一组物体加一组框等于逐个列出；空的一组框报 GEOM-002。
//   copy：必须起新名字、新名字重复报 CODE-012；不用掉原物体；带物体名的写法跟着换；声明是独立的副本；一组名字个数不对报 GEOM-002；
//   mirror：沿用名字、用掉输入；网格和摆放一起翻，仍然朝外；带着转轴一起翻；一组也收。
//   grid、ring、along：个数、位置、轴；个数、间距不是正的报 GEOM-002。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { validateMesh } from "../../core/mesh.js";
import {
  along, at, bbox, box, copy, cylinder, extrude, face, grid, line, local, mirror, poly, ring, subtract,
} from "../index.js";
import { makeFrame } from "../frame.js";
import type { Frame, FrameData, Solid, Vec3 } from "../../types.js";
import { assertClosedManifold, bounds, countFaces, expectCode, inScope, near, nearVec, signedVolume } from "./helpers.js";

function nearFrame(f: FrameData, expected: FrameData, tol = 1e-12): void {
  nearVec(f.origin, expected.origin, tol, "origin");
  nearVec(f.x, expected.x, tol, "x");
  nearVec(f.y, expected.y, tol, "y");
  nearVec(f.z, expected.z, tol, "z");
}

const ID: FrameData = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

function worldPoints(s: Solid): Vec3[] {
  const p = s.placement;
  return s.mesh.positions.map((q) => [
    p.origin[0] + p.x[0] * q[0] + p.y[0] * q[1] + p.z[0] * q[2],
    p.origin[1] + p.x[1] * q[0] + p.y[1] * q[1] + p.z[1] * q[2],
    p.origin[2] + p.x[2] * q[0] + p.y[2] * q[1] + p.z[2] * q[2],
  ]);
}

describe("Frame", () => {
  it("move 在框自己的轴上平移", () => {
    const f = makeFrame(ID).turn({ ry: 90 }).move({ x: 1, y: 2, z: 3 });
    nearFrame(f, { origin: [3, 2, -1], x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] });
  });

  it("turn：按 rx、ry、rz 的顺序绕框自己的轴转，右手定则，整角精确", () => {
    const fx = makeFrame(ID).turn({ rx: 90 });
    assert.deepEqual([fx.y, fx.z], [[0, 0, 1], [0, -1, 0]]);
    const fy = makeFrame(ID).turn({ ry: 90 });
    assert.deepEqual([fy.x, fy.z], [[0, 0, -1], [1, 0, 0]]);
    const fz = makeFrame(ID).turn({ rz: 90 });
    assert.deepEqual([fz.x, fz.y], [[0, 1, 0], [-1, 0, 0]]);
    // 先绕 x 转 90，再绕新的 y 转 90
    const f = makeFrame(ID).turn({ rx: 90, ry: 90 });
    assert.deepEqual([f.x, f.y, f.z], [[0, 1, 0], [0, 0, 1], [1, 0, 0]]);
  });

  it("是值：move、turn 返回新框，原框不变", () => {
    const f = makeFrame(ID);
    f.move({ x: 1 });
    f.turn({ rz: 30 });
    assert.deepEqual(f.origin, [0, 0, 0]);
    assert.ok(Object.isFrozen(f));
  });
});

describe("face", () => {
  it("顶面：原点在面中心，+Y 朝上，+X 是物体的 +X", () => {
    inScope(() => {
      const b = box("b", 2, 1, 4);
      nearFrame(face(b, "top"), { origin: [0, 1, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
      nearFrame(face(b, "bottom"), { origin: [0, 0, 0], x: [1, 0, 0], y: [0, -1, 0], z: [0, 0, -1] });
      assert.equal(b.life.consumedBy, null);
    });
  });

  it("侧面按方向选：+Y 是外法线，+X 是从外面正对时的右手方向", () => {
    inScope(() => {
      const b = box("b", 2, 1, 4);
      nearFrame(face(b, "+Z"), { origin: [0, 0.5, 2], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] });
      nearFrame(face(b, "+X"), { origin: [1, 0.5, 0], x: [0, 0, -1], y: [1, 0, 0], z: [0, -1, 0] });
      nearFrame(face(b, "-X"), { origin: [-1, 0.5, 0], x: [0, 0, 1], y: [-1, 0, 0], z: [0, -1, 0] });
    });
  });

  it("凹多边形的面：原点在面积中心", () => {
    inScope(() => {
      const l = extrude("l", poly([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]), 1);
      // L 形：面积 3，中心 (5/6, 5/6)；u 落 X、v 落 Z
      nearVec(face(l, "top").origin, [5 / 6, 1, 5 / 6], 1e-12);
    });
  });

  it("框在父级空间里：带上物体的摆放", () => {
    inScope(() => {
      const b = at(box("b", 2, 1, 4), local(box("ref", 1, 1, 1), { x: 10, ry: 90 }));
      nearFrame(face(b, "top"), { origin: [10, 1, 0], x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] });
    });
  });

  it("名字不存在报 NAME-001 并列出现有的名字；方向写法不对报 NAME-004；不是一整块平面报 NAME-005", () => {
    inScope(() => {
      const b = box("b", 1, 1, 1);
      const e = expectCode(() => face(b, "tpo"), "NAME-001");
      assert.deepEqual(e.validNames, ["b.bottom", "b.side", "b.top", "bottom", "side", "top"]);
      assert.equal(e.closest, "top");
      assert.match(e.message, /现有的名字/);
      assert.equal(e.object, "b");
      expectCode(() => face(b, "+W" as "+X"), "NAME-004");
      expectCode(() => face(b, "side"), "NAME-005");
      expectCode(() => face(b, ["top", "+X"]), "NAME-005");
      expectCode(() => face(b, []), "NAME-003");
      const c = cylinder("c", 1, 1);
      expectCode(() => face(c, "side"), "NAME-005");
    });
  });

  it("用掉的物体报 CODE-010", () => {
    inScope(() => {
      const b = box("b", 1, 1, 1);
      at(b, makeFrame(ID));
      expectCode(() => face(b, "top"), "CODE-010");
      expectCode(() => bbox(b, "+Y"), "CODE-010");
      expectCode(() => local(b), "CODE-010");
    });
  });

  it("布尔后顶面被切成几块共面的面：仍算一整块平面", () => {
    inScope(() => {
      const plate = box("plate", 1, 0.2, 1);
      const hole = at(cylinder("hole", 0.2, 0.4, { segments: 8 }), local(plate, { y: -0.1 }));
      const r = subtract(plate, hole);
      nearFrame(face(r, "top"), { origin: [0, 0.2, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, 1e-12);
    });
  });
});

describe("bbox、local", () => {
  it("一个方向是面中心、两个是棱中点、三个是角；轴同物体自己的轴", () => {
    inScope(() => {
      const b = box("b", 2, 1, 4);
      nearFrame(bbox(b, "+Y"), { ...ID, origin: [0, 1, 0] });
      nearFrame(bbox(b, "+Y-Z"), { ...ID, origin: [0, 1, -2] });
      nearFrame(bbox(b, "-X+Y+Z"), { ...ID, origin: [-1, 1, 2] });
      const placed = at(box("p", 2, 1, 4), local(b, { x: 5, rz: 90 }));
      nearFrame(bbox(placed, "+X"), { origin: [4.5, 1, 0], x: [0, 1, 0], y: [-1, 0, 0], z: [0, 0, 1] });
    });
  });

  it("同轴重复、方向写法不对报 NAME-004", () => {
    inScope(() => {
      const b = box("b", 1, 1, 1);
      expectCode(() => bbox(b, "+Y+Y" as "+Y"), "NAME-004");
      expectCode(() => bbox(b, "+X-X" as "+X"), "NAME-004");
      expectCode(() => bbox(b, "+X+Y+Z+X" as "+X"), "NAME-004");
      expectCode(() => bbox(b, "up" as "+X"), "NAME-004");
    });
  });

  it("local：物体空间里的一点，按给的角度转；不给就是物体自己的框", () => {
    inScope(() => {
      const b = box("b", 1, 1, 1);
      nearFrame(local(b), ID);
      nearFrame(local(b, { x: 1, y: 2, rx: 90 }), { origin: [1, 2, 0], x: [1, 0, 0], y: [0, 0, 1], z: [0, -1, 0] });
      assert.equal(b.life.consumedBy, null);
    });
  });
});

describe("at", () => {
  it("一个物体放到一个框：摆放是框加偏移，网格不变，名字不变，用掉输入", () => {
    inScope(() => {
      const b = box("b", 1, 1, 1);
      b.decl.material = "steel";
      const f = makeFrame(ID).move({ x: 1 }).turn({ ry: 90 });
      const p = at(b, f, { z: 2 });
      nearFrame(p.placement, { origin: [3, 0, 0], x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] });
      assert.equal(p.name, "b");
      assert.equal(p.mesh, b.mesh);
      assert.equal(p.decl.material, "steel");
      assert.equal(b.life.consumedBy?.op, "at");
      expectCode(() => at(b, f), "CODE-010");
    });
  });

  it("一个物体按一组框：副本叫 <名>_<序号>，带物体名的写法跟着换，uvKey 跟着原件", () => {
    inScope(() => {
      const claw = box("claw", 0.1, 0.5, 0.1);
      claw.decl.material = "steel";
      const set = at(claw, ring(4, 1));
      assert.deepEqual(set.map((c) => c.name), ["claw_1", "claw_2", "claw_3", "claw_4"]);
      assert.ok(set.every((c) => c.uvKey === "claw" && c.decl.material === "steel"));
      assert.notEqual(set[0]!.decl, set[1]!.decl);
      assert.equal(countFaces(set[1]!.mesh, "claw_2.top"), 1);
      assert.equal(countFaces(set[1]!.mesh, "claw.top"), 0);
      assert.equal(countFaces(set[1]!.mesh, "top"), 1);
      nearVec(set[1]!.placement.origin, [0, 0, -1], 1e-12);
      assert.equal(claw.life.consumedBy?.op, "at");
      // 副本的名字也占这个资产的名字
      expectCode(() => box("claw_1", 1, 1, 1), "CODE-012");
      expectCode(() => at(box("x", 1, 1, 1), []), "GEOM-002");
    });
  });

  it("一组物体放到同一个框；一组物体加一组框等于逐个列出", () => {
    inScope(() => {
      const a = box("a", 1, 1, 1);
      const b = box("b", 1, 1, 1);
      const f = makeFrame(ID).move({ y: 1 });
      const both = at([a, b], f);
      assert.deepEqual(both.map((s) => s.name), ["a", "b"]);
      assert.ok(both.every((s) => s.placement.origin[1] === 1));
      expectCode(() => at([a], f), "CODE-010");
      const c = box("c", 1, 1, 1);
      const d = box("d", 1, 1, 1);
      const many = at([c, d], grid(2, 1, 1, 1));
      assert.deepEqual(many.map((s) => s.name), ["c_1", "c_2", "d_1", "d_2"]);
    });
  });

  it("一组物体用 at 时每个都按自己的原点落到这个框上：先摆开的一组整体挪不过去，每块都落到框的原点", () => {
    inScope(() => {
      const a = at(box("a", 1, 1, 1), makeFrame(ID).move({ x: -1 }));
      const b = at(box("b", 1, 1, 1), makeFrame(ID).move({ x: 1, z: 0.5 }).turn({ ry: 90 }));
      const f = makeFrame(ID).move({ y: 2, z: 3 }).turn({ rx: 30 });
      const moved = at([a, b], f);
      for (const s of moved) nearFrame(s.placement, f, 0);
    });
  });
});

describe("copy", () => {
  it("新名字必填；不用掉原物体；带物体名的写法跟着换；声明是独立的副本", () => {
    inScope(() => {
      const h = box("handle", 0.1, 0.3, 0.1);
      h.decl.material = "brass";
      const c = copy(h, "handle_right");
      assert.equal(c.name, "handle_right");
      assert.equal(c.uvKey, "handle");
      assert.equal(h.life.consumedBy, null);
      assert.equal(c.decl.material, "brass");
      c.decl.material = "steel";
      assert.equal(h.decl.material, "brass");
      assert.equal(countFaces(c.mesh, "handle_right.top"), 1);
      assert.equal(countFaces(c.mesh, "handle.top"), 0);
      assert.ok(c.mesh.edges.some((e) => e.names.includes("handle_right.side")));
      assert.equal(c.createdBy.op, "copy");
      expectCode(() => copy(h, "handle_right"), "CODE-012");
      expectCode(() => copy(h, "Bad"), "CODE-012");
      const two = copy([h, c], ["h2", "h3"]);
      assert.deepEqual(two.map((s) => s.name), ["h2", "h3"]);
      expectCode(() => copy([h, c], ["h4"]), "GEOM-002");
    });
  });

});

describe("mirror", () => {
  it("沿用名字、用掉输入；网格和摆放一起翻，仍然封闭朝外", () => {
    inScope(() => {
      const h = at(extrude("handle", poly([[0, 0], [0.3, 0], [0, 0.1]]), 0.2), local(box("ref", 1, 1, 1), { x: -0.5 }));
      const before = worldPoints(h);
      const m = mirror(copy(h, "handle_right"), "x");
      assert.equal(m.name, "handle_right");
      validateMesh(m.mesh);
      assertClosedManifold(m.mesh);
      assert.ok(signedVolume(m.mesh) > 0);
      nearVec(m.placement.origin, [0.5, 0, 0]);
      // 世界坐标是原件按 X=0 镜像
      const after = worldPoints(m);
      before.forEach((p, i) => nearVec(after[i]!, [-p[0], p[1], p[2]], 1e-12));
      // 摆放仍是右手系
      const { x, y, z } = m.placement;
      const det = x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]);
      near(det, 1, 1e-12);
      assert.equal(h.life.consumedBy, null);
    });
  });

  it("按 z 镜像；一组也收；用掉的报 CODE-010", () => {
    inScope(() => {
      const a = at(box("a", 1, 1, 1), local(box("ref", 1, 1, 1), { z: 2 }));
      const b = box("b", 1, 1, 1);
      const [ma, mb] = mirror([a, b], "z");
      nearVec(ma!.placement.origin, [0, 0, -2]);
      assert.equal(mb!.name, "b");
      expectCode(() => mirror(a, "x"), "CODE-010");
      const bb = bounds(ma!.mesh);
      nearVec(bb.min, [-0.5, 0, -0.5]);
    });
  });

  it("带着转轴一起翻：支点镜像，hinge 的轴取镜像后反向，slide 的轴取镜像", () => {
    inScope(() => {
      const door = box("door", 0.5, 1, 0.05);
      door.decl.joint = { name: "door_hinge", child: "door", pivot: { ...ID, origin: [-0.5, 0, 0] }, kind: "hinge", axis: "+Y", range: [0, 90] };
      const m = mirror(copy(door, "door_right"), "x");
      assert.equal(m.decl.joint?.axis, "-Y");
      nearVec(m.decl.joint!.pivot.origin, [0.5, 0, 0]);
      assert.equal(door.decl.joint?.axis, "+Y");
      const drawer = box("drawer", 0.5, 0.2, 0.5);
      drawer.decl.joint = { name: "drawer_slide", child: "drawer", pivot: ID, kind: "slide", axis: "+X", range: [0, 0.3] };
      assert.equal(mirror(drawer, "x").decl.joint?.axis, "-X");
    });
  });
});

describe("分布器", () => {
  it("grid：nx × nz 个，中心在原点，先沿 X 排；轴和父级相同", () => {
    const g = grid(3, 2, 1, 2);
    assert.equal(g.length, 6);
    assert.deepEqual(g.map((f) => f.origin), [[-1, 0, -1], [0, 0, -1], [1, 0, -1], [-1, 0, 1], [0, 0, 1], [1, 0, 1]]);
    assert.ok(g.every((f) => f.x[0] === 1 && f.y[1] === 1 && f.z[2] === 1));
    assert.equal(typeof g[0]!.move, "function");
  });

  it("ring：第一个在 +X，按右手绕 +Y 均分，每个框的 +X 朝外", () => {
    const r = ring(4, 2);
    nearFrame(r[0]!, { origin: [2, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
    nearFrame(r[1]!, { origin: [0, 0, -2], x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0] });
    nearFrame(r[2]!, { origin: [-2, 0, 0], x: [-1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] });
    assert.deepEqual(r[1]!.origin, [0, 0, -2]); // 整角精确
  });

  it("along：按个数含两头等距排、按间距从起点排；倒圆按真圆弧量长度；轴和父级相同", () => {
    const p = line([[0, 0, 0], [0, 2, 0]]);
    assert.deepEqual(along(p, { count: 3 }).map((f) => f.origin), [[0, 0, 0], [0, 1, 0], [0, 2, 0]]);
    assert.deepEqual(along(p, { pitch: 0.75 }).map((f) => f.origin), [[0, 0, 0], [0, 0.75, 0], [0, 1.5, 0]]);
    assert.deepEqual(along(p, { count: 1 }).map((f) => f.origin), [[0, 0, 0]]);
    const bent = line([[0, 0, 0], [0, 1, 0], [1, 1, 0]], { fillet: 1 });
    // 整段就是四分之一圆，长 π/2；中点在 45 度
    const mid = along(bent, { count: 3 })[1]!;
    nearVec(mid.origin, [1 - Math.SQRT1_2, Math.SQRT1_2, 0], 1e-12);
    nearFrame({ ...mid, origin: [0, 0, 0] }, ID);
  });

  it("个数、间距不是正的报 GEOM-002", () => {
    expectCode(() => grid(0, 1, 1, 1), "GEOM-002");
    expectCode(() => grid(1.5, 1, 1, 1), "GEOM-002");
    expectCode(() => grid(2, 2, -1, 1), "GEOM-002");
    expectCode(() => ring(0, 1), "GEOM-002");
    expectCode(() => ring(3, 0), "GEOM-002");
    const p = line([[0, 0, 0], [0, 1, 0]]);
    expectCode(() => along(p, { count: 0 }), "GEOM-002");
    expectCode(() => along(p, { pitch: 0 }), "GEOM-002");
  });
});

describe("规范第 16 节示范里属于这组操作的那几行", () => {
  it("宝箱的目录和火把的爪子能照着写出来并跑通", () => {
    inScope(() => {
      const w = 0.8, h = 0.6, d = 0.5;
      const bodyH = h * 0.6;
      const base = box("base", w, bodyH, d);
      const hinge: Frame = bbox(base, "+Y-Z");
      nearVec(hinge.origin, [0, bodyH, -d / 2], 1e-15);
      const lid = at(box("lid", w, h - bodyH, d), hinge);
      nearVec(lid.placement.origin, [0, bodyH, -d / 2], 1e-15);
      const loot = face(base, "top");
      nearVec(loot.origin, [0, bodyH, 0], 1e-15);
      const cup = cylinder("cup", 0.1, 0.12, { segments: 8 });
      const claw = box("claw", 0.01, 0.096, 0.01);
      const clawSet = at(claw, ring(4, 0.06));
      assert.equal(clawSet.length, 4);
    });
  });
});
