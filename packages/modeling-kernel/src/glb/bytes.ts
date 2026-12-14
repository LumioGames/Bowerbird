/**
 * Copying typed arrays into a glTF binary chunk, which is little-endian. Typed arrays use the machine's byte order:
 * on a little-endian machine (every machine the kernel runs on) the bytes are copied as they are; otherwise value by
 * value through a DataView. ECMAScript only.
 */

/** The machine stores typed arrays little-endian. */
export const NATIVE_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

export type Numbers = Float32Array | Uint32Array | Uint16Array | Uint8Array

/** Copy `data` into `out` starting at byte `at`, little-endian. `nativeLittle` is the machine's order (tests pass both). */
export function putLittleEndian(out: Uint8Array, at: number, data: Numbers, nativeLittle = NATIVE_LITTLE_ENDIAN): void {
  if (nativeLittle || data instanceof Uint8Array) {
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at)
    return
  }
  const dv = new DataView(out.buffer, out.byteOffset + at, data.byteLength)
  if (data instanceof Float32Array) for (let i = 0; i < data.length; i++) dv.setFloat32(i * 4, data[i]!, true)
  else if (data instanceof Uint32Array) for (let i = 0; i < data.length; i++) dv.setUint32(i * 4, data[i]!, true)
  else for (let i = 0; i < data.length; i++) dv.setUint16(i * 2, data[i]!, true)
}
