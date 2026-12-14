/**
 * Server-side handler for model sources (`*.model.ts`, modeling-plugin.md「插件怎么分」): claims the file, reads its
 * name, parameters and the other sources and data files it names from the text alone (K3's static reader), reports
 * those as library-path `source` relations, writes the agent summary, and lists what a browser-drawn thumbnail
 * depends on: the sources and data files it names, the run time limit, and the preview look and thumbnail mode
 * (three-kit's render inputs over the model plugin's settings, as for the GLB next to it, ADR-114).
 *
 * The server never runs a model source (ADR-122): the text is only scanned. It is never loaded as a module,
 * evaluated, turned into a function or handed to the vm module; running happens only in the browser's sandbox.
 */
import fs from 'node:fs/promises'
import type { AssetFile, FileRef, FormatHandler, MatchResult, PluginContext, ProbeRelation, ProbeResult, RenderInput, SettingsReader } from '@bowerbird/plugin-sdk'
import { readSourceInfo, resolveSourcePath, type SourceInfo } from '@bowerbird/modeling-kernel/static/read-source'
import { renderInputs as lookRenderInputs } from '@bowerbird/three-kit/server/render-inputs'

export const FORMAT_MODEL_SOURCE = 'model-source'

/** Largest model source read on the server (1 MiB). */
export const MAX_SOURCE_BYTES = 1024 * 1024

const SUFFIX = '.model.ts'

/** The manifest default of `runTimeoutSeconds`, for a settings reader that does not fill defaults in. */
const DEFAULT_RUN_TIMEOUT_SECONDS = 20

/** How many imported sources renderInputs reads at most while following imports. */
const MAX_FOLLOWED_SOURCES = 256

/** Relation roles: an imported source, a data file (base model, texture). */
const ROLE_SOURCE = '引用的源'
const ROLE_FILE = '数据文件'

/** `<name>.model.ts`, as written (a product's name is the source's with `.model.ts` swapped for `.glb`). */
export function isModelSourceName(name: string): boolean {
  return name.endsWith(SUFFIX) && name.length > SUFFIX.length
}

/** Same test as the scene plugin: a UTF-16 byte order mark, or no NUL in the first 8 KiB. */
function looksLikeText(head: Uint8Array): boolean {
  if (head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))) return true
  const n = Math.min(head.length, 8192)
  for (let i = 0; i < n; i++) if (head[i] === 0) return false
  return true
}

const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes)

/** A text file named `*.model.ts`, not a bundle, whose head has an import from the modeling kernel. */
export async function matchModelSource(file: FileRef): Promise<MatchResult | null> {
  if (file.bundle || !isModelSourceName(file.name)) return null
  if (!looksLikeText(file.head)) return null
  if (!readSourceInfo(decode(file.head)).isModelSource) return null
  return { format: FORMAT_MODEL_SOURCE, confidence: 1 }
}

function tooBig(name: string): Error {
  return new Error(`${name} 超过大小上限（${MAX_SOURCE_BYTES} 字节）`)
}

/** A source's bytes as text (UTF-8), refused over the size limit. */
export function sourceText(name: string, bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_SOURCE_BYTES) throw tooBig(name)
  return decode(bytes)
}

/** The whole source as text; from disk, or through `read()` when the file is not there (an older version). */
export async function readSourceText(asset: Pick<AssetFile, 'absPath' | 'name' | 'read'>): Promise<string> {
  let bytes: Uint8Array
  try {
    const st = await fs.stat(asset.absPath)
    if (st.size > MAX_SOURCE_BYTES) throw tooBig(asset.name)
    bytes = new Uint8Array(await fs.readFile(asset.absPath))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') bytes = await asset.read()
    else throw e
  }
  return sourceText(asset.name, bytes)
}

/* ───────────── what a source names ───────────── */

export interface SourceReference {
  /** As written in the source. */
  readonly spec: string
  /** The library path; null when it leaves the library or is not a relative path. */
  readonly path: string | null
  readonly kind: 'source' | 'file'
}

/** The sources a source imports, then the data files it names; each written spec once, in the order written. */
export function sourceReferences(sourcePath: string, info: Pick<SourceInfo, 'imports' | 'files'>): SourceReference[] {
  return [
    ...info.imports.map(spec => ({ spec, path: resolveSourcePath(sourcePath, spec), kind: 'source' as const })),
    ...info.files.map(spec => ({ spec, path: resolveSourcePath(sourcePath, spec), kind: 'file' as const }))
  ]
}

function relationsOf(refs: readonly SourceReference[]): ProbeRelation[] {
  const out: ProbeRelation[] = []
  const seen = new Set<string>()
  for (const r of refs) {
    if (r.path === null || seen.has(r.path)) continue
    seen.add(r.path)
    out.push({ type: 'source', path: r.path, role: r.kind === 'source' ? ROLE_SOURCE : ROLE_FILE })
  }
  return out
}

const paramCount = (info: SourceInfo): number => (info.params ? Object.keys(info.params).length : 0)

/** What the probe reports for a source at library path `sourcePath` with this text. */
export function sourceProbeResult(sourcePath: string, text: string): ProbeResult {
  const info = readSourceInfo(text)
  const params = paramCount(info)
  const result: ProbeResult = {
    tech: { params, imports: info.imports.length, hasModel: info.hasDefaultModel },
    relations: relationsOf(sourceReferences(sourcePath, info)),
    text
  }
  if (!info.hasDefaultModel) result.badge = '只供引用'
  else if (params > 0) result.badge = `${params} 个参数`
  return result
}

/* ───────────── agent summary ───────────── */

/** One line for the name, one per parameter (default and range), one per file it refers to. */
export function sourceSummaryText(sourcePath: string, text: string): string {
  const info = readSourceInfo(text)
  const lines: string[] = []
  if (!info.hasDefaultModel) lines.push('名字：没有默认导出的模型，只供别的源引用')
  else {
    lines.push(`名字：${info.name ?? '不是直接写的字符串，运行后才知道'}`)
    if (info.params === null) lines.push('参数：有的默认值或范围不是直接写的数字，运行后才知道')
    else if (Object.keys(info.params).length === 0) lines.push('参数：没有')
    else for (const [name, p] of Object.entries(info.params)) lines.push(`参数 ${name}：默认 ${p.default}，范围 ${p.min} 到 ${p.max}`)
  }
  const refs = sourceReferences(sourcePath, info)
  if (refs.length === 0) lines.push('引用：没有')
  for (const r of refs) {
    const where = r.path ?? `${r.spec}（在资产库外或写法不对，找不到）`
    lines.push(`${r.kind === 'source' ? ROLE_SOURCE : ROLE_FILE}：${where}`)
  }
  return lines.join('\n')
}

/* ───────────── render inputs ───────────── */

export interface ModelSourceContext {
  /** Reads the sources a source imports, to follow their imports in turn, and the preview look's document. */
  library: PluginContext['library']
  /** This plugin's settings: the run time limit. */
  settings: SettingsReader
  /** The model plugin's library settings (settings.ts): the preview look and thumbnail mode, as for the GLB next to it. */
  modelSettings: SettingsReader
}

function runTimeoutSeconds(settings: SettingsReader): number {
  const v = settings.get<unknown>('runTimeoutSeconds')
  return typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_RUN_TIMEOUT_SECONDS
}

/** The text of the source at a library path; null when it is not in the library, too big or unreadable. */
async function libraryText(library: ModelSourceContext['library'], libPath: string): Promise<string | null> {
  try {
    const a = await library.getByPath(libPath)
    if (!a) return null
    const file = await library.filePath(a.id)
    if (!file) return null
    const st = await fs.stat(file)
    if (!st.isFile() || st.size > MAX_SOURCE_BYTES) return null
    return decode(new Uint8Array(await fs.readFile(file)))
  } catch {
    return null
  }
}

/**
 * Library paths of every source the entry imports, and of the sources those import in turn (each data file
 * resolved against the source that names it), sources first, then data files; each once, the entry left out.
 */
async function referencedPaths(ctx: ModelSourceContext, entryPath: string, entryText: string): Promise<string[]> {
  const sources: string[] = []
  const files: string[] = []
  const seenSources = new Set<string>([entryPath])
  const seenFiles = new Set<string>()
  const queue: Array<{ path: string; text: string | null }> = [{ path: entryPath, text: entryText }]
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!
    const text = at.text ?? await libraryText(ctx.library, at.path)
    if (text === null) continue
    for (const r of sourceReferences(at.path, readSourceInfo(text))) {
      if (r.path === null) continue
      if (r.kind === 'file') {
        if (!seenFiles.has(r.path)) { seenFiles.add(r.path); files.push(r.path) }
        continue
      }
      if (seenSources.has(r.path)) continue
      seenSources.add(r.path)
      sources.push(r.path)
      if (queue.length <= MAX_FOLLOWED_SOURCES) queue.push({ path: r.path, text: null })
    }
  }
  return [...sources, ...files]
}

/* ───────────── the handler ───────────── */

export function modelSourceHandler(ctx: ModelSourceContext): FormatHandler {
  return {
    id: FORMAT_MODEL_SOURCE,
    match: matchModelSource,
    async probe(asset) {
      return sourceProbeResult(asset.path, await readSourceText(asset))
    },
    async summarize(asset) {
      return { text: sourceSummaryText(asset.path, await readSourceText(asset)) }
    },
    async renderInputs(asset): Promise<RenderInput[]> {
      const out: RenderInput[] = []
      try {
        for (const p of await referencedPaths(ctx, asset.path, await readSourceText(asset))) out.push({ path: p })
      } catch { /* too big or unreadable: its own hash is in the cache key */ }
      out.push({ value: `runTimeoutSeconds:${runTimeoutSeconds(ctx.settings)}` })
      // the preview look and thumbnail mode the thumbnail is drawn with (nothing while thumbnails use the studio)
      out.push(...await lookRenderInputs({ settings: ctx.modelSettings, library: ctx.library }, asset.path))
      return out
    }
  }
}
