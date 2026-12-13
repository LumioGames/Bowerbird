/**
 * The source panel: a monospace text box with a line-number gutter; the current step's line and the failed line each
 * have a ground, the sentence under the failed line; ⌘/Ctrl+S saves, a click on a number goes to that line's step, Tab
 * puts two spaces; read-only cannot be changed.
 */
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SourcePanel, type SourcePanelProps } from '../SourcePanel'
import { cleanup, fire, render } from './render'

afterEach(cleanup)

const TEXT = "import { box } from 'bowerbird:modeling'\n\nexport default defineModel({\n  name: 'stool',\n})\n"

function setup(over: Partial<SourcePanelProps> = {}) {
  const props: SourcePanelProps = {
    text: TEXT, onChange: vi.fn(), readOnly: false, highlightLine: null, errorLine: null, errorMessage: null,
    dirty: false, onSave: vi.fn(), onLine: vi.fn(), scrollToLine: null,
    ...over
  }
  const r = render(<SourcePanel {...props} />)
  const root = () => r.container.querySelector<HTMLElement>('[data-model-source]')!
  const area = () => r.container.querySelector('textarea')!
  const number = (n: number) => r.container.querySelector<HTMLElement>(`[data-line="${n}"]`)!
  return { ...r, props, root, area, number }
}

describe('SourcePanel', () => {
  it('is a text box of the source with a number for every line', () => {
    const { root, area, container } = setup()
    expect(root()).toBeTruthy()
    expect(area().value).toBe(TEXT)
    expect(area().readOnly).toBe(false)
    expect([...container.querySelectorAll('[data-line]')].map(el => el.textContent)).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('typing changes the text', () => {
    const s = setup()
    fire.input(s.area(), TEXT + 'x')
    expect(s.props.onChange).toHaveBeenCalledWith(TEXT + 'x')
  })

  it('⌘S and Ctrl+S save, instead of the browser saving the page', () => {
    const s = setup({ dirty: true })
    const ev = fire.keyDown(s.area(), 's', { metaKey: true })
    expect(s.props.onSave).toHaveBeenCalledTimes(1)
    expect(ev.defaultPrevented).toBe(true)
    fire.keyDown(s.area(), 's', { ctrlKey: true })
    expect(s.props.onSave).toHaveBeenCalledTimes(2)
    expect(s.props.onChange).not.toHaveBeenCalled()
  })

  it('Tab puts two spaces where the caret is', () => {
    const s = setup()
    const at = TEXT.indexOf("name:")
    s.area().setSelectionRange(at, at)
    const ev = fire.keyDown(s.area(), 'Tab')
    expect(ev.defaultPrevented).toBe(true)
    expect(s.props.onChange).toHaveBeenCalledWith(TEXT.slice(0, at) + '  ' + TEXT.slice(at))
  })

  it('Tab replaces a selection with the two spaces', () => {
    const s = setup()
    s.area().setSelectionRange(0, 6)
    fire.keyDown(s.area(), 'Tab')
    expect(s.props.onChange).toHaveBeenCalledWith('  ' + TEXT.slice(6))
  })

  it('read-only cannot be changed: typing, Tab and ⌘S do nothing', () => {
    const s = setup({ readOnly: true, dirty: true })
    expect(s.area().readOnly).toBe(true)
    fire.input(s.area(), TEXT + 'x')
    expect(s.props.onChange).not.toHaveBeenCalled()
    expect(s.area().value).toBe(TEXT)
    const tab = fire.keyDown(s.area(), 'Tab')
    expect(tab.defaultPrevented).toBe(false)
    fire.keyDown(s.area(), 's', { metaKey: true })
    expect(s.props.onChange).not.toHaveBeenCalled()
    expect(s.props.onSave).not.toHaveBeenCalled()
    expect(s.root().textContent).toContain('只读')
  })

  it('a click on a line number goes to that line', () => {
    const s = setup()
    fire.click(s.number(3))
    expect(s.props.onLine).toHaveBeenCalledWith(3)
  })

  it('the current step\'s line and the failed line each have a ground; the sentence sits under the failed line', () => {
    const { container, number } = setup({ highlightLine: 3, errorLine: 4, errorMessage: '第 4 行：名字 stoool 不对' })
    const step = container.querySelector<HTMLElement>('[data-band="step"]')!
    const error = container.querySelector<HTMLElement>('[data-band="error"]')!
    expect(step.dataset.bandLine).toBe('3')
    expect(error.dataset.bandLine).toBe('4')
    expect(step.className).not.toBe(error.className)
    expect(number(3).dataset.mark).toBe('step')
    expect(number(4).dataset.mark).toBe('error')
    const msg = container.querySelector<HTMLElement>('[data-source-error]')!
    expect(msg.textContent).toContain('第 4 行：名字 stoool 不对')
    // right under line 4: four lines down from the top of the text
    expect(parseFloat(msg.style.top)).toBeGreaterThan(parseFloat(error.style.top))
  })

  it('says it is not saved while dirty, and its save button saves', () => {
    const s = setup({ dirty: true })
    expect(s.root().dataset.dirty).toBe('true')
    const save = [...s.container.querySelectorAll('button')].find(b => b.textContent === '保存')!
    fire.click(save)
    expect(s.props.onSave).toHaveBeenCalledTimes(1)
    s.rerender(<SourcePanel {...s.props} dirty={false} />)
    expect(s.root().dataset.dirty).toBeUndefined()
  })

  it('scrolls a line asked for into view', () => {
    const s = setup()
    const scroller = s.container.querySelector<HTMLElement>('[data-source-scroll]')!
    let top = 0
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: v => { top = v } })
    s.rerender(<SourcePanel {...s.props} scrollToLine={5} />)
    expect(top).toBeGreaterThan(0)
  })
})
