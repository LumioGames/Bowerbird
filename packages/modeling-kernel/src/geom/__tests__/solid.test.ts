// 出自 LGAsset tests/geom-solid.test.ts（feat/lga-v6 e1e41bd），改写成 vitest
// geom 的轮廓、路径和造形操作（geom/profile.ts、solid.ts）的测试。
// 边界清单：
//   轮廓：rect/circle/polygon/poly/station/line 返回只记构造那一步的值，默认 r、fillet 为 0；
//         尺寸不是正的有限数报 GEOM-002；点太少、自相交、圆角放不下报 GEOM-001；line 点太少、段长为 0、倒圆放不下报 GEOM-003。
//   造形：每个操作造出的面名、边名照第 11 节（普通名加带物体名的写法）；光滑轮廓没有 side 边；
//         结果是封闭、朝外、面是平的网格，UV 每个角一个且绕向一致；体积和包围盒对得上尺寸（u 落 X、v 落 Z，从 Y=0 往 +Y）；
//         面数随分段数变化：不写 segments 取默认的一圈 24 段，写了照写的；
//         物体名格式不对、重复报 CODE-012；不在生成范围里报 CODE-002；segments 不合法报 GEOM-002。
//   revolve：u 是半径，碰到轴的点合成一个；拐角转出 rim；不满一圈有 start/end；u 为负报 GEOM-001；角度越界报 GEOM-002。
//   dome：底面 bottom、球冠 side，球冠上的点在球面上（R = (r² + h²) ÷ 2h）；球冠各圈之间软边、底圈 bottom 硬边；
//         不写时一圈 24 段、圈数按球冠的圆弧占一整圈的比例；高大于半径、尺寸不是正数、圈数不是正整数报 GEOM-002。
//   loft：少于两个截面、高度不递增报 GEOM-003；截面拐角连成 seam；不同形状的截面也能放样。
//   sweep：沿 +Y 的直线等于挤出；带倒圆和不带倒圆的折线都是封闭网格；segments 也管路径倒圆的段数。
//   同一段代码两次生成，摘要相同。
import { describe, it } from "vitest";
import { assert } from "../../core/__tests__/assert.js";

import { meshDigest } from "../../core/digest.js";
import { validateMesh } from "../../core/mesh.js";
import {
  box, circle, cylinder, dome, extrude, line, loft, poly, polygon, rect, revolve, station, sweep, geomOps,
} from "../index.js";
import type { MeshData, Solid } from "../../types.js";
import {
  allEdgeNames, allFaceNames, assertClosedManifold, assertPlanar, assertUvOriented, bounds, countEdges, countFaces,
  assertSound, expectCode, inScope, near, nearVec, signedVolume,
} from "./helpers.js";

// 造形结果的公共检查：网格合法、封闭、朝外、面平、UV 绕向对。
function assertClean(s: Solid): MeshData {
  validateMesh(s.mesh);
  assertClosedManifold(s.mesh);
  assertPlanar(s.mesh);
  assertUvOriented(s.mesh);
  assert.ok(signedVolume(s.mesh) > 0, "体积应为正（面朝外）");
  return s.mesh;
}

function polyArea(n: number, r: number): number {
  return (n / 2) * r * r * Math.sin((2 * Math.PI) / n);
}

describe("轮廓和路径", () => {
  it("只记构造那一步，默认值为 0", () => {
    assert.deepEqual(rect(1, 2), { kind: "rect", w: 1, d: 2, r: 0 });
    assert.deepEqual(rect(1, 2, { r: 0.1 }), { kind: "rect", w: 1, d: 2, r: 0.1 });
    assert.deepEqual(circle(0.5), { kind: "circle", d: 0.5 });
    assert.deepEqual(polygon(6, 1), { kind: "polygon", n: 6, d: 1 });
    assert.deepEqual(poly([[0, 0], [1, 0], [0, 1]]), { kind: "poly", points: [[0, 0], [1, 0], [0, 1]], fillet: 0 });
    assert.deepEqual(station(0.3, circle(1)), { kind: "station", y: 0.3, profile: { kind: "circle", d: 1 } });
    assert.deepEqual(line([[0, 0, 0], [0, 1, 0]]), { kind: "line", points: [[0, 0, 0], [0, 1, 0]], fillet: 0 });
  });

  it("轮廓和路径不需要生成范围（是值）", () => {
    assert.doesNotThrow(() => rect(1, 1));
    assert.doesNotThrow(() => line([[0, 0, 0], [1, 0, 0]], { fillet: 0 }));
  });

  it("尺寸不是正的有限数报 GEOM-002", () => {
    expectCode(() => rect(0, 1), "GEOM-002");
    expectCode(() => rect(1, -1), "GEOM-002");
    expectCode(() => rect(1, 1, { r: -0.1 }), "GEOM-002");
    expectCode(() => circle(Number.NaN), "GEOM-002");
    expectCode(() => circle(Number.POSITIVE_INFINITY), "GEOM-002");
    expectCode(() => polygon(5.5, 1), "GEOM-002");
    expectCode(() => polygon(5, 0), "GEOM-002");
    expectCode(() => poly([[0, 0], [1, 0], [0, 1]], { fillet: -1 }), "GEOM-002");
    expectCode(() => station(Number.NaN, circle(1)), "GEOM-002");
  });

  it("点太少、自相交、圆角放不下报 GEOM-001", () => {
    expectCode(() => polygon(2, 1), "GEOM-001");
    expectCode(() => poly([[0, 0], [1, 0]]), "GEOM-001");
    expectCode(() => poly([[0, 0], [1, 1], [1, 0], [0, 1]]), "GEOM-001"); // 8 字形
    expectCode(() => poly([[0, 0], [1, 0], [2, 0]]), "GEOM-001"); // 面积为 0
    expectCode(() => poly([[0, 0], [1, 0], [1, 0], [0, 1]]), "GEOM-001"); // 重点
    expectCode(() => rect(1, 0.4, { r: 0.21 }), "GEOM-001");
    expectCode(() => poly([[0, 0], [1, 0], [1, 1], [0, 1]], { fillet: 0.6 }), "GEOM-001");
    const e = expectCode(() => poly([[0, 0], [1, Number.NaN], [0, 1]]), "GEOM-002");
    assert.match(e.message, /不是有限数/);
  });

  it("line 点太少、段长为 0、倒圆放不下报 GEOM-003", () => {
    expectCode(() => line([[0, 0, 0]]), "GEOM-003");
    expectCode(() => line([[0, 0, 0], [0, 0, 0]]), "GEOM-003");
    expectCode(() => line([[0, 0, 0], [0, 1, 0], [0, 0, 0]]), "GEOM-003"); // 原路折回
    expectCode(() => line([[0, 0, 0], [0, 1, 0], [1, 1, 0]], { fillet: 2 }), "GEOM-003");
  });
});

describe("extrude、box、cylinder", () => {
  it("box：六个面，名字和边名照 extrude；尺寸落在 X、Y、Z", () => {
    const b = inScope(() => box("crate", 2, 3, 4));
    const m = assertClean(b);
    assert.equal(b.kind, "solid");
    assert.equal(b.name, "crate");
    assert.equal(b.uvKey, "crate");
    assert.equal(b.createdBy.op, "box");
    assert.equal(m.faces.length, 6);
    assert.deepEqual(allFaceNames(m), ["bottom", "crate.bottom", "crate.side", "crate.top", "side", "top"]);
    assert.equal(countFaces(m, "top"), 1);
    assert.equal(countFaces(m, "bottom"), 1);
    assert.equal(countFaces(m, "side"), 4);
    assert.deepEqual(allEdgeNames(m), ["bottom", "crate.bottom", "crate.side", "crate.top", "side", "top"]);
    assert.equal(m.edges.length, 12);
    assert.equal(countEdges(m, "top"), 4);
    assert.equal(countEdges(m, "bottom"), 4);
    assert.equal(countEdges(m, "side"), 4);
    assert.equal(countEdges(m, "crate.side"), 4);
    assert.ok(m.edges.every((e) => e.hard && e.names.length === 2));
    const bb = bounds(m);
    nearVec(bb.min, [-1, 0, -2]);
    nearVec(bb.max, [1, 3, 2]);
    near(signedVolume(m), 24, 1e-9);
    // 顶面朝 +Y
    const top = m.faces.find((f) => f.names.includes("top"))!;
    assert.ok(top.verts.every((v) => m.positions[v]![1] === 3));
  });

  it("box 和 extrude(名, rect(w, d), h) 一样", () => {
    const a = inScope(() => box("a", 1, 2, 3));
    const b = inScope(() => extrude("a", rect(1, 3), 2));
    assert.equal(meshDigest(a.mesh), meshDigest(b.mesh));
  });

  it("cylinder：不写 segments 一圈 24 段，没有 side 边", () => {
    for (const n of [24]) {
      const c = inScope(() => cylinder("pipe", 0.5, 1));
      const m = assertClean(c);
      assert.equal(m.faces.length, n + 2);
      assert.equal(countFaces(m, "side"), n);
      assert.equal(countEdges(m, "top"), n);
      assert.equal(countEdges(m, "bottom"), n);
      assert.equal(countEdges(m, "side"), 0);
      // 竖边是软边、没有名字
      assert.equal(m.edges.filter((e) => e.names.length === 0 && !e.hard).length, n);
      near(signedVolume(m), polyArea(n, 0.25) * 1, 1e-12);
    }
  });

  it("cylinder 写了 segments：照写的段数", () => {
    const d0 = inScope(() => cylinder("c", 0.5, 1, { segments: 8 }));
    assert.equal(d0.mesh.faces.length, 10);
    expectCode(() => inScope(() => cylinder("c", 0.5, 1, { segments: 2 })), "GEOM-002");
    expectCode(() => inScope(() => cylinder("c", 0.5, 1, { segments: 7.5 })), "GEOM-002");
  });

  it("圆的第一个点在 +X（u），u 落 X、v 落 Z", () => {
    const c = inScope(() => cylinder("c", 2, 1, { segments: 4 }));
    const bottomPts = c.mesh.positions.filter((p) => p[1] === 0);
    assert.ok(bottomPts.some((p) => Math.abs(p[0] - 1) < 1e-15 && Math.abs(p[2]) < 1e-15));
    const e = inScope(() => extrude("e", rect(2, 6), 1));
    const bb = bounds(e.mesh);
    nearVec(bb.max, [1, 1, 3]);
  });

  it("带圆角的 rect：角按占一整圈的比例取段数，光滑轮廓没有 side 边", () => {
    const m0 = assertClean(inScope(() => extrude("plate", rect(1, 1, { r: 0.1 }), 0.1)));
    assert.equal(countFaces(m0, "side"), 4 * 7); // 每个角 6 段加 1 段直边
    assert.equal(countEdges(m0, "side"), 0);
    const s = inScope(() => extrude("plate", rect(1, 1, { r: 0.1 }), 0.1));
    // r 正好是短边一半：两头是半圆，直边退成 0 长，不留重合的点
    const full = assertClean(inScope(() => extrude("pill", rect(1, 0.4, { r: 0.2 }), 0.1, { segments: 8 })));
    assert.equal(countFaces(full, "side"), 2 * 4 + 2);
  });

  it("polygon：拐角有 side 边，不带圆", () => {
    const s = inScope(() => extrude("nut", polygon(6, 1), 0.2));
    const m = assertClean(s);
    assert.equal(m.faces.length, 8);
    assert.equal(countEdges(m, "side"), 6);
    near(signedVolume(m), polyArea(6, 0.5) * 0.2, 1e-12);
  });

  it("poly：顺时针、逆时针给点结果都朝外；凹轮廓顶面是一整块平面；带 fillet 时没有 side 边", () => {
    const ccw = inScope(() => extrude("l", poly([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]]), 1));
    const cw = inScope(() => extrude("l", poly([[0, 2], [1, 2], [1, 1], [2, 1], [2, 0], [0, 0]]), 1));
    assertClean(ccw);
    assertClean(cw);
    near(signedVolume(ccw.mesh), 3, 1e-12);
    near(signedVolume(cw.mesh), 3, 1e-12);
    assert.equal(countFaces(ccw.mesh, "top"), 1);
    assert.equal(countEdges(ccw.mesh, "side"), 6);
    const round = inScope(() => extrude("r", poly([[0, 0], [1, 0], [1, 1], [0, 1]], { fillet: 0.2 }), 1));
    assertClean(round);
    assert.equal(countEdges(round.mesh, "side"), 0);
    assert.equal(countFaces(round.mesh, "side"), 4 * 7);
  });

  it("物体名格式不对、重复报 CODE-012；不在生成范围里报 CODE-002；h 不对报 GEOM-002", () => {
    expectCode(() => inScope(() => box("Crate", 1, 1, 1)), "CODE-012");
    expectCode(() => inScope(() => { box("crate", 1, 1, 1); box("crate", 1, 1, 1); }), "CODE-012");
    expectCode(() => box("crate", 1, 1, 1), "CODE-002");
    expectCode(() => inScope(() => box("crate", 1, 0, 1)), "GEOM-002");
    expectCode(() => inScope(() => extrude("e", rect(1, 1), -1)), "GEOM-002");
    expectCode(() => inScope(() => cylinder("c", 0, 1)), "GEOM-002");
  });

  it("新物体：摆放是单位框、声明为空、没被用掉", () => {
    const b = inScope(() => box("b", 1, 1, 1));
    assert.deepEqual(b.placement, { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
    assert.deepEqual(b.decl, { material: null, joint: null });
    assert.equal(b.life.consumedBy, null);
  });
});

describe("revolve", () => {
  const cup = () => poly([[0, 0], [0.5, 0], [0.5, 1], [0, 1]]);

  it("转一整圈：碰到轴的点合成一个，拐角转出 rim，没有 start/end", () => {
    const s = inScope(() => revolve("knob", cup()));
    const m = assertClean(s);
    assert.equal(countFaces(m, "side"), 72);
    assert.equal(countFaces(m, "start"), 0);
    assert.equal(countEdges(m, "rim"), 48);
    assert.equal(countEdges(m, "knob.rim"), 48);
    assert.equal(m.positions.length, 24 * 2 + 2);
    near(signedVolume(m), polyArea(24, 0.5), 1e-12);
  });

  it("不满一圈：两头 start、end，挨着两头的边叫 start、end；段数按角度比例取", () => {
    const m = assertClean(inScope(() => revolve("k", cup(), { angle: 90 })));
    assert.equal(countFaces(m, "side"), 18);
    assert.equal(countFaces(m, "start"), 1);
    assert.equal(countFaces(m, "end"), 1);
    assert.equal(countEdges(m, "start"), 4);
    assert.equal(countEdges(m, "end"), 4);
    assert.equal(countEdges(m, "rim"), 12);
    near(signedVolume(m), polyArea(24, 0.5) / 4, 1e-12);
  });

  it("绕 +Y 按右手转：转 90 度后在 -Z 一侧", () => {
    const m = inScope(() => revolve("k", poly([[0.1, 0], [0.5, 0], [0.5, 1], [0.1, 1]]), { angle: 90, segments: 4 })).mesh;
    const bb = bounds(m);
    near(bb.max[2], 0, 1e-12);
    near(bb.min[2], -0.5, 1e-12);
    near(bb.max[0], 0.5, 1e-12);
  });

  it("不碰轴的轮廓转一整圈是环，没有极点", () => {
    const m = assertClean(inScope(() => revolve("ring", poly([[0.3, 0], [0.5, 0], [0.5, 0.1], [0.3, 0.1]]), { segments: 8 })));
    assert.equal(m.faces.length, 32);
    assert.equal(countEdges(m, "rim"), 32);
  });

  it("u 为负报 GEOM-001；角度越界报 GEOM-002；圆在轴两边报 GEOM-001", () => {
    expectCode(() => inScope(() => revolve("k", poly([[-0.1, 0], [0.5, 0], [0.5, 1]]))), "GEOM-001");
    expectCode(() => inScope(() => revolve("k", circle(1))), "GEOM-001");
    expectCode(() => inScope(() => revolve("k", cup(), { angle: 0 })), "GEOM-002");
    expectCode(() => inScope(() => revolve("k", cup(), { angle: 361 })), "GEOM-002");
  });

  it("显式 segments：照写的段数（8 段是默认 24 段的三分之一）", () => {
    const a = inScope(() => revolve("k", cup(), { segments: 8 }));
    const b = inScope(() => revolve("k", cup()));
    assert.equal(a.mesh.faces.length * 3, b.mesh.faces.length);
  });
});

describe("dome", () => {
  // 球冠上的点到球心的距离：R = (r² + h²) ÷ 2h，球心在 (0, h − R, 0)。
  const capError = (m: MeshData, r: number, h: number): number => {
    const R = (r * r + h * h) / (2 * h);
    let worst = 0;
    for (const p of m.positions) {
      if (p[1] <= 0) continue; // 底圈也在球面上，但先只看球冠上面的点
      worst = Math.max(worst, Math.abs(Math.hypot(p[0], p[1] - (h - R), p[2]) - R));
    }
    return worst;
  };
  // 每条边两侧的面名（普通名）。
  const sidesOf = (m: MeshData): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    m.faces.forEach((f) => f.verts.forEach((v, i) => {
      const w = f.verts[(i + 1) % f.verts.length]!;
      const key = v < w ? `${v}:${w}` : `${w}:${v}`;
      out.set(key, [...(out.get(key) ?? []), f.names.find((n) => !n.includes("."))!]);
    }));
    return out;
  };

  it("铆钉 dome(\"rivet\", 0.05, 0.016)：封闭、没有零面积、没有重叠；球冠上的点到球心的距离差不到 0.01 毫米", () => {
    inScope(() => {
      const s = dome("rivet", 0.05, 0.016);
      const m = assertClean(s);
      assertSound(m);
      assert.ok(capError(m, 0.025, 0.016) < 1e-5, `球冠离球面最多 ${capError(m, 0.025, 0.016)} 米`);
      const b = bounds(m);
      nearVec(b.min, [-0.025, 0, -0.025], 1e-12);
      nearVec(b.max, [0.025, 0.016, 0.025], 1e-12);
      assert.ok(m.positions.some((p) => p[0] === 0 && p[1] === 0.016 && p[2] === 0), "顶点在 (0, h, 0)");
      assert.deepEqual(allFaceNames(m), ["bottom", "rivet.bottom", "rivet.side", "side"]);
      assert.deepEqual(allEdgeNames(m), ["bottom", "rivet.bottom"]);
      assert.equal(s.createdBy.op, "dome");
    });
  });

  it("球冠各圈之间是软边，底圈 bottom 是硬边", () => {
    inScope(() => {
      const m = dome("rivet", 0.05, 0.016).mesh;
      const sides = sidesOf(m);
      let soft = 0;
      for (const e of m.edges) {
        const names = sides.get(`${e.a}:${e.b}`)!;
        if (names.every((n) => n === "side")) {
          assert.equal(e.hard, false, `球冠上的边 ${e.a}:${e.b} 应是软边`);
          assert.deepEqual(e.names, []);
          soft++;
        } else {
          assert.deepEqual([...names].sort(), ["bottom", "side"]);
          assert.equal(e.hard, true, "底圈是硬边");
          assert.ok(e.names.includes("bottom"));
        }
      }
      assert.ok(soft > 0);
      assert.equal(countEdges(m, "bottom"), 24, "一圈 24 段");
    });
  });

  it("不写 segments、rings：一圈 24 段，圈数按球冠的圆弧占一整圈的比例（4 圈）", () => {
    // 球冠的圆弧：tan α = r ÷ (R − h)，铆钉约 65.3°。
    const counts = [0].map(() => inScope(() => {
      const s = dome("rivet", 0.05, 0.016);
      assertClean(s);
      const rings = new Set(s.mesh.positions.filter((p) => p[1] < 0.016).map((p) => p[1])).size;
      return [countEdges(s.mesh, "bottom"), rings];
    }));
    assert.deepEqual(counts, [[24, 4]]);
  });

  it("写了 segments、rings：照写的；半球（高等于半径）也行", () => {
    const cap = inScope(() => dome("cap", 0.1, 0.03, { segments: 10, rings: 3 }));
    assert.equal(countEdges(cap.mesh, "bottom"), 10);
    assert.equal(new Set(cap.mesh.positions.filter((p) => p[1] < 0.03).map((p) => p[1])).size, 3);
    inScope(() => {
      const half = dome("half", 0.1, 0.05);
      assertClean(half);
      assert.ok(capError(half.mesh, 0.05, 0.05) < 1e-12);
      // 只写 segments：圈数按它取（半球 90°，16 段一圈 → 4 圈）。
      const s = dome("half_b", 0.1, 0.05, { segments: 16 });
      assert.equal(new Set(s.mesh.positions.filter((p) => p[1] < 0.05).map((p) => p[1])).size, 4);
    });
  });

  it("高大于半径、高或直径不是正数、圈数不是正整数报 GEOM-002", () => {
    inScope(() => {
      const e = expectCode(() => dome("x", 0.05, 0.03), "GEOM-002");
      assert.ok(e.message.includes("0.025"), e.message);
      expectCode(() => dome("y", 0.05, 0), "GEOM-002");
      expectCode(() => dome("z", -0.05, 0.01), "GEOM-002");
      expectCode(() => dome("w", 0.05, 0.01, { rings: 0 }), "GEOM-002");
      expectCode(() => dome("v", 0.05, 0.01, { segments: 2 }), "GEOM-002");
    });
  });
});

describe("loft", () => {
  it("两个方截面：四周 side、两头 start/end；拐角连成 seam", () => {
    const s = inScope(() => loft("leg", [station(0, rect(1, 1)), station(1, rect(0.5, 0.5))]));
    const m = assertClean(s);
    assert.equal(countFaces(m, "side"), 4);
    assert.equal(countFaces(m, "start"), 1);
    assert.equal(countFaces(m, "end"), 1);
    assert.equal(countEdges(m, "seam"), 4);
    assert.equal(countEdges(m, "start"), 4);
    assert.equal(countEdges(m, "end"), 4);
    assert.equal(countEdges(m, "leg.seam"), 4);
    near(signedVolume(m), (1 + 0.25 + 0.5) / 3, 1e-12); // 棱台
    const start = m.faces.find((f) => f.names.includes("start"))!;
    assert.ok(start.verts.every((v) => m.positions[v]![1] === 0));
  });

  it("方截面到圆截面：封闭、面平，方截面的拐角仍是 seam", () => {
    const s = inScope(() => loft("neck", [station(0, rect(1, 1)), station(0.5, circle(0.8)), station(1, circle(0.4))]));
    const m = assertClean(s);
    assert.equal(countEdges(m, "seam"), 4 * 2);
  });

  it("少于两个截面、高度不递增报 GEOM-003", () => {
    expectCode(() => inScope(() => loft("l", [station(0, rect(1, 1))])), "GEOM-003");
    expectCode(() => inScope(() => loft("l", [station(1, rect(1, 1)), station(0, rect(1, 1))])), "GEOM-003");
    expectCode(() => inScope(() => loft("l", [station(0, rect(1, 1)), station(0, rect(1, 1))])), "GEOM-003");
  });
});

describe("sweep", () => {
  it("沿 +Y 的直线：形状同挤出，名字同 loft", () => {
    const s = inScope(() => sweep("bar", rect(0.2, 0.4), line([[0, 0, 0], [0, 1, 0]])));
    const m = assertClean(s);
    assert.equal(countFaces(m, "side"), 4);
    assert.equal(countFaces(m, "start"), 1);
    assert.equal(countFaces(m, "end"), 1);
    assert.equal(countEdges(m, "seam"), 4);
    near(signedVolume(m), 0.08, 1e-12);
    const bb = bounds(m);
    nearVec(bb.min, [-0.1, 0, -0.2], 1e-12);
    nearVec(bb.max, [0.1, 1, 0.2], 1e-12);
  });

  it("不带倒圆的折线：拐角处按斜接接上，封闭", () => {
    const m = assertClean(inScope(() => sweep("rail", rect(0.1, 0.1), line([[0, 0, 0], [0, 1, 0], [1, 1, 0]]))));
    assert.equal(countFaces(m, "side"), 8);
    assert.equal(countEdges(m, "seam"), 8);
  });

  it("带倒圆的折线：segments 也管路径倒圆的段数；不写取默认的段数", () => {
    const path = line([[0, 0, 0], [0, 1, 0], [1, 1, 0]], { fillet: 0.3 });
    const s = inScope(() => sweep("pipe", circle(0.1), path, { segments: 8 }));
    const m = assertClean(s);
    assert.equal(countFaces(m, "side"), 8 * 4); // 直段 2 段、90 度弯 2 段
    const dflt = inScope(() => sweep("pipe", rect(0.1, 0.1), path));
    assertClean(dflt);
    assert.equal(countFaces(dflt.mesh, "side"), 4 * (2 + 6));
  });

  it("三维折线（不在一个平面里）也封闭", () => {
    assertClean(inScope(() => sweep("wire", polygon(5, 0.1), line([[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 1, 1]], { fillet: 0.2 }), { segments: 8 })));
  });
});

describe("结果固定", () => {
  it("同一段代码两次生成，摘要相同", () => {
    const make = () => inScope(() => [
      box("a", 1, 2, 3),
      cylinder("b", 0.3, 1),
      revolve("c", poly([[0, 0], [0.4, 0], [0.3, 0.5], [0, 0.6]])),
      loft("d", [station(0, rect(1, 1)), station(1, circle(0.5))]),
      sweep("e", circle(0.1), line([[0, 0, 0], [0, 1, 0], [1, 1, 1]], { fillet: 0.2 })),
    ].map((s) => meshDigest(s.mesh)));
    assert.deepEqual(make(), make());
  });

  it("geomOps 带全部 25 个操作", () => {
    const keys = Object.keys(geomOps).sort();
    assert.deepEqual(keys, [
      "along", "at", "bbox", "box", "circle", "copy", "cylinder", "dome", "extrude", "face", "grid", "intersect", "line", "local",
      "loft", "mirror", "poly", "polygon", "rect", "revolve", "ring", "station", "subtract", "sweep", "union",
    ]);
  });
});
