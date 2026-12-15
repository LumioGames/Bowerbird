/**
 * The creator `blockout` (modeling-plugin.md「设计稿」, ADR-124): from an ID map — a turnaround sheet in flat colours,
 * with a parts list saying which colour is which part, belonging to a design object with a target size — write a
 * model source with one box per part, placed and sized as the sheet measures it. The server only writes the text
 * (ADR-122): it never runs it; the sandbox does, like any other source.
 */
import fs from 'node:fs/promises'
import { jobMessage, LocalizedError, type Creator, type PluginContext, type RegisterRequest } from '@bowerbird/plugin-sdk'
import { joinMessages } from '@bowerbird/schema'
import { PART_NAME_PATTERN, PARTS_NAMESPACE, readPartsList, type PartEntry } from '../../shared/parts.js'
import { measureSheet } from '../../shared/sheet-measure.js'
import { partBoxes } from '../../shared/to-meters.js'
import type { SheetViewKey } from '../../shared/views.js'
import { decodePicture, gridOf, VIEW_NAME } from './read.js'
import { TURNAROUND_ROLE } from './validator.js'

export const BLOCKOUT = 'blockout'
export const ID_MAP_ROLE = 'id-map'

type Boxes = ReturnType<typeof partBoxes>

/* ───────────── the source text ───────────── */

/** The kernel's names this source imports; a part with one of these names gets another variable. */
const KERNEL_NAMES = ['defineModel', 'defineMaterial', 'box', 'at', 'local', 'material', 'assembly']
/**
 * Words a variable cannot be: JavaScript's reserved words, and the three names the sandbox wraps a source in once it
 * is CommonJS (`require`, `module`, `exports`).
 */
const RESERVED = [
  'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in', 'instanceof',
  'interface', 'let', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'arguments', 'eval', 'undefined',
  'require', 'module', 'exports'
]

/** A name in the kernel's object-name shape (lower-case letter first, then lower-case letters, digits, `_`), or ''. */
function identifierOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[^a-z]+/, '').replace(/_+$/, '')
}

/** Hands out names that are not taken: the wanted one, else with `_2`, `_3`… */
class Names {
  private readonly taken: Set<string>
  constructor(taken: Iterable<string>) { this.taken = new Set(taken) }
  take(wanted: string): string {
    let n = wanted
    for (let i = 2; this.taken.has(n); i++) n = `${wanted}_${i}`
    this.taken.add(n)
    return n
  }
}

/** One line of a comment: no line breaks get through. */
const oneLine = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, ' ')
/** A string literal in single quotes. */
const quote = (s: string): string =>
  `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`
/** Whole millimetres. */
const mm = (m: number): number => Math.round(m * 1000)
/** Millimetres as metres with three decimals. */
const metres = (n: number): string => (n / 1000).toFixed(3)
const plain = (m: number): string => String(Math.round(m * 1000) / 1000)
const viewList = (views: readonly SheetViewKey[]): string => views.map(v => VIEW_NAME[v]).join('、')

interface GroupNode { name: string; children: Array<GroupNode | string> }

/**
 * The text of a blockout source. Two comment lines on top (the ID map it came from, the target size); one
 * `defineMaterial` for each material in the list; for each part with a box, a `box` sized to it, an `at` putting it
 * where it was measured and its `material`, sizes and places in metres to three decimals (each face within 0.75 mm of
 * the measured box); parts named with dots go into nested `assembly`s. A view a part could not be measured in is
 * named in a comment on its line; a part without a box is a comment line only. The text runs in the kernel as long as
 * one part has a box and the list's names are as `readPartsList` accepts them.
 */
export function writeBlockout(input: { name: string; idMapPath: string; target: { w: number; h: number; d: number }; parts: PartEntry[]; boxes: ReturnType<typeof partBoxes> }): string {
  const { parts, boxes, target } = input
  const made = parts.filter(p => boxes[p.name]?.box)
  // object names: every segment of every part made; the whole model's assembly takes a name none of them has
  const objects = new Set(made.flatMap(p => p.name.split('.')))
  const modelName = identifierOf(input.name) || 'model'
  const rootName = new Names(objects).take(modelName)
  // variables: parts and groups keep their names where they can, materials come after
  const vars = new Names([...KERNEL_NAMES, ...RESERVED])
  const varOf = new Map<string, string>()          // node path → variable
  for (const p of made) {
    const segs = p.name.split('.')
    segs.forEach((s, k) => { const path = segs.slice(0, k + 1).join('.'); if (!varOf.has(path)) varOf.set(path, vars.take(s)) })
  }
  const materials = [...new Set(parts.flatMap(p => (p.material ? [p.material] : [])))]
  const matVar = new Map(materials.map(m => [m, vars.take(identifierOf(m) || 'mat')]))

  const lines: string[] = []
  lines.push(`// 粗模：由 ID 图 ${oneLine(input.idMapPath)} 量出，每个部件一个方盒`)
  lines.push(`// 目标尺寸：宽 ${plain(target.w)} 米 × 高 ${plain(target.h)} 米 × 深 ${plain(target.d)} 米`)
  const imports = ['defineModel', ...(materials.length ? ['defineMaterial'] : []), 'box', 'at', 'local', ...(materials.length ? ['material'] : []), 'assembly']
  lines.push(`import { ${imports.join(', ')} } from 'bowerbird:modeling'`)
  lines.push('')
  if (materials.length) {
    for (const m of materials) lines.push(`const ${matVar.get(m)} = defineMaterial(${quote(m)})`)
    lines.push('')
  }
  lines.push('export default defineModel({')
  lines.push(`  name: ${quote(modelName)},`)
  lines.push('  build() {')
  for (const p of parts) {
    const entry = boxes[p.name]
    const box = entry?.box
    if (!entry || !box) {
      const why = !entry
        ? `哪一格里都没找到它的颜色 ${p.color}`
        : `只在${viewList(entry.from)}看到，宽、高、深没有都量到${entry.missing.length ? `（${viewList(entry.missing)}量不到）` : ''}`
      lines.push(`    // ${p.name}：${why}，没有生成`)
      continue
    }
    const v = varOf.get(p.name)!
    const leaf = p.name.split('.').pop()!
    const w = Math.max(1, mm(box.max[0] - box.min[0])), d = Math.max(1, mm(box.max[2] - box.min[2]))
    const y = mm(box.min[1]), h = Math.max(1, mm(box.max[1]) - y)
    const x = mm((box.min[0] + box.max[0]) / 2), z = mm((box.min[2] + box.max[2]) / 2)
    const note = entry.missing.length ? ` // ${viewList(entry.missing)}量不到` : ''
    lines.push(`    let ${v} = box(${quote(leaf)}, ${metres(w)}, ${metres(h)}, ${metres(d)})${note}`)
    lines.push(`    ${v} = at(${v}, local(${v}, { x: ${metres(x)}, y: ${metres(y)}, z: ${metres(z)} }))`)
    if (p.material) lines.push(`    material(${v}, ${matVar.get(p.material)})`)
  }
  // the groups, innermost first, then the whole model
  const root: GroupNode = { name: rootName, children: [] }
  const groupAt = new Map<string, GroupNode>([['', root]])
  for (const p of made) {
    const segs = p.name.split('.')
    let parent = root
    for (let k = 0; k < segs.length - 1; k++) {
      const path = segs.slice(0, k + 1).join('.')
      let g = groupAt.get(path)
      if (!g) { g = { name: path, children: [] }; groupAt.set(path, g); parent.children.push(g) }
      parent = g
    }
    parent.children.push(p.name)
  }
  const ref = (c: GroupNode | string) => varOf.get(typeof c === 'string' ? c : c.name)!
  const emit = (g: GroupNode): void => {
    for (const c of g.children) if (typeof c !== 'string') emit(c)
    if (g === root) return
    lines.push(`    const ${varOf.get(g.name)} = assembly(${quote(g.name.split('.').pop()!)}, [${g.children.map(ref).join(', ')}])`)
  }
  emit(root)
  lines.push(`    return assembly(${quote(rootName)}, [${root.children.map(ref).join(', ')}])`)
  lines.push('  },')
  lines.push('})')
  lines.push('')
  return lines.join('\n')
}

/* ───────────── the creator ───────────── */

const stem = (name: string): string => name.replace(/\.[^.]*$/, '') || name
const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

type IdMapDetail = NonNullable<Awaited<ReturnType<PluginContext['library']['get']>>>

/** readPartsList returns Chinese prose only. Explain rejected entries from the data and the accepted list in file order. */
function partsProblemsEn(fields: IdMapDetail['fields'], accepted: PartEntry[]): string {
  const raw = fields[PARTS_NAMESPACE]?.parts
  const show = (v: unknown) => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)
  if (!Array.isArray(raw)) return `Write ${PARTS_NAMESPACE}.parts as a list of { color, name } entries. Received ${show(raw)}.`
  const colors = new Map<string, number>(), names = new Map<string, number>()
  const segments = new Map<string, string>()
  const problems: string[] = []
  for (const [i, item] of raw.entries()) {
    const entry = `Entry ${i + 1}`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      problems.push(`${entry} must have the form { color, name }. Received ${show(item)}.`)
      continue
    }
    const { color, name, material, note } = item
    const next = accepted[names.size]
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
      problems.push(`${entry} has an invalid color “${show(color ?? '')}”. Use # followed by six hexadecimal digits, such as #E53935.`)
    } else if (typeof name !== 'string' || !PART_NAME_PATTERN.test(name)) {
      problems.push(`${entry} has an invalid name “${show(name ?? '')}”. Start with a lowercase letter. Use only lowercase letters, digits and underscores, with dots between levels, as in lid.band.`)
    } else if (material != null && typeof material !== 'string') {
      problems.push(`${entry} (${name}) requires a text material. Received ${show(material)}.`)
    } else if (note != null && typeof note !== 'string') {
      problems.push(`${entry} (${name}) requires a text note. Received ${show(note)}.`)
    } else if (next && next.name === name && next.color === color) {
      colors.set(color.toUpperCase(), i + 1)
      names.set(name, i + 1)
      const parts = name.split('.')
      parts.forEach((segment, k) => segments.set(segment, parts.slice(0, k + 1).join('.')))
    } else if (colors.has(color.toUpperCase())) {
      problems.push(`${entry} (${name}) repeats color ${color} from entry ${colors.get(color.toUpperCase())}. Give each part a unique color.`)
    } else if (names.has(name)) {
      problems.push(`${entry} repeats the name ${name} from entry ${names.get(name)}. Give each part a unique name.`)
    } else {
      const parts = name.split('.')
      for (const [k, segment] of parts.entries()) {
        const path = parts.slice(0, k + 1).join('.')
        const other = segments.get(segment)
        if (other && other !== path) problems.push(`${entry} (${name}) reuses “${segment}” from ${other}. Choose a unique name.`)
        else if (names.has(path)) problems.push(`${entry} (${name}) cannot be nested under part ${path} from entry ${names.get(path)}. Choose another name.`)
        else if (path === name) problems.push(`${entry} (${name}) is already a group and cannot also be a part. Choose another name.`)
        else continue
        break
      }
    }
  }
  return problems.join(' ')
}

/**
 * What the source points at (S3b): the ID map (role `id-map`), the turnaround the ID map was made from when it has one
 * with a grid (role `turnaround`, found as the check's outline rule finds it), and the design object it belongs to.
 * Both source relations are written here: once an output names a source relation of its own, the kernel no longer
 * adds the run's inputs as source relations (`registerFromPlugin`, `isMakingRelation`).
 */
async function relationsOf(ctx: Pick<PluginContext, 'library'>, idMap: IdMapDetail, design: string): Promise<NonNullable<RegisterRequest['relations']>> {
  const out: NonNullable<RegisterRequest['relations']> = [{ type: 'source', to: idMap.id, role: ID_MAP_ROLE }]
  const rel = idMap.relations.outgoing.find(r => r.type === 'source' && r.role === TURNAROUND_ROLE)
  if (rel) {
    const sheet = await ctx.library.get(rel.to)
    if (sheet?.views) out.push({ type: 'source', to: sheet.id, role: TURNAROUND_ROLE })
  }
  out.push({ type: 'belongs', to: design })
  return out
}
const dirOf = (path: string): string => { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i) }

export function blockoutCreator(ctx: Pick<PluginContext, 'library'>): Creator {
  return {
    id: BLOCKOUT,
    displayName: '粗模',
    inputs: [{ role: ID_MAP_ROLE, formats: ['image'], views: true, required: true }],
    params: {
      type: 'object',
      properties: {
        name: { type: 'string', title: '名字', description: '生成的模型源叫「名字.model.ts」；不填就用设计对象的文件名' }
      }
    },
    async run(request, job) {
      const input = request.inputs.find(i => i.role === ID_MAP_ROLE)
      if (!input) throw new LocalizedError(jobMessage('没有给 ID 图', { en: 'Provide an ID map.' }))
      const idMap = await ctx.library.get(input.asset.id)
      if (!idMap) throw new LocalizedError(jobMessage(`资产库里找不到 ID 图 ${input.asset.path}`, { en: `Could not find the ID map ${input.asset.path} in the library.` }))
      const size = idMap.targetSize
      if (!size) throw new LocalizedError(jobMessage('ID 图所属的设计对象没有写目标尺寸', {
        en: 'The design object this ID map belongs to has no target size.'
      }))
      const list = readPartsList(idMap.fields)
      if (!list.parts.length && !list.problems.length) {
        throw new LocalizedError(jobMessage(`${idMap.name} 没有部件清单：在它的 bowerbird-modeling.parts 里写上每种颜色是哪个部件`, {
          en: `${idMap.name} has no parts list. In bowerbird-modeling.parts, specify which part each color represents.`
        }))
      }
      if (list.problems.length) throw new LocalizedError(jobMessage(`${idMap.name} 的部件清单有问题：${list.problems.join('；')}`, {
        en: `The parts list for ${idMap.name} has errors. ${partsProblemsEn(idMap.fields, list.parts)}`
      }))
      if (!idMap.views) throw new LocalizedError(jobMessage('这张图没有标四视图的格子', { en: 'This image has no turnaround grid marked.' }))

      const given = (request.params as { name?: unknown } | null | undefined)?.name
      const design = await ctx.library.get(size.from)
      const name = typeof given === 'string' && given.trim() ? given.trim() : stem(design?.name ?? idMap.name)
      if (/[/\\]/.test(name)) throw new LocalizedError(jobMessage(
        `名字「${name}」里不能有斜杠：只写文件名，放在哪个文件夹由「文件夹」决定`,
        { en: `“${name}” cannot contain slashes. Enter only the file name and choose the folder under “Folder”.` }
      ))

      job.progress(0.2, jobMessage(`正在量 ${idMap.name}`, { en: `Measuring ${idMap.name}` }))
      const file = await ctx.library.filePath(idMap.id)
      if (!file) throw new LocalizedError(jobMessage(`读不到 ID 图的文件 ${idMap.path}`, { en: `Could not read the ID map file ${idMap.path}.` }))
      const picture = await decodePicture(new Uint8Array(await fs.readFile(file)))
      const boxes = partBoxes(measureSheet(picture, gridOf(idMap.views), list.parts), size)
      const made = list.parts.filter(p => boxes[p.name]?.box)
      if (!made.length) {
        const where = joinMessages(list.parts.map(p => {
          const b = boxes[p.name]
          return jobMessage(`${p.name}（${b ? `只在${viewList(b.from)}看到` : '哪一格都没找到'}）`, {
            en: `${p.name} (${b ? `visible only in ${b.from.join(', ')}` : 'not found in any cell'})`
          })
        }), jobMessage('、', { en: ', ' }))
        throw new LocalizedError(jobMessage(
          `${idMap.name} 上没有一个部件的宽、高、深都量到了：${where.source}。每个部件至少要在正面或背面、再加侧面或顶面里看得到`,
          { en: `No part in ${idMap.name} could be measured in all three dimensions. ${where.translations.en}. Each part must be visible in the front or back view and in the side or top view.` }
        ))
      }
      const parts = made.length === 1 ? '1 part' : `${made.length} parts`

      const text = writeBlockout({ name, idMapPath: idMap.path, target: size, parts: list.parts, boxes })
      const data = new TextEncoder().encode(text)
      const relations = await relationsOf(ctx, idMap, size.from)

      // --replace: that model source's content is replaced (same file name, one more version record).
      if (job.replaceAssetId) {
        const target = await ctx.library.get(job.replaceAssetId)
        if (!target || target.format !== 'model-source') throw new LocalizedError(jobMessage(
          `只能替换模型源：${target?.path ?? job.replaceAssetId} 不是`,
          { en: `Only model sources can be replaced. ${target?.path ?? job.replaceAssetId} is not a model source.` }
        ))
        if (!job.replaceAsset) throw new LocalizedError(jobMessage('当前内核版本不支持替换已有资产', {
          en: 'This version of the kernel cannot replace an existing asset.'
        }))
        if (request.dryRun) {
          job.progress(1, jobMessage(`试运行：会替换 ${target.path}，${made.length} 个部件`, { en: `Dry run. Would replace ${target.path} with ${parts}.` }))
          return
        }
        await job.replaceAsset(target.id, { file: { kind: 'bytes', data, name: baseOf(target.path) }, relations })
        job.progress(1, jobMessage(`已替换 ${target.path}：${made.length} 个部件`, { en: `Replaced ${target.path} with ${parts}.` }))
        return
      }

      const fileName = `${name}.model.ts`
      const folder = request.folder ?? dirOf(idMap.path)
      // A blockout never writes over a source that is already there (someone may have worked on it since).
      if (await ctx.library.getByPath(folder ? `${folder}/${fileName}` : fileName)) {
        throw new LocalizedError(jobMessage(`${folder || '根目录'} 里已经有 ${fileName}：换一个名字（参数 name），或用 --replace 替换它`, {
          en: `${fileName} already exists in ${folder || 'the library root'}. Choose another name (parameter name) or use --replace to replace it.`
        }))
      }
      if (request.dryRun) {
        job.progress(1, jobMessage(`试运行：会在 ${folder || '根目录'} 生成 ${fileName}，${made.length} 个部件`, {
          en: `Dry run. Would create ${fileName} in ${folder || 'the library root'} with ${parts}.`
        }))
        return
      }
      await job.register({ file: { kind: 'bytes', data, name: fileName }, folder, relations })
      job.progress(1, jobMessage(`已生成 ${fileName}：${made.length} 个部件`, { en: `Created ${fileName} with ${parts}.` }))
    }
  }
}
