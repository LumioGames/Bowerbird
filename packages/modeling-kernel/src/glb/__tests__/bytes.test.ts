/**
 * putLittleEndian: glTF's binary data is little-endian. Typed arrays use the machine's order, so on a big-endian
 * machine the copy goes value by value; both ways must give the same bytes.
 */
import { describe, expect, it } from 'vitest'
import { NATIVE_LITTLE_ENDIAN, putLittleEndian } from '../bytes.js'

describe('putLittleEndian', () => {
  const cases = [
    new Float32Array([1.5, -0.25, 3.4028234663852886e38, 1e-7]),
    new Uint32Array([0, 1, 70000, 0xfffffffe]),
    new Uint16Array([0, 1, 258, 65534]),
    new Uint8Array([1, 2, 3, 250])
  ]

  it('runs on a little-endian machine here, so the fast copy is the one tested by the rest', () => {
    expect(NATIVE_LITTLE_ENDIAN).toBe(true)
  })

  it('writes the same bytes by the fast copy and value by value, at an offset, from a view into a larger array', () => {
    for (const whole of cases) {
      const data = whole.subarray(1) // a view that does not start at byte 0 of its buffer
      const fast = new Uint8Array(4 + data.byteLength + 4)
      const slow = new Uint8Array(fast.length)
      putLittleEndian(fast, 4, data, true)
      putLittleEndian(slow, 4, data, false)
      expect(slow).toEqual(fast)
      const dv = new DataView(fast.buffer, 4, data.byteLength)
      for (let i = 0; i < data.length; i++) {
        const v = data instanceof Float32Array ? dv.getFloat32(i * 4, true)
          : data instanceof Uint32Array ? dv.getUint32(i * 4, true)
            : data instanceof Uint16Array ? dv.getUint16(i * 2, true)
              : dv.getUint8(i)
        expect(v).toBe(data[i])
      }
      expect([...fast.subarray(0, 4), ...fast.subarray(4 + data.byteLength)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
    }
  })
})
