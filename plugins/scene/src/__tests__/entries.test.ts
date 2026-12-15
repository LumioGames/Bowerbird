import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { sceneCreator } from '../server/creator'
import { readScene } from '../shared/read'
import { indexObjects } from '../shared/v3/paths'
import { createSceneRuntime } from '../web/runtime/index'
import { SceneFile, modelObject } from '../web/viewer/writer'

// Use the workspace's installed JSON Schema 2020 validator (pnpm hoists it for Fastify).
const req = createRequire(import.meta.url)
const Ajv = req(req.resolve('ajv/dist/2020', { paths: [resolve(__dirname, '../../../../node_modules/.pnpm'), __dirname] })).default
const validate = new Ajv({ strict: false }).compile(JSON.parse(readFileSync(new URL('../../scene.schema.json', import.meta.url), 'utf8')))
const path = 'shots/新场景.scene.json'

async function create() {
  const register = vi.fn()
  await sceneCreator.run({ inputs: [], params: {}, folder: 'shots' }, { register } as never)
  const [output] = register.mock.calls[0]!
  expect(output.folder).toBe('shots')
  expect(output.file.name).toBe('新场景.scene.json')
  const json = JSON.parse(new TextDecoder().decode(output.file.data))
  expect(validate(json), JSON.stringify(validate.errors)).toBe(true)
  return json
}

it('creates an editable scene with a default camera and global look', async () => {
  const json = await create()
  const { doc } = readScene(json, path)
  const runtime = await createSceneRuntime({ json, file: path }, { shell: null })
  try {
    expect(runtime.cameras()).toHaveProperty('Camera')
  } finally { runtime.dispose() }
  expect(indexObjects(doc).resolve(doc.defaults!.camera!).object.components?.camera).toBeDefined()
  expect(doc.objects.some(o => o.components?.volume)).toBe(true)
})

it('avoids a name collision with the default camera when adding a model', async () => {
  const object = modelObject(indexObjects(await create()), path, 'Camera.glb')
  expect(object.name).toBe('Camera 2')
  expect(object.components?.model?.file).toBe('../Camera.glb')
})

it('writes each pick separately and only undoes the latest addition on an unchanged file', async () => {
  const json = await create()
  const writes: File[] = []
  const shell = { library: { id: 'lib' }, api: { assets: { replaceContent: async (_lib: string, _id: string, file: File) => { writes.push(file) } } } }
  const file = new SceneFile({ shell: shell as never, asset: { id: 's', name: path } }, json, 3, undefined)
  const first = modelObject(indexObjects(json), path, 'models/oak.v2.glb')
  const undoFirst = await file.addModel(first, 'add')
  expect(writes).toHaveLength(1)
  const saved = JSON.parse(await writes[0]!.text())
  expect(validate(saved), JSON.stringify(validate.errors)).toBe(true)
  expect(readScene(saved, path).doc.objects.slice(2)).toMatchObject([
    { name: 'oak.v2', position: [0, 0, 0], components: { model: { file: '../models/oak.v2.glb' } } }
  ])

  const reopened = new SceneFile({ shell: shell as never, asset: { id: 's', name: path } }, saved, 3, undefined)
  const second = modelObject(indexObjects(saved), path, 'shots/oak.v2.fbx')
  const undoSecond = await reopened.addModel(second, 'add')
  expect(writes).toHaveLength(2)
  const latest = JSON.parse(await writes[1]!.text())
  expect(readScene(latest, path).doc.objects.at(-1)).toMatchObject({
    name: 'oak.v2 2', position: [0, 0, 0], components: { model: { file: 'oak.v2.fbx' } }
  })
  expect(await undoFirst(reopened, () => writes[1]!.text())).toBe(false)
  expect(await undoSecond(reopened, async () => 'changed on disk')).toBe(false)
  expect(writes).toHaveLength(2)
  expect(await undoSecond(reopened, () => writes[1]!.text())).toBe(true)
  expect(JSON.parse(await writes[2]!.text())).toEqual(saved)
})

it('uses the caller’s language when the scene name is omitted', async () => {
  const register = vi.fn()
  await sceneCreator.run({ inputs: [], params: {}, locale: 'en' }, { register } as never)
  expect(register.mock.calls[0]![0].file.name).toBe('New scene.scene.json')
})
