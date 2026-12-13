// 出自 LGAsset plugin/framework/geom/frame.ts（feat/lga-v6 e1e41bd）
// 坐标框：一个原点加三根单位轴，是值，不会被用掉。
// 摆放、取框、分布器、布尔换坐标都用这里的变换，不各写一套。
// 角度一律是度，三角函数用 core/math.ts 的 sinDeg、cosDeg，整角精确。

import type { Frame, FrameData, Offset3, Rotation3, Vec3 } from "../types.js";
import { add3, cosDeg, dot3, scale3, sinDeg, sub3 } from "../core/math.js";

function vec(a: Vec3): Vec3 {
  // -0 统一成 0，免得摘要里混进 -0。
  return Object.freeze([a[0] === 0 ? 0 : a[0], a[1] === 0 ? 0 : a[1], a[2] === 0 ? 0 : a[2]] as const);
}

// 三根轴的线性组合 x*a + y*b + z*c。
function combine(x: Vec3, a: number, y: Vec3, b: number, z: Vec3, c: number): Vec3 {
  return [x[0] * a + y[0] * b + z[0] * c, x[1] * a + y[1] * b + z[1] * c, x[2] * a + y[2] * b + z[2] * c];
}

// 纯数据的框（冻结），给 placement、挂点、转轴的支点用。
export function frameData(f: FrameData): FrameData {
  return Object.freeze({ origin: vec(f.origin), x: vec(f.x), y: vec(f.y), z: vec(f.z) });
}

// 绕框自己的一根轴转 deg 度（右手定则）：u、v 是另外两根轴，按 u→v 的方向转。
function rotatePair(u: Vec3, v: Vec3, deg: number): [Vec3, Vec3] {
  if (deg === 0) return [u, v];
  const c = cosDeg(deg);
  const s = sinDeg(deg);
  return [add3(scale3(u, c), scale3(v, s)), sub3(scale3(v, c), scale3(u, s))];
}

// 把纯数据包成带 move、turn 的框（冻结）。
export function makeFrame(data: FrameData): Frame {
  const d = frameData(data);
  const frame: Frame = {
    origin: d.origin,
    x: d.x,
    y: d.y,
    z: d.z,
    // 沿这个框自己的轴平移。
    move(offset: Offset3): Frame {
      const delta = combine(d.x, offset.x ?? 0, d.y, offset.y ?? 0, d.z, offset.z ?? 0);
      return makeFrame({ origin: add3(d.origin, delta), x: d.x, y: d.y, z: d.z });
    },
    // 依次绕自己的 x、（转过之后的）y、（转过之后的）z 转，角度是度。
    turn(rotation: Rotation3): Frame {
      let { x, y, z } = d;
      [y, z] = rotatePair(y, z, rotation.rx ?? 0);
      [z, x] = rotatePair(z, x, rotation.ry ?? 0);
      [x, y] = rotatePair(x, y, rotation.rz ?? 0);
      return makeFrame({ origin: d.origin, x, y, z });
    },
  };
  return Object.freeze(frame);
}

// 框里的一点换到父级空间。
export function pointToParent(f: FrameData, p: Vec3): Vec3 {
  return add3(f.origin, combine(f.x, p[0], f.y, p[1], f.z, p[2]));
}

// 框里的一个方向换到父级空间。
export function dirToParent(f: FrameData, d: Vec3): Vec3 {
  return combine(f.x, d[0], f.y, d[1], f.z, d[2]);
}

// 父级空间的一点换到框里（三根轴是单位正交的）。
export function pointToLocal(f: FrameData, p: Vec3): Vec3 {
  const q = sub3(p, f.origin);
  return [dot3(q, f.x), dot3(q, f.y), dot3(q, f.z)];
}

// 父级空间的一个方向换到框里。
export function dirToLocal(f: FrameData, d: Vec3): Vec3 {
  return [dot3(d, f.x), dot3(d, f.y), dot3(d, f.z)];
}

// child 写在 parent 里，换成 parent 的父级空间里的框。
export function frameToParent(parent: FrameData, child: FrameData): FrameData {
  return frameData({
    origin: pointToParent(parent, child.origin),
    x: dirToParent(parent, child.x),
    y: dirToParent(parent, child.y),
    z: dirToParent(parent, child.z),
  });
}

// 父级空间里的框换到 f 里。
export function frameToLocal(f: FrameData, g: FrameData): FrameData {
  return frameData({ origin: pointToLocal(f, g.origin), x: dirToLocal(f, g.x), y: dirToLocal(f, g.y), z: dirToLocal(f, g.z) });
}

// 镜像平面：x 是 X=0，z 是 Z=0。
export type MirrorPlane = "x" | "z";

// 一个点或方向按平面镜像。
export function mirrorVec(v: Vec3, plane: MirrorPlane): Vec3 {
  return plane === "x" ? [-v[0], v[1], v[2]] : [v[0], v[1], -v[2]];
}

// 框按平面镜像后仍是右手系：M·F·M（M 是镜像），即原点镜像，被镜像的那根轴取镜像后反向，另两根取镜像。
// 物体的网格在自己的空间里按同一根轴镜像，世界坐标就正好是原来的镜像。
export function mirrorFrame(f: FrameData, plane: MirrorPlane): FrameData {
  const flip = (v: Vec3): Vec3 => scale3(mirrorVec(v, plane), -1);
  return frameData({
    origin: mirrorVec(f.origin, plane),
    x: plane === "x" ? flip(f.x) : mirrorVec(f.x, plane),
    y: mirrorVec(f.y, plane),
    z: plane === "z" ? flip(f.z) : mirrorVec(f.z, plane),
  });
}
