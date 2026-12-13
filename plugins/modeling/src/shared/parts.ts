/**
 * The parts list of an ID map (modeling-plugin.md「设计稿」, ADR-124): which flat colour is which part, written in the
 * picture's custom fields as `fields['bowerbird-modeling'].parts`. Read leniently: an entry that is not right is left
 * out and said in `problems` (a Chinese sentence each: which entry, what is wrong, how to write it); nothing throws.
 * Pure: no node, no DOM.
 */

/** One colour of the ID map and the part it stands for. */
export interface PartEntry { color: string; name: string; material?: string; note?: string }

/** The custom-field namespace the list lives in. */
export const PARTS_NAMESPACE = 'bowerbird-modeling'

/**
 * One segment of a part's full name: the kernel's rule for an object name (OBJECT_NAME_PATTERN in the kernel's
 * core/life.ts) — a lower-case letter, then lower-case letters, digits, underscores.
 */
export const PART_SEGMENT = /[a-z][a-z0-9_]*/
/** A part's full name: segments joined by dots, the groups first (`lid.band`). */
export const PART_NAME_PATTERN = new RegExp(`^${PART_SEGMENT.source}(?:\\.${PART_SEGMENT.source})*$`)
const COLOR = /^#[0-9A-Fa-f]{6}$/

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const shown = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v))

/** An optional text field: absent, null or blank is none; anything but text is a problem. */
function optionalText(v: unknown): { ok: true; value?: string } | { ok: false } {
  if (v === undefined || v === null) return { ok: true }
  if (typeof v !== 'string') return { ok: false }
  return v.trim() ? { ok: true, value: v } : { ok: true }
}

export function readPartsList(fields: unknown): { parts: PartEntry[]; problems: string[] } {
  const parts: PartEntry[] = []
  const problems: string[] = []
  const ns = isRecord(fields) ? fields[PARTS_NAMESPACE] : undefined
  const list = isRecord(ns) ? ns.parts : undefined
  if (list === undefined || list === null) return { parts, problems }
  if (!Array.isArray(list)) {
    problems.push(`部件清单（${PARTS_NAMESPACE}.parts）要写成一个列表，每项是 { color, name }，现在是 ${shown(list)}`)
    return { parts, problems }
  }
  const colorAt = new Map<string, number>()   // upper-case colour → 1-based entry it is first used by
  const nameAt = new Map<string, number>()    // full name → entry
  const segmentPath = new Map<string, string>() // a segment → the one node path it names in the model
  const groups = new Set<string>()            // node paths that hold other parts
  list.forEach((item, i) => {
    const n = i + 1
    if (!isRecord(item)) { problems.push(`部件清单第 ${n} 项不是 { color, name } 的写法：${shown(item)}`); return }
    const { color, name } = item
    if (typeof color !== 'string' || !COLOR.test(color)) {
      problems.push(`部件清单第 ${n} 项的颜色「${shown(color ?? '')}」不是 #RRGGBB 的写法：写成 # 加六位十六进制数，如 #E53935`)
      return
    }
    if (typeof name !== 'string' || !PART_NAME_PATTERN.test(name)) {
      problems.push(`部件清单第 ${n} 项的名字「${shown(name ?? '')}」不合格：小写英文字母开头，只用小写英文、数字、下划线，分层用点号，如 lid.band`)
      return
    }
    const material = optionalText(item.material)
    if (!material.ok) { problems.push(`部件清单第 ${n} 项（${name}）的材质要写成文字，现在是 ${shown(item.material)}`); return }
    const note = optionalText(item.note)
    if (!note.ok) { problems.push(`部件清单第 ${n} 项（${name}）的备注要写成文字，现在是 ${shown(item.note)}`); return }
    const sameColor = colorAt.get(color.toUpperCase())
    if (sameColor !== undefined) {
      problems.push(`部件清单第 ${n} 项（${name}）的颜色 ${color} 和第 ${sameColor} 项重复：一个部件一种颜色`)
      return
    }
    const sameName = nameAt.get(name)
    if (sameName !== undefined) {
      problems.push(`部件清单第 ${n} 项的名字 ${name} 和第 ${sameName} 项重复：一个部件一个名字`)
      return
    }
    const clash = modelClash(name, segmentPath, groups, nameAt)
    if (clash) { problems.push(`部件清单第 ${n} 项 ${name}：${clash}`); return }
    // accepted: remember its colour, name, segments and groups
    colorAt.set(color.toUpperCase(), n)
    nameAt.set(name, n)
    const segs = name.split('.')
    segs.forEach((s, k) => {
      const path = segs.slice(0, k + 1).join('.')
      segmentPath.set(s, path)
      if (k < segs.length - 1) groups.add(path)
    })
    parts.push({ color, name, ...(material.value !== undefined ? { material: material.value } : {}), ...(note.value !== undefined ? { note: note.value } : {}) })
  })
  return { parts, problems }
}

/**
 * Why a model cannot hold this name next to the ones accepted before, or null. In a model every object — part or
 * group — has a name of its own, used once (the kernel's CODE-012), and a part holds no other parts: so one segment
 * cannot name two places (`lid.band` and `base.band`), and a part cannot also be a group (`lid` and `lid.band`).
 */
function modelClash(name: string, segmentPath: Map<string, string>, groups: Set<string>, nameAt: Map<string, number>): string | null {
  const segs = name.split('.')
  for (let k = 0; k < segs.length; k++) {
    const path = segs.slice(0, k + 1).join('.')
    const leaf = k === segs.length - 1
    const elsewhere = segmentPath.get(segs[k]!)
    if (elsewhere !== undefined && elsewhere !== path) {
      return `其中的「${segs[k]}」已经是 ${elsewhere} 的名字：模型里每个名字只能用一次，换一个名字`
    }
    if (leaf && groups.has(path)) return `${path} 已经是一组部件的上一层，不能同时是一个部件：换一个名字`
    if (!leaf && nameAt.has(path)) return `${path} 是第 ${nameAt.get(path)} 项的部件，不能再往下分层：换一个名字`
  }
  return null
}
