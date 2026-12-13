// 出自 LGAsset plugin/framework/core/digest.ts（feat/lga-v6 e1e41bd）
// 摘要：把一个纯数据值（网格等）算成一串十六进制，测试里比较「结果固定」用它。
// 规矩：
// - 只和内容有关：对象按键名排序后算，Map、Set 的条目按各自编码后的字节排序后算，和插入顺序、遍历顺序无关。
// - 浮点数按位算，不取整：Float64 按 8 字节、Float32Array 的元素按 4 字节；-0 和 0 不同。
//   NaN 统一成一个位模式（0x7ff8000000000000）：引擎之间 NaN 的载荷位不保证相同，而 NaN 进了网格本身就该在前面报错。
// - 值为 undefined 的属性当作没有，所以可选字段写不写 undefined 摘要相同。
// - 哈希用 FNV-1a 64 位，用两个 32 位整数算，只用加乘和位运算；不用 Node 专有的 crypto，浏览器里同样能跑。
// 摘要的做法照 sand3d 的 tests/harness.py（Apache-2.0）：顶点、面、名字、摆放全算进去，浮点数不取整。

import type { MeshData } from "../types.js";
import { ModelingError } from "./error.js";

// ===================== FNV-1a 64 =====================

// FNV-1a 64 位：初值 0xcbf29ce484222325，素数 0x100000001b3 = 2^40 + 0x1b3。h 拆成高低两个 32 位数。
export function fnv1a64(bytes: Uint8Array): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ bytes[i]!) >>> 0;
    // h * 0x1b3 + (h << 40)，按 2^64 取模；中间值都小于 2^53，是精确整数。
    const tLo = lo * 0x1b3;
    const carry = Math.floor(tLo / 4294967296);
    const newHi = hi * 0x1b3 + carry + ((lo << 8) >>> 0);
    lo = tLo >>> 0;
    hi = newHi >>> 0;
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

// ===================== 规范编码 =====================

// 类型标记，每种值一个字节，免得 "1" 和 1、Float32Array 和 Float64Array 编出相同的字节。
const TAG_UNDEFINED = 0;
const TAG_NULL = 1;
const TAG_FALSE = 2;
const TAG_TRUE = 3;
const TAG_NUMBER = 4;
const TAG_STRING = 5;
const TAG_ARRAY = 6;
const TAG_OBJECT = 7;
const TAG_MAP = 8;
const TAG_SET = 9;
const TAG_F32 = 10;
const TAG_F64 = 11;
const TAG_U8 = 12;
const TAG_U16 = 13;
const TAG_U32 = 14;
const TAG_I32 = 15;

// 可增长的字节缓冲。
class ByteSink {
  private buf = new Uint8Array(256);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private reserve(n: number): void {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  byte(b: number): void {
    this.reserve(1);
    this.buf[this.length++] = b;
  }

  u32(v: number): void {
    this.reserve(4);
    this.view.setUint32(this.length, v >>> 0, true);
    this.length += 4;
  }

  f64(v: number): void {
    this.reserve(8);
    if (Number.isNaN(v)) {
      this.view.setUint32(this.length, 0, true);
      this.view.setUint32(this.length + 4, 0x7ff80000, true);
    } else {
      this.view.setFloat64(this.length, v, true);
    }
    this.length += 8;
  }

  f32(v: number): void {
    this.reserve(4);
    if (Number.isNaN(v)) this.view.setUint32(this.length, 0x7fc00000, true);
    else this.view.setFloat32(this.length, v, true);
    this.length += 4;
  }

  bytes(b: Uint8Array): void {
    this.reserve(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
  }

  result(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

function cannotDigest(problem: string): ModelingError {
  return new ModelingError({
    code: "CORE-002",
    problem: `摘要收到了不能算的值：${problem}`,
    fix: "这是内核的 bug：摘要只收纯数据（数、字符串、布尔、null、数组、普通对象、Map、Set、数值类型数组）；带着报错上报",
  });
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

function writeString(sink: ByteSink, s: string): void {
  sink.byte(TAG_STRING);
  sink.u32(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    sink.byte(c & 0xff);
    sink.byte(c >>> 8);
  }
}

function encodeAlone(value: unknown, path: Set<object>): Uint8Array {
  const sink = new ByteSink();
  encode(sink, value, path);
  return sink.result();
}

function writeSorted(sink: ByteSink, tag: number, parts: Uint8Array[]): void {
  parts.sort(compareBytes);
  sink.byte(tag);
  sink.u32(parts.length);
  for (const p of parts) sink.bytes(p);
}

// 把一个值按规范形式写成字节。path 是当前这条路径上的对象，用来发现循环引用。
function encode(sink: ByteSink, value: unknown, path: Set<object>): void {
  if (value === undefined) return sink.byte(TAG_UNDEFINED);
  if (value === null) return sink.byte(TAG_NULL);
  switch (typeof value) {
    case "boolean":
      return sink.byte(value ? TAG_TRUE : TAG_FALSE);
    case "number":
      sink.byte(TAG_NUMBER);
      return sink.f64(value);
    case "string":
      return writeString(sink, value);
    case "object":
      break;
    default:
      throw cannotDigest(typeof value);
  }
  const obj = value as object;
  if (path.has(obj)) throw cannotDigest("循环引用");
  path.add(obj);
  try {
    if (obj instanceof Float32Array) {
      sink.byte(TAG_F32);
      sink.u32(obj.length);
      for (let i = 0; i < obj.length; i++) sink.f32(obj[i]!);
    } else if (obj instanceof Float64Array) {
      sink.byte(TAG_F64);
      sink.u32(obj.length);
      for (let i = 0; i < obj.length; i++) sink.f64(obj[i]!);
    } else if (obj instanceof Uint8Array || obj instanceof Uint16Array || obj instanceof Uint32Array || obj instanceof Int32Array) {
      const tag = obj instanceof Uint8Array ? TAG_U8 : obj instanceof Uint16Array ? TAG_U16 : obj instanceof Uint32Array ? TAG_U32 : TAG_I32;
      sink.byte(tag);
      sink.u32(obj.length);
      for (let i = 0; i < obj.length; i++) sink.u32(obj[i]!);
    } else if (ArrayBuffer.isView(obj)) {
      throw cannotDigest(`不支持的数组类型 ${obj.constructor.name}`);
    } else if (Array.isArray(obj)) {
      sink.byte(TAG_ARRAY);
      sink.u32(obj.length);
      for (const item of obj) encode(sink, item, path);
    } else if (obj instanceof Map) {
      const parts: Uint8Array[] = [];
      for (const [k, v] of obj) {
        const entry = new ByteSink();
        encode(entry, k, path);
        encode(entry, v, path);
        parts.push(entry.result());
      }
      writeSorted(sink, TAG_MAP, parts);
    } else if (obj instanceof Set) {
      writeSorted(sink, TAG_SET, [...obj].map((item) => encodeAlone(item, path)));
    } else {
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) throw cannotDigest(`不是普通对象（${obj.constructor?.name ?? "未知"}）`);
      const keys = Object.keys(obj).filter((k) => (obj as Record<string, unknown>)[k] !== undefined).sort();
      sink.byte(TAG_OBJECT);
      sink.u32(keys.length);
      for (const k of keys) {
        writeString(sink, k);
        encode(sink, (obj as Record<string, unknown>)[k], path);
      }
    }
  } finally {
    path.delete(obj);
  }
}

// 一个纯数据值的摘要（16 位十六进制）。内核各模块的测试用它比较任何结果；
// 收到函数、symbol、bigint、循环引用、非普通对象时抛 CORE-002。
export function digestValue(value: unknown): string {
  return fnv1a64(encodeAlone(value, new Set()));
}

// 带种类前缀算摘要，免得同样内容、不同种类的值摘要相同。
function digestTagged(kind: string, value: unknown): string {
  return digestValue([kind, value]);
}

// MeshData 的摘要：点、面（顶点下标、UV、名字）、边（端点、名字、软硬、硬度）全算进去。各模块的测试比网格用它。
export function meshDigest(mesh: MeshData): string {
  return digestTagged("MeshData", mesh);
}
