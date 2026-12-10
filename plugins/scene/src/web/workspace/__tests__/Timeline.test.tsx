/**
 * The timeline (scene-plugin.md「查看器：层级、检查器、时间轴」, mockups A, F, E): play bar and readout, the camera
 * cuts row (current shot outlined, click selects the camera, double-click zooms to the shot), groups and rows with
 * their ids, the walk clip with a line per loop, folding, keys only while focus is inside, wheel and zoom controls,
 * the ruler seeking, the pale outside of the range and the canvas getting the keys.
 */
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_COMPONENTS } from '../../../shared/v3/components'
import { convertToV3 } from '../../../shared/v3/convert'
import { indexObjects } from '../../../shared/v3/paths'
import { shareLikeV2 } from '../../../shared/v3/__tests__/helpers'
import { zh } from '../../i18n'
import { Timeline, type TimelineProps } from '../Timeline'
import { buildTimelineModel, type TimelineModel } from '../timeline-model'
import { cleanup, fakeLayout, fire, recordingContext, render } from './render'

const T = 604 / 60
const D = 18.53333

function shareModel(): TimelineModel {
  const { doc } = convertToV3(shareLikeV2(), 2)
  return buildTimelineModel(doc, indexObjects(doc), BUILTIN_COMPONENTS, {
    t: zh,
    valueAt: (path, component, property) => `${path}:${component ?? ''}.${property}`,
    clipDetail: () => ({ duration: 2.3333 })
  })
}

let calls: Array<[string, unknown[]]> = []
const realGetContext = HTMLCanvasElement.prototype.getContext
beforeEach(() => {
  calls = []
  HTMLCanvasElement.prototype.getContext = function () { return recordingContext(calls).ctx } as typeof realGetContext
})
afterEach(() => {
  cleanup()
  HTMLCanvasElement.prototype.getContext = realGetContext
})

function setup(over: Partial<TimelineProps> = {}) {
  const props: TimelineProps = {
    model: shareModel(), time: T, playing: false,
    onSeek: vi.fn(), onPlay: vi.fn(), onPause: vi.fn(), onStep: vi.fn(), selectedPath: null, onSelect: vi.fn(),
    timeDisplay: 'seconds', wheel: 'scroll', height: 320, onResize: vi.fn(), folded: false, onFold: vi.fn(),
    ...over
  }
  const r = render(<Timeline {...props} />)
  const root = r.container.querySelector<HTMLElement>('[data-scene-timeline]')!
  const q = <E extends Element = HTMLElement>(sel: string) => r.container.querySelector<E>(sel)
  const view = () => [Number(root.dataset.viewStart), Number(root.dataset.viewEnd)]
  const button = (label: string) => q<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  return { ...r, props, root, q, view, button }
}

describe('Timeline', () => {
  it('says the time on the root and in the play bar:「10.07 s 第 604 / 1112 帧」', () => {
    const s = setup()
    expect(s.root.dataset.sceneTime).toBe('10.067')
    expect(s.q('[data-readout]')!.textContent).toContain('10.07 s')
    expect(s.q('[data-readout]')!.textContent).toContain('第 604 / 1112 帧')
    expect(s.q('[data-playhead]')!.textContent).toBe('10.07 s · 604')
    s.rerender(<Timeline {...s.props} timeDisplay="frames" />)
    expect(s.q('[data-playhead]')!.textContent).toBe('604')
    s.rerender(<Timeline {...s.props} timeDisplay="timecode" />)
    expect(s.q('[data-readout]')!.textContent).toContain('00:00:10:04')
  })

  it('the camera cuts row: a block per shot with its camera, the current one outlined', () => {
    const s = setup()
    const shots = [...s.container.querySelectorAll<HTMLElement>('[data-shot]')]
    expect(shots.map(b => b.dataset.shot)).toEqual(['全景', '跟拍', '码头'])
    expect(shots.map(b => b.dataset.current)).toEqual([undefined, 'true', undefined])
    expect(shots[1]!.textContent).toContain('镜头/follow')
    expect(shots[1]!.style.background).not.toBe('')
    expect(s.q('[data-current-shot]')!.textContent).toContain('跟拍')
    fire.click(shots[2]!)
    expect(s.props.onSelect).toHaveBeenCalledWith('镜头/dock')
  })

  it('double-clicking a shot zooms to exactly that shot', () => {
    const s = setup()
    expect(s.view()).toEqual([0, 18.533])
    fire.dblclick(s.q('[data-shot="跟拍"]')!)
    expect(s.view()).toEqual([4.5, 12])
    // blocks outside the view are gone, the one in it fills it
    expect(s.q('[data-shot="全景"]')).toBeNull()
    expect(s.q<HTMLElement>('[data-shot="跟拍"]')!.style.left).toBe('calc(0% + 1px)')
    fire.click(s.button('适合（F）'))
    expect(s.view()).toEqual([0, 18.533])
  })

  it('a group per object, a row per property with its id and the value at the playhead', () => {
    const s = setup()
    expect([...s.container.querySelectorAll<HTMLElement>('[data-object]')].map(g => g.dataset.object)).toEqual(['画面', 'boy', '镜头/wide', '镜头/follow', '镜头/dock'])
    const ids = [...s.container.querySelectorAll<HTMLElement>('[role="row"][data-track]')].map(r => r.dataset.track)
    expect(ids).toEqual([
      '画面/volume.resolution.height',
      'boy/.position', 'boy/.rotation', 'boy/animator.clip',
      '镜头/wide/.position', '镜头/wide/camera.target',
      '镜头/follow/.position', '镜头/follow/camera.target',
      '镜头/dock/.position'
    ])
    const target = s.q('[data-track="镜头/follow/camera.target"]')!
    expect(target.textContent).toContain('镜头 · 看向')
    expect(target.querySelector('[data-value]')!.textContent).toBe('镜头/follow:camera.target')
    expect(s.q('[data-object="boy"]')!.textContent).toContain('3 条')
  })

  it('walk: one named block, a thin line per loop', () => {
    const s = setup()
    const walk = s.q('[data-clip="walk"]')!
    expect(walk.textContent).toContain('walk')
    expect(walk.textContent).toContain('循环 7.9 圈 · 每秒 12 个姿势 · 原地走 关')
    expect(walk.dataset.clipTrack).toBe('boy/animator.clip')
    // 18.53 s of a 2.33 s loop: 7 seams
    expect(walk.querySelectorAll('[data-seam]')).toHaveLength(7)
  })

  it('folds a group, and clicking it selects the object', () => {
    const s = setup({ selectedPath: 'boy' })
    expect(s.q('[data-object="boy"]')!.getAttribute('aria-selected')).toBe('true')
    fire.click(s.q('[data-object="镜头/follow"]')!)
    expect(s.props.onSelect).toHaveBeenCalledWith('镜头/follow')
    fire.click(s.button('收起 boy'))
    expect(s.q('[data-track="boy/.position"]')).toBeNull()
    expect(s.q('[data-clip="walk"]')).toBeNull()
    expect(s.q('[data-object="boy"]')!.getAttribute('aria-expanded')).toBe('false')
    fire.click(s.button('展开 boy'))
    expect(s.q('[data-track="boy/.position"]')).not.toBeNull()
  })

  it('←/→ step a frame, Space plays and pauses, Home/End jump — only while focus is inside', () => {
    const s = setup()
    fire.keyDown(document.body, 'ArrowRight')
    fire.keyDown(document.body, ' ')
    expect(s.props.onStep).not.toHaveBeenCalled()
    expect(s.props.onPlay).not.toHaveBeenCalled()

    fire.keyDown(s.root, 'ArrowRight')
    expect(s.props.onStep).toHaveBeenLastCalledWith(1)
    fire.keyDown(s.root, 'ArrowLeft')
    expect(s.props.onStep).toHaveBeenLastCalledWith(-1)
    const space = fire.keyDown(s.root, ' ')
    expect(space.defaultPrevented).toBe(true)
    expect(s.props.onPlay).toHaveBeenCalledTimes(1)
    fire.keyDown(s.root, 'Home')
    expect(s.props.onSeek).toHaveBeenLastCalledWith(0)
    fire.keyDown(s.root, 'End')
    expect(s.props.onSeek).toHaveBeenLastCalledWith(D)

    s.rerender(<Timeline {...s.props} playing />)
    fire.keyDown(s.q('[data-object="boy"]')!, ' ')
    expect(s.props.onPause).toHaveBeenCalledTimes(1)

    // typing in the zoom slider moves the slider, not the time
    fire.keyDown(s.q('input[type="range"]')!, 'ArrowRight')
    expect(s.props.onStep).toHaveBeenCalledTimes(2)
  })

  it('the transport buttons', () => {
    const s = setup({ loop: false, onLoop: vi.fn() })
    fire.click(s.button('到开头'))
    expect(s.props.onSeek).toHaveBeenLastCalledWith(0)
    fire.click(s.button('到结尾'))
    expect(s.props.onSeek).toHaveBeenLastCalledWith(D)
    fire.click(s.button('上一帧（←）'))
    expect(s.props.onStep).toHaveBeenLastCalledWith(-1)
    fire.click(s.button('下一帧（→）'))
    expect(s.props.onStep).toHaveBeenLastCalledWith(1)
    fire.click(s.button('播放（空格）'))
    expect(s.props.onPlay).toHaveBeenCalled()
    fire.click(s.button('循环播放'))
    expect(s.props.onLoop).toHaveBeenCalledWith(true)
    fire.click(s.button('收起时间轴'))
    expect(s.props.onFold).toHaveBeenCalledWith(true)
  })

  it('folded: only the play bar', () => {
    const s = setup({ folded: true })
    expect(s.q('[data-readout]')).not.toBeNull()
    expect(s.q('[data-shot]')).toBeNull()
    expect(s.q('[data-track]')).toBeNull()
    expect(s.root.style.height).toBe('')
    fire.click(s.button('展开时间轴'))
    expect(s.props.onFold).toHaveBeenCalledWith(false)
  })

  it('outside the range is pale', () => {
    const model = { ...shareModel(), range: [1, 17] as [number, number] }
    const s = setup({ model })
    expect(s.container.querySelectorAll('[data-out-of-range]').length).toBeGreaterThan(0)
    fire.click(s.button('到开头'))
    expect(s.props.onSeek).toHaveBeenLastCalledWith(1)
    expect(setup().container.querySelectorAll('[data-out-of-range]')).toHaveLength(0)
  })
})

describe('Timeline with a layout (1000 px lanes)', () => {
  let restore: () => void = () => {}
  beforeEach(() => { restore = fakeLayout(1000, 300) })
  afterEach(() => restore())

  it('draws the keys on the canvas', () => {
    setup()
    // diamonds are paths; the selected group's band and hairlines are rects
    expect(calls.some(([name]) => name === 'moveTo')).toBe(true)
    expect(calls.some(([name]) => name === 'fill')).toBe(true)
    expect(calls.filter(([name]) => name === 'setTransform').length).toBeGreaterThan(0)
  })

  it('⌘/Ctrl＋wheel zooms at the pointer; a plain wheel is left to scroll; Shift＋wheel pans', () => {
    const s = setup()
    const lanes = s.q('[data-lanes]')!
    const plain = fire.wheel(lanes, { deltaY: 100, clientX: 500 })
    expect(plain.defaultPrevented).toBe(false)
    expect(s.view()).toEqual([0, 18.533])

    const zoom = fire.wheel(lanes, { deltaY: -200, clientX: 500, ctrlKey: true })
    expect(zoom.defaultPrevented).toBe(true)
    const [a, b] = s.view()
    expect(b! - a!).toBeLessThan(18)
    // the time under the pointer stays put
    expect((a! + b!) / 2).toBeCloseTo(D / 2, 2)

    fire.wheel(lanes, { deltaY: 100, shiftKey: true, clientX: 500 })
    const [a2, b2] = s.view()
    expect(a2!).toBeGreaterThan(a!)
    expect(b2! - a2!).toBeCloseTo(b! - a!, 2)
  })

  it('wheel set to zoom: the plain wheel zooms', () => {
    const s = setup({ wheel: 'zoom' })
    fire.wheel(s.q('[data-lanes]')!, { deltaY: -200, clientX: 0 })
    const [a, b] = s.view()
    expect(a).toBe(0)
    expect(b!).toBeLessThan(18)
  })

  it('the zoom buttons and slider; never closer than 10 px a frame', () => {
    const s = setup()
    fire.click(s.button('放大'))
    const [a, b] = s.view()
    expect(b! - a!).toBeCloseTo(D / 1.5, 2)
    const slider = s.q<HTMLInputElement>('input[type="range"]')!
    fire.input(slider, '1000')
    const [c, d] = s.view()
    expect(((d! - c!) * 60) / 1000).toBeCloseTo(0.1, 3)
    fire.click(s.button('放大'))
    const [e, f] = s.view()
    expect(f! - e!).toBeCloseTo(d! - c!, 6)
  })

  it('clicking the ruler jumps to that frame; dragging scrubs', () => {
    const s = setup()
    fire.pointerDown(s.q('[data-ruler]')!, { clientX: 500 })
    expect(s.props.onSeek).toHaveBeenLastCalledWith(556 / 60)
    fire.pointerMove({ clientX: 250 })
    expect(s.props.onSeek).toHaveBeenLastCalledWith(278 / 60)
    fire.pointerUp({ clientX: 250 })
    fire.pointerMove({ clientX: 750 })
    expect(s.props.onSeek).toHaveBeenCalledTimes(2)
  })

  it('the range bar: dragging its end zooms, dragging its middle pans', () => {
    const s = setup()
    fire.pointerDown(s.q('[data-range-end]')!, { clientX: 1000 })
    fire.pointerMove({ clientX: 500 })
    fire.pointerUp()
    const [a, b] = s.view()
    expect(a).toBe(0)
    expect(b!).toBeCloseTo(D / 2, 2)
    fire.pointerDown(s.q('[data-range-thumb]')!, { clientX: 200 })
    fire.pointerMove({ clientX: 300 })
    fire.pointerUp()
    const [c, d] = s.view()
    expect(c!).toBeCloseTo(D / 10, 2)
    expect(d! - c!).toBeCloseTo(D / 2, 2)
  })

  it('the handle on top resizes', () => {
    const s = setup()
    const handle = s.q('[role="separator"]')!
    fire.pointerDown(handle, { clientY: 400 })
    fire.pointerMove({ clientY: 350 })
    expect(s.props.onResize).toHaveBeenLastCalledWith(370)
    fire.pointerUp()
    fire.keyDown(handle, 'ArrowUp')
    expect(s.props.onResize).toHaveBeenLastCalledWith(340)
  })
})
