/**
 * The outliner: the part tree from `nodes` (root's children at the top, depth-first), one icon per kind, the material on
 * the right, show/hide and view-alone, folding, selection in and out.
 */
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Outliner, type OutlinerProps } from '../Outliner'
import { cleanup, fire, render, sampleModel } from './render'

afterEach(cleanup)

function setup(over: Partial<OutlinerProps> = {}) {
  const props: OutlinerProps = {
    model: sampleModel(), selected: null, hidden: new Set(), solo: null,
    onSelect: vi.fn(), onToggleHidden: vi.fn(), onSolo: vi.fn(),
    ...over
  }
  const r = render(<Outliner {...props} />)
  const rows = () => [...r.container.querySelectorAll<HTMLElement>('[data-part]')]
  const row = (path: string) => rows().find(el => el.dataset.part === path)
  const button = (path: string, label: string) => row(path)!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  return { ...r, props, rows, row, button, paths: () => rows().map(el => el.dataset.part) }
}

describe('Outliner', () => {
  it('draws the tree depth-first from the parents, the root itself not a row', () => {
    const { paths, row } = setup()
    expect(paths()).toEqual(['seat', 'seat.top', 'legs', 'legs.front', 'legs.back', 'hinge'])
    expect(row('seat')!.getAttribute('aria-level')).toBe('1')
    expect(row('legs.front')!.getAttribute('aria-level')).toBe('2')
    expect(row('legs.front')!.textContent).toContain('front')
  })

  it('has one icon for each kind', () => {
    const { row } = setup()
    const icon = (path: string) => row(path)!.querySelector('[data-kind-icon]')!
    expect(icon('seat').getAttribute('aria-label')).toBe('部件')
    expect(icon('legs').getAttribute('aria-label')).toBe('组')
    expect(icon('seat.top').getAttribute('aria-label')).toBe('挂点')
    expect(icon('hinge').getAttribute('aria-label')).toBe('转轴')
    expect(row('seat')!.dataset.kind).toBe('part')
    const drawn = ['seat', 'legs', 'seat.top', 'hinge'].map(p => icon(p).innerHTML)
    expect(new Set(drawn).size).toBe(4)
  })

  it('names each part\'s material on the right; one only named says so', () => {
    const { row } = setup()
    expect(row('seat')!.querySelector('[data-material]')!.textContent).toBe('oak')
    const pine = row('legs.front')!.querySelector<HTMLElement>('[data-material]')!
    expect(pine.textContent).toBe('pine')
    expect(pine.title).toContain('只给了名字')
    expect(row('legs.back')!.querySelector('[data-material]')).toBeNull()
    expect(row('legs')!.querySelector('[data-material]')).toBeNull()
  })

  it('a click selects a row; Escape and a click on empty space select nothing', () => {
    const s = setup()
    fire.click(s.row('legs.front')!)
    expect(s.props.onSelect).toHaveBeenCalledWith('legs.front')
    s.rerender(<Outliner {...s.props} selected="legs.front" />)
    expect(s.row('legs.front')!.getAttribute('aria-selected')).toBe('true')
    expect(s.row('seat')!.getAttribute('aria-selected')).toBe('false')
    fire.keyDown(s.row('legs.front')!, 'Escape')
    expect(s.props.onSelect).toHaveBeenLastCalledWith(null)
    vi.mocked(s.props.onSelect).mockClear()
    fire.click(s.container.querySelector('[role="tree"]')!)
    expect(s.props.onSelect).toHaveBeenCalledWith(null)
  })

  it('arrow keys move the selection through the rows shown', () => {
    const s = setup({ selected: 'seat' })
    fire.keyDown(s.row('seat')!, 'ArrowDown')
    expect(s.props.onSelect).toHaveBeenLastCalledWith('seat.top')
  })

  it('the eye hides and shows a row without selecting it', () => {
    const s = setup()
    fire.click(s.button('seat', '隐藏 seat'))
    expect(s.props.onToggleHidden).toHaveBeenCalledWith('seat')
    expect(s.props.onSelect).not.toHaveBeenCalled()
    s.rerender(<Outliner {...s.props} hidden={new Set(['legs'])} />)
    expect(s.row('legs')!.dataset.hidden).toBe('true')
    expect(s.button('legs', '显示 legs')).toBeTruthy()
    // the children of a hidden group are drawn dim too, their own eye unchanged
    expect(s.row('legs.front')!.dataset.hidden).toBeUndefined()
    expect(s.row('legs.front')!.dataset.dim).toBe('true')
    expect(s.button('legs.front', '隐藏 front')).toBeTruthy()
  })

  it('views one row alone, and again to stop', () => {
    const s = setup()
    fire.click(s.button('legs', '单独查看 legs'))
    expect(s.props.onSolo).toHaveBeenCalledWith('legs')
    expect(s.props.onSelect).not.toHaveBeenCalled()
    s.rerender(<Outliner {...s.props} solo="legs" />)
    const on = s.button('legs', '退出单独查看')
    expect(on.getAttribute('aria-pressed')).toBe('true')
    // outside what is viewed alone is dim; its children and the way up to it are not
    expect(s.row('seat')!.dataset.dim).toBe('true')
    expect(s.row('legs.back')!.dataset.dim).toBeUndefined()
    fire.click(on)
    expect(s.props.onSolo).toHaveBeenLastCalledWith(null)
  })

  it('folds a branch: its rows are gone until it is unfolded', () => {
    const s = setup()
    fire.click(s.button('legs', '收起 legs'))
    expect(s.props.onSelect).not.toHaveBeenCalled()
    expect(s.paths()).toEqual(['seat', 'seat.top', 'legs', 'hinge'])
    expect(s.row('legs')!.getAttribute('aria-expanded')).toBe('false')
    expect(s.row('legs')!.textContent).toContain('2 项')
    fire.click(s.button('legs', '展开 legs'))
    expect(s.paths()).toEqual(['seat', 'seat.top', 'legs', 'legs.front', 'legs.back', 'hinge'])
  })

  it('opens a folded branch when something inside it is selected elsewhere', () => {
    const s = setup()
    fire.click(s.button('legs', '收起 legs'))
    expect(s.row('legs.back')).toBeUndefined()
    s.rerender(<Outliner {...s.props} selected="legs.back" />)
    expect(s.row('legs.back')!.getAttribute('aria-selected')).toBe('true')
  })

  it('says so when there is no model, or no parts', () => {
    const none = setup({ model: null })
    expect(none.rows()).toEqual([])
    expect(none.container.textContent).toContain('还没有模型')
    cleanup()
    const m = sampleModel()
    const empty = setup({ model: { ...m, nodes: [m.nodes[0]!] } })
    expect(empty.container.textContent).toContain('模型里没有部件')
  })
})
