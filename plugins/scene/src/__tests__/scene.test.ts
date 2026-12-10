/**
 * 3D scene files (`*.scene.json`) and named cameras: strict schema validation, coordinate conversions
 * across all five coordinate systems, `.bmeta` camera helpers, server match/probe/summary/renderInputs,
 * and schema parity with `scene.v2.schema.json`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  checkCamera, checkScene, isScenePath, modelCameras, parseScene, sceneBadge, sceneMemberPaths,
  SceneError, serializeCamera, withModelCamera, withSceneCamera, withSceneItemTransform
} from '../shared/scene/format'
import {
  fromThreePos, fromThreeRotMatrix, fromThreeScale, toThreePos, toThreeRotMatrix, toThreeScale
} from '@bowerbird/three-kit/shared/lookdev/space'
import { matchScene, sceneHandler, sceneProbeResult, sceneSummaryText } from '../server/scene'
import { readScene } from '../shared/read'

function failsScene(v: unknown): SceneError {
  try { checkScene(v) } catch (e) { if (e instanceof SceneError) return e; throw e }
  throw new Error('accepted')
}

function failsCam(v: unknown): SceneError {
  try { checkCamera(v, 'cameras.test') } catch (e) { if (e instanceof SceneError) return e; throw e }
  throw new Error('accepted')
}

const sample = {
  bowerbird: 'scene',
  version: 1,
  name: '湖边小屋试摆',
  coordinates: 'gltf',
  items: [
    { name: 'boy', file: '../models/boy.glb', position: [0, 0, 0], rotation: [0, 90, 0], scale: 1, clip: 'idle' },
    { name: 'boat', file: '../models/boat.glb', position: [1.2, 0, 3], rotation: [0, 0, 0], scale: [1, 1.2, 1] },
    { file: '../models/boy.glb', position: [-2, 0, 1] }
  ],
  cameras: {
    lakeside: { position: [6, 5, 8], target: [0.5, 0.5, 1.5], projection: 'persp', fov: 35, near: 0.1, far: 100 },
    iso: { position: [10, 10, 10], target: [0, 0, 0], height: 6 }
  }
}

describe('scene document checking', () => {
  it('parses a valid scene document and fills defaults', () => {
    const doc = parseScene(JSON.stringify(sample))
    expect(doc.name).toBe('湖边小屋试摆')
    expect(doc.coordinates).toBe('gltf')
    expect(doc.items).toHaveLength(3)
    expect(doc.items[0]).toMatchObject({ name: 'boy', explicitName: true, clip: 'idle', scale: [1, 1, 1], visible: true })
    expect(doc.items[2]).toMatchObject({ name: 'boy', explicitName: false, position: [-2, 0, 1], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true })
    expect(doc.cameras.lakeside).toEqual({ projection: 'persp', position: [6, 5, 8], target: [0.5, 0.5, 1.5], fov: 35, near: 0.1, far: 100 })
    expect(doc.cameras.iso).toEqual({ projection: 'ortho', position: [10, 10, 10], target: [0, 0, 0], height: 6 })
    expect(sceneMemberPaths('scenes/lake.scene.json', doc)).toEqual([
      { path: 'models/boy.glb', role: 'boy' },
      { path: 'models/boat.glb', role: 'boat' }
    ])
  })

  it('reports strict field errors for bad scene files and cameras', () => {
    expect(() => parseScene('{ bad')).toThrow(SceneError)
    expect(failsScene({ bowerbird: 'lookdev', version: 1, items: [] })).toMatchObject({ field: 'bowerbird', code: 'notScene' })
    expect(failsScene({ bowerbird: 'scene', version: 3, items: [] })).toMatchObject({ field: 'version', code: 'version' })
    expect(failsScene({ bowerbird: 'scene', version: 1 })).toMatchObject({ field: 'items', code: 'required' })
    expect(failsScene({ bowerbird: 'scene', version: 1, items: [], extra: 1 })).toMatchObject({ field: 'extra', code: 'unknownField' })
    expect(failsScene({ bowerbird: 'scene', version: 1, items: [{ position: [0, 0, 0] }] })).toMatchObject({ field: 'items[0].file', code: 'required' })
    expect(failsScene({ bowerbird: 'scene', version: 1, items: [{ file: 'a.glb', scale: 0 }] })).toMatchObject({ field: 'items[0].scale', code: 'range' })
    expect(failsScene({ bowerbird: 'scene', version: 1, items: [{ file: 'a.glb', position: [1, 2] }] })).toMatchObject({ field: 'items[0].position', code: 'type' })

    expect(failsCam({ position: [1, 1, 1], target: [1, 1, 1], fov: 35 })).toMatchObject({ field: 'cameras.test', code: 'degenerateCamera' })
    expect(failsCam({ position: [0, 1, 5], target: [0, 0, 0], projection: 'ortho', fov: 35, height: 5 })).toMatchObject({ field: 'cameras.test.fov', code: 'cameraConflict' })
    expect(failsCam({ position: [0, 1, 5], target: [0, 0, 0], projection: 'persp', height: 5 })).toMatchObject({ field: 'cameras.test.height', code: 'cameraConflict' })
    expect(failsCam({ position: [0, 1, 5], target: [0, 0, 0], projection: 'ortho' })).toMatchObject({ field: 'cameras.test.height', code: 'required' })
    expect(failsCam({ position: [0, 1, 5], target: [0, 0, 0], fov: 35, near: 5, far: 2 })).toMatchObject({ field: 'cameras.test.far', code: 'range' })
  })
})

describe('coordinate conversions for scenes and cameras', () => {
  it('round-trips positions, scales, and rotations across all five coordinate systems', () => {
    const pos: [number, number, number] = [1.5, -2.25, 3.75]
    const scl: [number, number, number] = [1.2, 0.8, 2.5]
    const rot: [number, number, number] = [15, -35, 22]
    for (const c of ['gltf', 'blender', 'unity', 'babylon', 'unreal'] as const) {
      expect(fromThreePos(toThreePos(pos, c), c).map(n => +n.toFixed(5))).toEqual(pos)
      expect(fromThreeScale(toThreeScale(scl, c), c).map(n => +n.toFixed(5))).toEqual(scl)
      const rm = toThreeRotMatrix(rot, c)
      // determinant must be +1 (proper rotation even for left-handed coordinate systems)
      const det = rm[0] * (rm[4] * rm[8] - rm[5] * rm[7]) - rm[1] * (rm[3] * rm[8] - rm[5] * rm[6]) + rm[2] * (rm[3] * rm[7] - rm[4] * rm[6])
      expect(det).toBeCloseTo(1, 6)
      expect(fromThreeRotMatrix(rm, c).map(n => +n.toFixed(4))).toEqual(rot)
    }
  })
})

describe('camera & transform persistence helpers', () => {
  it('reads/writes single-model cameras in fields["bowerbird-model"].cameras preserving clip notes', () => {
    const fields = { 'bowerbird-model': { clips: { idle: { title: '待机' } } } }
    const cam = { projection: 'persp' as const, position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 40 }
    const ns = withModelCamera(fields, 'hero', cam)!
    expect(ns.clips).toEqual({ idle: { title: '待机' } })
    expect(modelCameras({ 'bowerbird-model': ns }, true)).toEqual({ hero: cam })
    const removed = withModelCamera({ 'bowerbird-model': ns }, 'hero', null)!
    expect(removed).toEqual({ clips: { idle: { title: '待机' } } })
    expect(withModelCamera({ 'bowerbird-model': { cameras: { hero: serializeCamera(cam) } } }, 'hero', null)).toBeNull()
  })

  it('updates cameras and item transforms in raw scene JSON cleanly', () => {
    const cam = { projection: 'ortho' as const, position: [4, 4, 4] as [number, number, number], target: [0, 0, 0] as [number, number, number], height: 5 }
    const withCam = withSceneCamera(sample, 'newCam', cam)
    expect(checkScene(withCam).cameras.newCam).toEqual(cam)
    const withoutIso = withSceneCamera(withCam, 'iso', null)
    expect(checkScene(withoutIso).cameras.iso).toBeUndefined()
    const moved = withSceneItemTransform(sample, 0, { position: [2, 0, -1], rotation: [0, 45, 0], scale: [2, 2, 2], visible: false })
    const parsed = checkScene(moved)
    expect(parsed.items[0]).toMatchObject({ position: [2, 0, -1], rotation: [0, 45, 0], scale: [2, 2, 2], visible: false })
    expect((moved.items as Array<Record<string, unknown>>)[0]!.scale).toBe(2)
  })
})

describe('server scene handler', () => {
  it('matches only *.scene.json (not lookdev or ordinary json)', async () => {
    const head = new TextEncoder().encode('{"bowerbird":"scene","version":1,"items":[]}')
    expect(isScenePath('scenes/lake.scene.json')).toBe(true)
    expect(await matchScene({ name: 'lake.scene.json', ext: '.json', size: head.length, bundle: false, head } as never)).toEqual({ format: 'scene', confidence: 1 })
    expect(await matchScene({ name: 'day.lookdev.json', ext: '.json', size: head.length, bundle: false, head } as never)).toBeNull()
    expect(await matchScene({ name: 'export_presets.json', ext: '.json', size: head.length, bundle: false, head } as never)).toBeNull()
    expect(await matchScene({ name: 'bin.scene.json', ext: '.json', size: 4, bundle: false, head: new Uint8Array([0, 1, 2, 3]) } as never)).toBeNull()
  })

  it('produces source relations, tech, badge, summary, and renderInputs', async () => {
    const doc = parseScene(JSON.stringify(sample))
    const read = readScene(sample, 'scenes/lake.scene.json')
    const probe = sceneProbeResult({ scenePath: 'scenes/lake.scene.json', read, raws: () => null })
    expect(probe.badge).toBe(sceneBadge(3))
    expect(probe.tech).toMatchObject({ objects: 6, models: 2, cameras: 2, coordinates: 'gltf', title: '湖边小屋试摆' })
    expect(probe.relations).toEqual([
      { type: 'source', path: 'models/boy.glb', role: 'boy' },
      { type: 'source', path: 'models/boat.glb', role: 'boat' }
    ])
    expect(sceneSummaryText('lake.scene.json', read)).toContain('湖边小屋试摆')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-scene-'))
    const file = path.join(dir, 'lake.scene.json')
    fs.writeFileSync(file, JSON.stringify(sample))
    const h = sceneHandler({
      settings: { get: () => undefined, all: () => ({}) } as never,
      library: { getByPath: async () => null, filePath: async () => null } as never,
      components: () => []
    })
    const inputs = await h.renderInputs!({ path: 'scenes/lake.scene.json', name: 'lake.scene.json', absPath: file, read: async () => fs.readFileSync(file) } as never)
    expect(inputs).toEqual([{ path: 'models/boy.glb' }, { path: 'models/boat.glb' }])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('keeps scene.v2.schema.json aligned with the checker', () => {
    const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../scene.v2.schema.json'), 'utf8'))
    expect(Object.keys(schema.properties)).toEqual(['bowerbird', 'version', 'name', 'coordinates', 'items', 'cameras'])
    expect(Object.keys(schema.properties.items.items.properties)).toEqual(['name', 'file', 'position', 'rotation', 'scale', 'clip', 'visible'])
    expect(Object.keys(schema.$defs.camera.properties)).toEqual(['position', 'target', 'projection', 'fov', 'height', 'near', 'far'])
  })
})
