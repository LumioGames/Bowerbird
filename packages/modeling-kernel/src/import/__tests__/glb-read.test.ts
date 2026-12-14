/**
 * readGlb (import/glb-read.ts): a GLB written by writeGlb read back — nodes, meshes, materials and the image bytes;
 * node matrices from TRS, triangle strips and fans, files without indices or normals, interleaved and normalised
 * accessors, data: buffers; skins and animations marked; compressed files and broken files refused with a sentence;
 * textures whose image cannot come along left out and listed (ADR-130).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuiltModel } from '../../contract.js'
import { IDENTITY } from '../../contract-util.js'
import { ModelingError } from '../../core/error.js'
import { writeGlb } from '../../glb/write.js'
import { readGlb } from '../glb-read.js'
import { PNG_2X2, boxMesh, glbOf, mat, modelOf, packGlb, patchGlb, splitGlb, translate, type Json } from './helpers.js'

function thrown(fn: () => unknown): ModelingError {
  try {
    fn()
  } catch (e) {
    if (e instanceof ModelingError) return e
    throw new Error(`应当抛 ModelingError，实际抛了 ${String(e)}`)
  }
  throw new Error('应当报错，实际没有')
}

function twoParts(): BuiltModel {
  return modelOf(
    [
      { name: 'body', mesh: boxMesh([1, 2, 1], [0, 1, 0]), material: 0, matrix: translate(0.5, 0, -0.25) },
      { name: 'lid', mesh: boxMesh([0.5, 0.1, 0.5]), material: 1, matrix: translate(0, 2.05, 0), parent: 0 },
      { name: 'empty', mesh: null }
    ],
    {
      root: 'crate',
      materials: [mat('wood', { color: '#8a5a2b', roughness: 0.7 }), mat('brass', { color: '#b5a642', roughness: 0.25, metallic: 1, colorImage: 0, normalImage: 0 })],
      images: [{ path: 'tex/a.png', mime: 'image/png', data: PNG_2X2 }]
    }
  )
}

describe('读回 writeGlb 写出的模型', () => {
  const model = twoParts()
  const scene = readGlb(writeGlb(model))

  it('节点树：名字、父节点、矩阵一一对得上', () => {
    expect(scene.nodes.map(n => n.name)).toEqual(['crate', 'body', 'lid', 'empty'])
    expect(scene.nodes.map(n => n.parent)).toEqual([null, 0, 1, 0])
    scene.nodes.forEach((n, i) => expect(n.matrix).toEqual([...model.nodes[i]!.matrix]))
  })

  it('网格：位置、法线、UV、下标原样；没有网格的节点没有图元', () => {
    expect(scene.nodes[0]!.primitives).toEqual([])
    expect(scene.nodes[3]!.primitives).toEqual([])
    for (const i of [1, 2]) {
      const want = model.nodes[i]!.mesh!
      const [prim, ...rest] = scene.nodes[i]!.primitives
      expect(rest).toEqual([])
      expect(prim!.positions).toEqual(want.positions)
      expect(prim!.normals).toEqual(want.normals)
      expect(prim!.uvs).toEqual(want.uvs)
      expect(prim!.indices).toEqual(want.indices)
      expect(prim!.indices).toBeInstanceOf(Uint32Array)
    }
  })

  it('材质：名字、底色、粗糙度、金属度、贴图的字节', () => {
    const [body, lid] = [scene.nodes[1]!.primitives[0]!, scene.nodes[2]!.primitives[0]!]
    const wood = scene.materials[body.material!]!
    const brass = scene.materials[lid.material!]!
    expect(wood).toMatchObject({ index: 0, name: 'wood', color: '#8a5a2b', roughness: 0.7, metallic: 0, colorImage: null, normalImage: null })
    expect(brass).toMatchObject({ index: 1, name: 'brass', color: '#b5a642', roughness: 0.25, metallic: 1 })
    expect(brass.colorImage).toEqual({ index: 0, mime: 'image/png', data: PNG_2X2 })
    expect(brass.normalImage).toEqual({ index: 0, mime: 'image/png', data: PNG_2X2 })
    expect(scene.hadSkin).toBe(false)
    expect(scene.hadAnimation).toBe(false)
    expect(scene.lostImages).toEqual([])
  })

  it('底色从线性换回 sRGB：256 级灰度逐级读回原值', () => {
    const colors = Array.from({ length: 256 }, (_, v) => '#' + v.toString(16).padStart(2, '0').repeat(3))
    const m = modelOf(colors.map((_, i) => ({ name: `p${i}`, mesh: boxMesh([1, 1, 1]), material: i })), { materials: colors.map((c, i) => mat(`m${i}`, { color: c })) })
    const s = readGlb(writeGlb(m))
    expect(s.nodes.slice(1).map(n => s.materials[n.primitives[0]!.material!]!.color)).toEqual(colors)
  })

  it('同一个结果：读两次逐字节相同', () => {
    const again = readGlb(writeGlb(model))
    expect(again).toEqual(scene)
  })
})

describe('glTF 的各种写法', () => {
  it('节点用 translation、rotation、scale 写：拼成列主序矩阵 T·R·S', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
      delete json.nodes[1].matrix
      json.nodes[1].translation = [1, 2, 3]
      json.nodes[1].rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2] // 绕 +Y 转 90°
      json.nodes[1].scale = [2, 3, 4]
    })
    const m = readGlb(bytes).nodes[1]!.matrix
    const want = [0, 0, -2, 0, 0, 3, 0, 0, 4, 0, 0, 0, 1, 2, 3, 1]
    m.forEach((v, i) => expect(v, `第 ${i} 个数`).toBeCloseTo(want[i]!, 12))
  })

  it('三角形条带和扇形拆成三角形；没有下标的按顶点顺序', () => {
    const base = glbOf([{ name: 'a' }])
    const strip = readGlb(patchGlb(base, json => { json.meshes[0].primitives[0].mode = 5 })).nodes[1]!.primitives[0]!
    const fan = readGlb(patchGlb(base, json => { json.meshes[0].primitives[0].mode = 6 })).nodes[1]!.primitives[0]!
    const plain = readGlb(patchGlb(base, json => { delete json.meshes[0].primitives[0].indices })).nodes[1]!.primitives[0]!
    const idx = Array.from(readGlb(base).nodes[1]!.primitives[0]!.indices)
    // 36 个下标：条带 34 个三角形、扇形 34 个
    const wantStrip: number[] = []
    for (let i = 0; i + 2 < idx.length; i++) wantStrip.push(...(i % 2 === 0 ? [idx[i]!, idx[i + 1]!, idx[i + 2]!] : [idx[i]!, idx[i + 2]!, idx[i + 1]!]))
    const wantFan: number[] = []
    for (let i = 1; i + 1 < idx.length; i++) wantFan.push(idx[i]!, idx[i + 1]!, idx[0]!)
    expect(Array.from(strip.indices)).toEqual(wantStrip)
    expect(Array.from(fan.indices)).toEqual(wantFan)
    expect(Array.from(plain.indices)).toEqual(Array.from({ length: 24 }, (_, i) => i))
  })

  it('点和线的图元不算网格；没有 NORMAL、TEXCOORD_0 的为 null', () => {
    const base = glbOf([{ name: 'a' }])
    expect(readGlb(patchGlb(base, json => { json.meshes[0].primitives[0].mode = 1 })).nodes[1]!.primitives).toEqual([])
    const bare = readGlb(patchGlb(base, json => {
      delete json.meshes[0].primitives[0].attributes.NORMAL
      delete json.meshes[0].primitives[0].attributes.TEXCOORD_0
    })).nodes[1]!.primitives[0]!
    expect(bare.normals).toBe(null)
    expect(bare.uvs).toBe(null)
    expect(bare.positions.length).toBe(72)
  })

  it('交错存放（byteStride）、归一化的整数 UV、放在 data: 地址里的缓冲区', () => {
    // 两个顶点 + 一个三角形：位置和 UV 交错放在一个缓冲区视图里，UV 是归一化的 unsigned short
    const buf = new ArrayBuffer(3 * 16 + 8)
    const dv = new DataView(buf)
    const pts = [[0, 0, 0], [1, 0, 0], [0, 1, 0]]
    const uv = [[0, 0], [65535, 0], [0, 32768]]
    pts.forEach((p, i) => {
      p.forEach((v, k) => dv.setFloat32(i * 16 + k * 4, v, true))
      dv.setUint16(i * 16 + 12, uv[i]![0]!, true)
      dv.setUint16(i * 16 + 14, uv[i]![1]!, true)
    })
    dv.setUint16(48, 0, true); dv.setUint16(50, 1, true); dv.setUint16(52, 2, true)
    const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)))
    const json = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'tri', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
        { bufferView: 0, byteOffset: 12, componentType: 5123, normalized: true, count: 3, type: 'VEC2' },
        { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48, byteStride: 16 }, { buffer: 0, byteOffset: 48, byteLength: 6 }],
      buffers: [{ byteLength: 56, uri: `data:application/octet-stream;base64,${b64}` }]
    }
    const prim = readGlb(packGlb(json, new Uint8Array(0))).nodes[0]!.primitives[0]!
    expect(Array.from(prim.positions)).toEqual(pts.flat())
    expect(Array.from(prim.uvs!)).toEqual([0, 0, 1, 0, 0, 32768 / 65535].map(v => Math.fround(v)))
    expect(Array.from(prim.indices)).toEqual([0, 1, 2])
  })

  it('稀疏的 accessor：先取底，再按下标盖上', () => {
    const base = glbOf([{ name: 'a' }])
    const { json, bin } = splitGlb(base)
    // 把第 0 个顶点的位置换成 (9, 9, 9)：值和下标追加在 BIN 后面
    const extra = new Uint8Array(16)
    const dv = new DataView(extra.buffer)
    dv.setFloat32(0, 9, true); dv.setFloat32(4, 9, true); dv.setFloat32(8, 9, true)
    dv.setUint16(12, 0, true)
    const at = (bin.length + 3) & ~3
    const all = new Uint8Array(at + 16)
    all.set(bin)
    all.set(extra, at)
    json.buffers[0].byteLength = all.length
    json.bufferViews.push({ buffer: 0, byteOffset: at, byteLength: 12 }, { buffer: 0, byteOffset: at + 12, byteLength: 2 })
    const pos = json.meshes[0].primitives[0].attributes.POSITION
    json.accessors[pos].sparse = { count: 1, indices: { bufferView: json.bufferViews.length - 1, componentType: 5123 }, values: { bufferView: json.bufferViews.length - 2 } }
    const p = readGlb(packGlb(json, all)).nodes[1]!.primitives[0]!.positions
    expect(Array.from(p.subarray(0, 3))).toEqual([9, 9, 9])
    expect(Array.from(p.subarray(3))).toEqual(Array.from(readGlb(base).nodes[1]!.primitives[0]!.positions.subarray(3)))
  })

  it('同一个网格被两个节点用：各自都有它的图元', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }, { name: 'b' }]), json => { json.nodes[2].mesh = json.nodes[1].mesh })
    const s = readGlb(bytes)
    expect(s.nodes[2]!.primitives[0]!.positions).toEqual(s.nodes[1]!.primitives[0]!.positions)
  })

  it('没有 scenes：取没有父节点的节点当根', () => {
    const s = readGlb(patchGlb(glbOf([{ name: 'a' }]), json => { delete json.scenes; delete json.scene }))
    expect(s.nodes.map(n => n.name)).toEqual(['root', 'a'])
  })

  it('材质没写 pbrMetallicRoughness：取 glTF 的默认值（白、粗糙度 1、金属度 1）', () => {
    const s = readGlb(patchGlb(glbOf([{ name: 'a', material: 0 }], { materials: [mat('m')] }), json => { delete json.materials[0].pbrMetallicRoughness }))
    expect(s.materials[0]).toMatchObject({ name: 'm', color: '#ffffff', roughness: 1, metallic: 1 })
  })
})

describe('蒙皮和动画', () => {
  it('有蒙皮、有动画时照读网格，并标出来', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
      json.skins = [{ joints: [0] }]
      json.nodes[1].skin = 0
      json.animations = [{ channels: [], samplers: [] }]
    })
    const s = readGlb(bytes)
    expect(s.hadSkin).toBe(true)
    expect(s.hadAnimation).toBe(true)
    expect(s.nodes[1]!.primitives[0]!.positions.length).toBe(72)
  })
})

describe('读不了的底模', () => {
  const SENTENCE = (ext: string): string => `底模用了压缩（${ext}），先用别的工具解开再导入`

  it('Draco 压缩：报「底模用了压缩（KHR_draco_mesh_compression），先用别的工具解开再导入」', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
      json.extensionsUsed = ['KHR_draco_mesh_compression']
      json.extensionsRequired = ['KHR_draco_mesh_compression']
    })
    const e = thrown(() => readGlb(bytes))
    expect(e.code).toBe('IMPORT-002')
    expect(e.message).toContain(SENTENCE('KHR_draco_mesh_compression'))
  })

  it('meshopt 压缩：只写在缓冲区视图上也认得出', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => { json.bufferViews[0].extensions = { EXT_meshopt_compression: { buffer: 0 } } })
    const e = thrown(() => readGlb(bytes))
    expect(e.code).toBe('IMPORT-002')
    expect(e.message).toContain(SENTENCE('EXT_meshopt_compression'))
  })

  it('不是 GLB、文件不完整、JSON 坏了、下标越界、引用外部文件：IMPORT-001，句子说出哪里不对', () => {
    const good = glbOf([{ name: 'a' }])
    const broken = packGlb({ asset: { version: '2.0' } }, new Uint8Array(0))
    broken.set(new TextEncoder().encode('{bad'), 20)
    const cases: Array<[Uint8Array, string]> = [
      [new TextEncoder().encode('{"asset":{"version":"2.0"}}'), '不是 GLB'],
      [good.subarray(0, good.length - 40), '不完整'],
      [broken, 'JSON'],
      [patchGlb(good, json => { json.accessors[json.meshes[0].primitives[0].indices].count = 9999 }), '越界'],
      [patchGlb(good, json => { json.buffers[0].uri = 'base.bin' }), 'base.bin']
    ]
    for (const [bytes, word] of cases) {
      const e = thrown(() => readGlb(bytes))
      expect(e.code, word).toBe('IMPORT-001')
      expect(e.message, word).toContain(word)
    }
  })

  it('下标指到顶点外面：IMPORT-001', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
      json.accessors[json.meshes[0].primitives[0].attributes.POSITION].count = 3
    })
    expect(thrown(() => readGlb(bytes)).code).toBe('IMPORT-001')
  })

  it('矩阵的单位节点不写 matrix：读成单位矩阵', () => {
    expect(readGlb(glbOf([{ name: 'a' }])).nodes[1]!.matrix).toEqual([...IDENTITY])
  })
})

describe('带不过来的贴图（ADR-130）：不要这张贴图，记进 lostImages', () => {
  /** Two materials sharing one colour map (image 0); the second also uses it as its normal map. */
  const shared = (data: Uint8Array = PNG_2X2): Uint8Array => glbOf([{ name: 'a', material: 0 }, { name: 'b', material: 1 }], {
    materials: [mat('wood', { color: '#8a5a2b', roughness: 0.7, colorImage: 0 }), mat('steel', { metallic: 1, colorImage: 0, normalImage: 0 })],
    images: [{ path: 'a.png', mime: 'image/png', data }]
  })

  it('图片在 GLB 外面：材质没有这张贴图、数值照旧；几处用到同一张也只记一次', () => {
    const scene = readGlb(patchGlb(shared(), json => { delete json.images[0].bufferView; json.images[0].uri = 'tex/a.png' }))
    expect(scene.materials.map(m => [m.name, m.color, m.roughness, m.metallic, m.colorImage, m.normalImage])).toEqual([
      ['wood', '#8a5a2b', 0.7, 0, null, null],
      ['steel', '#8c8c8c', 0.8, 1, null, null]
    ])
    expect(scene.lostImages).toEqual([{ index: 0, uri: 'tex/a.png' }])
  })

  it('图片不是 PNG、JPEG 或 WebP：同样不要，uri 为 null', () => {
    const scene = readGlb(shared(new TextEncoder().encode('KTX2 or so, not a picture we read')))
    expect(scene.materials.map(m => m.colorImage)).toEqual([null, null])
    expect(scene.lostImages).toEqual([{ index: 0, uri: null }])
  })

  it('WebP 的那张在外面、贴图自己的 source 在 GLB 里：用 GLB 里的那张，不记', () => {
    const scene = readGlb(patchGlb(shared(), json => {
      json.images.push({ uri: 'a.webp' })
      json.textures[0].extensions = { EXT_texture_webp: { source: 1 } }
    }))
    expect(scene.materials[0]!.colorImage).toEqual({ index: 0, mime: 'image/png', data: PNG_2X2 })
    expect(scene.lostImages).toEqual([])
  })

  it('只经别的扩展指向图片、那张不是 PNG、JPEG 或 WebP：记那张的下标', () => {
    const scene = readGlb(patchGlb(shared(new TextEncoder().encode('DDS ')), json => {
      json.textures[0] = { extensions: { MSFT_texture_dds: { source: 0 } } }
    }))
    expect(scene.materials[0]!.colorImage).toBe(null)
    expect(scene.lostImages).toEqual([{ index: 0, uri: null }])
  })

  it('贴图一张图片都没指：照旧 IMPORT-001', () => {
    const e = thrown(() => readGlb(patchGlb(shared(), json => { json.textures[0] = {} })))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain('没有指向任何图片')
  })
})

describe('先查再分配：count 写得离谱的 accessor、挂在几个父节点下的节点', () => {
  // 超过一千万个元素的 Float64Array 一律不给：count 没查过就分配时，这里抛的是 RangeError，而不是真去要几个 GB 的内存
  beforeEach(() => {
    const Real = Float64Array
    vi.stubGlobal('Float64Array', new Proxy(Real, {
      construct(target, args: unknown[]) {
        if (typeof args[0] === 'number' && args[0] > 1e7) throw new RangeError(`先分配了 ${args[0]} 个元素的 Float64Array`)
        return Reflect.construct(target, args)
      }
    }))
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const prim = (json: Json): Json => json.meshes[0].primitives[0]

  it('有缓冲区视图的 accessor 的 count 写成 1e9：IMPORT-001，说出第几个 accessor、count 是多少', () => {
    let k = -1
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => { k = prim(json).attributes.POSITION; json.accessors[k].count = 1e9 })
    const e = thrown(() => readGlb(bytes))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain(`第 ${k} 个 accessor`)
    expect(e.message).toContain('1000000000')
  })

  it('没有缓冲区视图的 accessor 的 count 写成 1e9：法线、UV、下标不能比同一图元的顶点多，位置不能比 sparse 里写了的多', () => {
    for (const key of ['NORMAL', 'TEXCOORD_0', 'indices', 'POSITION']) {
      let k = -1
      const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
        const p = prim(json)
        k = key === 'indices' ? p.indices : p.attributes[key]
        delete json.accessors[k].bufferView
        delete json.accessors[k].byteOffset
        json.accessors[k].count = 1e9
      })
      const e = thrown(() => readGlb(bytes))
      expect(e.code, key).toBe('IMPORT-001')
      expect(e.message, key).toContain(`第 ${k} 个 accessor`)
      expect(e.message, key).toContain('1000000000')
    }
  })

  it('没有缓冲区视图、个数不比顶点多的：照 glTF 读成 0', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }]), json => {
      const k = prim(json).attributes.NORMAL
      delete json.accessors[k].bufferView
      delete json.accessors[k].byteOffset
    })
    const p = readGlb(bytes).nodes[1]!.primitives[0]!
    expect(p.normals!.length).toBe(p.positions.length)
    expect(Array.from(p.normals!).every(v => v === 0)).toBe(true)
  })

  it('一个节点挂在两个父节点下：IMPORT-001「底模的第 2 个节点挂在不止一个父节点下」', () => {
    const bytes = patchGlb(glbOf([{ name: 'a' }, { name: 'b' }]), json => { json.nodes[1].children = [2] })
    const e = thrown(() => readGlb(bytes))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain('底模的第 2 个节点挂在不止一个父节点下')
  })

  it('每层的两个孩子是同一个节点、深 30 层：立即报 IMPORT-001，不展开出 2^30 个节点', () => {
    const nodes = Array.from({ length: 31 }, (_, k) => (k < 30 ? { children: [k + 1, k + 1] } : {}))
    const bytes = packGlb({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes }, new Uint8Array(0))
    const e = thrown(() => readGlb(bytes))
    expect(e.code).toBe('IMPORT-001')
    // 先往深处走：第一个被碰到第二次的是最深的第 30 个
    expect(e.message).toContain('底模的第 30 个节点挂在不止一个父节点下')
  })

  it('节点是自己的祖先：照旧报「有环」', () => {
    const e = thrown(() => readGlb(patchGlb(glbOf([{ name: 'a' }]), json => { json.nodes[1].children = [0] })))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain('环')
  })
})

describe('byteStride 照 glTF：是 4 的倍数，不小于一个元素的字节数', () => {
  // 三个顶点的位置（每个 12 个字节）按 stride 隔开放，缓冲区视图正好装得下：只看 stride 本身，不会碰上越界
  const strided = (stride: number): Uint8Array => {
    const length = stride * 2 + 12
    const bin = new Uint8Array((length + 3) & ~3)
    const dv = new DataView(bin.buffer)
    ;[[0, 0, 0], [1, 0, 0], [0, 1, 0]].forEach((p, i) => p.forEach((v, k) => dv.setFloat32(i * stride + k * 4, v, true)))
    return packGlb({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'tri', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: length, byteStride: stride }],
      buffers: [{ byteLength: bin.length }]
    }, bin)
  }

  it('stride 16：照读', () => {
    expect(Array.from(readGlb(strided(16)).nodes[0]!.primitives[0]!.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
  })

  it('stride 8，比一个位置（12 个字节）短：IMPORT-001，说出元素有几个字节、stride 是多少', () => {
    const e = thrown(() => readGlb(strided(8)))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain('12 个字节')
    expect(e.message).toContain('byteStride（8）')
  })

  it('stride 14，不是 4 的倍数：IMPORT-001', () => {
    const e = thrown(() => readGlb(strided(14)))
    expect(e.code).toBe('IMPORT-001')
    expect(e.message).toContain('byteStride 是 14，不是 4 的正整数倍')
  })
})
