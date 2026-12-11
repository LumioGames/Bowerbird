/**
 * The viewer toolbar folds to fit instead of squeezing its parts (three-kit `viewer/fold.tsx`, scene-plugin.md「查看器」):
 * the first level whose parts fit, back to fewer folds when the row widens, again when what the parts say changes.
 * jsdom has no layout: each part here is as wide as its `data-w`, side by side, the spacer taking what is left.
 */
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FoldGrow, FoldRow, folded } from '@bowerbird/three-kit/web/viewer/fold'
import { cleanup, render } from '../workspace/__tests__/render'

let rowWidth = 0
const saved = {
  cw: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth'),
  rect: HTMLElement.prototype.getBoundingClientRect
}

/** A flex row with no gap or padding: each part at the sum of the widths before it, the spacer stretched. */
function layout(el: HTMLElement): { left: number; width: number } {
  const row = el.closest('[data-fold]') as HTMLElement | null
  if (!row || el === row) return { left: 0, width: rowWidth }
  const parts = [...row.children] as HTMLElement[]
  const natural = parts.reduce((s, p) => s + Number(p.dataset.w ?? 0), 0)
  let left = 0
  for (const p of parts) {
    const width = p.hasAttribute('data-fold-grow') ? Math.max(0, rowWidth - natural) : Number(p.dataset.w ?? 0)
    if (p === el) return { left, width }
    left += width
  }
  return { left: 0, width: 0 }
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true, get(this: HTMLElement) { return this.hasAttribute('data-fold') ? rowWidth : 0 }
  })
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const { left, width } = layout(this)
    return { left, right: left + width, width, top: 0, bottom: 28, height: 28, x: left, y: 0, toJSON() { return {} } } as DOMRect
  }
})
afterEach(() => {
  cleanup()
  if (saved.cw) Object.defineProperty(HTMLElement.prototype, 'clientWidth', saved.cw)
  HTMLElement.prototype.getBoundingClientRect = saved.rect
})

const ORDER = ['extras', 'label'] as const

/** Level 0: 100 + 80 + 60 = 240; level 1 (the extras folded): 160; level 2 (the label an icon): 120. */
function Bar({ label = 60 }: { label?: number }) {
  return (
    <FoldRow levels={ORDER.length} words={String(label)}>
      {level => {
        const f = folded(ORDER, level)
        return (
          <>
            <span data-w={100} />
            {!f('extras') && <span data-w={80} data-extras />}
            <FoldGrow />
            <span data-w={f('label') ? 20 : label} data-label={f('label') ? 'icon' : 'text'} />
          </>
        )
      }}
    </FoldRow>
  )
}

const level = (c: HTMLElement) => Number(c.querySelector('[data-fold]')!.getAttribute('data-fold'))

describe('FoldRow', () => {
  it('draws the first level whose parts fit, and nothing folded where everything fits', () => {
    for (const [width, want] of [[300, 0], [240, 0], [239, 1], [160, 1], [159, 2], [120, 2]] as const) {
      rowWidth = width
      const r = render(<Bar />)
      expect(level(r.container), `${width}`).toBe(want)
      r.unmount()
    }
  })

  it('stays at the last level when even that does not fit (the row clips; nothing is squeezed)', () => {
    rowWidth = 90
    const r = render(<Bar />)
    expect(level(r.container)).toBe(2)
  })

  it('folds and unfolds as the row narrows and widens', () => {
    rowWidth = 300
    const r = render(<Bar />)
    expect(level(r.container)).toBe(0)
    for (const [width, want] of [[200, 1], [130, 2], [250, 0], [150, 2], [170, 1]] as const) {
      rowWidth = width
      r.rerender(<Bar />)
      expect(level(r.container), `${width}`).toBe(want)
    }
  })

  it('measures again when what the parts say changes (another camera name, another language)', () => {
    rowWidth = 200
    const r = render(<Bar />)
    expect(level(r.container)).toBe(1)
    // a longer label: level 1 now needs 100 + 110 = 210
    r.rerender(<Bar label={110} />)
    expect(level(r.container)).toBe(2)
    // a shorter one, while it is folded to its icon: everything fits again (100 + 80 + 20)
    r.rerender(<Bar label={20} />)
    expect(level(r.container)).toBe(0)
  })

  it('notices a part that grows by itself, even without new words', () => {
    rowWidth = 250
    let first = 100
    function Grows() {
      return <FoldRow levels={1}>{l => <><span data-w={first} />{l < 1 && <span data-w={80} />}<FoldGrow /></>}</FoldRow>
    }
    const r = render(<Grows />)
    expect(level(r.container)).toBe(0)
    first = 200
    r.rerender(<Grows />)
    expect(level(r.container)).toBe(1)
  })

  it('folds nothing while the row is not laid out (no width)', () => {
    rowWidth = 0
    const r = render(<Bar />)
    expect(level(r.container)).toBe(0)
    expect(r.container.querySelector('[data-extras]')).not.toBeNull()
  })
})

describe('folded', () => {
  it('is the first `level` steps of the order, and never a step the order does not name', () => {
    const f = folded(['a', 'b', 'c'] as const, 2)
    expect([f('a'), f('b'), f('c')]).toEqual([true, true, false])
    expect(folded(['a'] as const, 0)('a')).toBe(false)
  })
})
