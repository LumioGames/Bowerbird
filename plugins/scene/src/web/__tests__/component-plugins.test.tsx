/**
 * Other plugins' components in the browser (closeout finding 10 and the web half of「组件扩展点」): the declarations
 * read from the manifests (`shell.contributions`) check and name `plugin:type` components; a web module's
 * `Inspector` (from `shell.webContributions`) replaces the generated fields in the details, read only.
 */
import * as React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Contribution } from '@bowerbird/plugin-sdk/web'
import { BUILTIN_COMPONENTS } from '../../shared/v3/components'
import { parseSceneV3 } from '../../shared/v3/parse'
import { indexObjects } from '../../shared/v3/paths'
import { componentDeclsOf, componentViewsOf, type ComponentInspectorProps } from '../components'
import { Details, type DetailsProps } from '../workspace/Details'
import { cleanup, render } from '../workspace/__tests__/render'

afterEach(cleanup)

const MANIFEST: Contribution[] = [
  // the scene plugin's own entries are the built-ins: left out here
  { plugin: 'bowerbird.scene', items: [{ id: 'model', displayName: '模型', fields: 'components/model.schema.json' }] },
  {
    plugin: 'acme.fx',
    items: [
      {
        id: 'wind', displayName: 'Wind', icon: 'wind',
        fields: { type: 'object', additionalProperties: false, properties: { gust: { type: 'number' }, dir: { type: 'string' } } },
        animatable: ['gust']
      },
      // a schema file the browser cannot read: kept, its values not checked here
      { id: 'trail', displayName: 'Trail', fields: 'schemas/trail.json', animatable: ['length'] },
      { id: 'Bad Name', fields: {} }
    ]
  }
]

const shellWith = (manifest: Contribution[], web: Contribution[] = []) => ({
  contributions: (point: string) => (point === 'bowerbird.scene:components' ? manifest : []),
  webContributions: (point: string) => (point === 'bowerbird.scene:components' ? web : [])
})

const scene = (components: Record<string, unknown>, tracks: unknown[] = []) => ({
  bowerbird: 'scene', version: 3, coordinates: 'gltf',
  objects: [{ name: 'tree', components }],
  ...(tracks.length ? { timeline: { duration: 2, tracks } } : {})
})

describe('component declarations from the manifests', () => {
  it('reads the other plugins\' entries (not the scene plugin\'s own), with the type written plugin:id', () => {
    const warned: string[] = []
    const decls = componentDeclsOf(shellWith(MANIFEST), m => warned.push(m))
    expect(decls.map(d => d.type)).toEqual(['acme.fx:wind', 'acme.fx:trail'])
    expect(decls[0]).toMatchObject({ plugin: 'acme.fx', displayName: 'Wind', icon: 'wind', animatable: { gust: 'number' } })
    expect(decls[0]!.loose).toBeUndefined()
    expect(decls[1]).toMatchObject({ plugin: 'acme.fx', displayName: 'Trail', loose: true })
    expect(warned).toEqual([expect.stringContaining('acme.fx')])
    expect(componentDeclsOf(null)).toEqual([])
    expect(componentDeclsOf({ contributions: () => { throw new Error('no point') } })).toEqual([])
  })

  it('an inline schema checks the fields and the keyed values; one in a file is taken as written', () => {
    const components = componentDeclsOf(shellWith(MANIFEST))
    expect(() => parseSceneV3(scene({ 'acme.fx:wind': { gust: 'strong' } }), 's.scene.json', { components })).toThrow(/gust/)
    expect(() => parseSceneV3(scene({ 'acme.fx:wind': { gust: 2 } }, [{ object: 'tree', component: 'acme.fx:wind', property: 'dir', keys: [{ t: 0, value: 'n' }] }]), 's.scene.json', { components })).toThrow(/dir/)
    const ok = parseSceneV3(scene({ 'acme.fx:wind': { gust: 2 }, 'acme.fx:trail': { length: 3, any: 'thing' } },
      [{ object: 'tree', component: 'acme.fx:trail', property: 'length', keys: [{ t: 0, value: 1 }, { t: 1, value: 4 }] }]), 's.scene.json', { components })
    // neither is「from a plugin that is not enabled」
    expect(ok.notices).toEqual([])
    // without the declarations the same file opens with that reminder
    expect(parseSceneV3(scene({ 'acme.fx:wind': { gust: 2 } }), 's.scene.json').notices.join('\n')).toContain('acme.fx')
  })
})

describe('a web module\'s inspector', () => {
  const seen: ComponentInspectorProps[] = []
  function WindInspector(p: ComponentInspectorProps) {
    seen.push(p)
    return <div data-wind>gust {String(p.values.gust)} {p.driven('gust') ? 'driven' : 'still'} {p.keyAt('gust') ? 'key' : 'nokey'} {p.driven('dir') ? 'driven' : 'still'}</div>
  }
  function Broken(): React.ReactElement { throw new Error('boom') }

  const WEB: Contribution[] = [
    { plugin: 'acme.fx', items: [{ type: 'wind', Inspector: WindInspector }, { type: 'acme.fx:trail', Inspector: Broken }, { type: 'nothing' }, 'junk'] }
  ]

  it('is found by its full type (a bare one is the contributing plugin\'s); items without an inspector or gizmo are left out', () => {
    const views = componentViewsOf(shellWith([], WEB))
    expect([...views.keys()]).toEqual(['acme.fx:wind', 'acme.fx:trail'])
    expect(views.get('acme.fx:wind')!.Inspector).toBe(WindInspector)
    expect(componentViewsOf(null).size).toBe(0)
  })

  it('is shown in the details instead of the generated fields, with the values at this moment and driven / keyAt for its fields', () => {
    const decls = [...BUILTIN_COMPONENTS, ...componentDeclsOf(shellWith(MANIFEST))]
    const json = scene({ 'acme.fx:wind': { gust: 2, dir: 'n' } }, [{ object: 'tree', component: 'acme.fx:wind', property: 'gust', keys: [{ t: 0, value: 2 }, { t: 1, value: 5 }] }])
    const { doc } = parseSceneV3(json, 's.scene.json', { components: decls.filter(d => d.plugin !== 'bowerbird.scene') })
    const object = indexObjects(doc).get('tree')!.object
    const views = componentViewsOf(shellWith([], WEB))
    seen.length = 0
    const props: DetailsProps = {
      path: 'tree', object, decls, views, values: { 'acme.fx:wind': { gust: 3.5 } },
      driven: (c, p) => c === 'acme.fx:wind' && p === 'gust', keyAt: () => false, editable: { transform: false }, onEditTransform: () => {}
    }
    const r = render(<Details {...props} />)
    const section = r.container.querySelector<HTMLElement>('section[data-component="acme.fx:wind"]')!
    expect(section.querySelector('[data-inspector="acme.fx:wind"]')).not.toBeNull()
    expect(section.querySelector('[data-wind]')!.textContent).toBe('gust 3.5 driven nokey still')
    // no generated fields for it
    expect(section.querySelector('[data-field]')).toBeNull()
    // the section is named from the declaration
    expect(section.textContent).toContain('Wind')
    const last = seen[seen.length - 1]!
    expect(last).toMatchObject({ type: 'acme.fx:wind', path: 'tree', values: { gust: 3.5, dir: 'n' } })
  })

  it('an inspector that throws is replaced by a line saying so; the rest of the details stay', () => {
    const decls = [...BUILTIN_COMPONENTS, ...componentDeclsOf(shellWith(MANIFEST))]
    const json = scene({ 'acme.fx:trail': { length: 3 }, 'acme.fx:wind': { gust: 1 } })
    const { doc } = parseSceneV3(json, 's.scene.json', { components: decls.filter(d => d.plugin !== 'bowerbird.scene') })
    const object = indexObjects(doc).get('tree')!.object
    const views = componentViewsOf(shellWith([], WEB))
    const quiet = console.error
    console.error = () => {}
    try {
      const r = render(<Details path="tree" object={object} decls={decls} views={views} values={{}} driven={() => false} keyAt={() => false} editable={{ transform: false }} onEditTransform={() => {}} />)
      const trail = r.container.querySelector<HTMLElement>('section[data-component="acme.fx:trail"]')!
      expect(trail.querySelector('[data-inspector-failed]')!.textContent).toBe('这个组件的面板出错了，没法显示')
      expect(r.container.querySelector('section[data-component="acme.fx:wind"] [data-wind]')).not.toBeNull()
      expect(r.container.querySelector('section[data-component="transform"]')).not.toBeNull()
    } finally { console.error = quiet }
  })
})
