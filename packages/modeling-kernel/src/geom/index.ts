// 出自 LGAsset plugin/framework/geom/index.ts（feat/lga-v6 e1e41bd）
// 几何内核的入口：轮廓和路径、造形、布尔、摆放和重复，共 25 个操作。
// geomOps 用 satisfies 对齐 types.ts 的 GeomOps；各操作也有具名导出，给内核的对外入口和测试用。
// 对外的操作都套一层跟踪（core/trace.ts，默认关着，关着时结果不变）。

import type { GeomOps } from "../types.js";
import { traceOps } from "../core/trace.js";
import * as profile from "./profile.js";
import * as solid from "./solid.js";
import * as boolean from "./boolean.js";
import * as place from "./place.js";

export { MAX_BOOLEANS, MAX_TOOL_FACES } from "./boolean.js";
export { makeFrame } from "./frame.js";

export const geomOps = Object.freeze(
  traceOps({
    rect: profile.rect, circle: profile.circle, polygon: profile.polygon, poly: profile.poly, station: profile.station, line: profile.line,
    extrude: solid.extrude, box: solid.box, cylinder: solid.cylinder, revolve: solid.revolve, dome: solid.dome, loft: solid.loft, sweep: solid.sweep,
    subtract: boolean.subtract, union: boolean.union, intersect: boolean.intersect,
    face: place.face, bbox: place.bbox, local: place.local, at: place.at, copy: place.copy, mirror: place.mirror, grid: place.grid, ring: place.ring, along: place.along,
  }),
) satisfies GeomOps;

export const {
  rect, circle, polygon, poly, station, line,
  extrude, box, cylinder, revolve, dome, loft, sweep,
  subtract, union, intersect,
  face, bbox, local, at, copy, mirror, grid, ring, along,
} = geomOps;
