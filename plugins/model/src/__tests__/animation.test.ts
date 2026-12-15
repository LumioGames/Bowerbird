/**
 * The `animation` format (ADR-086) and its pairing with a model (ADR-088), server part: which files it claims, what
 * its probe writes, and which model's file name it reports as a slot. Files come from the rig sample generator
 * (fixtures/scripts/lib/rig.mjs) and the builders next to this test.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { assetFileFor, createTestContext, fileRefFor } from '@bowerbird/plugin-sdk/testing'
import type { FormatHandler, Validator } from '@bowerbird/plugin-sdk'
import plugin from '../server.js'
import { GltfBuilder, asciiFbx, binaryFbx } from './builders.js'
// @ts-expect-error — a plain JS generator shared with the browser tests
import { animationFbx, animationGlb, puppetGlb, rigFiles, OTHER_JOINTS } from '../../../../fixtures/scripts/lib/rig.mjs'
import {
  animationBadge, animationOfBadge, badgeSeconds, formatOf, gltfAnimInfo, nameCoverage, pickModel, prefixScore, snapFps
} from '@bowerbird/three-kit/shared/anim'
import { fbxAnimInfo, fbxDefinitions, parseFbx } from '@bowerbird/three-kit/shared/fbx'
import { fbxVerdictFromDefinitions } from '../server/match.js'
import { readGltfContainer } from '@bowerbird/three-kit/shared/gltf'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-anim-test-'))
const write = (name: string, data: Uint8Array | string) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p }
const ref = (p: string) => fileRefFor(p, path.relative(dir, p).split(path.sep).join('/'))
const asset = (p: string, extra: Parameters<typeof assetFileFor>[1] = {}) => assetFileFor(p, { path: path.relative(dir, p).split(path.sep).join('/'), ...extra })

let model: FormatHandler, animation: FormatHandler, validator: Validator
const rig = new Map<string, string>()

beforeAll(async () => {
  const ctx = createTestContext({ pluginId: 'bowerbird.model', library: { get: async () => null } })
  await plugin.activate(ctx)
  model = ctx.registered.formats.find(f => f.id === 'model')!
  animation = ctx.registered.formats.find(f => f.id === 'animation')!
  validator = ctx.registered.validators[0]!
  for (const [rel, bytes] of rigFiles() as Map<string, Uint8Array>) rig.set(rel, write(rel, bytes))
})

async function formatOfFile(p: string): Promise<string | null> {
  const m = await model.match(ref(p)), a = await animation.match(ref(p))
  expect(!!m && !!a).toBe(false) // never both
  return m?.format ?? a?.format ?? null
}

describe('which files are animations (ADR-086)', () => {
  it('declares the format in the manifest, next to model, for the same extensions', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'))
    const formats = pkg.bowerbird.contributes.formats as Array<{ id: string; extensions: string[]; thumbnail: string; priority: number }>
    const a = formats.find(f => f.id === 'animation')!, m = formats.find(f => f.id === 'model')!
    expect(a.extensions).toEqual(m.extensions)
    expect(a.thumbnail).toBe('browser')
    expect(a.priority).toBe(m.priority)
    for (const loc of ['en', 'ja', 'ko']) expect(pkg.bowerbird.l10n[loc]['动画']).toBeTruthy()
  })

  it('a skinned model with clips is a model; the same skeleton with clips and no mesh is an animation', async () => {
    expect(await formatOfFile(rig.get('rig/puppet.glb')!)).toBe('model')
    expect(await formatOfFile(rig.get('rig/puppet@bow.glb')!)).toBe('animation')
    expect(await formatOfFile(rig.get('rig/puppet@moves.glb')!)).toBe('animation')
    expect(await formatOfFile(rig.get('rig/loose/crane@swing.glb')!)).toBe('animation')
  })

  it('a file with neither mesh nor animation stays a model, and so does a mesh without clips', async () => {
    const bones = new GltfBuilder()
    bones.node({ name: 'a', children: [bones.node({ name: 'b', translation: [0, 1, 0] }, false)] })
    expect(await formatOfFile(write('other/bones.glb', bones.glb()))).toBe('model')
    const box = new GltfBuilder()
    box.node({ mesh: box.box(1, 1, 1) })
    expect(await formatOfFile(write('other/box.glb', box.glb()))).toBe('model')
  })

  it('glTF JSON is read whole, not only the 64 KiB the shell hands over', async () => {
    // 3 000 named nodes put the animations far behind the first 64 KiB of the JSON chunk
    const joints = Array.from({ length: 3000 }, (_, i) => ({ name: `node_with_a_long_name_${i}`, key: i === 1 ? 'spine' : `n${i}`, parent: i === 0 ? -1 : 0, t: [i, 0, 0] }))
    const p = write('other/many.glb', animationGlb({ clips: ['bow'], joints }))
    expect(ref(p).head.length).toBeLessThan(fs.statSync(p).size)
    expect(await formatOfFile(p)).toBe('animation')
  })

  it('FBX by Definitions in the head; without Definitions by reading the file', async () => {
    const withDefs = animationFbx({ clips: ['bow'] }) as Buffer
    expect(fbxDefinitions(parseFbx(new Uint8Array(withDefs)))).toMatchObject({ Model: 12, AnimationStack: 1 })
    expect(await formatOfFile(write('fbx/turn.fbx', withDefs))).toBe('animation')
    expect(await formatOfFile(write('fbx/nodefs.fbx', animationFbx({ clips: ['bow'], definitions: false })))).toBe('animation')
    // the builders' FBX has no Definitions either: limbs and a stack, no geometry
    expect(await formatOfFile(write('fbx/limbs.fbx', asciiFbx([], { limbs: 3, animation: 'walk' })))).toBe('animation')
    expect(await formatOfFile(write('fbx/box_walk.fbx', asciiFbx([{ name: 'Body', size: [60, 140, 30] }], { animation: 'walk' })))).toBe('model')
    expect(await formatOfFile(write('fbx/limbs_only.fbx', asciiFbx([], { limbs: 3 })))).toBe('model')
  })

  it('FBX whose Definitions count a Geometry that is not a mesh (a control curve) is still an animation', async () => {
    const bytes = binaryFbx([
      { name: 'FBXHeaderExtension', children: [{ name: 'FBXVersion', props: [{ t: 'I', v: 7400 }] }] },
      { name: 'Definitions', children: [
        { name: 'ObjectType', props: [{ t: 'S', v: 'Geometry' }], children: [{ name: 'Count', props: [{ t: 'I', v: 1 }] }] },
        { name: 'ObjectType', props: [{ t: 'S', v: 'AnimationStack' }], children: [{ name: 'Count', props: [{ t: 'I', v: 1 }] }] }
      ] },
      { name: 'Objects', children: [
        { name: 'Geometry', props: [{ t: 'L', v: 1 }, { t: 'S', v: 'ctrl\u0000\u0001Geometry' }, { t: 'S', v: 'NurbsCurve' }] },
        { name: 'Model', props: [{ t: 'L', v: 2 }, { t: 'S', v: 'Hips\u0000\u0001Model' }, { t: 'S', v: 'LimbNode' }] },
        { name: 'AnimationStack', props: [{ t: 'L', v: 3 }, { t: 'S', v: 'idle\u0000\u0001AnimStack' }, { t: 'S', v: '' }] }
      ] }
    ])
    expect(await formatOfFile(write('fbx/curve.fbx', bytes))).toBe('animation')
  })

  it('FBX: what Definitions decide on their own, and when the file has to be read', () => {
    expect(fbxVerdictFromDefinitions({ Model: 12, AnimationStack: 2 })).toBe('animation')
    expect(fbxVerdictFromDefinitions({ Model: 12 })).toBe('model')
    // a mesh has a material or a skin: a model, without reading the file
    expect(fbxVerdictFromDefinitions({ Geometry: 3, Material: 2, AnimationStack: 1 })).toBe('model')
    expect(fbxVerdictFromDefinitions({ Geometry: 1, Deformer: 4, AnimationStack: 1 })).toBe('model')
    // Geometry and nothing else: a bare mesh, or a rig's control curves — only the file can say
    expect(fbxVerdictFromDefinitions({ Geometry: 1, AnimationStack: 1 })).toBeNull()
  })

  it('FBX text cut in the middle of Definitions is not believed: the file is read', async () => {
    // a model (one box, one stack) whose Definitions list AnimationStack first; the 64 KiB the shell hands over end
    // between that entry and Geometry — taken at its word, the head would say「stacks and no geometry」
    const text = asciiFbx([{ name: 'Body', size: [60, 140, 30] }], { animation: 'walk' })
    const pad = '; ' + 'x'.repeat(70) + '\n'
    const head = ['; FBX 7.4.0 project file', 'FBXHeaderExtension:  {', '\tFBXHeaderVersion: 1003', '\tFBXVersion: 7400', '}',
      'Definitions:  {', '\tVersion: 100', '\tObjectType: "AnimationStack" {', '\t\tCount: 1', '\t}'].join('\n') + '\n'
    const filler = pad.repeat(Math.ceil((64 * 1024 - head.length) / pad.length))
    const rest = ['\tObjectType: "Geometry" {', '\t\tCount: 1', '\t}', '\tObjectType: "Material" {', '\t\tCount: 1', '\t}', '}'].join('\n') + '\n'
    const body = text.slice(text.indexOf('Objects:'))
    const p = write('fbx/cut.fbx', head + filler + rest + body)
    const r = ref(p)
    expect(new TextDecoder().decode(r.head)).not.toContain('"Geometry"')
    expect(fs.readFileSync(p, 'utf8')).toContain('ObjectType: "Geometry"')
    expect(await formatOfFile(p)).toBe('model')
  })

  it('binary FBX larger than the head: Definitions in the head are believed, the file is not read', async () => {
    // the head and the rest of the file are made to disagree, so the answer tells which of the two was used:
    // `Objects` always runs past the 64 KiB head and is dropped from it — Definitions is the last thing the head holds
    const pad = { name: 'Padding', props: [{ t: 'R' as const, v: new Uint8Array(120 * 1024) }] }
    const defs = (types: Record<string, number>) => ({
      name: 'Definitions', children: Object.entries(types).map(([type, n]) => ({ name: 'ObjectType', props: [{ t: 'S' as const, v: type }], children: [{ name: 'Count', props: [{ t: 'I' as const, v: n }] }] }))
    })
    const header = { name: 'FBXHeaderExtension', children: [{ name: 'FBXVersion', props: [{ t: 'I' as const, v: 7400 }] }] }
    const mesh = { name: 'Geometry', props: [{ t: 'L' as const, v: 1 }, { t: 'S' as const, v: 'Body\u0000\u0001Geometry' }, { t: 'S' as const, v: 'Mesh' }] }
    const stack = { name: 'AnimationStack', props: [{ t: 'L' as const, v: 2 }, { t: 'S' as const, v: 'walk\u0000\u0001AnimStack' }, { t: 'S' as const, v: '' }] }
    // the head says「a stack, no geometry」; the objects behind it hold a mesh and no stack
    const saysAnimation = write('fbx/big_anim.fbx', binaryFbx([header, defs({ Model: 3, AnimationStack: 1 }), { name: 'Objects', children: [pad, mesh] }]))
    expect(fs.statSync(saysAnimation).size).toBeGreaterThan(ref(saysAnimation).head.length)
    expect(await formatOfFile(saysAnimation)).toBe('animation')
    // the head says「geometry with a material」; the objects behind it hold a stack and no mesh
    const saysModel = write('fbx/big_model.fbx', binaryFbx([header, defs({ Geometry: 1, Material: 1, AnimationStack: 1 }), { name: 'Objects', children: [pad, stack] }]))
    expect(await formatOfFile(saysModel)).toBe('model')
    // geometry and neither material nor skin: only the file can say — here it holds no mesh, and a stack
    const mustRead = write('fbx/big_read.fbx', binaryFbx([header, defs({ Geometry: 1, AnimationStack: 1 }), { name: 'Objects', children: [pad, stack] }]))
    expect(await formatOfFile(mustRead)).toBe('animation')
  })

  it('a file that cannot be parsed stays a model', async () => {
    expect(await formatOfFile(write('fbx/broken.fbx', '; FBX 7.4.0 project file\nObjects:  {\n\tGeometry: 1, "Geometry::x", "Mesh" {{{{'))).toBe('model')
  })

  it('the size check is for models only', () => {
    expect(validator.appliesTo({ format: 'model' } as never)).toBe(true)
    expect(validator.appliesTo({ format: 'animation' } as never)).toBe(false)
  })
})

describe('what an animation\'s probe writes', () => {
  it('badge「段数 · 总时长」, clips with length and frames, bones, frame rate — and no face count', async () => {
    const r = await animation.probe!(asset(rig.get('rig/puppet@moves.glb')!))
    expect(r.badge).toBe('2 段 · 2.0 秒')
    expect(r.tech).toEqual({ animations: 2, duration: 2, bones: 12, frameRate: 30 })
    expect(r.analysis).toMatchObject({ clipNames: ['jump', 'nod'], clips: [{ name: 'jump', duration: 1, frameRate: 30, frames: 31 }, { name: 'nod', duration: 1, frameRate: 30, frames: 31 }] })
    expect(r.text).toBe('jump nod')
    expect(r.auxiliary).toBeUndefined()
  })

  it('FBX: lengths from the stacks, the frame rate from TimeMode', async () => {
    const r = await animation.probe!(asset(rig.get('rig/loose/crane@turn.fbx')!))
    expect(r.badge).toBe('2 段 · 2.5 秒')
    expect(r.tech).toEqual({ animations: 2, duration: 2.5, bones: 12, frameRate: 30 })
    expect((r.analysis!.clips as Array<{ name: string; frames: number }>).map(c => [c.name, c.frames])).toEqual([['nod', 31], ['bow', 46]])
  })

  it('a model\'s probe keeps its face badge and gains the clips of the file', async () => {
    const r = await model.probe!(asset(rig.get('rig/puppet.glb')!))
    expect(r.badge).toBe('132 面')
    expect(r.tech).toMatchObject({ triangles: 132, bones: 12, animations: 3 })
    expect((r.analysis!.clips as Array<{ name: string; duration: number }>).map(c => [c.name, c.duration])).toEqual([['lean', 2], ['wave', 2], ['walk_off', 1]])
  })

  it('localizes an unnamed FBX stack without changing an authored name that looks generated', async () => {
    const bytes = animationFbx({ clips: ['bow', 'nod'] }) as Buffer
    const data = bytes.toString().replace('AnimStack::bow', 'AnimStack::动画 1').replace('AnimStack::nod', 'AnimStack::')
    const file = asset(write('labels/unnamed.fbx', data))
    const s = await animation.summarize!(file)
    expect(s.text).toContain('片段 动画 2（没有名字，用序号 1）：')
    expect(s.textI18n?.translations.en).toContain('The 动画 1 clip lasts')
    expect(s.textI18n?.translations.en).toContain('Animation 2 (unnamed, use index 1)')
    expect((await animation.probe!(file)).analysis!.clipNames).toEqual(['动画 1', '动画 2'])
  })

  it('limits the animation summary to 200 clips and gives the index of an unnamed clip', async () => {
    const b = new GltfBuilder()
    b.json.animations = Array.from({ length: 600 }, (_, i) => i ? { name: `clip-${i}` } : {})
    const file = asset(write('many/moves.glb', b.glb()))
    const p = await animation.probe!(file)
    expect(p.analysis!.clipNames).toHaveLength(600)
    const s = await animation.summarize!(file)
    const en = s.textI18n!.translations.en!
    expect(en).toContain('600 animation clips')
    expect((p.analysis!.clipNames as string[])[0]).toBe('动画 1')
    expect(s.text).toContain('片段 动画 1（没有名字，用序号 0）：')
    expect(en).toContain('Animation 1 (unnamed, use index 0)')
    expect(en.match(/ clip lasts /g)).toHaveLength(200)
    expect(s.text).toContain('还有 400 项未列出。\n没有配模型')
    expect(en).toContain('400 more entries are not listed.\nNo model is paired.')
  })

  it('reserves the pairing line and omission count when long clip names reach the character limit', async () => {
    const b = new GltfBuilder()
    b.json.animations = Array.from({ length: 200 }, (_, i) => ({ name: `jump-${i}-${'x'.repeat(70)}` }))
    const s = await animation.summarize!(asset(write('long/moves.glb', b.glb())))
    const en = s.textI18n!.translations.en!
    const shown = en.match(/ clip lasts /g)!.length
    expect(shown).toBeLessThan(200)
    expect(Math.max(s.text.length, en.length)).toBeLessThanOrEqual(12_000)
    expect(s.text).toContain(`还有 ${200 - shown} 项未列出。\n没有配模型`)
    expect(en).toContain(`${200 - shown} more entries are not listed.\nNo model is paired.`)
  })

  it('the summary names the clips and the model it is paired with', async () => {
    const p = rig.get('rig/puppet@moves.glb')!
    const none = await animation.summarize!(asset(p))
    expect(none.text).toContain('动画（GLB）· 2 段 · 共 2.00 秒 · 骨骼 12 根 · 30 帧/秒')
    expect(none.text).toContain('片段 jump：1.00 秒 · 31 帧')
    expect(none.text).toContain('没有配模型')
    expect(none.textI18n?.translations.en).toContain('12 bones and 2 animation clips totaling 2.00 s at 30 fps.')
    expect(none.textI18n?.translations.en).toContain('The jump clip lasts 1.00 s and has 31 frames.')
    expect(none.textI18n?.translations.en).toContain('No model is paired. The viewer shows only the skeleton.')
    expect(none.textI18n?.translations.en).not.toMatch(/[\p{Script=Han}，。；、：（）]/u)
    const ctx = createTestContext({ pluginId: 'bowerbird.model', library: { get: async (id: string) => (id === 'M' ? ({ name: 'puppet.glb', format: 'model' } as never) : id === 'T' ? ({ name: 'skin.png', format: 'image' } as never) : null) } })
    await plugin.activate(ctx)
    const paired = await ctx.registered.formats.find(f => f.id === 'animation')!.summarize!(asset(p, { relations: [{ type: 'uses', to: 'M', slot: 'puppet.glb' }] }))
    expect(paired.text).toContain('配的模型：puppet.glb')
    expect(paired.textI18n?.translations.en).toContain('The paired model is puppet.glb.')
    // made by hand, without a slot: found by what it points at — a texture it also uses is not its model
    const byHand = await ctx.registered.formats.find(f => f.id === 'animation')!.summarize!(asset(p, { relations: [{ type: 'uses', to: 'T' }, { type: 'uses', to: 'M' }] }))
    expect(byHand.text).toContain('配的模型：puppet.glb')
    const texture = await ctx.registered.formats.find(f => f.id === 'animation')!.summarize!(asset(p, { relations: [{ type: 'uses', to: 'T' }] }))
    expect(texture.text).toContain('没有配模型')
  })

  it('badge text: one decimal under ten seconds, whole seconds above; read back by the web part', () => {
    expect(badgeSeconds(7.44)).toBe('7.4')
    expect(badgeSeconds(12.6)).toBe('13')
    expect(animationBadge(3, 7.44)).toBe('3 段 · 7.4 秒')
    expect(animationOfBadge('3 段 · 7.4 秒')).toEqual({ clips: '3', seconds: '7.4' })
    expect(animationOfBadge('12 段 · 96 秒')).toEqual({ clips: '12', seconds: '96' })
    expect(animationOfBadge('2,480 面')).toBeNull()
  })
})

describe('pairing an animation with its model (ADR-088)', () => {
  it('reports the model next to it as a slot name: same folder, name prefix, skeleton fits', async () => {
    const r = await animation.probe!(asset(rig.get('rig/puppet@bow.glb')!))
    expect(r.references).toEqual(['puppet.glb'])
    expect(r.embedded ?? []).toEqual([])
  })

  it('no model in the folder: nothing reported', async () => {
    expect((await animation.probe!(asset(rig.get('rig/loose/crane@swing.glb')!))).references).toEqual([])
    expect((await animation.probe!(asset(rig.get('rig/loose/crane@turn.fbx')!))).references).toEqual([])
  })

  it('a model whose skeleton does not fit is not paired, whatever its name', async () => {
    write('mismatch/crane.glb', puppetGlb({ name: 'crane' })) // puppet's bones, the crane's name
    const p = write('mismatch/crane@swing.glb', animationGlb({ clips: ['wave'], joints: OTHER_JOINTS }))
    expect((await animation.probe!(asset(p))).references).toEqual([])
  })

  it('several fitting models: the longest name prefix wins; without any prefix nobody is picked', async () => {
    write('many/hero.glb', puppetGlb({ name: 'hero' }))
    write('many/hero_b.glb', puppetGlb({ name: 'hero_b' }))
    expect((await animation.probe!(asset(write('many/hero_b@bow.glb', animationGlb({ clips: ['bow'] }))))).references).toEqual(['hero_b.glb'])
    expect((await animation.probe!(asset(write('many/hero@bow.glb', animationGlb({ clips: ['bow'] }))))).references).toEqual(['hero.glb'])
    expect((await animation.probe!(asset(write('many/salute.glb', animationGlb({ clips: ['bow'] }))))).references).toEqual([])
  })

  it('a single fitting model is taken even when the file names have nothing in common — if three node names agree', async () => {
    write('single/knight.glb', puppetGlb({ name: 'knight' }))
    // `jump` moves hips, arm_l and arm_r: three names of the knight's skeleton
    expect((await animation.probe!(asset(write('single/leap.glb', animationGlb({ clips: ['jump'] }))))).references).toEqual(['knight.glb'])
    // `bow` moves the spine only: one name in common is what any two rigs may share
    expect((await animation.probe!(asset(write('single/salute.glb', animationGlb({ clips: ['bow'] }))))).references).toEqual([])
    // …but with the file name saying so, one name is enough
    expect((await animation.probe!(asset(write('single/knight@salute.glb', animationGlb({ clips: ['bow'] }))))).references).toEqual(['knight.glb'])
  })

  it('glTF and FBX are not paired with each other', async () => {
    write('cross/hero.glb', puppetGlb({ name: 'hero' }))
    expect((await animation.probe!(asset(write('cross/hero@bow.fbx', animationFbx({ clips: ['bow'] }))))).references).toEqual([])
  })

  it('FBX with FBX: the model\'s node names against the bones the curves move', async () => {
    write('fbxpair/robot.fbx', asciiFbx([{ name: 'Body', size: [60, 140, 30] }], { limbs: 3 }))
    const anim = write('fbxpair/robot_walk.fbx', asciiFbx([], { limbs: 3, animation: 'walk' }))
    expect(await formatOfFile(anim)).toBe('animation')
    expect((await animation.probe!(asset(anim))).references).toEqual(['robot.fbx'])
  })

  it('afterwards the .bmeta decides: an existing model slot is reported again as it is, even when another model now fits better', async () => {
    write('kept/hero.glb', puppetGlb({ name: 'hero' }))
    const p = write('kept/hero@bow.glb', animationGlb({ clips: ['bow'] }))
    // someone pointed the relation at another model: the slot keeps its old name, the target is theirs
    const r = await animation.probe!(asset(p, { relations: [{ type: 'uses', to: 'someone-elses-pick', slot: 'old_hero.glb' }] }))
    expect(r.references).toEqual(['old_hero.glb'])
    // a texture slot is not a model slot
    const t = await animation.probe!(asset(p, { relations: [{ type: 'uses', to: 'x', slot: 'skin.png' }] }))
    expect(t.references).toEqual(['hero.glb'])
  })
})

describe('the rules, on their own', () => {
  it('prefixScore: the model\'s stem, then a separator or the end', () => {
    expect(prefixScore('hero.glb', 'hero@walk.glb')).toBe(4)
    expect(prefixScore('hero.glb', 'hero_walk.glb')).toBe(4)
    expect(prefixScore('hero.glb', 'hero-walk.glb')).toBe(4)
    expect(prefixScore('hero.glb', 'Hero.Walk.glb')).toBe(4)
    expect(prefixScore('hero.gltf', 'hero.glb')).toBe(4)
    expect(prefixScore('hero.glb', 'heroine@walk.glb')).toBe(0)
    expect(prefixScore('hero.glb', 'walk.glb')).toBe(0)
  })

  it('nameCoverage and pickModel', () => {
    expect(nameCoverage([], ['a'])).toBe(1)
    expect(nameCoverage(['a', 'b', 'c', 'd'], ['a', 'b', 'c'])).toBe(0.75)
    const bones = ['hips', 'spine', 'head']
    expect(pickModel('hero@walk.glb', bones, [{ name: 'hero.glb', nodeNames: bones }, { name: 'hero@walk.glb', nodeNames: bones }])).toBe('hero.glb')
    expect(pickModel('hero@walk.glb', bones, [{ name: 'hero.glb', nodeNames: ['root'] }])).toBeNull()
    // nine in ten animated nodes found is enough; fewer is not
    const ten = Array.from({ length: 10 }, (_, i) => `b${i}`)
    expect(pickModel('x.glb', ten, [{ name: 'm.glb', nodeNames: ten.slice(0, 9) }])).toBe('m.glb')
    expect(pickModel('x.glb', ten, [{ name: 'm.glb', nodeNames: ten.slice(0, 8) }])).toBeNull()
    // without a file-name prefix a single candidate needs three names in common
    expect(pickModel('x.glb', ['root', 'Bone'], [{ name: 'm.glb', nodeNames: ['root', 'Bone', 'Mesh'] }])).toBeNull()
    expect(pickModel('m_x.glb', ['root', 'Bone'], [{ name: 'm.glb', nodeNames: ['root', 'Bone', 'Mesh'] }])).toBe('m.glb')
    // an animation that names no node is paired by file name only
    expect(pickModel('hero@walk.glb', [], [{ name: 'hero.glb', nodeNames: [] }, { name: 'other.glb', nodeNames: [] }])).toBe('hero.glb')
    expect(pickModel('walk.glb', [], [{ name: 'hero.glb', nodeNames: [] }])).toBeNull()
  })

  it('formatOf and snapFps', () => {
    expect(formatOf(false, 2)).toBe('animation')
    expect(formatOf(true, 2)).toBe('model')
    expect(formatOf(false, 0)).toBe('model')
    expect(snapFps(29.9)).toBe(30)
    expect(snapFps(23.99)).toBe(24)
    expect(snapFps(12.34)).toBe(12.3)
    expect(snapFps(0)).toBeNull()
  })

  it('gltfAnimInfo: clip lengths and rate from the sampler times, the nodes the channels move', async () => {
    const c = await readGltfContainer(new Uint8Array(puppetGlb() as Buffer))
    const info = gltfAnimInfo(c.json)
    expect(info.hasMesh).toBe(true)
    expect(info.clips).toEqual([
      { name: 'lean', duration: 2, frameRate: 30, frames: 61 },
      { name: 'wave', duration: 2, frameRate: 30, frames: 61 },
      { name: 'walk_off', duration: 1, frameRate: 30, frames: 31 }
    ])
    expect(info.targets.sort()).toEqual(['arm_r', 'hand_r', 'hips', 'leg_l', 'leg_r', 'spine'])
    expect(info.nodeNames).toContain('foot_r')
  })

  it('fbxAnimInfo: stacks, rate, the models the curves are connected to', () => {
    const info = fbxAnimInfo(parseFbx(new Uint8Array(animationFbx({ clips: ['nod', 'bow'] }) as Buffer)))
    expect(info.meshGeometries).toBe(0)
    expect(info.clips).toEqual([{ name: 'nod', duration: 1 }, { name: 'bow', duration: 1.5 }])
    expect(info.frameRate).toBe(30)
    expect(info.targets.sort()).toEqual(['head', 'spine'])
    expect(info.bones).toBe(12)
  })
})
