/**
 * The detail panel (scene-plugin.md「查看器」细节, mockup W2): header, a section per component in order with its
 * plugin, folding, the「⋯」menu, a driven value's blue ground and key, a changed look value's blue line and base
 * value, fields from the declaration or the raw JSON, and editing the transform only.
 */
import * as React from 'react'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_COMPONENTS } from '../../../shared/v3/components'
import { indexObjects } from '../../../shared/v3/paths'
import { parseOk, sampleV3 } from '../../../shared/v3/__tests__/helpers'
import type { SceneObject } from '../../../shared/v3/types'
import { Details, type DetailsProps } from '../Details'
import { Vec3Field, VEC_BUDGET, vecColumns, vecNeed, vecPlace } from '../fields'
import { cleanup, fire, render } from './render'

afterEach(cleanup)

const { doc } = parseOk(sampleV3())
const index = indexObjects(doc)
const objectAt = (path: string) => index.get(path)!.object

function setup(path: string, over: Partial<DetailsProps> = {}) {
  const onEditTransform = vi.fn()
  const props: DetailsProps = {
    path, object: 'object' in over ? over.object! : path ? objectAt(path) : null, decls: BUILTIN_COMPONENTS, values: {},
    driven: () => false, keyAt: () => false, editable: { transform: false }, onEditTransform, ...over
  }
  const r = render(<Details {...props} />)
  const field = (id: string) => r.container.querySelector<HTMLElement>(`[data-field="${id}"]`)
  const section = (type: string) => r.container.querySelector<HTMLElement>(`section[data-component="${type}"]`)
  return { ...r, props, onEditTransform, field, section, sections: () => [...r.container.querySelectorAll<HTMLElement>('section[data-component]')].map(s => s.dataset.component) }
}

describe('Details', () => {
  it('asks for a selection when there is none', () => {
    const { container } = setup('', { path: null, object: null })
    expect(container.textContent).toContain('选一个物体')
    expect(container.querySelector('section[data-component]')).toBeNull()
  })

  it('a header with the name, the path and the tags; the transform, then the components in the file\'s order', () => {
    const object: SceneObject = { ...objectAt('boy'), tags: ['hero', 'kid'] }
    const s = setup('boy', { object })
    expect(s.container.querySelector('[data-name]')!.textContent).toBe('boy')
    expect(s.container.textContent).toContain('路径 boy')
    expect([...s.container.querySelectorAll('[data-tag]')].map(t => t.textContent)).toEqual(['hero', 'kid'])
    expect(s.sections()).toEqual(['transform', 'model', 'animator'])
    // each section names the plugin that declares it
    expect(s.section('model')!.textContent).toContain('bowerbird.scene')
    expect(s.section('transform')!.textContent).toContain('物体自带')
    // fields from the declaration
    expect(s.field('model.file')!.textContent).toContain('../models/boy.glb')
    expect(s.field('transform.scale')!.textContent).toContain('0.951')
  })

  it('a value the timeline drives has a blue ground, and a filled diamond when a key sits here', () => {
    const s = setup('boy', {
      values: { transform: { position: [-2, 0.046, -2.3] } },
      driven: (c, p) => c === 'transform' && p === 'position',
      keyAt: (c, p) => c === 'transform' && p === 'position'
    })
    const pos = s.field('transform.position')!
    expect(pos.dataset.driven).toBe('true')
    expect(pos.querySelector('[aria-label="位置 X"]')!.className).toContain('bg-accent-soft')
    expect(pos.textContent).toContain('-2')
    expect(pos.querySelector('[data-key]')!.getAttribute('data-key')).toBe('on')
    const rot = s.field('transform.rotation')!
    expect(rot.dataset.driven).toBeUndefined()
    expect(rot.querySelector('[aria-label="旋转 X"]')!.className).not.toContain('bg-accent-soft')
    expect(rot.querySelector('[data-key]')!.getAttribute('data-key')).toBe('off')
  })

  it('edits the transform when allowed, but not a value the timeline drives', () => {
    const s = setup('boy', { editable: { transform: true }, driven: (c, p) => c === 'transform' && p === 'position' })
    expect(s.field('transform.position')!.querySelector('input')).toBeNull()
    const rotY = s.field('transform.rotation')!.querySelector<HTMLInputElement>('input[aria-label="旋转 Y"]')!
    fire.input(rotY, '-30')
    expect(s.onEditTransform).toHaveBeenLastCalledWith({ rotation: [0, -30, 0] })
    const scale = s.field('transform.scale')!.querySelector<HTMLInputElement>('input')!
    fire.input(scale, '0')
    expect(s.onEditTransform).toHaveBeenCalledTimes(1)
    fire.input(scale, '2')
    expect(s.onEditTransform).toHaveBeenLastCalledWith({ scale: 2 })
    // the visibility box
    fire.click(s.container.querySelector('[data-field="transform.visible"] button')!)
    expect(s.onEditTransform).toHaveBeenLastCalledWith({ visible: false })
  })

  it('read only when the transform is not editable', () => {
    const s = setup('boy')
    expect(s.container.querySelector('section[data-component="transform"] input')).toBeNull()
    expect(s.container.querySelector('[data-field="transform.visible"] button')!.hasAttribute('disabled')).toBe(true)
  })

  it('folds a section', () => {
    const s = setup('boy')
    const head = s.section('model')!.querySelector('button[aria-expanded]')!
    fire.click(head)
    expect(s.section('model')!.getAttribute('aria-expanded')).toBe('false')
    expect(s.field('model.file')).toBeNull()
    fire.click(head)
    expect(s.field('model.file')).not.toBeNull()
  })

  it('a look: its base file, the values the scene changed with a blue line and the base value, the rest folded by group', () => {
    const s = setup('画面', { lookBase: { 'resolution.height': 552, 'resolution.width': 972, 'lights.sun.strength': 1 } })
    expect(s.sections()).toEqual(['transform', 'volume'])
    expect(s.field('volume.lookdev')!.textContent).toContain('sample-hd2.lookdev.json')
    const h = s.field('volume.resolution.height')!
    expect(h.dataset.overridden).toBe('true')
    expect(h.textContent).toContain('368')
    expect(h.textContent).toContain('底子 552')
    const w = s.field('volume.resolution.width')!
    expect(w.dataset.overridden).toBeUndefined()
    expect(w.textContent).toContain('972')
    // the group with no change starts folded
    const light = s.container.querySelector('[data-look-group="lights"]')!
    expect(light.getAttribute('aria-expanded')).toBe('false')
    expect(s.field('volume.lights.sun.strength')).toBeNull()
    fire.click(light.querySelector('button')!)
    expect(s.field('volume.lights.sun.strength')).not.toBeNull()
    expect(s.section('volume')!.textContent).toContain('改过 1 处')
  })

  it('a look on a camera says so and follows the global look', () => {
    const s = setup('镜头/follow', { lookBase: { 'resolution.height': 368 } })
    expect(s.sections()).toEqual(['transform', 'camera', 'volume'])
    expect(s.section('volume')!.textContent).toContain('只在这个镜头出画面时生效')
    expect(s.field('volume.lookdev')!.textContent).toContain('跟随全局画面')
    expect(s.field('volume.resolution.height')!.textContent).toContain('底子 368')
    // a camera's fields: projection as a choice, height, where it looks
    expect(s.field('camera.projection')!.querySelector('[role="radio"][aria-checked="true"]')!.textContent).toBe('正交')
    expect(s.field('camera.target')!.textContent).toContain('-2.25')
  })

  it('a light patching a base light: its own values have the blue line, the others show the base', () => {
    const s = setup('画面/sun', { lookBase: { type: 'sun', direction: [0, -1, 0], strength: 2.5, color: '#fff4e0' } })
    const dir = s.field('light.direction')!
    expect(dir.dataset.overridden).toBe('true')
    expect(dir.textContent).toContain('底子 0 -1 0')
    const strength = s.field('light.strength')!
    expect(strength.dataset.overridden).toBeUndefined()
    expect(strength.textContent).toContain('2.5')
    expect(s.field('light.color')!.textContent?.toLowerCase()).toContain('#fff4e0')
  })

  it('a component no plugin declares shows its JSON', () => {
    const object: SceneObject = { name: 'thing', components: { 'acme.wind': { gust: 3, dir: 'north' } } }
    const s = setup('thing', { object })
    expect(s.section('acme.wind')!.textContent).toContain('没有插件声明')
    expect(s.section('acme.wind')!.querySelector('pre[data-raw]')!.textContent).toContain('"gust": 3')
  })

  it('the「⋯」menu copies the values; on a look,「还原到底子」waits for phase 2', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const s = setup('画面', { lookBase: { 'resolution.height': 552 } })
    fire.click(s.section('volume')!.querySelector('button[aria-haspopup="menu"]')!)
    const menu = s.section('volume')!.querySelector('[role="menu"]')!
    const [copy, revert] = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(revert!.textContent).toContain('还原到底子')
    expect(revert!.textContent).toContain('第二期')
    expect(revert!.disabled).toBe(true)
    fire.click(copy!)
    await act(async () => {})
    expect(s.section('volume')!.querySelector('[role="status"]')!.textContent).toBe('已复制')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(JSON.parse((writeText.mock.calls[0] as unknown as [string])[0])).toEqual({ lookdev: 'sample-hd2.lookdev.json', set: { 'resolution.height': 368 } })
    expect(s.section('volume')!.querySelector('[role="menu"]')).toBeNull()
    // the transform's menu has no revert
    fire.click(s.section('transform')!.querySelector('button[aria-haspopup="menu"]')!)
    expect(s.section('transform')!.querySelectorAll('[role="menuitem"]')).toHaveLength(1)
  })

  it('switching to another look object starts its groups afresh', () => {
    const s = setup('画面', { lookBase: { 'lights.sun.strength': 1, 'resolution.height': 552 } })
    fire.click(s.container.querySelector('[data-look-group="lights"] button')!)
    expect(s.field('volume.lights.sun.strength')).not.toBeNull()
    s.rerender(<Details {...s.props} path="镜头/follow" object={objectAt('镜头/follow')} lookBase={{ 'lights.sun.strength': 1, 'resolution.height': 368 }} />)
    expect(s.field('volume.lights.sun.strength')).toBeNull()
  })
})

/**
 * A vector's numbers are never cut (scene-plugin.md「细节」): three side by side beside the label while they fit, else
 * under the label across the row, else one under another. The CSS columns follow the room; where the vector goes is
 * measured (`vecPlace`): the 细节 column is about 300 px at every window size, 11 px monospace is 6.6 px a character.
 */
describe('vectors in 细节', () => {
  const CH = 6.6
  it('the row width alone places a vector: under the label in the ~300 px 细节 column, three across; beside in a wide one', () => {
    // seven characters (-78.344): 3 × (46.2 + 24) + 6 = 216.6 > the 172 beside the label
    expect(VEC_BUDGET).toBe(7)
    expect(vecPlace(CH, 300)).toBe('under')
    expect(vecNeed(VEC_BUDGET, CH)).toBeLessThanOrEqual(300 - 24 - 14 - 6) // three across under the label
    // a wide 细节 column keeps them beside the label
    expect(vecPlace(CH, 360)).toBe('beside')
    // nothing laid out (jsdom, hidden): beside, as before
    expect(vecPlace(0, 0)).toBe('beside')
  })

  it('the columns: a third each while three fit, else the whole room (one under another), as CSS', () => {
    const cols = vecColumns(6)
    expect(cols).toContain('repeat(auto-fill, minmax(clamp(')
    expect(cols).toContain('(3 * (6ch + 24px) + 6px - 100%) * 1000')
  })

  it('a value that moves (playback, scrubbing, dragging) never moves the vector between beside and under', () => {
    // a 300 px 细节 row and a 6.6 px character, as laid out at every window size
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-field') ? 300 : 0
    })
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const w = this.textContent === '0000000000' ? 10 * CH : 0
      return { x: 0, y: 0, left: 0, top: 0, right: w, bottom: 0, width: w, height: 0, toJSON() {} } as DOMRect
    })
    try {
      const at = (v: number[]) => <div data-field="transform.position"><Vec3Field value={v} label="位置" mark={{}} /></div>
      const r = render(at([2.76, 1.4, 4]))
      const place = () => r.container.querySelector('[data-vec3]')!.getAttribute('data-vec3')
      const first = place()
      for (const v of [[2.764, 1.4, 4], [-78.344, 0, 0], [0, 0, 0], [3, 0, 0.6]]) {
        act(() => r.rerender(at(v)))
        expect(place(), v.join(',')).toBe(first)
      }
      // seven characters (-78.344) do not fit three across beside a 78 px label in a 300 px row: under it
      expect(first).toBe('under')
    } finally {
      width.mockRestore()
      box.mockRestore()
    }
  })

  it('draws whole values, never an ellipsis', () => {
    const { container } = render(<Vec3Field value={[-2.141, 0.035, -1.575]} label="位置" mark={{}} />)
    const boxes = [...container.querySelectorAll('[data-vec3] > span')]
    expect(boxes.map(b => b.textContent)).toEqual(['X-2.141', 'Y0.035', 'Z-1.575'])
    expect(container.querySelector('.truncate')).toBeNull()
  })
})
