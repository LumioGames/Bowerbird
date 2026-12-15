import { jobMessage, LocalizedError, type Creator } from '@bowerbird/plugin-sdk'
import { serializeV3 } from '../shared/v3/write.js'

const defaultNames = { 'zh-CN': '新场景', en: 'New scene', ja: '新規シーン', ko: '새 씬' }

export const sceneCreator: Creator = {
  id: 'scene',
  displayName: '新建场景',
  inputs: [],
  params: {
    type: 'object',
    properties: { name: { type: 'string', title: '名字', default: defaultNames['zh-CN'] } }
  },
  async run(request, job) {
    const given = (request.params as { name?: unknown } | null)?.name
    const name = (typeof given === 'string' && given.trim()) || defaultNames[request.locale ?? 'zh-CN']
    if (/[/\\]/.test(name)) throw new LocalizedError(jobMessage('场景名字不能包含斜杠或反斜杠', {
      en: 'Scene names cannot contain slashes or backslashes.'
    }))
    if (request.dryRun) return
    const text = serializeV3({
      bowerbird: 'scene', version: 3, name, coordinates: 'gltf',
      defaults: { camera: 'Camera' },
      objects: [
        { name: 'Camera', position: [4, 3, 6], components: { camera: { projection: 'persp', fov: 45, target: [0, 0, 0] } } },
        { name: 'Volume', components: { volume: {} } }
      ]
    })
    await job.register({ folder: request.folder ?? '', file: { kind: 'bytes', name: `${name}.scene.json`, data: new TextEncoder().encode(text) } })
  }
}
