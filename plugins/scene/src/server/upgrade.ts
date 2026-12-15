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
import { jobMessage, LocalizedError, type Action, type ActionReplacement, type AssetInfo } from '@bowerbird/plugin-sdk'
import { formatMessage, joinMessages, messageOf, type LocalizedMessage } from '@bowerbird/schema'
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
  linesEn?: string[]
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

/**
 * describeUpgrade supplies the original lines only. Use the conversion's object and track origins for the
 * English report, so names, paths and properties are always the actual ones in the two files.
 */
function describeUpgradeEn({ read, index, json }: LoadedScene): string[] {
  const lines: string[] = []
  const legacy = json as {
    defaults?: { camera?: string }
    timeline?: { tracks?: Array<{ lookdev?: string; property?: string }>; shots?: Array<{ name: string; set?: Record<string, unknown> }> }
  }
  for (const [path, origin] of read.origins ?? []) {
    const obj = index.get(path)!.object
    switch (origin.kind) {
      case 'volume': {
        const volume = obj.components!.volume!
        if (path !== '画面') lines.push(`A member already uses “画面”. The volume object is named “${path}”.`)
        if (volume.lookdev !== undefined) {
          const n = Object.keys(volume.set ?? {}).length
          lines.push(`The volume component on “${path}” uses “${volume.lookdev}” as its LookDev base.${n ? ` All set entries are kept (${n}).` : ''}`)
        }
        break
      }
      case 'light':
        if (origin.index !== undefined) lines.push(`The light component on “${path}” keeps only the changed fields of lookdev.lights “${origin.id}”.${obj.position ? ' The position moves to the object.' : ''}`)
        break
      case 'item':
        lines.push(`Item “${origin.name}” becomes object “${path}”. The object keeps its transform, visibility and tags. The file field moves to the model component.${obj.components?.animator ? ' An animator component is also attached.' : ''}`)
        if (origin.name && origin.name !== path) lines.push(`“${origin.name}” contains a slash or duplicates a sibling name. The new name is “${path}”.`)
        break
      case 'camera':
        lines.push(`Camera “${origin.name}” becomes object “${path}”. The position moves to the object and the remaining fields to the camera component.`)
        break
      case 'group':
        if (path !== '镜头') lines.push(`A member already uses “镜头”. The camera group is named “${path}”.`)
        lines.push(`All cameras move under the new group object “${path}”.`)
    }
  }
  const shots = legacy.timeline?.shots ?? []
  const carried = new Set<string>()
  for (const [i, origin] of (read.trackOrigins ?? []).entries()) {
    const track = read.doc.timeline!.tracks[i]!
    if (origin.kind === 'shots') {
      const names = origin.shots.map(s => shots[s.index]!.name).join(', ')
      for (const s of origin.shots) carried.add(`${s.index}:${s.path}`)
      lines.push(`Shot set “${origin.shots[0]!.path}” (${names}) becomes step keyframes on “${track.object}”. Each shot sets the value at the start and restores the LookDev value with null at the end.`)
    } else {
      const original = read.origins?.get(track.object)
      const previous = legacy.timeline?.tracks?.[origin.index]
      const source = original?.kind === 'item' || original?.kind === 'camera'
        ? `${original.kind} “${original.name}”${previous?.property ? '.' + previous.property : ''}`
        : `LookDev “${previous?.lookdev}”`
      const target = 'clips' in track ? 'animator clips' : `${track.component ? track.component + '.' : ''}${track.property}`
      lines.push(`The track for ${source} now targets ${target} on “${track.object}”.`)
    }
  }
  for (const [i, shot] of shots.entries()) {
    for (const path of Object.keys(shot.set ?? {})) {
      if (!carried.has(`${i}:${path}`)) lines.push(`Shot “${shot.name}” drops set “${path}”. The LookDev track already overrode it in version 2.`)
    }
  }
  if (shots.some(s => Object.keys(s.set ?? {}).length)) lines.push('As in version 2, shot overrides apply while the shot plays, regardless of which camera renders the scene.')
  if (legacy.defaults?.camera) lines.push(`defaults.camera “${legacy.defaults.camera}” → “${read.doc.defaults!.camera}”`)
  return lines
}

/** Upgrade what the loaded file says; version 3 is skipped. Pure: the kernel writes. */
export function planUpgrade(path: string, s: LoadedScene, ctx: Pick<SceneHandlerContext, 'components'>): UpgradeFile {
  const from = s.read.sourceVersion
  if (from === 3) return { path, fromVersion: 3, status: 'skipped', lines: ['已经是 version 3，不用升级'], linesEn: ['Already at version 3. No upgrade is needed.'] }
  // the first line is「version N → 3」, which the file's heading already says
  const lines = describeUpgrade(s.json as LegacySceneJson, from).slice(1)
  const json = serializeV3(s.read.doc)
  // what is written must read back the same
  const again = readScene(JSON.parse(json), path, { components: ctx.components() })
  if (serializeV3(again.doc) !== json) throw new LocalizedError(jobMessage(
    `${path}：升级后的内容读回来和写出去的不一样，没有升级（这是插件的问题，请报告）`,
    { en: `${path} was not upgraded because the result changed when read back. Please report this plugin issue.` }
  ))
  return { path, fromVersion: from, status: 'preview', lines, linesEn: describeUpgradeEn(s), json }
}

function sizeOf(json: string): LocalizedMessage {
  const bytes = new TextEncoder().encode(json).length
  const lines = json.trimEnd().split('\n').length
  const kb = `${(bytes / 1024).toFixed(1)} KB`
  return jobMessage(`  升级后 ${bytes < 1024 ? `${bytes} 字节` : kb}，${lines} 行`, {
    en: `  After upgrade, ${bytes < 1024 ? `${bytes} bytes` : kb}, ${lines} ${lines === 1 ? 'line' : 'lines'}.`
  })
}

/** Keep both versions of the report together. File contents and paths are data in either language. */
function upgradeReport(files: UpgradeFile[], confirm: boolean, showJson: boolean): LocalizedMessage {
  const out: Array<string | LocalizedMessage> = [confirm
    ? jobMessage('升级到 version 3（每个文件写回的结果在最后）', { en: 'Upgrade to version 3. The write results for each file appear at the end.' })
    : jobMessage(`升级到 version 3（预览，没有写任何文件；勾选「确认写入」再运行才写${showJson ? '' : '；勾选「预览完整内容」看升级后的文件'}）`, {
      en: `Upgrade to version 3 (preview). No files were written. Select “Confirm write” and run again to write the files.${showJson ? '' : ' Select “Preview full contents” to see the upgraded files.'}`
    })]
  const indent = (lines: string[]) => lines.map(l => `  ${l}`).join('\n')
  for (const f of files) {
    const version = `version ${f.fromVersion} → 3`
    const head = f.status === 'write' ? jobMessage(`写回 ${f.path}（${version}）`, { en: `Write ${f.path} (${version})` })
      : f.status === 'preview' ? jobMessage(`${f.path}（${version}）`, { en: `${f.path} (${version})` })
      : f.status === 'skipped' ? jobMessage(`跳过 ${f.path}`, { en: `Skipped ${f.path}` })
      : jobMessage(`失败 ${f.path}`, { en: `Failed to upgrade ${f.path}` })
    out.push(head)
    if (f.lines.length) out.push(jobMessage(indent(f.lines), { en: indent(f.linesEn ?? f.lines) }))
    if (f.json !== undefined && (f.status === 'preview' || f.status === 'write')) out.push(sizeOf(f.json))
    if (f.status === 'preview' && showJson && f.json !== undefined) {
      out.push(jobMessage('  升级后的完整内容：', { en: '  Full upgraded contents' }), f.json.trimEnd().split('\n').map(l => `    ${l}`).join('\n'))
    }
  }
  return joinMessages(out)
}

/** Original report text for callers that consume a string. */
export function upgradeMessage(files: UpgradeFile[], confirm: boolean, showJson = false): string {
  return upgradeReport(files, confirm, showJson).source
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
        if (actx.signal.aborted) throw new LocalizedError(jobMessage('已取消', { en: 'Cancelled.' }))
        try {
          const abs = await ctx.library.filePath(a.id)
          if (!abs) throw new LocalizedError(jobMessage(`${a.path}：找不到文件`, { en: `Could not find the file ${a.path}.` }))
          // read once: what is upgraded and the hash the kernel checks before writing are the same bytes
          const bytes = new Uint8Array(await fs.readFile(abs))
          const ifHash = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
          const s = await loadScene(ctx, { path: a.path, name: a.name, absPath: abs, read: async () => bytes }, sceneText(a.name, bytes))
          const plan = planUpgrade(a.path, s, ctx)
          if (confirm && plan.status === 'preview') {
            replace.push({ id: a.id, data: plan.json!, ifHash,
              note: jobMessage(`升级到 version 3（原来是 version ${plan.fromVersion}）`, { en: `Upgraded from version ${plan.fromVersion} to version 3` })
            })
            plan.status = 'write'
          }
          files.push(plan)
        } catch (e) {
          const error = messageOf(e)
          files.push({ path: a.path, fromVersion: null, status: 'failed', lines: [formatMessage(error)], linesEn: [formatMessage(error, 'en')] })
        }
      }
      const failed = files.filter(f => f.status === 'failed').length
      const message = upgradeReport(files, confirm, showJson)
      if (failed === files.length) throw new LocalizedError(message)
      return { message, ...(replace.length ? { replace } : {}) }
    }
  }
}
