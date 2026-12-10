/**
 * One name for a field in the details and the timeline (timeline-model.ts `fieldLabel`): a timeline row's label is
 * the details' section title and that section's row label, joined with「 · 」— for a look's LookDev path (its section
 * and field in the UI language, what it names inside as written), a light's field, a transform property and a camera
 * property; in every UI language. A LookDev path that is not one of LookDev's sections is written as it is, in both.
 */
import * as React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILTIN_COMPONENTS } from '../../../shared/v3/components'
import { indexObjects } from '../../../shared/v3/paths'
import { parseOk } from '../../../shared/v3/__tests__/helpers'
import { inLocale, type T } from '../../i18n'
import { Details } from '../Details'
import { buildTimelineModel, lookPathLabel, lookPathParts } from '../timeline-model'
import { cleanup, render } from './render'

const LOOK_PATHS = ['resolution.height', 'lights.sun.strength', 'post.steps[1].ev', 'post.steps.grade.saturation', 'acme.glow']

const DOC = {
  bowerbird: 'scene', version: 3, coordinates: 'gltf',
  objects: [
    { name: 'screen', components: { volume: { set: Object.fromEntries(LOOK_PATHS.map(p => [p, 1])) } } },
    { name: 'lamp', components: { light: { type: 'point', power: 40 } } },
    { name: 'cam', position: [0, 1, 4], components: { camera: { fov: 40, target: [0, 1, 0] } } }
  ],
  timeline: {
    duration: 4, fps: 24,
    tracks: [
      ...LOOK_PATHS.map(p => ({ object: 'screen', component: 'volume', property: p, interp: 'step', keys: [{ t: 0, value: 1 }, { t: 2, value: 2 }] })),
      { object: 'lamp', component: 'light', property: 'power', keys: [{ t: 0, value: 40 }, { t: 4, value: 10 }] },
      { object: 'cam', property: 'position', keys: [{ t: 0, value: [0, 1, 4] }, { t: 4, value: [2, 1, 4] }] },
      { object: 'cam', component: 'camera', property: 'fov', keys: [{ t: 0, value: 40 }, { t: 4, value: 30 }] }
    ]
  }
}

const { doc } = parseOk(DOC)
const index = indexObjects(doc)

afterEach(() => { cleanup(); document.documentElement.lang = '' })

/** The details of `path` in `locale`: each field as「section title · row label」(a look's group in between). */
function detailsLabels(path: string, locale: string): Map<string, string> {
  document.documentElement.lang = locale
  const r = render(<Details path={path} object={index.get(path)!.object} decls={BUILTIN_COMPONENTS} values={{}} driven={() => false} keyAt={() => false}
    editable={{ transform: false }} onEditTransform={() => undefined} />)
  // the look's groups open (they start closed when nothing in them is driven or changed: here all are changed)
  const out = new Map<string, string>()
  for (const section of r.container.querySelectorAll<HTMLElement>('section[data-component]')) {
    const title = section.querySelector('button[aria-label]')!.getAttribute('aria-label')!
    for (const f of section.querySelectorAll<HTMLElement>('[data-field]')) {
      const group = f.closest<HTMLElement>('[data-look-group]')?.querySelector('[data-look-section]')?.textContent
      const label = f.querySelector('[data-label]')!.textContent!
      out.set(f.dataset.field!, [title, group, label].filter(Boolean).join(' · '))
    }
  }
  cleanup()
  return out
}

function timelineLabels(t: T): Map<string, string> {
  const model = buildTimelineModel(doc, index, BUILTIN_COMPONENTS, { t })
  const out = new Map<string, string>()
  for (const g of model.groups) for (const r of g.rows) out.set(r.id, r.label)
  return out
}

describe('one label for a field, in the details and the timeline', () => {
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    it(locale, () => {
      const t = inLocale(locale)
      const tl = timelineLabels(t)
      const look = detailsLabels('screen', locale)
      for (const p of LOOK_PATHS) expect(look.get(`volume.${p}`), p).toBe(tl.get(`screen/volume.${p}`))
      const lamp = detailsLabels('lamp', locale)
      expect(lamp.get('light.power')).toBe(tl.get('lamp/light.power'))
      const cam = detailsLabels('cam', locale)
      expect(cam.get('transform.position')).toBe(tl.get('cam/.position'))
      expect(cam.get('camera.fov')).toBe(tl.get('cam/camera.fov'))
    })
  }

  it('the words: a LookDev path in the UI language, what it names inside as written; one it does not know, as written', () => {
    const tl = timelineLabels(inLocale('zh-CN'))
    expect(tl.get('screen/volume.resolution.height')).toBe('画面 · 分辨率 · 高')
    expect(tl.get('screen/volume.lights.sun.strength')).toBe('画面 · 灯 · sun · 强度')
    expect(tl.get('screen/volume.post.steps[1].ev')).toBe('画面 · 后期 · steps[1] · 曝光')
    expect(tl.get('screen/volume.acme.glow')).toBe('画面 · acme.glow')
    expect(tl.get('lamp/light.power')).toBe('灯 · 功率（瓦）')
    const en = timelineLabels(inLocale('en'))
    expect(en.get('screen/volume.resolution.height')).toBe('Look · Resolution · Height')
    expect(en.get('screen/volume.post.steps.grade.saturation')).toMatch(/^Look · Post · steps\.grade · \S/)
    // a single look path in the details (no groups): the same words as the timeline after the component
    expect(lookPathLabel('resolution.height', inLocale('ja'))).toBe('解像度 · 高さ')
    expect(lookPathParts('acme.glow', inLocale('ko'))).toBeNull()
    expect(lookPathLabel('acme.glow', inLocale('ko'))).toBe('acme.glow')
  })
})
