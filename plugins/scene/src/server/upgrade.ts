/**
 * The upgrade action `bowerbird.scene:upgrade` (scene-plugin.md「升级动作」): version 1 / 2 scene files become version 3
 * in place. Without `confirm` it only says what would change (a line per change and the size of the result; the
 * whole file with `showJson`); with `confirm: true` it hands the new content to the kernel (`ActionResult.replace`),
 * which commits each file as「替换内容」— the library's write lock, the actor, a version record, the GUID and the
 * `.bmeta` kept — only while the file is still the one the action read (`ifHash`: the hash of the bytes it read). The
 * action itself never writes into the library folder.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { Action, ActionReplacement, AssetInfo } from '@bowerbird/plugin-sdk'
import { FORMAT_SCENE } from '../shared/scene/format.js'
import { readScene } from '../shared/read.js'
import { describeUpgrade, type LegacySceneJson } from '../shared/v3/index.js'
import { serializeV3 } from '../shared/v3/write.js'
import { loadScene, sceneText, type SceneHandlerContext, type LoadedScene } from './scene.js'

export interface UpgradeParams {
  /** Write the files. Absent or false: only list what would change. */
  confirm?: boolean
  /** In the preview, also give each upgraded file in full. */
  showJson?: boolean
}

/** preview: what would change; write: handed to the kernel to write; skipped: version 3 already; failed: not upgraded. */
export type UpgradeStatus = 'preview' | 'write' | 'skipped' | 'failed'

export interface UpgradeFile {
  path: string
  fromVersion: 1 | 2 | 3 | null
  status: UpgradeStatus
  /** One line per change (`describeUpgrade`), or why the file is skipped or failed. */
  lines: string[]
  /** The file as it will be written. */
  json?: string
}

export const UPGRADE_PARAMS = {
  type: 'object',
  properties: {
    confirm: { type: 'boolean', title: '确认写入', description: '不勾选只列出每个文件会怎么变，不写任何文件；勾选后写回文件（GUID 和 .bmeta 不变，留一条版本记录）', default: false },
    showJson: { type: 'boolean', title: '预览完整内容', description: '预览时把升级后的每个文件完整列出来（文件大时很长）', default: false }
  }
} as const

/** Upgrade what the loaded file says; version 3 is skipped. Pure: the kernel writes. */
export function planUpgrade(path: string, s: LoadedScene, ctx: Pick<SceneHandlerContext, 'components'>): UpgradeFile {
  const from = s.read.sourceVersion
  if (from === 3) return { path, fromVersion: 3, status: 'skipped', lines: ['已经是 version 3，不用升级'] }
  // the first line is「version N → 3」, which the file's heading already says
  const lines = describeUpgrade(s.json as LegacySceneJson, from).slice(1)
  const json = serializeV3(s.read.doc)
  // what is written must read back the same
  const again = readScene(JSON.parse(json), path, { components: ctx.components() })
  if (serializeV3(again.doc) !== json) throw new Error(`${path}：升级后的内容读回来和写出去的不一样，没有升级（这是插件的问题，请报告）`)
  return { path, fromVersion: from, status: 'preview', lines, json }
}

const sizeOf = (json: string): string => {
  const bytes = new TextEncoder().encode(json).length
  const lines = json.trimEnd().split('\n').length
  return `升级后 ${bytes < 1024 ? `${bytes} 字节` : `${(bytes / 1024).toFixed(1)} KB`}，${lines} 行`
}

/** The report text of a run (what the action returns as its message; the kernel adds a line per file it wrote). */
export function upgradeMessage(files: UpgradeFile[], confirm: boolean, showJson = false): string {
  const out: string[] = [confirm
    ? '升级到 version 3（每个文件写回的结果在最后）'
    : `升级到 version 3（预览，没有写任何文件；勾选「确认写入」再运行才写${showJson ? '' : '；勾选「预览完整内容」看升级后的文件'}）`]
  for (const f of files) {
    const head = f.status === 'write' ? `写回 ${f.path}（version ${f.fromVersion} → 3）`
      : f.status === 'preview' ? `${f.path}（version ${f.fromVersion} → 3）`
      : f.status === 'skipped' ? `跳过 ${f.path}`
      : `失败 ${f.path}`
    out.push(head)
    for (const l of f.lines) out.push(`  ${l}`)
    if (f.json !== undefined && (f.status === 'preview' || f.status === 'write')) out.push(`  ${sizeOf(f.json)}`)
    if (f.status === 'preview' && showJson && f.json !== undefined) out.push('  升级后的完整内容：', ...f.json.trimEnd().split('\n').map(l => `    ${l}`))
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
      const showJson = params.showJson === true
      const files: UpgradeFile[] = []
      const replace: ActionReplacement[] = []
      for (const a of sel) {
        if (actx.signal.aborted) throw new Error('已取消')
        try {
          const abs = await ctx.library.filePath(a.id)
          if (!abs) throw new Error(`${a.path}：找不到文件`)
          // read once: what is upgraded and the hash the kernel checks before writing are the same bytes
          const bytes = new Uint8Array(await fs.readFile(abs))
          const ifHash = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
          const s = await loadScene(ctx, { path: a.path, name: a.name, absPath: abs, read: async () => bytes }, sceneText(a.name, bytes))
          const plan = planUpgrade(a.path, s, ctx)
          if (confirm && plan.status === 'preview') {
            replace.push({ id: a.id, data: plan.json!, note: `升级到 version 3（原来是 version ${plan.fromVersion}）`, ifHash })
            plan.status = 'write'
          }
          files.push(plan)
        } catch (e) {
          files.push({ path: a.path, fromVersion: null, status: 'failed', lines: [(e as Error).message] })
        }
      }
      const failed = files.filter(f => f.status === 'failed').length
      if (failed === files.length) throw new Error(upgradeMessage(files, confirm, showJson))
      return { message: upgradeMessage(files, confirm, showJson), ...(replace.length ? { replace } : {}) }
    }
  }
}
