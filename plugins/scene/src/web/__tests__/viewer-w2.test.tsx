/**
 * The scene viewer's W2 parts in jsdom (scene-plugin.md「查看器：层级、检查器、时间轴」「旧版本与升级」): one selection
 * for the picture, the outliner and the timeline, with the details following it; a base light without an object; the
 * timeline as a play bar only; and the file written back through `applyEdit` — in its own version when it holds the
 * edit, else version 3, said once. The picture's WebGL is not here: a click in it is a ray (`pickObject`).
 */
import * as React from 'react'
import * as THREE from 'three'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readScene } from '../../shared/read'
import { applyEdit, edits, serializeJson, serializeV3 } from '../../shared/v3/write'
import type { SceneDocV3 } from '../../shared/v3/types'
import { createSceneRuntime, type SceneRuntime } from '../runtime/index'
import { DEFAULT_SCENE_SETTINGS } from '../settings'
import { en, zh } from '../i18n'
import { MomentStore } from '../viewer/clock'
import { componentViewsOf, type ComponentInspectorProps, type SceneComponentView } from '../components'
import { pickObject } from '../viewer/engine'
import { baseLightOf, lightFields, SceneHandles, SceneWorkspace, shownHandles, type HandlesApi, type TimelineDock } from '../viewer/SceneWorkspace'
import { WsIcon } from '../workspace/icons'
import { SceneFile } from '../viewer/writer'
import { Timeline } from '../workspace'
import { buildTimelineModel } from '../workspace/timeline-model'
import { cleanup, fakeLayout, fire, recordingContext, render } from '../workspace/__tests__/render'

/** A version 3 scene with nothing to load: a cart (keyed) carrying a lamp, two cameras, two shots. */
const YARD = {
  bowerbird: 'scene', version: 3, name: 'Yard', coordinates: 'gltf',
  defaults: { camera: 'cams/wide' },
  objects: [
    { name: 'cart', children: [{ name: 'lamp', position: [0, 1, 0], components: { light: { type: 'point', power: 40 } } }] },
    { name: 'cams', children: [
      { name: 'wide', position: [0, 2, 8], components: { camera: { fov: 40, target: [0, 1, 0] } } },
      { name: 'close', position: [1, 1.5, 2], components: { camera: { fov: 30, target: [0, 1, 0] } } }
    ] }
  ],
  timeline: {
    duration: 4, fps: 24,
    tracks: [{ object: 'cart', property: 'position', keys: [{ t: 0, value: [0, 0, 0] }, { t: 4, value: [4, 0, 0] }] }],
    shots: [{ name: 'open', camera: 'cams/wide', from: 0, to: 2 }, { name: 'near', camera: 'cams/close', from: 2, to: 4 }]
  }
}
const runtimeOf = (json: unknown): Promise<SceneRuntime> => createSceneRuntime({ json: structuredClone(json), file: 'stage/yard.scene.json' }, { shell: null })

let unlayout: () => void = () => undefined
const realGetContext = HTMLCanvasElement.prototype.getContext
beforeEach(() => {
  unlayout = fakeLayout(1200, 800)
  HTMLCanvasElement.prototype.getContext = function () { return recordingContext().ctx } as typeof realGetContext
})
afterEach(() => {
  cleanup()
  unlayout()
  HTMLCanvasElement.prototype.getContext = realGetContext
})

const DOCK: TimelineDock = {
  clockOnly: false, onSeek() {}, onPlay() {}, onPause() {}, onStep() {}, loop: false, onLoop() {},
  height: 300, onResize() {}, folded: false, onFold() {}
}

/** The viewer's wiring of one selection: the workspace, and the handles over the picture. */
function mount(rt: SceneRuntime, views?: ReadonlyMap<string, SceneComponentView>) {
  const select: { current: (p: string | null) => void } = { current: () => undefined }
  const handles = React.createRef<HandlesApi>()
  function Harness() {
    const [selected, setSelected] = React.useState<string | null>(null)
    const [hovered, setHovered] = React.useState<string | null>(null)
    select.current = setSelected
    const moments = React.useMemo(() => new MomentStore(), [])
    return (
      <SceneWorkspace rt={rt} revision={0} moments={moments} selected={selected} onSelect={setSelected} onHover={setHovered} onEditTransform={null}
        pending={new Map()} looksReady={false} timeline={DOCK} settings={DEFAULT_SCENE_SETTINGS} {...(views ? { views } : {})}>
        <div data-picture className="relative">
          <SceneHandles ref={handles} rt={rt} revision={0} selected={selected} hovered={hovered} onSelect={setSelected} />
        </div>
      </SceneWorkspace>
    )
  }
  const r = render(<Harness />)
  const q = <E extends Element = HTMLElement>(sel: string) => r.container.querySelector<E>(sel)
  return {
    ...r, q, handles,
    /** What the picture does with a click: the object its ray picked (the viewer's `onPick`). */
    pick: (path: string | null) => act(() => { select.current(path) }),
    /** The pointer onto an outliner row (React's enter: a pointerover from outside), and off the outliner. */
    hover: (path: string) => act(() => { q(`[data-scene-outliner] [role=treeitem][data-path="${path}"]`)!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })) }),
    unhover: () => act(() => { q('[data-scene-outliner] [role=tree] [role=treeitem]')!.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })) }),
    shown: () => [...r.container.querySelectorAll<HTMLElement>('[data-scene-handle]')].map(e => `${e.dataset.path}:${e.dataset.kind}`),
    detailsName: () => q('[data-scene-details] [data-name]')?.textContent ?? null,
    outlinerSelected: () => [...r.container.querySelectorAll<HTMLElement>('[data-scene-outliner] [role=treeitem][aria-selected=true]')].map(e => e.dataset.path),
    timelineSelected: () => [...r.container.querySelectorAll<HTMLElement>('[data-scene-timeline] [data-object][aria-selected=true]')].map(e => e.dataset.object)
  }
}

describe('one selection for the picture, the outliner and the timeline', () => {
  it('a row of the outliner: the details show it, the timeline marks its track', async () => {
    const m = mount(await runtimeOf(YARD))
    expect(m.detailsName()).toBeNull()
    fire.click(m.q('[data-scene-outliner] [role=treeitem][data-path="cart"]')!)
    expect(m.detailsName()).toBe('cart')
    expect(m.outlinerSelected()).toEqual(['cart'])
    expect(m.timelineSelected()).toEqual(['cart'])
  })

  it('a track header of the timeline, and a shot (its camera): the outliner and the details follow', async () => {
    const m = mount(await runtimeOf(YARD))
    fire.click(m.q('[data-scene-timeline] [data-object="cart"]')!)
    expect(m.detailsName()).toBe('cart')
    expect(m.outlinerSelected()).toEqual(['cart'])
    fire.click(m.q('[data-scene-timeline] button[data-shot="near"]')!)
    expect(m.detailsName()).toBe('close')
    expect(m.q('[data-scene-details]')!.dataset.path).toBe('cams/close')
    expect(m.outlinerSelected()).toEqual(['cams/close'])
    expect(m.timelineSelected()).toEqual([])
  })

  it('the picture: the selected camera or light by its handle (a model by the ray) — the same selection everywhere', async () => {
    const rt = await runtimeOf(YARD)
    const m = mount(rt)
    // nothing selected, nothing hovered: no handle in the picture
    expect(m.shown()).toEqual([])
    fire.click(m.q('[data-scene-outliner] [role=treeitem][data-path="cams/wide"]')!)
    expect(m.shown()).toEqual(['cams/wide:camera'])
    expect(m.q('[data-scene-handle][data-path="cams/wide"]')!.getAttribute('aria-pressed')).toBe('true')
    // a row hovered in the outliner: its handle too, while the pointer is on it
    m.hover('cart/lamp')
    expect(m.shown()).toEqual(['cart/lamp:light', 'cams/wide:camera'])
    fire.click(m.q('[data-scene-handle][data-path="cart/lamp"]')!)
    expect(m.detailsName()).toBe('lamp')
    expect(m.outlinerSelected()).toEqual(['cart/lamp'])
    expect(m.q('[data-scene-handle][data-path="cart/lamp"]')!.getAttribute('aria-pressed')).toBe('true')
    // a row of something else hovered: its handle goes; the selected one's stays
    m.hover('cams/close')
    expect(m.shown()).toEqual(['cart/lamp:light', 'cams/close:camera'])
    m.unhover()
    expect(m.shown()).toEqual(['cart/lamp:light'])
    // a model hovered has no handle (it is clicked on itself)
    m.hover('cart')
    expect(m.shown()).toEqual(['cart/lamp:light'])
    m.unhover()
    // a click on the cart's model: what the ray picks is what is selected; the lamp's handle goes
    m.pick('cart')
    expect(m.detailsName()).toBe('cart')
    expect(m.outlinerSelected()).toEqual(['cart'])
    expect(m.timelineSelected()).toEqual(['cart'])
    expect(m.shown()).toEqual([])
    // nothing hit: nothing selected
    m.pick(null)
    expect(m.detailsName()).toBeNull()
    expect(m.outlinerSelected()).toEqual([])
  })

  it('a handle is its kind\'s glyph, drawn on the panel colour (not a blank disc in dark mode)', async () => {
    const m = mount(await runtimeOf(YARD))
    m.pick('cams/wide')
    m.hover('cart/lamp')
    const glyph = (p: string) => m.q(`[data-scene-handle][data-path="${p}"] svg`)!.innerHTML
    const icon = (name: string) => { const r = render(<WsIcon name={name} />); const h = r.container.querySelector('svg')!.innerHTML; r.unmount(); return h }
    expect(glyph('cams/wide')).toBe(icon('video'))
    expect(glyph('cart/lamp')).toBe(icon('sun'))
    expect(glyph('cams/wide')).not.toBe('')
    const lamp = m.q('[data-scene-handle][data-path="cart/lamp"]')!
    expect(lamp.className).toContain('bg-surface-raised')
    expect(lamp.className).toContain('text-ink-1')
    expect(lamp.className).not.toContain('bg-white')
    expect(shownHandles(['a', 'b', 'c'], null, null)).toEqual([])
    expect(shownHandles(['a', 'b', 'c'], 'c', 'a')).toEqual(['a', 'c'])
  })

  it('the handles are placed where the viewer says, hidden where it says nothing; one that appears is placed at once', async () => {
    const m = mount(await runtimeOf(YARD))
    m.pick('cart/lamp')
    m.hover('cams/close')
    act(() => m.handles.current!.place(p => (p === 'cams/close' ? null : { x: 10, y: 20 })))
    const el = (p: string) => m.q(`[data-scene-handle][data-path="${p}"]`)!
    expect(el('cart/lamp').style.transform).toBe('translate(10px, 20px) translate(-50%, -50%)')
    expect(el('cart/lamp').style.visibility).toBe('')
    expect(el('cams/close').style.visibility).toBe('hidden')
    // hovered after the last frame: placed with that frame's positions, not left hidden until the next
    m.hover('cams/wide')
    expect(el('cams/wide').style.transform).toBe('translate(10px, 20px) translate(-50%, -50%)')
    expect(el('cams/wide').style.visibility).toBe('')
  })
})

describe('another plugin\'s component (its manifest and web module)', () => {
  const WIND = { ...YARD, objects: [...YARD.objects, { name: 'tree', components: { 'acme.fx:wind': { gust: 2 } } }],
    timeline: { ...YARD.timeline, tracks: [...YARD.timeline.tracks, { object: 'tree', component: 'acme.fx:wind', property: 'gust', keys: [{ t: 0, value: 2 }, { t: 4, value: 6 }] }] } }
  function WindPanel(p: ComponentInspectorProps) {
    return <p data-wind>{p.path} {String(p.values.gust)} {p.driven('gust') ? 'driven' : 'still'}</p>
  }
  const shell = {
    contributions: (point: string) => point === 'bowerbird.scene:components'
      ? [{ plugin: 'acme.fx', items: [{ id: 'wind', displayName: 'Wind', icon: 'wind', fields: { type: 'object', properties: { gust: { type: 'number' } } }, animatable: ['gust'] }] }]
      : [],
    webContributions: (point: string) => point === 'bowerbird.scene:components' ? [{ plugin: 'acme.fx', items: [{ type: 'wind', Inspector: WindPanel }] }] : []
  }

  it('the runtime reads it with the declarations the shell\'s plugins contribute; the outliner, details and timeline name it; its inspector shows', async () => {
    const rt = await createSceneRuntime({ json: structuredClone(WIND), file: 'stage/yard.scene.json' }, { shell: shell as never })
    expect(rt.components.map(d => d.type)).toEqual(['acme.fx:wind'])
    expect(rt.notices).toEqual([])
    const m = mount(rt, componentViewsOf(shell))
    fire.click(m.q('[data-scene-outliner] [role=treeitem][data-path="tree"]')!)
    const section = m.q('[data-scene-details] section[data-component="acme.fx:wind"]')!
    expect(section.textContent).toContain('Wind')
    expect(section.textContent).toContain('acme.fx')
    expect(section.querySelector('[data-wind]')!.textContent).toBe('tree 2 driven')
    expect(m.q('[data-scene-timeline]')!.textContent).toContain('Wind')
    // without the shell's declarations, the same file names the plugin as not enabled
    const bare = await runtimeOf(WIND)
    expect(bare.components).toEqual([])
    expect(bare.notices.join('\n')).toContain('acme.fx')
  })
})

describe('a click in the picture is a ray', () => {
  /** Two member models along -Z (the nearer one a child mesh inside its model), seen from +Z. */
  function scene() {
    const member = (path: string, z: number) => {
      const wrapper = new THREE.Group()
      wrapper.userData.scenePath = path
      wrapper.position.z = z
      const inner = new THREE.Group()
      inner.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)))
      wrapper.add(inner)
      wrapper.updateMatrixWorld(true)
      return { wrapper }
    }
    const members = [member('far', -4), member('cart/near', 0)]
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1))
    return { members, ray }
  }

  it('picks the nearest model the ray meets, by the object it is under', () => {
    const { members, ray } = scene()
    expect(pickObject(ray, members)).toBe('cart/near')
  })
  it('a model hidden at this moment (or under a hidden node) is passed through', () => {
    const { members, ray } = scene()
    members[1]!.wrapper.visible = false
    expect(pickObject(ray, members)).toBe('far')
    members[1]!.wrapper.visible = true
    ;(members[1]!.wrapper.children[0] as THREE.Object3D).visible = false
    expect(pickObject(ray, members)).toBe('far')
    members[0]!.wrapper.visible = false
    expect(pickObject(ray, members)).toBeNull()
  })
})

describe('a base light without an object', () => {
  const LOOKED = { ...YARD, objects: [{ name: '画面', components: { volume: { lookdev: 'looks/day.lookdev.json' } }, children: [{ name: 'fill', components: { light: {} } }] }, ...YARD.objects] }
  it('is selected as <global look object>/<light name>; an object of that path is itself', async () => {
    const rt = await runtimeOf(LOOKED)
    expect(baseLightOf(rt, '画面/sun')).toBe('sun')
    expect(baseLightOf(rt, '画面/fill')).toBeNull()
    expect(baseLightOf(rt, '画面/a/b')).toBeNull()
    expect(baseLightOf(rt, 'cart/sun')).toBeNull()
    expect(baseLightOf(await runtimeOf(YARD), '画面/sun')).toBeNull()
  })
  it('its fields are the look\'s, in the scene\'s coordinates, read only', () => {
    const raw = { coordinates: 'gltf', lights: [{ id: 'sun', type: 'sun', strength: 2, direction: [0, -1, 0] }] }
    expect(lightFields(raw, 'sun', 'gltf')).toEqual({ type: 'sun', strength: 2, direction: [0, -1, 0] })
    expect(lightFields(raw, 'moon', 'gltf')).toBeNull()
    expect(lightFields(null, 'sun', 'gltf')).toBeNull()
  })
})

describe('the timeline of a scene that moves without one', () => {
  it('is a play bar only: no end, no frame count, no fold, nothing under it', async () => {
    const rt = await runtimeOf({ bowerbird: 'scene', version: 3, objects: [{ name: 'cams', children: [{ name: 'main', position: [0, 1, 4], components: { camera: {} } }] }] })
    const model = buildTimelineModel(rt.doc, rt.index, [], { t: zh, valueAt: () => '', clipDetail: () => ({}) })
    const props = { model, time: 7.25, playing: true, onSeek: vi.fn(), onPlay: vi.fn(), onPause: vi.fn(), onStep: vi.fn(), selectedPath: null, onSelect: vi.fn(), timeDisplay: 'seconds' as const, wheel: 'scroll' as const, height: 300, onResize: vi.fn(), folded: false, onFold: vi.fn() }
    const labels = (k: Parameters<typeof zh>[0]) => [zh(k), en(k)].map(l => `button[aria-label="${l}"]`).join(', ')
    const full = render(<Timeline {...props} />)
    expect(full.container.querySelector(labels('ws.toEnd'))).not.toBeNull()
    expect(full.container.querySelector(labels('ws.fold'))).not.toBeNull()
    full.unmount()
    const bar = render(<Timeline {...props} clockOnly />)
    const root = bar.container.querySelector<HTMLElement>('[data-scene-timeline]')!
    expect(root.dataset.folded).toBe('true')
    expect(root.dataset.sceneTime).toBe('7.250')
    expect(bar.container.querySelector(labels('ws.toEnd'))).toBeNull()
    expect(bar.container.querySelector(labels('ws.fold'))).toBeNull()
    expect(bar.container.querySelector(labels('ws.unfold'))).toBeNull()
    expect(bar.container.querySelector('[data-readout]')!.textContent).not.toContain('fps')
    fire.keyDown(root, 'End')
    expect(props.onSeek).not.toHaveBeenCalled()
  })
})

/* ───────────── writing the file back ───────────── */

const ROUTE = {
  bowerbird: 'scene', version: 2, name: 'Route', coordinates: 'gltf',
  defaults: { camera: 'wide', time: 0 },
  items: [{ name: 'walker', file: '../rig/puppet.glb' }, { name: 'crate', file: '../props/crate.glb', position: [2, 0, -1] }],
  cameras: { wide: { projection: 'persp', position: [3, 2, 7], target: [3, 1, 0], fov: 40 } }
}
const STILL = {
  bowerbird: 'scene', version: 1, name: 'Still',
  items: [{ name: 'walker', file: '../rig/puppet.glb', clip: 'wave' }],
  cameras: { main: { projection: 'persp', position: [2, 1.6, 4], target: [0.6, 0.6, 0], fov: 35 } }
}

/** jsdom's Blob has no `text()`. */
const textOf = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(b) })

function disk() {
  const writes: Array<{ lib: string; id: string; name: string; type: string; text: Promise<string>; note: string }> = []
  const shell = {
    library: { id: 'lib-1' },
    api: { assets: { replaceContent: async (lib: string, id: string, file: File, note: string) => { writes.push({ lib, id, name: file.name, type: file.type, text: textOf(file), note }) } } }
  } as never
  const onUpgraded = vi.fn()
  const fileOf = (json: unknown, version: 1 | 2 | 3, file: string) =>
    new SceneFile({ shell, asset: { id: 'a7', name: file.slice(file.lastIndexOf('/') + 1) }, onUpgraded }, structuredClone(json), version, readScene(structuredClone(json), file).origins as never)
  return { writes, onUpgraded, fileOf }
}

describe('the scene file written back through applyEdit', () => {
  it('a version 2 file that holds the edit stays version 2, written as applyEdit gives it', async () => {
    const d = disk()
    const f = d.fileOf(ROUTE, 2, 'stage/route.scene.json')
    const origins = readScene(structuredClone(ROUTE), 'stage/route.scene.json').origins!
    const edit = edits.setTransform('crate', { position: [1, 0, -1], rotation: [0, 45, 0] })
    const out = await f.edit([edit], 'move the crate')
    const want = applyEdit({ json: structuredClone(ROUTE), version: 2, origins }, edit)
    expect(want.upgraded).toBe(false)
    expect(out.version).toBe(2)
    expect(d.writes).toHaveLength(1)
    const w = d.writes[0]!
    expect([w.lib, w.id, w.name, w.type, w.note]).toEqual(['lib-1', 'a7', 'route.scene.json', 'application/json', 'move the crate'])
    expect(await w.text).toBe(serializeJson(want.json))
    expect((JSON.parse(await w.text) as typeof ROUTE).items[1]).toEqual({ ...ROUTE.items[1], position: [1, 0, -1], rotation: [0, 45, 0] })
    expect(d.onUpgraded).not.toHaveBeenCalled()
    // what this viewer wrote is its own change when the file comes back; another's is not
    expect(f.isOwn(await w.text)).toBe(true)
    expect(f.isOwn(serializeJson(ROUTE))).toBe(false)
  })

  it('a version 1 file taking defaults becomes version 2 (not 3, nothing said); one that cannot hold an edit goes to version 3, said once', async () => {
    const d = disk()
    const f = d.fileOf(STILL, 1, 'stage/still.scene.json')
    const setDefaults = edits.setDefaults({ camera: '镜头/main', time: 1.5 })
    const out = await f.edit([setDefaults], 'defaults')
    expect(out.upgraded).toBe(false)
    expect(f.version).toBe(2)
    const want = applyEdit({ json: structuredClone(STILL), version: 1, origins: readScene(structuredClone(STILL), 'stage/still.scene.json').origins! }, setDefaults)
    expect(want.version).toBe(2)
    expect(await d.writes[0]!.text).toBe(serializeJson(want.json))
    expect(d.onUpgraded).not.toHaveBeenCalled()
    // a version 2 file moving an item stays version 2
    await f.edit([edits.setTransform('walker', { position: [0, 0, 1] })], 'move')
    expect(f.version).toBe(2)
    const doc = readScene(JSON.parse(await d.writes[1]!.text), 'stage/still.scene.json').doc
    expect(doc.defaults).toEqual({ camera: '镜头/main', time: 1.5 })
    expect(doc.objects.find(o => o.name === 'walker')!.position).toEqual([0, 0, 1])
    // a child object does not fit version 2: version 3, said once
    await f.edit([edits.addObject('walker', { name: 'hat', components: { model: { file: 'hat.glb' } } })], 'hat')
    expect(f.version).toBe(3)
    expect(d.onUpgraded).toHaveBeenCalledTimes(1)
    await f.edit([edits.setTransform('walker', { position: [0, 0, 2] })], 'move again')
    expect(d.onUpgraded).toHaveBeenCalledTimes(1)
    const v3 = readScene(JSON.parse(await d.writes[3]!.text), 'stage/still.scene.json').doc
    expect(v3.defaults).toEqual({ camera: '镜头/main', time: 1.5 })
    expect(v3.objects.find(o => o.name === 'walker')!.children!.map(c => c.name)).toEqual(['hat'])
  })

  it('edits go one after the other: the second is made on the file the first wrote', async () => {
    const d = disk()
    const f = d.fileOf(ROUTE, 2, 'stage/route.scene.json')
    await Promise.all([
      f.edit([edits.setTransform('walker', { position: [1, 0, 0] })], 'one'),
      f.edit([edits.setTransform('crate', { position: [5, 0, 0] })], 'two')
    ])
    expect(d.writes.map(w => w.note)).toEqual(['one', 'two'])
    const last = JSON.parse(await d.writes[1]!.text) as typeof ROUTE
    expect(last.items.map(i => (i as { position?: number[] }).position)).toEqual([[1, 0, 0], [5, 0, 0]])
  })

  it('a change the edits do not cover is written as it is, in the file\'s own version', async () => {
    const d = disk()
    const f = d.fileOf(ROUTE, 2, 'stage/route.scene.json')
    await f.replace(json => ({ ...(json as object), name: 'Route 2' }), 'rename')
    expect(f.version).toBe(2)
    expect(JSON.parse(await d.writes[0]!.text)).toEqual({ ...ROUTE, name: 'Route 2' })
  })
})
