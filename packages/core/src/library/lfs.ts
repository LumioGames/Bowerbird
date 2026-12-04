/**
 * Git LFS pointer file detection (ADR-099).
 *
 * A Git LFS pointer is a small UTF-8 text file (< 1 KiB) whose first line is
 * `version https://git-lfs.github.com/spec/v1` (or the legacy hawser URL),
 * followed exclusively by `key value` lines including `oid sha256:<64 hex>` and `size <bytes>`.
 */

export const LFS_POINTER_MAX_BYTES = 1024

export interface LfsPointer {
  /** `sha256:<64 lowercase hex chars>` — matches Bowerbird's own content hash format. */
  oid: string
  /** Expected byte length of the real file once pulled. */
  size: number
}

const VALID_VERSIONS = new Set([
  'https://git-lfs.github.com/spec/v1',
  'https://hawser.github.com/spec/v1'
])
const OID_RE = /^sha256:[0-9a-f]{64}$/
const SIZE_RE = /^\d+$/
const KEY_RE = /^[a-z0-9.-]+$/

/** Parse a Git LFS pointer buffer or string; returns null if it is not a valid pointer file. */
export function parseLfsPointer(input: Uint8Array | string): LfsPointer | null {
  let text: string
  if (typeof input === 'string') {
    if (!input.length || Buffer.byteLength(input, 'utf8') > LFS_POINTER_MAX_BYTES) return null
    if (input.includes('\0')) return null
    text = input
  } else {
    if (!input.byteLength || input.byteLength > LFS_POINTER_MAX_BYTES) return null
    for (let i = 0; i < input.byteLength; i++) if (input[i] === 0) return null
    text = Buffer.from(input.buffer, input.byteOffset, input.byteLength).toString('utf8')
  }
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter(l => l.length > 0)
  if (lines.length < 3) return null
  const first = lines[0]!
  if (!first.startsWith('version ')) return null
  if (!VALID_VERSIONS.has(first.slice('version '.length))) return null

  let oid: string | null = null
  let size: number | null = null
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    const sp = line.indexOf(' ')
    if (sp <= 0) return null
    const key = line.slice(0, sp)
    const val = line.slice(sp + 1)
    if (!KEY_RE.test(key) || !val) return null
    if (key === 'oid') {
      if (!OID_RE.test(val)) return null
      oid = val
    } else if (key === 'size') {
      if (!SIZE_RE.test(val)) return null
      const n = Number(val)
      if (!Number.isSafeInteger(n) || n < 0) return null
      size = n
    } else if (!key.startsWith('ext-')) {
      return null
    }
  }
  return oid !== null && size !== null ? { oid, size } : null
}
