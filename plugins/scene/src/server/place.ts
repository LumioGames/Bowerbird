import { localizeMessage } from '@bowerbird/schema'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { jobMessage, LocalizedError, type Action } from '@bowerbird/plugin-sdk'
import { modelObjects } from '../shared/model-object.js'
import { FORMAT_SCENE } from '../shared/scene/format.js'
import { indexObjects } from '../shared/v3/paths.js'
import type { SceneDocV3 } from '../shared/v3/types.js'
import { serializeV3 } from '../shared/v3/write.js'
import { MAX_SCENE_BYTES, tooLarge, parseSceneJson, readSceneFile, sceneText, type SceneHandlerContext } from './scene.js'

export function placeAction(ctx: SceneHandlerContext): Action {
  return {
    id: 'place', title: '放进场景…',
    target: { formats: [FORMAT_SCENE], title: '选一个场景' },
    appliesTo: sel => sel.length > 0 && sel.every(a => a.format === 'model'),
    async run(sel, _, { target, signal, locale }) {
      if (!target) throw new LocalizedError(jobMessage('请先选一个场景', { en: 'Choose a scene first.' }))
      const absPath = await ctx.library.filePath(target.id)
      if (!absPath) throw new LocalizedError(jobMessage(`${target.path}：找不到文件`, { en: `Could not find the file ${target.path}.` }))
      if ((await stat(absPath)).size > MAX_SCENE_BYTES) throw tooLarge(target.name)
      const bytes = await readFile(absPath, { signal })
      const json = parseSceneJson(target.path, sceneText(target.name, bytes))
      const read = readSceneFile(json, target.path, { components: ctx.components() })
      if (read.sourceVersion !== 3) throw new LocalizedError(
        jobMessage(`请先把「${target.name}」升级到 version 3`, { en: `Upgrade “${target.name}” to version 3 first.` }), { retryable: false })
      const doc = json as SceneDocV3
      const additions = modelObjects(indexObjects(doc), target.path, sel.map(model => model.path))
      doc.objects.push(...additions)
      const names = additions.map(o => o.name)
      const note = names.length > 3
        ? jobMessage(`放进场景：${names[0]} 等 ${names.length} 个模型`, { en: `Added ${names.length} models to the scene, including ${names[0]}` })
        : jobMessage(`放进场景：${names.join('、')}`, { en: `Added to scene: ${names.join(', ')}` })
      const ifHash = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
      return {
        replace: [{ id: target.id, data: serializeV3(doc), ifHash, note: localizeMessage(note, locale ?? 'zh-CN') }],
        message: jobMessage(`已把 ${sel.length} 个模型放进「${target.name}」`, {
          en: `Added ${sel.length} ${sel.length === 1 ? 'model' : 'models'} to “${target.name}”.`
        })
      }
    }
  }
}
