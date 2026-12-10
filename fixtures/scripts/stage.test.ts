/** The stage sample (lib/stage.mjs): every scene and LookDev passes the plugin's own checkers. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkScene } from '../../plugins/scene/src/shared/scene/format.ts'
import { checkLookdev } from '../../packages/three-kit/src/shared/lookdev/format.ts'
// @ts-expect-error — plain ESM scripts without type declarations
import { stageFiles } from './lib/stage.mjs'
// @ts-expect-error — plain ESM scripts without type declarations
import { rigFiles } from './lib/rig.mjs'
// @ts-expect-error — plain ESM scripts without type declarations
import { writeStage } from './generate-stage.mjs'

const files: Map<string, Uint8Array> = stageFiles()
const json = (p: string) => JSON.parse(Buffer.from(files.get(p)!).toString('utf8'))
const paths = [...files.keys()]
const scenes = paths.filter(p => p.endsWith('.scene.json'))
const looks = paths.filter(p => p.endsWith('.lookdev.json'))

describe('stage sample', () => {
  it('contains every rig file unchanged plus the stage files', () => {
    for (const [p, b] of rigFiles() as Map<string, Uint8Array>) expect(Buffer.from(files.get(p)!).equals(Buffer.from(b))).toBe(true)
    for (const p of ['stage/props/crate.glb', 'stage/looks/dusk.lookdev.json', 'stage/route.scene.json', 'stage/still.scene.json', 'stage/twin-a.scene.json', 'stage/twin-b.scene.json']) expect(files.has(p)).toBe(true)
  })
  it('every scene passes checkScene, every LookDev passes checkLookdev', () => {
    expect(scenes.length).toBe(4)
    for (const p of scenes) expect(() => checkScene(json(p)), p).not.toThrow()
    for (const p of looks) expect(() => checkLookdev(json(p)), p).not.toThrow()
  })
  it('route uses every track kind and shots', () => {
    const doc = checkScene(json('stage/route.scene.json'))
    expect(doc.version).toBe(2)
    const t = doc.timeline!
    expect(new Set(t.tracks.map(x => x.kind))).toEqual(new Set(['item', 'camera', 'actions', 'lookdev']))
    expect(t.shots.map(s => s.name)).toEqual(['开场', '跟拍', '码头'])
    expect(Object.keys(doc.cameras).sort()).toEqual(['dock', 'follow', 'wide'])
  })
  it('still is version 1; twins share one base and only a overrides the sun', () => {
    expect(checkScene(json('stage/still.scene.json')).version).toBe(1)
    const a = checkScene(json('stage/twin-a.scene.json')), b = checkScene(json('stage/twin-b.scene.json'))
    expect(a.lookdev!.base).toBe(b.lookdev!.base)
    expect(a.lookdev!.lights.length).toBe(1)
    expect(b.lookdev!.lights.length).toBe(0)
  })
  it('is deterministic and writeStage writes every file', () => {
    expect(Buffer.from(stageFiles().get('stage/route.scene.json')).equals(Buffer.from(files.get('stage/route.scene.json')!))).toBe(true)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-stage-'))
    expect(writeStage(dir).sort()).toEqual(paths.sort())
    for (const p of paths) expect(fs.existsSync(path.join(dir, p))).toBe(true)
  })
})
