/**
 * The properties: the selected part (name, material, size in metres to three decimals, faces, its line in the source)
 * and the model's parameters (a slider and a number each,「写回」for a changed one, disabled with the reason when the
 * default is not a plain number).
 */
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Properties, type PropertiesProps } from '../Properties'
import { cleanup, fire, render, samplePart, SITE } from './render'

afterEach(cleanup)

const SPEC = { height: { default: 0.45, min: 0.3, max: 0.6 }, legs: { default: 4, min: 3, max: 8 } }

function setup(over: Partial<PropertiesProps> = {}) {
  const props: PropertiesProps = {
    part: samplePart(), site: SITE, paramsSpec: SPEC, values: { height: 0.45, legs: 4 }, dirty: new Set(),
    canWriteBack: vi.fn(() => true), onParam: vi.fn(), onWriteBack: vi.fn(), onResetParams: vi.fn(), onGoToSite: vi.fn(),
    ...over
  }
  const r = render(<Properties {...props} />)
  const prop = (name: string) => r.container.querySelector<HTMLElement>(`[data-prop="${name}"]`)
  const param = (name: string) => r.container.querySelector<HTMLElement>(`[data-param="${name}"]`)!
  const writeBack = (name: string) => param(name).querySelector<HTMLButtonElement>('[data-write-back]')
  const button = (text: string) => [...r.container.querySelectorAll('button')].find(b => b.textContent === text)!
  return { ...r, props, prop, param, writeBack, button }
}

describe('Properties', () => {
  it('shows the selected part: name, material, size in metres to three decimals, faces', () => {
    const { prop } = setup()
    expect(prop('name')!.textContent).toContain('seat')
    expect(prop('material')!.textContent).toContain('oak')
    expect(prop('width')!.textContent).toContain('0.320 米')
    expect(prop('height')!.textContent).toContain('0.030 米')
    expect(prop('depth')!.textContent).toContain('0.320 米')
    expect(prop('faces')!.textContent).toContain('3')
    expect(prop('triangles')!.textContent).toContain('128')
  })

  it('a part with no material says so', () => {
    const { prop } = setup({ part: { ...samplePart(), material: null } })
    expect(prop('material')!.textContent).toContain('没有指定')
  })

  it('the source line goes there when clicked', () => {
    const s = setup()
    const go = s.prop('site')!.querySelector('button')!
    expect(go.textContent).toContain('第 6 行')
    fire.click(go)
    expect(s.props.onGoToSite).toHaveBeenCalledWith(SITE)
  })

  it('asks for a part when none is selected, and still lists the parameters', () => {
    const { container, prop, param } = setup({ part: null, site: null })
    expect(container.textContent).toContain('在视口或大纲里选一个部件')
    expect(prop('name')).toBeNull()
    expect(param('height')).toBeTruthy()
  })

  it('each parameter has a slider and a number; both change it', () => {
    const s = setup()
    const slider = s.param('height').querySelector<HTMLElement>('[role="slider"]')!
    expect(slider.getAttribute('aria-valuemin')).toBe('0.3')
    expect(slider.getAttribute('aria-valuemax')).toBe('0.6')
    fire.keyDown(slider, 'ArrowRight')
    expect(s.props.onParam).toHaveBeenLastCalledWith('height', 0.451)
    const box = s.param('height').querySelector<HTMLInputElement>('input')!
    expect(box.value).toBe('0.45')
    fire.focus(box)
    fire.input(box, '0.5')
    expect(s.props.onParam).toHaveBeenLastCalledWith('height', 0.5)
    // a number outside the range is held to it when the box is left
    fire.input(box, '9')
    expect(s.props.onParam).not.toHaveBeenLastCalledWith('height', 9)
    fire.blur(box)
    expect(s.props.onParam).toHaveBeenLastCalledWith('height', 0.6)
  })

  it('「写回」 shows on a changed parameter and writes it back', () => {
    const s = setup({ values: { height: 0.5, legs: 4 }, dirty: new Set(['height']) })
    expect(s.writeBack('legs')).toBeNull()
    const b = s.writeBack('height')!
    expect(b.textContent).toBe('写回')
    expect(b.disabled).toBe(false)
    expect(s.param('height').textContent).not.toContain('这个参数的默认值不是一个数字，要改就改源')
    fire.click(b)
    expect(s.props.onWriteBack).toHaveBeenCalledWith('height')
  })

  it('「写回」 is disabled, with the reason, when the default is not a plain number', () => {
    const s = setup({ values: { height: 0.5, legs: 4 }, dirty: new Set(['height']), canWriteBack: vi.fn((n: string) => n !== 'height') })
    const b = s.writeBack('height')!
    expect(b.disabled).toBe(true)
    expect(s.param('height').textContent).toContain('这个参数的默认值不是一个数字，要改就改源')
    fire.click(b)
    expect(s.props.onWriteBack).not.toHaveBeenCalled()
  })

  it('「全部还原」 resets the parameters; nothing to reset when none is changed', () => {
    const s = setup({ dirty: new Set(['legs']) })
    fire.click(s.button('全部还原'))
    expect(s.props.onResetParams).toHaveBeenCalledTimes(1)
    s.rerender(<Properties {...s.props} dirty={new Set()} />)
    expect(s.button('全部还原').disabled).toBe(true)
  })

  it('says so when the model has no parameters', () => {
    const { container } = setup({ paramsSpec: {}, values: {} })
    expect(container.textContent).toContain('这个模型没有参数')
  })
})
