import { describe, expect, it } from 'vitest'
import { pathFromSourceUrl, sourceUrlPath } from '../source-url.js'

/** Paths V8 would drop from `//# sourceURL=` as they are (any whitespace), and others that must come back unchanged. */
const PATHS = [
  'props/stool.model.ts',
  'props/my chair/x.model.ts',
  "props/it's/x.model.ts",
  'props/a"b/x.model.ts',
  '道具/凳子 (1).model.ts',
  'props/a#b?c/x.model.ts',
  'props/a:3:4/x.model.ts',
  'props/100%/x.model.ts',
  'props/%20/x.model.ts',
  'props/tab\there/x.model.ts',
  'props/no break/x.model.ts',
  'props/wide　space/x.model.ts'
]

describe('sourceUrlPath and pathFromSourceUrl: a library path in `//# sourceURL=` and back', () => {
  it.each(PATHS)('%j: no whitespace, quote or bracket once written; read back unchanged', path => {
    const written = sourceUrlPath(path)
    expect(written).not.toMatch(/[\s'"()]/)
    expect(pathFromSourceUrl(written)).toBe(path)
  })

  it('keeps the slashes between segments, so a written path still reads as a path', () => {
    expect(sourceUrlPath('道具/凳子 (1).model.ts').split('/')).toHaveLength(2)
    expect(sourceUrlPath('props/stool.model.ts')).toBe('props/stool.model.ts')
  })

  it('what cannot be decoded is handed back as it is', () => {
    expect(pathFromSourceUrl('100%')).toBe('100%')
    expect(pathFromSourceUrl('%E9%81')).toBe('%E9%81')
  })

  it('a lone surrogate does not throw', () => {
    expect(() => sourceUrlPath('a/\ud800/b')).not.toThrow()
    expect(sourceUrlPath('a/\ud800/b').startsWith('a/')).toBe(true)
  })
})
