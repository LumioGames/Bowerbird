/**
 * ADR-130 through runModel: an assembly whose parts can still be used one by one (what importGlb, scaleTo, dropLoose,
 * mirror, at, copy and rename hand back) is used either whole or taken apart, never both.
 * - Taken apart: once one of its parts is taken by an operation that uses up its inputs, the assembly (and every
 *   assembly around it) can no longer be used whole — handing it to any operation, or returning it from build, is
 *   CODE-010 saying which part was taken where, by which operation.
 * - Used whole: once the assembly is used up, the parts kept from it are used up with it — CODE-010 saying which
 *   assembly was used up where, by which operation.
 * - material, joint, bbox, local, face and copy do not take a part apart.
 * And a base mesh whose texture cannot come along (kept in another file, or not PNG, JPEG or WebP) is still
 * imported: that material has no map, and the run's warnings say so once.
 * The models are written in this file, so `./stool.glb` in them is the library path `stool.glb`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { RunOutcome } from '../../contract.js'
import { partNodes } from '../../contract-util.js'
import type { Assembly, Solid } from '../../types.js'
import {
  assembly, at, bbox, box, copy, defineMaterial, defineModel, dropLoose, importGlb, local, material, mirror, rename, scaleTo
} from '../../index.js'
import { runTable, withRunContext } from '../../core/run-context.js'
import { runModel } from '../../run/run-model.js'
import { PNG_2X2, boxMesh, glbOf, mat, patchGlb } from '../../import/__tests__/helpers.js'

const FILE_PATH = fileURLToPath(import.meta.url)
const FILE = path.basename(FILE_PATH)
const SITES = { prefix: path.dirname(FILE_PATH) + '/', lineOffset: 0 }
const LINES = fs.readFileSync(FILE_PATH, 'utf8').split('\n')

/**
 * The line (from 1) of the only line holding `text` (lines asking for a line are not counted), or, for a marker like
 * `case1-rename`, of the only line ending in `// case1-rename`.
 */
function lineOf(text: string): number {
  const marker = /^case\d+-[A-Za-z]+$/.test(text)
  const found = LINES.flatMap((l, i) => ((marker ? l.trimEnd().endsWith(`// ${text}`) : l.includes(text) && !l.includes('lineOf(')) ? [i + 1] : []))
  if (found.length !== 1) throw new Error(`「${text}」应当正好在一行里，实际 ${found.length} 行`)
  return found[0]!
}

/** Where the marker is, written as the kernel's sentences write a place. */
const at_ = (marker: string): string => `${FILE}:${lineOf(marker)}`

type Ok = Omit<Extract<RunOutcome, { ok: true }>, 'ms'>
type Failed = Omit<Extract<RunOutcome, { ok: false }>, 'ms'>

function run(build: () => unknown, files: Record<string, Uint8Array> = { 'stool.glb': STOOL }) {
  return runModel(defineModel({ name: 'm', build }), { entry: FILE, files, sites: SITES })
}

function ok(outcome: ReturnType<typeof run>): Ok {
  if (!outcome.ok) throw new Error(`应当运行成功，实际报错 ${outcome.error.code}：${outcome.error.message}`)
  return outcome
}

function failed(outcome: ReturnType<typeof run>): Failed {
  if (outcome.ok) throw new Error('应当报错，实际运行成功')
  return outcome
}

const paths = (o: Ok): string[] => partNodes(o.model).map(i => o.model.nodes[i]!.path)

/** A stool: a seat on a leg; parts seat and leg, one material. */
const STOOL = glbOf(
  [
    { name: 'Seat', mesh: boxMesh([0.4, 0.05, 0.4], [0, 0.45, 0]), material: 0 },
    { name: 'Leg', mesh: boxMesh([0.05, 0.45, 0.05], [0, 0.225, 0]), material: 0 }
  ],
  { root: 'Stool', materials: [mat('wood', { color: '#8a5a2b', roughness: 0.7 })] }
)

const SPLIT_FIX = '整件的操作（scaleTo、dropLoose、at、mirror、rename）放在拆开之前做；拆开以后要用哪些部件，用 assembly 重新装起来'
const split = (asm: string, part: string, where: string, op: string): string => `${asm} 已经拆开了：它的部件 ${part} 在 ${where} 被 ${op} 单独用了，${asm} 不能再整件用`
const gone = (part: string, asm: string, where: string, op: string): string => `${part} 是 ${asm} 的部件，${asm} 在 ${where} 被 ${op} 整件用掉了，${part} 跟着用掉了`
const goneFix = (op: string): string => `从 ${op} 返回的新物体的 parts 里取这个部件；要留一份不变的，先 copy(部件, 「新名字」)`

describe('拆开用：取出一个部件以后，装配体不能再整件用', () => {
  it('写法一：rename 取出 seat，再把整件和它一起装：CODE-010，位置是 assembly 那一行', () => {
    const out = failed(run(() => {
      const base = importGlb('base', './stool.glb')
      const top = rename(base.parts[0]!, 'top') // case1-rename
      return assembly('k', [base, top]) // case1-assembly
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(split('base', 'seat', at_('case1-rename'), 'rename'))
    expect(out.error.message).toContain(SPLIT_FIX)
    expect(out.error.site?.file).toBe(FILE)
    expect(out.error.site?.line).toBe(lineOf('case1-assembly'))
  })

  it('写法二：at 一个部件没接返回值，又把整件装起来：CODE-010，句子里是 at', () => {
    const out = failed(run(() => {
      const base = importGlb('base', './stool.glb')
      at(base.parts[0]!, local(base.parts[0]!, { y: 1 })) // case2-at
      return assembly('k', [base]) // case2-assembly
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(split('base', 'seat', at_('case2-at'), 'at'))
    expect(out.error.site?.line).toBe(lineOf('case2-assembly'))
  })

  it('从 build 里直接交回拆开了的装配体：CODE-010，位置是 defineModel 那一行', () => {
    const out = failed(run(() => {
      const base = importGlb('base', './stool.glb')
      rename(base.parts[1]!, 'post') // case4-rename
      return base
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(split('base', 'leg', at_('case4-rename'), 'rename'))
    expect(out.error.message).toContain(SPLIT_FIX)
    expect(out.error.site?.line).toBe(lineOf("defineModel({ name: 'm', build })"))
  })

  it('拆开以后交给不用掉输入的操作（bbox、copy）也报', () => {
    for (const use of ['bbox', 'copy'] as const) {
      const out = failed(run(() => {
        const base = importGlb('base', './stool.glb')
        const top = rename(base.parts[0]!, 'top') // case5-rename
        const f = use === 'bbox' ? bbox(base, '+Y') : copy(base, 'again')
        return assembly('k', [top, at(box('slab', 1, 0.1, 1), f as never)])
      }))
      expect(out.error.code, use).toBe('CODE-010')
      expect(out.error.message, use).toContain(split('base', 'seat', at_('case5-rename'), 'rename'))
    }
  })

  it('同一步里既收整件又收它的部件：CODE-010', () => {
    const out = failed(run(() => {
      const base = importGlb('base', './stool.glb')
      return assembly('k', [base, base.parts[0]!]) // case6-both
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain('base')
    expect(out.error.message).toContain('seat')
    expect(out.error.site?.line).toBe(lineOf('case6-both'))
  })

  it('先后取出两个部件再装起来：不报错，别的部件照常能单独用', () => {
    const out = ok(run(() => {
      const base = importGlb('base', './stool.glb')
      const seat = at(base.parts[0]!, local(base.parts[0]!, { y: 0.1 }))
      const post = rename(base.parts[1]!, 'post')
      return assembly('k', [seat, post])
    }))
    expect(paths(out)).toEqual(['seat', 'post'])
  })

  it('用 assembly 装的装配体 mirror 以后取出一个部件，再用镜像后的整件：CODE-010', () => {
    const out = failed(run(() => {
      const pair = assembly('pair', [box('a', 0.2, 0.2, 0.2), at(box('b', 0.2, 0.2, 0.2), local(box('origin', 0.1, 0.1, 0.1), { x: 1 }))])
      const flipped = mirror(pair, 'x')
      const a = rename(flipped.parts[0] as Solid, 'a_left') // case7-take
      return assembly('k', [flipped, a])
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(split('pair', 'a', at_('case7-take'), 'rename'))
  })

  it('装配体套装配体：scaleTo 以后从里层取一个部件，里层和外层都不能再整件用；外层别的部件照常', () => {
    const nested = (use: 'outer' | 'inner' | 'sibling') => run(() => {
      const inner = assembly('inner', [box('a', 0.2, 0.2, 0.2)])
      const outer = assembly('outer', [inner, at(box('c', 0.2, 0.2, 0.2), local(box('origin', 0.1, 0.1, 0.1), { x: 1 }))])
      const big = scaleTo(outer, { height: 1 })
      const a = rename((big.parts[0] as Assembly).parts[0] as Solid, 'a2') // case8-take
      if (use === 'outer') return assembly('k', [big, a])
      if (use === 'inner') return assembly('k', [big.parts[0]!, a])
      return assembly('k', [big.parts[1]!, a])
    })
    const outer = failed(nested('outer'))
    expect(outer.error.code).toBe('CODE-010')
    expect(outer.error.message).toContain(split('outer', 'a', at_('case8-take'), 'rename'))
    const inner = failed(nested('inner'))
    expect(inner.error.code).toBe('CODE-010')
    expect(inner.error.message).toContain(split('inner', 'a', at_('case8-take'), 'rename'))
    expect(paths(ok(nested('sibling')))).toEqual(['c', 'a2'])
  })

  it('at、copy、rename 整件交回的装配体，部件是它自己的：取出来用的是新的那一个', () => {
    // at 整件以后从新的那一个里取：不报错
    expect(paths(ok(run(() => {
      let base = importGlb('base', './stool.glb')
      base = at(base, local(base, { x: 1 }))
      return assembly('k', [rename(base.parts[0]!, 'top'), base.parts[1]!])
    })))).toEqual(['top', 'leg'])
    // copy 整件，从副本里取：原件照常整件用，副本拆开了
    expect(paths(ok(run(() => {
      const base = importGlb('base', './stool.glb')
      const twin = copy(base, 'twin')
      return assembly('k', [base, rename(twin.parts[0]!, 'top')])
    })))).toEqual(['base.seat', 'base.leg', 'top'])
    const twin = failed(run(() => {
      const base = importGlb('base', './stool.glb')
      const twin = copy(base, 'twin')
      const top = rename(twin.parts[0]!, 'top') // case9-take
      return assembly('k', [base, twin, top])
    }))
    expect(twin.error.code).toBe('CODE-010')
    expect(twin.error.message).toContain(split('twin', 'seat', at_('case9-take'), 'rename'))
    // rename 整件以后从新的那一个里取
    expect(paths(ok(run(() => {
      const base = rename(importGlb('raw', './stool.glb'), 'base')
      return assembly('k', [rename(base.parts[0]!, 'top'), base.parts[1]!])
    })))).toEqual(['top', 'leg'])
  })
})

describe('「谁装着谁」只记在这次运行里', () => {
  it('不在运行里没有表；一次运行记下的，下一次运行看不到', () => {
    expect(runTable('t')).toBeUndefined()
    withRunContext({ entry: FILE, files: {} }, () => { runTable<string, number>('t')!.set('k', 1) })
    withRunContext({ entry: FILE, files: {} }, () => { expect(runTable('t')!.size).toBe(0) })
    expect(runTable('t')).toBeUndefined()
  })

  it('两次运行之间不留状态：拆开报错的那一次之后，同一个进程里照常的写法照常跑通', () => {
    const splitThenWhole = () => {
      const base = importGlb('base', './stool.glb')
      rename(base.parts[0]!, 'top')
      return assembly('k', [base])
    }
    expect(failed(run(splitThenWhole)).error.code).toBe('CODE-010')
    expect(paths(ok(run(() => assembly('k', [importGlb('base', './stool.glb')]))))).toEqual(['base.seat', 'base.leg'])
    expect(failed(run(splitThenWhole)).error.code).toBe('CODE-010')
  })
})

describe('整件用：装配体用掉以后，留着的部件跟着用掉', () => {
  it('写法三：先留着 seat，再 scaleTo 整件，然后用留着的 seat：CODE-010，位置是用它的那一行', () => {
    const out = failed(run(() => {
      let base = importGlb('base', './stool.glb')
      const [seat] = base.parts
      base = scaleTo(base, { height: 0.9 }) // case10-scale
      return assembly('k', [base, rename(seat!, 'old_seat')]) // case10-use
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(gone('seat', 'base', at_('case10-scale'), 'scaleTo'))
    expect(out.error.message).toContain(goneFix('scaleTo'))
    expect(out.error.site?.line).toBe(lineOf('case10-use'))
  })

  it('dropLoose、mirror、at、rename、assembly 整件用掉也一样；不用掉的操作（bbox、material）也报', () => {
    const cases: Array<[string, (base: Assembly) => unknown]> = [
      ['dropLoose', base => dropLoose(base)], // case11-dropLoose
      ['mirror', base => mirror(base, 'x')], // case11-mirror
      ['at', base => at(base, local(base, { x: 1 }))], // case11-at
      ['rename', base => rename(base, 'renamed')], // case11-rename
      ['assembly', base => assembly('holder', [base])] // case11-assembly
    ]
    for (const [op, whole] of cases) {
      const out = failed(run(() => {
        const base = importGlb('base', './stool.glb')
        const [, leg] = base.parts
        const after = whole(base)
        return assembly('k', [after as never, at(box('slab', 1, 0.1, 1), bbox(leg!, '+Y'))])
      }))
      expect(out.error.code, op).toBe('CODE-010')
      expect(out.error.message, op).toContain(gone('leg', 'base', at_(`case11-${op}`), op))
      expect(out.error.message, op).toContain(goneFix(op))
    }
  })

  it('里层的装配体和它的部件也跟着用掉', () => {
    const out = failed(run(() => {
      const outer = scaleTo(assembly('outer', [assembly('inner', [box('a', 0.2, 0.2, 0.2)]), box('c', 0.2, 0.2, 0.2)]), { height: 1 })
      const inner = outer.parts[0] as Assembly
      const a = inner.parts[0] as Solid
      const moved = at(outer, local(outer, { y: 1 })) // case12-whole
      return assembly('k', [moved, rename(a, 'a2')])
    }))
    expect(out.error.code).toBe('CODE-010')
    expect(out.error.message).toContain(gone('a', 'outer', at_('case12-whole'), 'at'))
  })
})

describe('不算拆开：material、copy、bbox、local', () => {
  it('material(base.parts[1], 材质) 以后交回整件：成品里那个部件是新材质', () => {
    const oak = defineMaterial('oak', { color: '#806040' })
    const out = ok(run(() => {
      const base = importGlb('base', './stool.glb')
      material(base.parts[1] as never, oak as never)
      return assembly('k', [base])
    }))
    const m = out.model
    const leg = m.nodes.find(n => n.path === 'base.leg')!
    const seat = m.nodes.find(n => n.path === 'base.seat')!
    expect(m.materials[leg.material!]!.name).toBe('oak')
    expect(m.materials[seat.material!]!.name).toBe('wood')
  })

  it('copy(base.parts[0], \'spare\') 和整件一起装：三个部件，不报错', () => {
    const out = ok(run(() => {
      const base = importGlb('base', './stool.glb')
      const spare = at(copy(base.parts[0]!, 'spare'), local(base.parts[0]!, { y: 1 }))
      return assembly('k', [base, spare])
    }))
    expect(paths(out)).toEqual(['base.seat', 'base.leg', 'spare'])
  })

  it('bbox、local 取部件的框以后，整件照常能用', () => {
    const out = ok(run(() => {
      const base = importGlb('base', './stool.glb')
      const lamp = at(box('lamp', 0.1, 0.1, 0.1), bbox(base.parts[0]!, '+Y'))
      const tag = at(box('tag', 0.1, 0.1, 0.1), local(base.parts[1]!, { x: 0.2 }))
      return assembly('k', [base, lamp, tag])
    }))
    expect(paths(out)).toEqual(['base.seat', 'base.leg', 'lamp', 'tag'])
  })
})

describe('带不过来的贴图只提醒，不拦导入', () => {
  /** The stool with its wood material carrying a colour map (image 0), patched by `edit`. */
  const textured = (edit: (json: Record<string, any>) => void): Uint8Array => // eslint-disable-line @typescript-eslint/no-explicit-any
    patchGlb(
      glbOf(
        [
          { name: 'Seat', mesh: boxMesh([0.4, 0.05, 0.4], [0, 0.45, 0]), material: 0 },
          { name: 'Leg', mesh: boxMesh([0.05, 0.45, 0.05], [0, 0.225, 0]), material: 1 }
        ],
        {
          root: 'Stool',
          materials: [mat('wood', { color: '#8a5a2b', roughness: 0.7, metallic: 0.2, colorImage: 0 }), mat('steel', { metallic: 1, colorImage: 1 })],
          images: [{ path: 'a.png', mime: 'image/png', data: PNG_2X2 }, { path: 'b.png', mime: 'image/png', data: PNG_2X2 }]
        }
      ),
      edit
    )

  it('图片在 GLB 外面的文件里：照常导入，那种材质没有贴图、数值照旧，warnings 里正好一句', () => {
    const bytes = textured(json => {
      delete json.images[0].bufferView
      delete json.images[0].mimeType
      json.images[0].uri = 'seat.png'
    })
    const out = ok(run(() => importGlb('base', './stool.glb'), { 'stool.glb': bytes }))
    expect(out.model.materials).toEqual([
      { name: 'wood', color: '#8a5a2b', roughness: 0.7, metallic: 0.2, colorImage: null, normalImage: null, defined: true },
      { name: 'steel', color: '#8c8c8c', roughness: 0.8, metallic: 1, colorImage: 0, normalImage: null, defined: true }
    ])
    expect(out.model.images.map(i => i.path)).toEqual(['stool.glb#1'])
    expect(out.warnings).toEqual(['底模 stool.glb 的贴图 seat.png 不在 GLB 里，没有带过来'])
  })

  it('同一个底模导入两次：同一张图只记一次', () => {
    const bytes = textured(json => {
      delete json.images[0].bufferView
      json.images[0].uri = 'seat.png'
    })
    const out = ok(run(() => assembly('k', [importGlb('a', './stool.glb'), importGlb('b', './stool.glb')]), { 'stool.glb': bytes }))
    expect(out.warnings).toEqual(['底模 stool.glb 的贴图 seat.png 不在 GLB 里，没有带过来'])
  })

  it('图片不是 PNG、JPEG 或 WebP：照常导入，那种材质没有贴图，warnings 里正好一句', () => {
    const gif = new TextEncoder().encode('GIF89a not really a picture')
    const bytes = patchGlb(
      glbOf([{ name: 'Seat', mesh: boxMesh([0.4, 0.05, 0.4]), material: 0 }], {
        materials: [mat('wood', { color: '#8a5a2b', colorImage: 0 })],
        images: [{ path: 'a.gif', mime: 'image/png', data: gif }]
      }),
      json => { json.images[0].mimeType = 'image/gif' }
    )
    const out = ok(run(() => importGlb('base', './stool.glb'), { 'stool.glb': bytes }))
    expect(out.model.materials.map(m => [m.name, m.color, m.colorImage])).toEqual([['wood', '#8a5a2b', null]])
    expect(out.model.images).toEqual([])
    expect(out.warnings).toEqual(['底模 stool.glb 的第 0 张图片不是 PNG、JPEG 或 WebP，没有带过来'])
  })

  it('网格数据（buffer）在 GLB 外面：照旧 IMPORT-001', () => {
    const bytes = patchGlb(STOOL, json => { json.buffers[0].uri = 'stool.bin' })
    const out = failed(run(() => importGlb('base', './stool.glb'), { 'stool.glb': bytes }))
    expect(out.error.code).toBe('IMPORT-001')
    expect(out.error.message).toContain('stool.bin')
  })

  it('图片的 data: 地址解不出来、图片既没有 bufferView 也没有 uri：照旧 IMPORT-001', () => {
    const cases: Array<[string, (json: Record<string, any>) => void]> = [ // eslint-disable-line @typescript-eslint/no-explicit-any
      ['data:', json => { delete json.images[0].bufferView; json.images[0].uri = 'data:image/png;base64,@@@' }],
      ['没有数据', json => { delete json.images[0].bufferView }]
    ]
    for (const [word, edit] of cases) {
      const out = failed(run(() => importGlb('base', './stool.glb'), { 'stool.glb': textured(edit) }))
      expect(out.error.code, word).toBe('IMPORT-001')
      expect(out.error.message, word).toContain(word)
    }
  })
})
