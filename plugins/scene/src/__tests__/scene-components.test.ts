/**
 * The manifest of bowerbird.scene (scene-plugin.md「插件怎么分」「组件扩展点」「场景插件的设置」): the extension point, the
 * settings it reads, the upgrade action, its settings, and the five built-in components declared the way any plugin
 * declares one — which must say the same as `BUILTIN_COMPONENTS`. Plus how other plugins' declarations are read.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginPackageJson as PackageJson } from '@bowerbird/schema'
import { BUILTIN_COMPONENTS, validateFields, type ComponentDecl } from '../shared/v3/components'
import { declFromEntry, declsFromContributions, kindOfField, type ComponentSources } from '../server/components'
import { readScene } from '../shared/read'

const root = path.resolve(__dirname, '../..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const manifest = pkg.bowerbird
const own: ComponentSources = { ownDir: root, warn: () => {} }

describe('manifest', () => {
  it('is accepted by the manifest schema', () => {
    const r = PackageJson.safeParse(pkg)
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true)
  })

  it('defines the components extension point, reads the model plugin\'s settings, and has both scene actions', () => {
    expect(manifest.extensionPoints).toEqual([{ id: 'components', description: '场景物体上的组件类型' }])
    expect(manifest.reads).toEqual({ settings: ['bowerbird.model'] })
    expect(manifest.contributes.actions).toEqual([{ id: 'place' }, { id: 'upgrade' }])
  })

  it('has the three machine-scope settings with their defaults', () => {
    const p = manifest.contributes.settings.properties
    expect(Object.keys(p)).toEqual(['timeDisplay', 'wheel', 'timelinePanel'])
    expect(p.timeDisplay).toMatchObject({ enum: ['seconds', 'timecode', 'frames'], default: 'seconds', scope: 'machine' })
    expect(p.wheel).toMatchObject({ enum: ['scroll', 'zoom'], default: 'scroll', scope: 'machine' })
    expect(p.timelinePanel).toMatchObject({ enum: ['open', 'folded'], default: 'open', scope: 'machine' })
    for (const k of Object.keys(p)) expect(p[k].enumNames).toHaveLength(p[k].enum.length)
  })

  it('translations cover every string the manifest shows', () => {
    const shown: string[] = [manifest.displayName, manifest.description, manifest.extensionPoints[0].description, '升级到 version 3']
    for (const p of Object.values(manifest.contributes.settings.properties) as Array<{ title: string; description: string; enumNames: string[] }>) shown.push(p.title, p.description, ...p.enumNames)
    for (const c of manifest.contributes['bowerbird.scene:components']) shown.push(c.displayName)
    for (const lang of ['en', 'ja', 'ko']) for (const s of shown) expect(manifest.l10n[lang][s], `${lang}: ${s}`).toBeTruthy()
  })
})

describe('the built-in components, declared in the manifest', () => {
  const entries = manifest.contributes['bowerbird.scene:components'] as Array<Record<string, unknown>>

  it('are the five, in the same order as BUILTIN_COMPONENTS', () => {
    expect(entries.map(e => e.id)).toEqual(BUILTIN_COMPONENTS.map(d => d.type))
  })

  it.each(BUILTIN_COMPONENTS.map(d => [d.type, d] as const))('%s: the manifest entry and its schema file say what the code says', (type, decl) => {
    const entry = entries.find(e => e.id === type)!
    const got = declFromEntry('bowerbird.scene', entry, own) as ComponentDecl
    expect(typeof got).toBe('object')
    expect(got.type).toBe(decl.type)
    expect(got.plugin).toBe(decl.plugin)
    expect(got.displayName).toBe(decl.displayName)
    expect(got.icon).toBe(decl.icon)
    expect(got.fields).toEqual(decl.fields)
    expect(got.animatable).toEqual(decl.animatable)
    expect(got.requires).toEqual(decl.requires)
  })

  it('every schema file in components/ belongs to an entry', () => {
    const files = fs.readdirSync(path.join(root, 'components')).filter(f => f.endsWith('.schema.json')).map(f => f.replace('.schema.json', ''))
    expect(files.sort()).toEqual(BUILTIN_COMPONENTS.map(d => d.type).sort())
  })
})

describe('scene.schema.json (version 3)', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'scene.schema.json'), 'utf8'))

  it('is version 3 and names the top-level fields the reader knows', () => {
    expect(schema.properties.version).toEqual({ const: 3 })
    expect(Object.keys(schema.properties)).toEqual(['bowerbird', 'version', 'name', 'coordinates', 'defaults', 'objects', 'timeline'])
    expect(Object.keys(schema.$defs.object.properties)).toEqual(['name', 'position', 'rotation', 'scale', 'visible', 'tags', 'components', 'children'])
  })

  it('the built-in components in it are the schema files', () => {
    for (const d of BUILTIN_COMPONENTS) expect(schema.$defs.object.properties.components.properties[d.type]).toEqual(d.fields)
  })

  it('the version 1 / 2 schema is kept as scene.v2.schema.json', () => {
    const old = JSON.parse(fs.readFileSync(path.join(root, 'scene.v2.schema.json'), 'utf8'))
    expect(old.properties.version.enum).toEqual([1, 2])
  })
})

describe('other plugins\' declarations', () => {
  const warnings: string[] = []
  const src: ComponentSources = { ownDir: root, warn: m => warnings.push(m) }
  const entry = {
    id: 'emitter', displayName: '音效点', icon: 'volume',
    fields: { type: 'object', additionalProperties: false, properties: { volume: { type: 'number', minimum: 0, maximum: 1 }, tint: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, at: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, loop: { type: 'boolean' } } },
    animatable: ['volume', 'tint', 'at', 'loop'], requires: ['model']
  }

  it('reads an inline schema; animatable names get their kind from the schema; the type is plugin:id', () => {
    const d = declFromEntry('community.audio', entry, src) as ComponentDecl
    expect(d.type).toBe('community.audio:emitter')
    expect(d.plugin).toBe('community.audio')
    expect(d.animatable).toEqual({ volume: 'number', tint: 'color', at: 'vec3', loop: 'boolean' })
    expect(d.requires).toEqual(['model'])
    expect(validateFields(d.fields, { volume: 2 }, 'x')).toHaveLength(1)
  })

  it('the id may also be written as type', () => {
    const { id, ...rest } = entry
    expect((declFromEntry('a.b', { ...rest, type: id }, src) as ComponentDecl).type).toBe('a.b:emitter')
  })

  it('animatable can also be written as { name: kind }', () => {
    expect((declFromEntry('a.b', { ...entry, animatable: { volume: 'number' } }, src) as ComponentDecl).animatable).toEqual({ volume: 'number' })
  })

  it('says why an entry cannot be used', () => {
    expect(declFromEntry('a.b', 5, src)).toMatch(/应是对象/)
    expect(declFromEntry('a.b', { ...entry, id: 'Bad Id' }, src)).toMatch(/id/)
    expect(declFromEntry('a.b', { ...entry, fields: 7 }, src)).toMatch(/fields/)
    expect(declFromEntry('a.b', { ...entry, animatable: ['nope'] }, src)).toMatch(/animatable/)
    expect(declFromEntry('a.b', { ...entry, requires: 'model' }, src)).toMatch(/requires/)
    expect(declFromEntry('a.b', { ...entry, fields: './missing.schema.json' }, src, root)).toMatch(/读不出字段的 schema/)
  })

  it('a schema file path of another plugin that cannot be located: the type is known, the fields are not checked, a warning is written', () => {
    warnings.length = 0
    const d = declFromEntry('community.audio', { ...entry, fields: './components/emitter.schema.json', animatable: undefined }, src) as ComponentDecl
    expect(d.type).toBe('community.audio:emitter')
    expect(validateFields(d.fields, { anything: 1 }, 'x')).toEqual([])
    expect(warnings[0]).toMatch(/community\.audio:emitter.*fields 是文件路径/)
  })

  it('a schema file path is read from the contributing plugin\'s folder (Contribution.root)', () => {
    const d = declFromEntry('community.audio', { ...entry, fields: './components/camera.schema.json', animatable: ['fov'] }, src, root) as ComponentDecl
    expect(d.fields).toEqual(BUILTIN_COMPONENTS.find(c => c.type === 'camera')!.fields)
    // through the contributions as the kernel gives them
    const [decl] = declsFromContributions([{ plugin: 'community.audio', root, items: [{ ...entry, fields: 'components/camera.schema.json', animatable: ['fov'] }] }], src)
    expect(decl!.fields).toEqual(d.fields)
  })

  it('a schema file path that leads out of the plugin\'s folder: that declaration is not used, the warning says why', () => {
    warnings.length = 0
    const out = declsFromContributions([{ plugin: 'community.audio', root: path.join(root, 'components'), items: [
      { ...entry, fields: '../scene.schema.json' },
      { ...entry, id: 'abs', fields: path.join(root, 'components/camera.schema.json') },
      { ...entry, id: 'fine', fields: 'camera.schema.json', animatable: ['fov'] }
    ] }], src)
    expect(out.map(d => d.type)).toEqual(['community.audio:fine'])
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toBe('插件 community.audio 的组件声明第 1 项不能用：fields 的路径 ../scene.schema.json 不在插件 community.audio 自己的文件夹里（只能写插件文件夹里的相对路径）')
    expect(warnings[1]).toContain('第 2 项不能用：fields 的路径')
  })

  it('declsFromContributions skips the scene plugin\'s own entries (the built-ins are the source), and skips bad entries with a warning', () => {
    warnings.length = 0
    const out = declsFromContributions([
      { plugin: 'bowerbird.scene', root, items: entries() },
      { plugin: 'community.audio', root: '/nowhere', items: [entry, { id: 'Bad' }, 5] }
    ], src)
    expect(out.map(d => d.type)).toEqual(['community.audio:emitter'])
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('插件 community.audio 的组件声明第 2 项不能用')
  })

  it('a scene using the component is checked once it is declared, and opens with a reminder before', () => {
    const json = { bowerbird: 'scene', version: 3, objects: [{ name: 'a', components: { model: { file: 'a.glb' }, 'community.audio:emitter': { volume: 3 } } }] }
    const before = readScene(json, 's.scene.json')
    expect(before.notices).toEqual(['组件 community.audio:emitter 来自没启用的插件 community.audio'])
    const decls = declsFromContributions([{ plugin: 'community.audio', root: '/nowhere', items: [entry] }], src)
    expect(() => readScene(json, 's.scene.json', { components: decls })).toThrow(/s\.scene\.json.*a 上的 community\.audio:emitter.*volume.*不能大于 1/)
  })

  it('kindOfField', () => {
    expect(kindOfField({ type: 'integer' })).toBe('number')
    expect(kindOfField({ type: 'object' })).toBeNull()
    expect(kindOfField(undefined)).toBeNull()
  })

  function entries(): unknown[] { return manifest.contributes['bowerbird.scene:components'] }
})
