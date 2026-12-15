/**
 * The outliner (scene-plugin.md「查看器」大纲, mockup W2): the tree in file order, each row's component icons and
 * key mark, the look's base lights under the global look object, selection in and out, folding, search, keys.
 */
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_COMPONENTS } from '../../../shared/v3/components'
import { indexObjects } from '../../../shared/v3/paths'
import { parseOk, sampleV3 } from '../../../shared/v3/__tests__/helpers'
import { Outliner, type OutlinerProps } from '../Outliner'
import { cleanup, fire, render } from './render'

afterEach(cleanup)

function setup(over: Partial<OutlinerProps> = {}) {
  const { doc } = parseOk(sampleV3())
  const index = indexObjects(doc)
  const onSelect = vi.fn()
  const props: OutlinerProps = {
    doc, index, selected: null, onSelect, decls: BUILTIN_COMPONENTS, animated: new Set(['boy', '镜头/follow', '画面/sun']),
    lookLights: [{ name: 'sun', overridden: true }, { name: 'fill', overridden: false }],
    ...over
  }
  const r = render(<Outliner {...props} />)
  const rows = () => [...r.container.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  const row = (path: string) => rows().find(el => el.dataset.path === path)
  return { ...r, props, onSelect, rows, row, paths: () => rows().map(el => el.dataset.path) }
}

describe('Outliner', () => {
  it.each([['模型…', 'models'], ['镜头', 'camera']] as const)('dispatches 添加 → %s', (label, key) => {
    const add = { models: vi.fn(), camera: vi.fn() }
    const { container } = setup({ add })
    const trigger = container.querySelector('header button')!
    expect(trigger.textContent).toBe('添加')
    fire.keyDown(trigger, 'Enter')
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent === label)!
    fire.click(item)
    expect(add[key]).toHaveBeenCalledOnce()
  })


  it('lists the tree in order, a base light the file lacks under the global look object', () => {
    const { paths, row } = setup()
    expect(paths()).toEqual(['画面', '画面/sun', '画面/fill', 'boy', '镜头', '镜头/wide', '镜头/follow'])
    expect(row('画面/fill')!.dataset.virtual).toBe('true')
    expect(row('画面/sun')!.dataset.virtual).toBeUndefined()
    expect(row('镜头/wide')!.getAttribute('aria-level')).toBe('2')
    // the look object names its LookDev file
    expect(row('画面')!.textContent).toContain('sample-hd2')
  })

  it('marks lights of the look as from the look; one the scene changes has a dot', () => {
    const { row } = setup()
    for (const p of ['画面/sun', '画面/fill']) expect(row(p)!.textContent).toContain('来自画面设定')
    expect(row('画面/sun')!.querySelector('[data-overridden]')).not.toBeNull()
    expect(row('画面/fill')!.querySelector('[data-overridden]')).toBeNull()
    expect(row('boy')!.textContent).not.toContain('来自画面设定')
  })

  it('shows each row\'s components on the right and a key mark where there are tracks', () => {
    const { row } = setup()
    expect(row('boy')!.querySelector('[data-components]')!.getAttribute('data-components')).toBe('model animator')
    expect([...row('boy')!.querySelectorAll('[data-components] [role="img"]')].map(el => el.getAttribute('aria-label'))).toEqual(['模型', '动作'])
    expect(row('镜头/follow')!.querySelector('[data-components]')!.getAttribute('data-components')).toBe('camera volume')
    expect(row('镜头')!.querySelector('[data-components]')!.getAttribute('data-components')).toBe('')
    expect(row('boy')!.querySelector('[data-animated]')).not.toBeNull()
    expect(row('镜头/follow')!.querySelector('[data-animated]')).not.toBeNull()
    expect(row('镜头/wide')!.querySelector('[data-animated]')).toBeNull()
    // a base light the file lacks is still a light
    expect(row('画面/fill')!.querySelector('[data-components] [role="img"]')!.getAttribute('aria-label')).toBe('灯')
  })

  it('a click selects; the selected row is marked', () => {
    const s = setup()
    fire.click(s.row('镜头/wide')!)
    expect(s.onSelect).toHaveBeenCalledWith('镜头/wide')
    s.rerender(<Outliner {...s.props} selected="镜头/wide" />)
    expect(s.row('镜头/wide')!.getAttribute('aria-selected')).toBe('true')
    expect(s.row('镜头/wide')!.className).toContain('bg-accent-fill')
    expect(s.row('boy')!.getAttribute('aria-selected')).toBe('false')
    // selecting a base light the file lacks gives its path under the look object
    fire.click(s.row('画面/fill')!)
    expect(s.onSelect).toHaveBeenLastCalledWith('画面/fill')
  })

  it('folds and unfolds a branch, saying how many children it hides', () => {
    const s = setup()
    const fold = s.row('镜头')!.querySelector<HTMLButtonElement>('button[aria-label="收起 镜头"]')!
    fire.click(fold)
    expect(s.onSelect).not.toHaveBeenCalled()
    expect(s.paths()).toEqual(['画面', '画面/sun', '画面/fill', 'boy', '镜头'])
    expect(s.row('镜头')!.getAttribute('aria-expanded')).toBe('false')
    expect(s.row('镜头')!.textContent).toContain('2')
    fire.click(s.row('镜头')!.querySelector('button[aria-label="展开 镜头"]')!)
    expect(s.paths()).toContain('镜头/follow')
  })

  it('opens a folded branch when something inside it is selected elsewhere', () => {
    const s = setup()
    fire.click(s.row('镜头')!.querySelector('button[aria-label="收起 镜头"]')!)
    expect(s.row('镜头/follow')).toBeUndefined()
    s.rerender(<Outliner {...s.props} selected="镜头/follow" />)
    expect(s.row('镜头/follow')!.getAttribute('aria-selected')).toBe('true')
  })

  it('searches names, paths and component kinds, keeping the ancestors', () => {
    const s = setup()
    const box = s.container.querySelector<HTMLInputElement>('input[type="search"]')!
    fire.input(box, 'follow')
    expect(s.paths()).toEqual(['镜头', '镜头/follow'])
    fire.input(box, '灯')
    expect(s.paths()).toEqual(['画面', '画面/sun', '画面/fill'])
    fire.input(box, 'camera')
    expect(s.paths()).toEqual(['镜头', '镜头/wide', '镜头/follow'])
    fire.input(box, 'nothing-like-this')
    expect(s.paths()).toEqual([])
    expect(s.container.textContent).toContain('nothing-like-this')
    fire.click(s.container.querySelector('button[aria-label="清除搜索"]')!)
    expect(s.paths()).toHaveLength(7)
  })

  it('arrow keys walk the visible rows and fold with left and right', () => {
    const s = setup({ selected: 'boy' })
    const tree = s.container.querySelector('[role="tree"]')!
    fire.keyDown(tree, 'ArrowDown')
    expect(s.onSelect).toHaveBeenLastCalledWith('镜头')
    fire.keyDown(tree, 'ArrowUp')
    expect(s.onSelect).toHaveBeenLastCalledWith('画面/fill')
    s.rerender(<Outliner {...s.props} selected="镜头" />)
    fire.keyDown(tree, 'ArrowLeft')
    expect(s.paths()).not.toContain('镜头/wide')
    fire.keyDown(tree, 'ArrowRight')
    expect(s.paths()).toContain('镜头/wide')
    fire.keyDown(tree, 'ArrowRight')
    expect(s.onSelect).toHaveBeenLastCalledWith('镜头/wide')
  })

  it('without look lights, only the file\'s own objects', () => {
    const { paths, row } = setup({ lookLights: undefined })
    expect(paths()).toEqual(['画面', '画面/sun', 'boy', '镜头', '镜头/wide', '镜头/follow'])
    expect(row('画面/sun')!.textContent).not.toContain('来自画面设定')
  })
})
