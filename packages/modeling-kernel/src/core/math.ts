// 出自 LGAsset plugin/framework/core/math.ts（feat/lga-v6 e1e41bd）
// 确定性的数学函数：同一个输入在任何 JS 引擎（不同浏览器、不同手机）上算出逐位相同的结果。
//
// 依据：
// - ECMAScript 规范规定 Number 的加减乘除（Number::add、subtract、multiply、divide）和取余（Number::remainder）按 IEEE 754-2019
//   binary64 的「就近舍入、平手取偶」算，结果是唯一确定的；规范也不允许把 a*b+c 合并成一次舍入（没有 FMA 收缩）。
//   所以固定次序的加减乘除、比较组成的算法，在所有合规引擎上逐位相同。
// - 规范对 Math.abs、Math.floor、Math.ceil、Math.round、Math.trunc、Math.sign、Math.min、Math.max 给的是精确定义
//   （结果是一个确定的数学值，且一定能表示成 Number），Math.fround 定义为按 IEEE 754 转成 binary32 再转回来，
//   Math.imul、Math.clz32 是整数运算。这些直接用。
// - 规范对 Math.sqrt、Math.cbrt、Math.hypot、三角、反三角、双曲、exp、expm1、log 系列和 Math.pow、** 运算（Number::exponentiate）
//   写的是「implementation-approximated」，各家引擎可以不同。这些一律不用，本文件自己实现。
//   其中 IEEE 754 虽然要求开方正确舍入，ECMAScript 并没有照搬这条，所以 sqrt 也自己实现（拿不准的自己实现）。
// - 位模式的读写用 DataView 并写明字节序：规范规定了 IEEE 754 的编码，DataView 的字节序由参数决定，和平台无关。
//
// 算法来源：sin、cos 的多项式核和 π/2 的分段常数、atan 的分段和多项式、exp、log 的约化和多项式，
// 都取自 fdlibm（Sun Microsystems，1993，许可：「Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.」），cos 的核按 musl libc（MIT）的写法改成只用加减乘除。精度在 1 到 2 个末位以内。
// sqrt 用牛顿迭代，最后用无误差乘法（Veltkamp 拆分）算余数修一次。
//
// 适用范围：sin、cos 的弧度参数在 |x| < 2^20·π/2（约 1.6×10^6）内保持精度，再大仍然逐位确定，但精度下降；
// 内核里的角度一律从度数来，用 sinDeg、cosDeg，整角（0、90、180、270 度）是精确的。

import type { FrameData, Vec3 } from "../types.js";
import { ModelingError } from "./error.js";

export const PI = 3.141592653589793;
export const HALF_PI = 1.5707963267948966;

// ===================== 位模式 =====================

const view = new DataView(new ArrayBuffer(8));

// 一个数的高 32 位（符号、指数、尾数高 20 位）。
function highWord(x: number): number {
  view.setFloat64(0, x, false);
  return view.getUint32(0, false);
}

// 2 的 k 次方，k 在正规数范围 [-1022, 1023] 内，按位拼出来，精确。
function pow2(k: number): number {
  view.setUint32(0, (k + 1023) << 20, false);
  view.setUint32(4, 0, false);
  return view.getFloat64(0, false);
}

// x 乘 2 的 k 次方；k 超出正规数范围时分两步乘，结果和一次精确缩放相同（除非落进非正规数，那时也是确定的）。
function scaleByPow2(x: number, k: number): number {
  if (k > 1023) return x * pow2(1023) * pow2(k - 1023);
  if (k < -1022) return x * pow2(-1022) * pow2(k + 1022);
  return x * pow2(k);
}

// ===================== 开方 =====================

// Veltkamp 拆分常数 2^27 + 1。
const SPLIT = 134217729;

// a*b 的舍入误差：a*b = p + 返回值，精确（Dekker 无误差乘法，只用加减乘）。
function productError(a: number, b: number, p: number): number {
  let t = SPLIT * a;
  const ah = t - (t - a);
  const al = a - ah;
  t = SPLIT * b;
  const bh = t - (t - b);
  const bl = b - bh;
  return ((ah * bh - p) + ah * bl + al * bh) + al * bl;
}

// 平方根。负数得 NaN，±0 原样返回，+∞ 得 +∞。
export function sqrt(x: number): number {
  if (Number.isNaN(x) || x < 0) return Number.NaN;
  if (x === 0 || x === Number.POSITIVE_INFINITY) return x;
  // 把 x 缩放到 [1, 4)：乘除 4 的幂是精确的。
  let m = x;
  let k = 0;
  if (m < 1) {
    while (m < 2.2250738585072014e-308) {
      m *= 4503599627370496; // 2^52，先把非正规数拉进正规数
      k -= 26;
    }
  }
  const hw = highWord(m);
  const e = ((hw >>> 20) & 0x7ff) - 1023;
  const half = e >= 0 ? (e - (e & 1)) / 2 : -((-e + (-e & 1)) / 2);
  m = scaleByPow2(m, -2 * half);
  k += half;
  // 牛顿迭代，初值在 [1, 2) 里，6 次足够收敛到末位。
  let y = 0.5 * (1 + m * 0.5) + 0.25;
  for (let i = 0; i < 6; i++) y = 0.5 * (y + m / y);
  // 用精确的余数 m - y*y 修一次。
  const p = y * y;
  const r = (m - p) - productError(y, y, p);
  y = y + r / (2 * y);
  return scaleByPow2(y, k);
}

// ===================== 三角 =====================

// sin 在 [-π/4, π/4] 上的多项式核（fdlibm __kernel_sin）。
const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

function kernelSin(x: number): number {
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  return x + v * (S1 + z * r);
}

// cos 在 [-π/4, π/4] 上的多项式核（fdlibm __kernel_cos 的系数，musl __cos 的写法）。
const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.08757232129817482790e-9;
const C6 = -1.13596475577881948265e-11;

function kernelCos(x: number): number {
  const z = x * x;
  const w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  const one = 1 - hz;
  return one + (((1 - one) - hz) + z * r);
}

// π/2 拆成三段（fdlibm e_rem_pio2 的 pio2_1、pio2_2、pio2_3），每段的有效位只有 33 位，n 乘上去精确。
const PIO2_1 = 1.57079632673412561417e0;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_3 = 2.02226624871116645580e-21;
const PIO2_3T = 8.47842766036889956997e-32;
const INV_PIO2 = 6.36619772367581382433e-1;
const QUARTER_PI = 0.7853981633974483;

// 把 x 约化成 r + n·π/2，r 在 [-π/4, π/4] 附近；返回 [r, n mod 4]。
function reduceHalfPi(x: number): [number, number] {
  const n = Math.round(x * INV_PIO2);
  const r = (((x - n * PIO2_1) - n * PIO2_2) - n * PIO2_3) - n * PIO2_3T;
  return [r, ((n % 4) + 4) % 4];
}

// 按象限从两个核里取值：q 是 0 到 3。
function sinQuadrant(r: number, q: number): number {
  switch (q) {
    case 0: return kernelSin(r);
    case 1: return kernelCos(r);
    case 2: return -kernelSin(r);
    default: return -kernelCos(r);
  }
}

// 正弦，弧度。±0 原样返回，±∞、NaN 得 NaN。
export function sin(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  if (x === 0) return x; // 保住 -0 的符号：核里的 -0 + (+0) 会变成 +0
  if (Math.abs(x) <= QUARTER_PI) return kernelSin(x);
  const [r, q] = reduceHalfPi(x);
  return sinQuadrant(r, q);
}

// 余弦，弧度。±∞、NaN 得 NaN。
export function cos(x: number): number {
  if (!Number.isFinite(x)) return Number.NaN;
  if (Math.abs(x) <= QUARTER_PI) return kernelCos(x);
  const [r, q] = reduceHalfPi(x);
  return sinQuadrant(r, (q + 1) % 4);
}

const DEG_TO_RAD = PI / 180;

// 度数换弧度。
export function degToRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

// 弧度换度数。
export function radToDeg(rad: number): number {
  return rad * (180 / PI);
}

// 把度数约化成 r + q·90，r 在 [-45, 45]；取余和减法都在度数上做，整角没有误差。
function reduceDeg(deg: number): [number, number] {
  const d = deg % 360;
  const q = Math.round(d / 90);
  return [d - q * 90, ((q % 4) + 4) % 4];
}

// 正弦，参数是度。整角精确：sinDeg(90) 是 1，sinDeg(180) 是 0。±∞、NaN 得 NaN。
export function sinDeg(deg: number): number {
  if (!Number.isFinite(deg)) return Number.NaN;
  const [r, q] = reduceDeg(deg);
  // 整角时 r 是 ±0，结果统一成 +0，免得 -0 混进几何。
  const v = sinQuadrant(degToRad(r), q);
  return v === 0 ? 0 : v;
}

// 余弦，参数是度。整角精确：cosDeg(90) 是 0，cosDeg(180) 是 -1。±∞、NaN 得 NaN。
export function cosDeg(deg: number): number {
  if (!Number.isFinite(deg)) return Number.NaN;
  const [r, q] = reduceDeg(deg);
  const v = sinQuadrant(degToRad(r), (q + 1) % 4);
  return v === 0 ? 0 : v;
}

// ===================== 反三角 =====================

// atan 的分段点和多项式（fdlibm s_atan）。
const ATAN_HI = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.57079632679489655800e0];
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.11111104054623557880e-1,
  9.09088713343650656196e-2, -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2,
  4.97687799461593236017e-2, -3.65315727442169155270e-2, 1.62858201153657823623e-2,
];

// 反正切，结果在 [-π/2, π/2]。±0 原样返回，±∞ 得 ±π/2，NaN 得 NaN。
export function atan(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  const neg = x < 0 || Object.is(x, -0);
  let a = Math.abs(x);
  if (a === 0) return x;
  if (a >= 7.378697629483821e19) {
    // |x| ≥ 2^66：atan 已经等于 ±π/2（算到末位）。
    const v = ATAN_HI[3]! + ATAN_LO[3]!;
    return neg ? -v : v;
  }
  let id: number;
  if (a < 0.4375) {
    id = -1;
  } else if (a < 0.6875) {
    id = 0;
    a = (2 * a - 1) / (2 + a);
  } else if (a < 1.1875) {
    id = 1;
    a = (a - 1) / (a + 1);
  } else if (a < 2.4375) {
    id = 2;
    a = (a - 1.5) / (1 + 1.5 * a);
  } else {
    id = 3;
    a = -1 / a;
  }
  const z = a * a;
  const w = z * z;
  const s1 = z * (AT[0]! + w * (AT[2]! + w * (AT[4]! + w * (AT[6]! + w * (AT[8]! + w * AT[10]!)))));
  const s2 = w * (AT[1]! + w * (AT[3]! + w * (AT[5]! + w * (AT[7]! + w * AT[9]!))));
  let v: number;
  if (id < 0) {
    v = a - a * (s1 + s2);
  } else {
    v = ATAN_HI[id]! - ((a * (s1 + s2) - ATAN_LO[id]!) - a);
  }
  return neg ? -v : v;
}

const PI_LO = 1.2246467991473531772e-16;

// 两参数反正切 atan2(y, x)，结果在 [-π, π]；±0、±∞ 的规则照 ECMAScript 规范的 Math.atan2。
export function atan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
  const yNeg = y < 0 || Object.is(y, -0);
  const xNeg = x < 0 || Object.is(x, -0);
  if (y === 0) {
    if (!xNeg) return y; // +0 或 -0，跟着 y
    return yNeg ? -PI : PI;
  }
  if (x === 0) return yNeg ? -HALF_PI : HALF_PI;
  const yInf = !Number.isFinite(y);
  const xInf = !Number.isFinite(x);
  if (xInf) {
    if (yInf) {
      const v = xNeg ? (3 * PI) / 4 : PI / 4;
      return yNeg ? -v : v;
    }
    const v = xNeg ? PI : 0;
    return yNeg ? -v : v;
  }
  if (yInf) return yNeg ? -HALF_PI : HALF_PI;
  const z = atan(Math.abs(y / x));
  if (!xNeg) return yNeg ? -z : z;
  const v = PI - (z - PI_LO);
  return yNeg ? -v : v;
}

// 反正弦，参数在 [-1, 1] 外得 NaN。用 atan2(x, √((1-x)(1+x)))：1-x 在 x 接近 1 时是精确的，所以两头都准。
export function asin(x: number): number {
  if (Number.isNaN(x) || x > 1 || x < -1) return Number.NaN;
  if (x === 0) return x;
  return atan2(x, sqrt((1 - x) * (1 + x)));
}

// 反余弦，结果在 [0, π]，参数在 [-1, 1] 外得 NaN。
export function acos(x: number): number {
  if (Number.isNaN(x) || x > 1 || x < -1) return Number.NaN;
  return atan2(sqrt((1 - x) * (1 + x)), x);
}

// ===================== 指数和对数 =====================

const LN2_HI = 6.93147180369123816490e-1;
const LN2_LO = 1.90821492927058770002e-10;
const INV_LN2 = 1.44269504088896338700e0;

// exp 的多项式（fdlibm e_exp）。
const P1 = 1.66666666666666019037e-1;
const P2 = -2.77777777770155933842e-3;
const P3 = 6.61375632143793436117e-5;
const P4 = -1.65339022054652515390e-6;
const P5 = 4.13813679705723846039e-8;

// e 的 x 次方。上溢得 +∞，下溢得 0，NaN 得 NaN。
export function exp(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x > 709.782712893384) return Number.POSITIVE_INFINITY;
  if (x < -745.1332191019412) return 0;
  if (Math.abs(x) < 3.725290298461914e-9) return 1 + x; // |x| < 2^-28
  const k = Math.round(x * INV_LN2);
  const hi = x - k * LN2_HI;
  const lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  return scaleByPow2(y, k);
}

// log 的多项式（fdlibm e_log）。
const LG1 = 6.666666666666735130e-1;
const LG2 = 3.999999999940941908e-1;
const LG3 = 2.857142874366239149e-1;
const LG4 = 2.222219843214978396e-1;
const LG5 = 1.818357216161805012e-1;
const LG6 = 1.531383769920937332e-1;
const LG7 = 1.479819860511658591e-1;
const SQRT2 = 1.4142135623730951;

// 自然对数。0 得 -∞，负数得 NaN，+∞ 得 +∞。
export function log(x: number): number {
  if (Number.isNaN(x) || x < 0) return Number.NaN;
  if (x === 0) return Number.NEGATIVE_INFINITY;
  if (x === Number.POSITIVE_INFINITY) return x;
  let m = x;
  let k = 0;
  if (m < 2.2250738585072014e-308) {
    m *= 18014398509481984; // 2^54，把非正规数拉进正规数
    k -= 54;
  }
  const e = ((highWord(m) >>> 20) & 0x7ff) - 1023;
  m = scaleByPow2(m, -e);
  k += e;
  // m 在 [1, 2)，挪到 [√2/2, √2)。
  if (m >= SQRT2) {
    m *= 0.5;
    k += 1;
  }
  const f = m - 1;
  if (f === 0) return k === 0 ? 0 : k * LN2_HI + k * LN2_LO;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const R = t2 + t1;
  const hfsq = 0.5 * f * f;
  return k * LN2_HI - ((hfsq - (s * (hfsq + R) + k * LN2_LO)) - f);
}

// x 的整数 n 次方，按二进制拆 n 连乘（次序固定）。n 不是整数时抛 CORE-003（内核内部用错了，应当用 exp、log 组合）。
export function powInt(x: number, n: number): number {
  if (!Number.isInteger(n)) {
    throw new ModelingError({
      code: "CORE-003",
      problem: "powInt 的次数不是整数",
      actual: n,
      allowed: "整数",
      fix: "这是内核的 bug：非整数次幂用 exp(y * log(x)) 写；带着报错上报",
    });
  }
  let base = n < 0 ? 1 / x : x;
  let e = Math.abs(n);
  let result = 1;
  while (e > 0) {
    if (e % 2 === 1) result *= base;
    base *= base;
    e = Math.floor(e / 2);
  }
  return result;
}

// ===================== 小工具和向量 =====================

// 把 v 夹到 [lo, hi]。
export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// a 到 b 的线性插值，t=0 得 a，t=1 得 b。
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// 叉积，右手系。
export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function length3(a: Vec3): number {
  return sqrt(dot3(a, a));
}

// 单位化。长度为 0 或不是有限数时抛 CORE-003：说明几何退化了（尺寸为 0、两点重合），不悄悄给一个默认方向。
export function normalize3(a: Vec3): Vec3 {
  const len = length3(a);
  if (!(len > 0) || !Number.isFinite(len)) {
    throw new ModelingError({
      code: "CORE-003",
      problem: "方向的长度为 0 或不是有限数，不能单位化",
      actual: `[${a.join(", ")}]`,
      fix: "检查这一步的尺寸是不是为 0、两个点是不是重合；尺寸没问题就是内核的 bug，带着报错上报",
    });
  }
  return [a[0] / len, a[1] / len, a[2] / len];
}

// 单位坐标框：原点在 0，三根轴就是父级的轴。新物体的摆放从它开始。
export const IDENTITY_FRAME: FrameData = Object.freeze({
  origin: Object.freeze([0, 0, 0] as const),
  x: Object.freeze([1, 0, 0] as const),
  y: Object.freeze([0, 1, 0] as const),
  z: Object.freeze([0, 0, 1] as const),
});
