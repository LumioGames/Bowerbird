import { describe, expect, it } from 'vitest'
import { version } from '../pages/shared/test/fake'
import { canUndoReplace } from './ReplaceContent'

const store = { id: 'bowerbird.version-git', displayName: 'Git LFS' }

describe('替换为新版本…: 「撤销」only when the replaced content can be brought back', () => {
  const v1 = version(1), v2 = version(2), v3 = version(3, { current: true })

  it('with a version plugin that holds the replaced content', () => {
    expect(canUndoReplace({ versions: [v1, v2, v3], store }, v2.hash)).toBe(true)
  })

  it('not without a version plugin, and not when the versions could not be read', () => {
    expect(canUndoReplace({ versions: [v1, v2, v3], store: null }, v2.hash)).toBe(false)
    expect(canUndoReplace(null, v2.hash)).toBe(false)
  })

  it('not when the store never saved the replaced content (a store that only reads; content from before the plugin)', () => {
    expect(canUndoReplace({ versions: [v1, { ...v2, hasContent: false }, v3], store }, v2.hash)).toBe(false)
  })

  it('looks at the replaced record, not at an older one with the same content, and never at the new current one', () => {
    // v1 and v2 hold the same content (v2 was a restore of v1); only v1 is saved
    const same = { ...v2, hash: v1.hash, hasContent: false }
    expect(canUndoReplace({ versions: [v1, same, v3], store }, v1.hash)).toBe(false)
    // replaced with identical content: the current record has that hash too, but it is not the one replaced
    expect(canUndoReplace({ versions: [v1, { ...v2, hasContent: false }, { ...v3, hash: v2.hash }], store }, v2.hash)).toBe(false)
    expect(canUndoReplace({ versions: [v3], store }, v2.hash)).toBe(false)
  })
})
