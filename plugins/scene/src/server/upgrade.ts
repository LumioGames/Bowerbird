/**
 * The upgrade action `bowerbird.scene:upgrade` (scene-plugin.md「升级动作」): version 1 / 2 scene files become version 3
 * in place. Without `confirm` it only says what would change; with `confirm: true` it writes the file (content only: the
 * GUID and the `.bmeta` stay).
 */
import fs from 'node:fs/promises'
import type { Action, AssetInfo } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE } from '../shared/scene/format.js'
import { readScene } from '../shared/read.js'
import { describeUpgrade, type LegacySceneJson } from '../shared/v3/index.js'
import { serializeV3 } from '../shared/v3/write.js'
import { loadScene, type SceneHandlerContext, type LoadedScene } from './scene.js'

export interface UpgradeParams {
  /** Write the files. Absent or false: only list what would change. */
  confirm?: boolean
  /** Write a file even when some shot `set` changes cannot be carried over (the lines say which). Default: such a file is left alone. */
  acceptLoss?: boolean
}

export type UpgradeStatus = 'preview' | 'upgraded' | 'skipped' | 'failed'

export interface UpgradeFile {
  path: string
  fromVersion: 1 | 2 | 3 | null
  status: UpgradeStatus
  /** One line per change (`describeUpgrade`), or why the file is skipped or failed. */
  lines: string[]
  /** The file as it will be written (preview) or was written (upgraded). */
  json?: string
  /** Shot `set` paths that could not be carried over. */
  unresolved?: string[]
}

export const UPGRADE_PARAMS = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: '确认写入', description: '不勾选只列出每个文件会怎么变，不写任何文件；勾选后写回文件（GUID 和 .bmeta 不变）', default: false },
    acceptLoss: { type: 'boolean', title: '带不过去的也写', description: '有些分镜的 set 底子里没有值、变回去的那一帧写不出来，这样的文件默认不写；勾选后照写，这几项不带过去', default: false }
  }
} as const

/** Upgrade what the loaded file says; version 3 is skipped. Pure apart from the writing the caller does. */
export function planUpgrade(path: string, s: LoadedScene, ctx: Pick<SceneHandlerContext, 'components'>): UpgradeFile {
  const from = s.read.sourceVersion
  if (from === 3) return { path, fromVersion: 3, status: 'skipped', lines: ['已经是 version 3，不用升级'] }
  const lines = describeUpgrade(s.json as LegacySceneJson, from, { baseValue: s.baseValue })
  const json = serializeV3(s.read.doc)
  // what is written must read back the same
  const again = readScene(JSON.parse(json), path, { components: ctx.components() })
  if (serializeV3(again.doc) !== json) throw new Error(`${path}：升级后的内容读回来和写出去的不一样，没有升级（这是插件的问题，请报告）`)
  return { path, fromVersion: from, status: 'preview', lines, json, ...(s.read.unresolved.length ? { unresolved: s.read.unresolved } : {}) }
}

/** The report text of a run (what the action returns as its message). */
export function upgradeMessage(files: UpgradeFile[], confirm: boolean): string {
  const out: string[] = [confirm ? '升级到 version 3' : '升级到 version 3（预览，没有写任何文件；勾选「确认写入」再运行才写）']
  for (const f of files) {
    const head = f.status === 'upgraded' ? `已升级 ${f.path}（version ${f.fromVersion} → 3）`
      : f.status === 'preview' ? `${f.path}（version ${f.fromVersion} → 3）`
      : f.status === 'skipped' ? `跳过 ${f.path}`
      : `失败 ${f.path}`
    out.push(head)
    for (const l of f.lines) out.push(`  ${l}`)
    if (f.status === 'preview' && f.json !== undefined) out.push('  升级后的完整内容：', ...f.json.trimEnd().split('\n').map(l => `    ${l}`))
  }
  return out.join('\n')
}

export function upgradeAction(ctx: SceneHandlerContext & { library: SceneHandlerContext['library'] }): Action {
  return {
    id: 'upgrade',
    title: '升级到 version 3',
    params: UPGRADE_PARAMS as unknown as Record<string, unknown>,
    appliesTo: (sel: AssetInfo[]) => sel.length > 0 && sel.every(a => a.format === FORMAT_SCENE && !(a.flags ?? []).includes('missing')),
    async run(sel, raw, actx) {
      const params = (raw && typeof raw === 'object' ? raw : {}) as UpgradeParams
      const confirm = params.confirm === true
      const files: UpgradeFile[] = []
      for (const a of sel) {
        if (actx.signal.aborted) throw new Error('已取消')
        try {
          const abs = await ctx.library.filePath(a.id)
          if (!abs) throw new Error(`${a.path}：找不到文件`)
          const s = await loadScene(ctx, { path: a.path, name: a.name, absPath: abs, read: async () => new Uint8Array(await fs.readFile(abs)) })
          const plan = planUpgrade(a.path, s, ctx)
          if (confirm && plan.status === 'preview') {
            if (plan.unresolved?.length && params.acceptLoss !== true) {
              plan.status = 'skipped'
              plan.lines = [...plan.lines, `没有写：有 ${plan.unresolved.length} 项带不过去（${plan.unresolved.join('、')}），确认过可以丢掉就勾选「带不过去的也写」`]
              delete plan.json
            } else {
              await fs.writeFile(abs, plan.json!, 'utf8')
              plan.status = 'upgraded'
              actx.log.info('scene upgraded to version 3', { path: a.path, from: plan.fromVersion })
            }
          }
          files.push(plan)
        } catch (e) {
          files.push({ path: a.path, fromVersion: null, status: 'failed', lines: [(e as Error).message] })
        }
      }
      const failed = files.filter(f => f.status === 'failed').length
      if (failed === files.length) throw new Error(upgradeMessage(files, confirm))
      return { message: upgradeMessage(files, confirm) }
    }
  }
}
