/**
 * End-to-end real headless-browser WebGL verification for LookDev render primitives, 3D scenes & named cameras (ADR-109):
 *   1. Scene files (`*.scene.json`): multi-model composition, shadows, per-member `shading.rules`,
 *      missing/non-model member errors, automatic `source` relations & `stale-upstream` on member edit.
 *   2. Named cameras (`--param camera=<name>`): scene & single-model `.bmeta` cameras, byte-identical
 *      repeatability, error listing available cameras, conflict with `view`/`projection`, vertical FOV
 *      preservation across aspect ratios.
 *   3. Generic internal render resolution (`resolution`): `height + filter: "nearest"` exact 5×5 blocks &
 *      round-trip, and `scale + filter: "linear"` smooth bilinear scaling.
 *   4. Depth & normal inputs in custom post shaders: edge detection on white sphere in front of an
 *      identical white wall, zero spurious lines on a checkerboard-textured flat plane, skinned animated
 *      character silhouette tracking, and composition with scaled internal resolution.
 *   5. Shader time (`time` input across shading/post/background) + sequence export (`--param frames=N --param fps=M`):
 *      static model time-dependence, deterministic `time=0` default, sequence frames matching individual renders.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHub, type Hub } from '@bowerbird/core'
import { startServer, type RunningServer } from '@bowerbird/server'
import { pngSize } from '@bowerbird/mcp'
import { run, type CliIO } from './program.js'
import { locateAssets } from './locate.js'
import { findBrowser } from './render.js'
// @ts-expect-error — plain JS fixture generator
import { puppetGlb } from '../../../fixtures/scripts/lib/rig.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const sharp = createRequire(path.join(ROOT, 'plugins/image/package.json'))('sharp') as typeof import('sharp')

/* ───────────── minimal valid GLB builders ───────────── */

function pad4(buf: Uint8Array, byte = 0): Uint8Array {
  const r = buf.length % 4
  if (!r) return buf
  const out = new Uint8Array(buf.length + (4 - r))
  out.set(buf)
  out.fill(byte, buf.length)
  return out
}

function packGlb(jsonObj: Record<string, unknown>, binChunks: Uint8Array[]): Uint8Array {
  const paddedBin = pad4(Buffer.concat(binChunks), 0)
  const json = { ...jsonObj, buffers: [{ byteLength: paddedBin.length }] }
  const jsonBytes = pad4(new TextEncoder().encode(JSON.stringify(json)), 0x20)
  const total = 12 + 8 + jsonBytes.length + 8 + paddedBin.length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true) // glTF
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, jsonBytes.length, true)
  dv.setUint32(16, 0x4e4f534a, true) // JSON
  out.set(jsonBytes, 20)
  const bOff = 20 + jsonBytes.length
  dv.setUint32(bOff, paddedBin.length, true)
  dv.setUint32(bOff + 4, 0x004e4942, true) // BIN
  out.set(paddedBin, bOff + 8)
  return out
}

function buildMeshGlb(opts: {
  positions: number[]
  normals: number[]
  uvs: number[]
  indices: number[]
  color: [number, number, number, number]
  matName?: string
  texturePng?: Uint8Array
}): Uint8Array {
  const pos = new Float32Array(opts.positions)
  const nor = new Float32Array(opts.normals)
  const uv = new Float32Array(opts.uvs)
  const idx = new Uint16Array(opts.indices)
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < opts.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, opts.positions[i + k]!)
      max[k] = Math.max(max[k]!, opts.positions[i + k]!)
    }
  }
  const chunks: Uint8Array[] = []
  const views: Array<Record<string, unknown>> = []
  let offset = 0
  const push = (bytes: Uint8Array, target?: number) => {
    const p = pad4(bytes, 0)
    const idxView = views.length
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, ...(target ? { target } : {}) })
    chunks.push(p)
    offset += p.length
    return idxView
  }
  const vPos = push(new Uint8Array(pos.buffer), 34962)
  const vNor = push(new Uint8Array(nor.buffer), 34962)
  const vUv = push(new Uint8Array(uv.buffer), 34962)
  const vIdx = push(new Uint8Array(idx.buffer), 34963)
  let vImg = -1
  if (opts.texturePng) vImg = push(opts.texturePng)

  const mat: Record<string, unknown> = {
    name: opts.matName ?? 'Mat',
    pbrMetallicRoughness: {
      baseColorFactor: opts.color,
      metallicFactor: 0,
      roughnessFactor: 0.9,
      ...(vImg >= 0 ? { baseColorTexture: { index: 0 } } : {})
    }
  }
  const doc: Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [mat],
    bufferViews: views,
    accessors: [
      { bufferView: vPos, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max },
      { bufferView: vNor, componentType: 5126, count: nor.length / 3, type: 'VEC3' },
      { bufferView: vUv, componentType: 5126, count: uv.length / 2, type: 'VEC2' },
      { bufferView: vIdx, componentType: 5123, count: idx.length, type: 'SCALAR' }
    ]
  }
  if (vImg >= 0) {
    doc.images = [{ bufferView: vImg, mimeType: 'image/png' }]
    doc.samplers = [{ magFilter: 9728, minFilter: 9728 }]
    doc.textures = [{ sampler: 0, source: 0 }]
  }
  return packGlb(doc, chunks)
}

function boxGlb(w: number, h: number, d: number, color: [number, number, number, number], matName = 'Box', texturePng?: Uint8Array): Uint8Array {
  const hw = w / 2, hh = h / 2, hd = d / 2
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    { n: [0, 0, 1], v: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]] },
    { n: [0, 0, -1], v: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]] },
    { n: [0, 1, 0], v: [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd]] },
    { n: [0, -1, 0], v: [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd]] },
    { n: [1, 0, 0], v: [[hw, -hh, hd], [hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd]] },
    { n: [-1, 0, 0], v: [[-hw, -hh, -hd], [-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd]] }
  ]
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = []
  faces.forEach((f, fi) => {
    const b = fi * 4
    for (const p of f.v) { positions.push(...p); normals.push(...f.n) }
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1)
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3)
  })
  return buildMeshGlb({ positions, normals, uvs, indices, color, matName, texturePng })
}

function sphereGlb(radius: number, color: [number, number, number, number], matName = 'Sphere', segs = 20): Uint8Array {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = []
  const rings = Math.max(8, Math.floor(segs / 2))
  for (let y = 0; y <= rings; y++) {
    const v = y / rings
    const phi = v * Math.PI
    for (let x = 0; x <= segs; x++) {
      const u = x / segs
      const theta = u * Math.PI * 2
      const nx = Math.sin(phi) * Math.cos(theta)
      const ny = Math.cos(phi)
      const nz = Math.sin(phi) * Math.sin(theta)
      positions.push(nx * radius, ny * radius, nz * radius)
      normals.push(nx, ny, nz)
      uvs.push(u, v)
    }
  }
  const stride = segs + 1
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segs; x++) {
      const a = y * stride + x, b = a + 1, c = a + stride, d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }
  return buildMeshGlb({ positions, normals, uvs, indices, color, matName })
}

async function decodeRgba(pngBytes: Uint8Array): Promise<{ data: Uint8Array; width: number; height: number }> {
  const { data, info } = await sharp(Buffer.from(pngBytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data: new Uint8Array(data), width: info.width, height: info.height }
}

const browser = (() => { try { return findBrowser({ env: process.env }) } catch { return null } })()
const { webDir, pluginsDir } = locateAssets()
const real = browser && webDir && pluginsDir && fs.existsSync(path.join(webDir, 'index.html'))

describe.skipIf(!real)('LookDev render primitives, scenes & cameras (real WebGL via bb render)', () => {
  let tmp: string
  let root: string
  let hub: Hub
  let server: RunningServer
  let libId: string

  const cli = async (args: string[], extra: Partial<CliIO> = {}) => {
    const out: string[] = []
    const err: string[] = []
    const code = await run(args, {
      out: t => out.push(t),
      err: t => err.push(t),
      env: { BOWERBIRD_URL: server.url, ...(process.env.BOWERBIRD_BROWSER ? { BOWERBIRD_BROWSER: process.env.BOWERBIRD_BROWSER } : {}) },
      cwd: tmp,
      fetch: globalThis.fetch.bind(globalThis),
      createHub: async () => { throw new Error('not used') },
      startServer: async () => { throw new Error('not used') },
      runMcpServer: async () => { throw new Error('not used') },
      installSignalHandlers: false,
      ...extra
    })
    const text = out.join('\n')
    let json: any
    try { json = JSON.parse(text) } catch { json = undefined }
    return { code, out: text, err: err.join('\n'), json }
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-pixel3d-'))
    root = path.join(tmp, 'lib')
    fs.mkdirSync(path.join(root, 'models'), { recursive: true })
    fs.mkdirSync(path.join(root, 'scenes'), { recursive: true })
    fs.mkdirSync(path.join(root, 'looks'), { recursive: true })
    fs.mkdirSync(path.join(root, 'notes'), { recursive: true })

    // Checkerboard texture (64x64 high-contrast black/white)
    const cw = 64, ch = 64, rawChecker = Buffer.alloc(cw * ch * 4)
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const white = ((x >> 3) ^ (y >> 3)) & 1
      const v = white ? 245 : 15
      const o = (y * cw + x) * 4
      rawChecker[o] = v; rawChecker[o + 1] = v; rawChecker[o + 2] = v; rawChecker[o + 3] = 255
    }
    const checkerPng = new Uint8Array(await sharp(rawChecker, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer())

    // Models
    fs.writeFileSync(path.join(root, 'models/box-a.glb'), boxGlb(1, 1, 1, [0.9, 0.2, 0.2, 1], 'RedMat'))
    fs.writeFileSync(path.join(root, 'models/box-b.glb'), boxGlb(1, 2, 1, [0.2, 0.3, 0.9, 1], 'BlueMat'))
    fs.writeFileSync(path.join(root, 'models/floor.glb'), boxGlb(12, 0.2, 12, [0.85, 0.85, 0.85, 1], 'FloorMat'))
    fs.writeFileSync(path.join(root, 'models/white-sphere.glb'), sphereGlb(0.7, [1, 1, 1, 1], 'WhiteMat'))
    fs.writeFileSync(path.join(root, 'models/white-wall.glb'), boxGlb(8, 8, 0.2, [1, 1, 1, 1], 'WhiteMat'))
    fs.writeFileSync(path.join(root, 'models/checker-plane.glb'), boxGlb(4, 4, 0.1, [1, 1, 1, 1], 'CheckerMat', checkerPng))
    fs.writeFileSync(path.join(root, 'models/puppet.glb'), puppetGlb({ clips: ['walk_off'] }))
    fs.writeFileSync(path.join(root, 'notes/readme.txt'), 'not a 3d model\n')

    // LookDevs & GLSL shaders (zero Bowerbird identifiers in any GLSL file!)
    fs.writeFileSync(path.join(root, 'looks/res-216-nearest.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Low-Res Nearest 216p',
      space: 'linear',
      resolution: { height: 216, filter: 'nearest' },
      lights: [{ id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2.2, direction: [0.4, -1, -0.3], shadow: true },
        { id: 'sky', type: 'hemisphere', sky: '#FFFFFF', ground: '#667788', strength: 0.9 }],
      shading: { default: { shader: 'pbr' } },
      post: { steps: [{ type: 'exposure', ev: 0 }, { type: 'tonemap', mode: 'aces' }] },
      background: { type: 'color', color: '#203040' }
    }, null, 2))

    fs.writeFileSync(path.join(root, 'looks/res-half-linear.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Half-Scale Linear',
      space: 'linear',
      resolution: { scale: 0.25, filter: 'linear' },
      lights: [{ id: 'sun', type: 'sun', color: '#FFFFFF', strength: 2.2, direction: [0.4, -1, -0.3], shadow: true },
        { id: 'sky', type: 'hemisphere', sky: '#FFFFFF', ground: '#667788', strength: 0.9 }],
      shading: { default: { shader: 'pbr' } },
      post: { steps: [{ type: 'exposure', ev: 0 }, { type: 'tonemap', mode: 'aces' }] },
      background: { type: 'color', color: '#203040' }
    }, null, 2))

    // Outline shader (~25 lines) using depth + normal only (never triggers on albedo pattern)
    fs.writeFileSync(path.join(root, 'looks/outline.glsl'), `
uniform vec3 lineColor;
uniform float depthThreshold;
uniform float normalThreshold;

vec4 outlinePass(sampler2D src, sampler2D depthTex, sampler2D normTex, vec2 uv, vec2 res) {
  vec4 base = texture2D(src, uv);
  vec2 px = 1.0 / max(res, vec2(1.0));
  vec4 dC = texture2D(depthTex, uv);
  vec4 nC = texture2D(normTex, uv);
  if (dC.a < 0.5) return base;
  float edge = 0.0;
  vec2 offs[4];
  offs[0] = vec2(px.x, 0.0);
  offs[1] = vec2(-px.x, 0.0);
  offs[2] = vec2(0.0, px.y);
  offs[3] = vec2(0.0, -px.y);
  for (int i = 0; i < 4; i++) {
    vec4 dN = texture2D(depthTex, uv + offs[i]);
    vec4 nN = texture2D(normTex, uv + offs[i]);
    if (dN.a < 0.5 || abs(dN.r - dC.r) > depthThreshold) edge = 1.0;
    else if (dot(normalize(nC.xyz), normalize(nN.xyz)) < normalThreshold) edge = 1.0;
  }
  return vec4(mix(base.rgb, lineColor, edge), base.a);
}
`)
    fs.writeFileSync(path.join(root, 'looks/outline.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Outline Test',
      space: 'gamma',
      shading: { default: { shader: 'unlit' } },
      post: {
        steps: [
          {
            type: 'shader',
            shader: { file: 'outline.glsl', entry: 'outlinePass', inputs: ['source', 'depth', 'normal', 'uv', 'resolution'], space: 'gamma' },
            params: { lineColor: '#FF0044', depthThreshold: 0.35, normalThreshold: 0.7 }
          }
        ]
      },
      background: { type: 'color', color: '#FFFFFF' }
    }, null, 2))

    fs.writeFileSync(path.join(root, 'looks/outline-lowres.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Outline Low-Res',
      space: 'gamma',
      resolution: { height: 108, filter: 'nearest' },
      shading: { default: { shader: 'unlit' } },
      post: {
        steps: [
          {
            type: 'shader',
            shader: { file: 'outline.glsl', entry: 'outlinePass', inputs: ['source', 'depth', 'normal', 'uv', 'resolution'], space: 'gamma' },
            params: { lineColor: '#FF0044', depthThreshold: 0.35, normalThreshold: 0.7 }
          }
        ]
      },
      background: { type: 'color', color: '#FFFFFF' }
    }, null, 2))

    // Per-member shading rule LookDev + shadow
    fs.writeFileSync(path.join(root, 'looks/tint.glsl'), `
uniform vec3 tintColor;
vec3 tintShade(vec3 albedo, float shadow) {
  return mix(tintColor * 0.25, tintColor, shadow) + albedo * 0.0;
}
`)
    fs.writeFileSync(path.join(root, 'looks/scene-rules.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Scene Rules',
      space: 'gamma',
      lights: [{ id: 'sun', type: 'sun', color: '#FFFFFF', strength: 1.5, direction: [0.6, -1.0, -0.5], shadow: true }],
      shading: {
        default: { shader: { file: 'tint.glsl', entry: 'tintShade', inputs: ['baseColor', 'shadow'], space: 'gamma' }, params: { tintColor: '#CCCCCC' } },
        rules: [
          { match: { file: 'box-a*' }, params: { tintColor: '#22DD44' } },
          { match: { file: 'box-b*' }, params: { tintColor: '#2255EE' } }
        ]
      },
      post: { steps: [] },
      background: { type: 'color', color: '#182028' }
    }, null, 2))

    // Time-varying LookDev (surface + background + post time)
    fs.writeFileSync(path.join(root, 'looks/time-surf.glsl'), `
vec3 timeShade(vec3 albedo, float t) {
  float r = clamp(t, 0.0, 1.0);
  return vec3(r, 0.2, 1.0 - r) + albedo * 0.0;
}
`)
    fs.writeFileSync(path.join(root, 'looks/time-bg.glsl'), `
vec3 timeSky(vec2 uv, float t) {
  return vec3(0.1, clamp(t * 0.5, 0.0, 1.0), 0.2) + uv.x * 0.0;
}
`)
    fs.writeFileSync(path.join(root, 'looks/time.lookdev.json'), JSON.stringify({
      bowerbird: 'lookdev',
      version: 1,
      name: 'Time Test',
      space: 'gamma',
      shading: { default: { shader: { file: 'time-surf.glsl', entry: 'timeShade', inputs: ['baseColor', 'time'], space: 'gamma' } } },
      post: { steps: [] },
      background: { type: 'shader', shader: { file: 'time-bg.glsl', entry: 'timeSky', inputs: ['uv', 'time'], space: 'gamma' } }
    }, null, 2))

    // Scenes
    fs.writeFileSync(path.join(root, 'scenes/lakeside.scene.json'), JSON.stringify({
      bowerbird: 'scene',
      version: 1,
      name: '双模型测试场景',
      coordinates: 'gltf',
      items: [
        { name: 'floor', file: '../models/floor.glb', position: [0, -0.1, 0], scale: 1 },
        { name: 'leftBox', file: '../models/box-a.glb', position: [-1.8, 0.5, 0], rotation: [0, 0, 0], scale: 1 },
        { name: 'rightTall', file: '../models/box-b.glb', position: [1.8, 1.0, 0], rotation: [0, 0, 0], scale: 1 }
      ],
      cameras: {
        lakeside: { projection: 'persp', position: [0, 2.2, 7.5], target: [0, 0.7, 0], fov: 40 },
        topdown: { projection: 'ortho', position: [0, 10, 0.01], target: [0, 0, 0], height: 8 }
      }
    }, null, 2))

    fs.writeFileSync(path.join(root, 'scenes/sphere-wall.scene.json'), JSON.stringify({
      bowerbird: 'scene',
      version: 1,
      name: '白球白墙',
      coordinates: 'gltf',
      items: [
        { name: 'wall', file: '../models/white-wall.glb', position: [0, 0, -1.5] },
        { name: 'sphere', file: '../models/white-sphere.glb', position: [0, 0, 0.5] }
      ],
      cameras: {
        front: { projection: 'persp', position: [0, 0, 4.0], target: [0, 0, 0], fov: 40 }
      }
    }, null, 2))

    fs.writeFileSync(path.join(root, 'scenes/missing-member.scene.json'), JSON.stringify({
      bowerbird: 'scene',
      version: 1,
      items: [
        { name: 'okBox', file: '../models/box-a.glb', position: [0, 0, 0] },
        { name: 'ghostProp', file: '../models/ghost.glb', position: [2, 0, 0] }
      ]
    }, null, 2))

    fs.writeFileSync(path.join(root, 'scenes/bad-member.scene.json'), JSON.stringify({
      bowerbird: 'scene',
      version: 1,
      items: [
        { name: 'textNote', file: '../notes/readme.txt', position: [0, 0, 0] }
      ]
    }, null, 2))

    // a version 2 scene without a look of its own: the second shot's `set` lowers the exposure of the preview look
    // (studio: post.steps[1] is the exposure step); shot s1 on camera a from 1 to 2, s2 on b from 2 to 4, b the default
    fs.writeFileSync(path.join(root, 'scenes/shot-set.scene.json'), JSON.stringify({
      bowerbird: 'scene',
      version: 2,
      coordinates: 'gltf',
      items: [
        { name: 'floor', file: '../models/floor.glb', position: [0, -0.1, 0] },
        { name: 'box', file: '../models/box-a.glb', position: [0, 0.5, 0] }
      ],
      cameras: {
        a: { projection: 'persp', position: [0, 2, 6], target: [0, 0.5, 0], fov: 40 },
        b: { projection: 'persp', position: [6, 2, 0], target: [0, 0.5, 0], fov: 40 }
      },
      defaults: { camera: 'b', time: 0 },
      timeline: {
        duration: 4,
        tracks: [],
        shots: [
          { name: 's1', camera: 'a', from: 1, to: 2 },
          { name: 's2', camera: 'b', from: 2, to: 4, set: { 'post.steps[1].ev': -4 } }
        ]
      }
    }, null, 2))

    hub = await createHub({ home: path.join(tmp, 'home'), builtinPluginDirs: [pluginsDir!], watch: false })
    libId = (await hub.initLibrary(root, '像素3D测试')).id
    const svc = await hub.library(libId)
    await svc.ready?.()
    const ctx = { actor: 'user:test', isLocal: true }
    // Wait until all 5 scenes and models are probed
    for (let i = 0; i < 300; i++) {
      const found = (await svc.search({ limit: 50 }, ctx)).items
      const scenes = found.filter(a => a.format === 'scene')
      const models = found.filter(a => a.format === 'model')
      if (scenes.length === 5 && models.length === 7) break
      await new Promise(r => setTimeout(r, 100))
    }
    // Wait a moment for probe relations to finish persisting
    for (let i = 0; i < 100; i++) {
      const lake = (await svc.search({ q: 'lakeside.scene.json', limit: 5 }, ctx)).items[0]
      if (lake) {
        const d = await svc.get(lake.id, ctx)
        if (d.relations.outgoing.length >= 3) break
      }
      await new Promise(r => setTimeout(r, 100))
    }

    // Save a named camera "hero" on single model box-a.glb (.bmeta fields['bowerbird-model'].cameras)
    const boxA = (await svc.search({ q: 'box-a.glb', limit: 5 }, ctx)).items[0]!
    await svc.patch(boxA.id, {
      fields: {
        'bowerbird-model': {
          cameras: {
            hero: { projection: 'persp', position: [0, 0.5, 4], target: [0, 0, 0], fov: 35 }
          }
        }
      }
    }, ctx)

    server = await startServer({ hub, host: '127.0.0.1', port: 0, defaultLibrary: libId, webDir: webDir!, print: () => undefined })
  }, 120_000)

  afterAll(async () => {
    await server?.close()
    await hub?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('generic resolution: height=216 + filter=nearest yields exact 5x5 blocks, and scale=0.25 + filter=linear smoothly upscales', async () => {
    const outFile = path.join(tmp, 'res216.png')
    const r = await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/res-216-nearest.lookdev.json', '--size', '1920x1080', '--out', outFile])
    expect(r.err).toBe('')
    expect(r.code).toBe(0)
    const png = fs.readFileSync(outFile)
    expect(pngSize(png)).toEqual({ width: 1920, height: 1080 })
    const { data, width, height } = await decodeRgba(png)
    expect(width).toBe(1920)
    expect(height).toBe(1080)

    // Verify EVERY 5x5 block is 100% uniform under filter: "nearest"
    let blockMismatches = 0
    for (let by = 0; by < 216; by++) {
      for (let bx = 0; bx < 384; bx++) {
        const base = ((by * 5) * width + (bx * 5)) * 4
        const r0 = data[base]!, g0 = data[base + 1]!, b0 = data[base + 2]!, a0 = data[base + 3]!
        for (let dy = 0; dy < 5; dy++) {
          for (let dx = 0; dx < 5; dx++) {
            const p = ((by * 5 + dy) * width + (bx * 5 + dx)) * 4
            if (data[p] !== r0 || data[p + 1] !== g0 || data[p + 2] !== b0 || data[p + 3] !== a0) blockMismatches++
          }
        }
      }
    }
    expect(blockMismatches).toBe(0)

    // Nearest-neighbor downscale to 384x216 and upscale back to 1920x1080 must match pixel-for-pixel
    const rt = await sharp(png)
      .resize(384, 216, { kernel: 'nearest' })
      .resize(1920, 1080, { kernel: 'nearest' })
      .ensureAlpha().raw().toBuffer()
    expect(Buffer.compare(Buffer.from(data), rt)).toBe(0)

    // scale=0.25 + filter=linear produces smooth bilinear interpolation (4x4 blocks are NOT flat uniform blocks at edges)
    const linFile = path.join(tmp, 'res-lin.png')
    const rLin = await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/res-half-linear.lookdev.json', '--size', '256x256', '--out', linFile])
    expect(rLin.err).toBe('')
    expect(rLin.code).toBe(0)
    const lin = await decodeRgba(fs.readFileSync(linFile))
    let linBlockDiffs = 0
    for (let by = 0; by < 64; by++) for (let bx = 0; bx < 64; bx++) {
      const base = ((by * 4) * 256 + (bx * 4)) * 4
      for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) {
        const p = ((by * 4 + dy) * 256 + (bx * 4 + dx)) * 4
        if (lin.data[p] !== lin.data[base] || lin.data[p + 1] !== lin.data[base + 1] || lin.data[p + 2] !== lin.data[base + 2]) linBlockDiffs++
      }
    }
    expect(linBlockDiffs).toBeGreaterThan(200)
  }, 120_000)

  it('④ post shader depth & normal: outlines white sphere on white wall, zero spurious lines on checker plane, tracks skinned pose', async () => {
    // 1. White sphere in front of white wall -> crisp outline ring (#FF0044) despite identical white albedo!
    const swOut = path.join(tmp, 'sphere-wall.png')
    const r1 = await cli(['render', 'scenes/sphere-wall.scene.json', '--param', 'lookdev=looks/outline.lookdev.json', '--param', 'camera=front', '--size', '256x256', '--out', swOut])
    expect(r1.err).toBe('')
    expect(r1.code).toBe(0)
    const sw = await decodeRgba(fs.readFileSync(swOut))
    let redOutline = 0, whitePixels = 0
    for (let i = 0; i < sw.data.length; i += 4) {
      const [R, G, B] = [sw.data[i]!, sw.data[i + 1]!, sw.data[i + 2]!]
      if (R > 220 && G < 40 && B < 100) redOutline++
      else if (R > 240 && G > 240 && B > 240) whitePixels++
    }
    expect(redOutline).toBeGreaterThan(80)
    expect(whitePixels).toBeGreaterThan(10000)

    // 2. Checkerboard flat plane viewed head-on -> interior has ZERO spurious red outline pixels
    const chkOut = path.join(tmp, 'checker-plane.png')
    const r2 = await cli(['render', 'models/checker-plane.glb', '--param', 'lookdev=looks/outline.lookdev.json', '--param', 'view=front', '--param', 'projection=ortho', '--size', '256x256', '--out', chkOut])
    expect(r2.err).toBe('')
    expect(r2.code).toBe(0)
    const chk = await decodeRgba(fs.readFileSync(chkOut))
    let interiorOutline = 0, darkTex = 0, lightTex = 0
    // Sample strictly inside the checkerboard plane (center 120x120 box)
    for (let y = 68; y < 188; y++) {
      for (let x = 68; x < 188; x++) {
        const o = (y * chk.width + x) * 4
        const [R, G, B] = [chk.data[o]!, chk.data[o + 1]!, chk.data[o + 2]!]
        if (R > 200 && G < 50) interiorOutline++
        if (R < 40 && G < 40 && B < 40) darkTex++
        if (R > 220 && G > 220 && B > 220) lightTex++
      }
    }
    expect(darkTex).toBeGreaterThan(1000)
    expect(lightTex).toBeGreaterThan(1000)
    expect(interiorOutline).toBe(0)

    // 3. Skinned animated model at t=0 vs t=0.8 (walk_off moves +0.64m right) -> outline shifts cleanly with posed silhouette!
    // Use a fixed saved camera on puppet.glb so framing doesn't recenter the silhouette
    const svc = await hub.library(libId)
    const puppet = (await svc.search({ q: 'puppet.glb', limit: 5 }, { actor: 'user:test', isLocal: true })).items[0]!
    await svc.patch(puppet.id, {
      fields: { 'bowerbird-model': { cameras: { side: { projection: 'ortho', position: [0.4, 0.6, 5], target: [0.4, 0.6, 0], height: 2.2 } } } }
    }, { actor: 'user:test', isLocal: true })

    const p0File = path.join(tmp, 'puppet-t0.png')
    const p1File = path.join(tmp, 'puppet-t1.png')
    const rp0 = await cli(['render', 'models/puppet.glb', '--param', 'lookdev=looks/outline.lookdev.json', '--param', 'camera=side', '--param', 'clip=walk_off', '--param', 'time=0', '--size', '256x256', '--out', p0File])
    const rp1 = await cli(['render', 'models/puppet.glb', '--param', 'lookdev=looks/outline.lookdev.json', '--param', 'camera=side', '--param', 'clip=walk_off', '--param', 'time=0.8', '--size', '256x256', '--out', p1File])
    expect(rp0.err).toBe('')
    expect(rp1.err).toBe('')
    const meanOutlineX = async (file: string) => {
      const img = await decodeRgba(fs.readFileSync(file))
      let sumX = 0, count = 0
      for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
        const o = (y * img.width + x) * 4
        if (img.data[o]! > 220 && img.data[o + 1]! < 40) { sumX += x; count++ }
      }
      return { meanX: count ? sumX / count : 0, count }
    }
    const m0 = await meanOutlineX(p0File)
    const m1 = await meanOutlineX(p1File)
    expect(m0.count).toBeGreaterThan(50)
    expect(m1.count).toBeGreaterThan(50)
    // walk_off shifts puppet +0.64m along +X (to the right in front/side ortho view)
    expect(m1.meanX - m0.meanX).toBeGreaterThan(30)

    // 4. Combined depth/normal post shader + resolution (height=108, filter=nearest at 960x540 -> exact 5x5 blocks!)
    const comboFile = path.join(tmp, 'outline-lowres.png')
    const rc = await cli(['render', 'scenes/sphere-wall.scene.json', '--param', 'lookdev=looks/outline-lowres.lookdev.json', '--param', 'camera=front', '--size', '960x540', '--out', comboFile])
    expect(rc.err).toBe('')
    expect(rc.code).toBe(0)
    const combo = await decodeRgba(fs.readFileSync(comboFile))
    let comboRed = 0, comboBlockErr = 0
    for (let by = 0; by < 108; by++) for (let bx = 0; bx < 192; bx++) {
      const base = ((by * 5) * 960 + (bx * 5)) * 4
      if (combo.data[base]! > 220 && combo.data[base + 1]! < 40) comboRed++
      for (let dy = 0; dy < 5; dy++) for (let dx = 0; dx < 5; dx++) {
        const p = ((by * 5 + dy) * 960 + (bx * 5 + dx)) * 4
        if (combo.data[p] !== combo.data[base] || combo.data[p + 1] !== combo.data[base + 1] || combo.data[p + 2] !== combo.data[base + 2]) comboBlockErr++
      }
    }
    expect(comboRed).toBeGreaterThan(20)
    expect(comboBlockErr).toBe(0)
  }, 120_000)

  it('① & ② scene rendering, per-member shading.rules, shadows, named cameras, errors, and stale-upstream', async () => {
    // 1. Render lakeside scene with per-member shading rules & named camera twice -> byte-identical
    const s1 = path.join(tmp, 'lake-1.png')
    const s2 = path.join(tmp, 'lake-2.png')
    const r1 = await cli(['render', 'scenes/lakeside.scene.json', '--param', 'lookdev=looks/scene-rules.lookdev.json', '--param', 'camera=lakeside', '--size', '640x360', '--out', s1])
    const r2 = await cli(['render', 'scenes/lakeside.scene.json', '--param', 'lookdev=looks/scene-rules.lookdev.json', '--param', 'camera=lakeside', '--size', '640x360', '--out', s2])
    expect(r1.err).toBe('')
    expect(r1.code).toBe(0)
    expect(r2.code).toBe(0)
    const b1 = fs.readFileSync(s1)
    expect(fs.readFileSync(s2).equals(b1)).toBe(true)

    // Verify left half has green-tinted box-a, right half has blue-tinted box-b, and shadow darkened floor pixels exist!
    const img = await decodeRgba(b1)
    let leftGreen = 0, rightBlue = 0, litFloor = 0, shadowedFloor = 0
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const o = (y * img.width + x) * 4
        const [R, G, B] = [img.data[o]!, img.data[o + 1]!, img.data[o + 2]!]
        if (x < img.width / 2 && G > 150 && R < 80 && B < 100) leftGreen++
        if (x > img.width / 2 && B > 150 && R < 80 && G < 120) rightBlue++
        if (Math.abs(R - G) < 8 && Math.abs(G - B) < 8) {
          if (R > 180) litFloor++
          else if (R > 40 && R < 110) shadowedFloor++
        }
      }
    }
    expect(leftGreen).toBeGreaterThan(500)
    expect(rightBlue).toBeGreaterThan(500)
    expect(litFloor).toBeGreaterThan(500)
    expect(shadowedFloor).toBeGreaterThan(200)

    // 2. Named camera on single model works
    const heroOut = path.join(tmp, 'hero.png')
    const rHero = await cli(['render', 'models/box-a.glb', '--param', 'camera=hero', '--size', '128x128', '--out', heroOut])
    expect(rHero.err).toBe('')
    expect(rHero.code).toBe(0)
    expect(pngSize(fs.readFileSync(heroOut))).toEqual({ width: 128, height: 128 })

    // 3. Aspect ratio change preserves vertical FOV (vertical pixel height of box-a at 320x180 equals vertical pixel height at 180x180!)
    const wideFile = path.join(tmp, 'aspect-wide.png')
    const sqFile = path.join(tmp, 'aspect-sq.png')
    await cli(['render', 'scenes/lakeside.scene.json', '--param', 'lookdev=looks/scene-rules.lookdev.json', '--param', 'camera=lakeside', '--size', '320x180', '--out', wideFile])
    await cli(['render', 'scenes/lakeside.scene.json', '--param', 'lookdev=looks/scene-rules.lookdev.json', '--param', 'camera=lakeside', '--size', '180x180', '--out', sqFile])
    const greenHeight = async (file: string) => {
      const im = await decodeRgba(fs.readFileSync(file))
      let minY = im.height, maxY = -1
      for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
        const o = (y * im.width + x) * 4
        if (im.data[o + 1]! > 150 && im.data[o]! < 80) { minY = Math.min(minY, y); maxY = Math.max(maxY, y) }
      }
      return maxY - minY
    }
    expect(Math.abs((await greenHeight(wideFile)) - (await greenHeight(sqFile)))).toBeLessThanOrEqual(1)

    // 4. Missing camera error lists available cameras; camera + view conflicts
    const badCam = await cli(['render', 'scenes/lakeside.scene.json', '--param', 'camera=nope', '--size', '64x64'])
    expect(badCam.code).toBe(1)
    expect(badCam.err).toContain('lakeside')
    expect(badCam.err).toContain('topdown')
    const conflict = await cli(['render', 'scenes/lakeside.scene.json', '--param', 'camera=lakeside', '--param', 'view=front', '--size', '64x64'])
    expect(conflict.code).toBe(1)
    expect(conflict.err).toContain('view')

    // 5. Missing member & non-model member errors name the exact offending member
    const missMember = await cli(['render', 'scenes/missing-member.scene.json', '--size', '64x64'])
    expect(missMember.code).toBe(1)
    expect(missMember.err).toContain('ghostProp')
    expect(missMember.err).toContain('ghost.glb')
    const badMember = await cli(['render', 'scenes/bad-member.scene.json', '--size', '64x64'])
    expect(badMember.code).toBe(1)
    expect(badMember.err).toContain('textNote')

    // 6. Modifying a member model triggers `stale-upstream` in `bb health` for lakeside.scene.json!
    const svc = await hub.library(libId)
    const boxA = (await svc.search({ q: 'box-a.glb', limit: 5 }, { actor: 'user:test', isLocal: true })).items[0]!
    await svc.replaceContent(boxA.id, { name: 'box-a.glb', data: boxGlb(1.1, 1.1, 1.1, [0.9, 0.2, 0.2, 1], 'RedMat') }, 'modified box-a', { actor: 'user:test', isLocal: true })
    const health = await cli(['health', '--type', 'stale-upstream', '--json'])
    expect(health.code).toBe(0)
    const staleAssets = Object.values(health.json.assets as Record<string, { path: string }>).map(a => a.path)
    expect(staleAssets).toContain('scenes/lakeside.scene.json')
  }, 120_000)

  it('a version 2 shot set (scene without a look of its own) applies while the shot plays, through any camera, and nowhere else', async () => {
    const mean = async (args: string[], name: string): Promise<number> => {
      const file = path.join(tmp, `shot-set-${name}.png`)
      const r = await cli(['render', 'scenes/shot-set.scene.json', ...args, '--size', '64x48', '--out', file])
      expect(r.err, name).toBe('')
      expect(r.code, name).toBe(0)
      const { data } = await decodeRgba(fs.readFileSync(file))
      let sum = 0
      for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!
      return sum / (data.length / 4) / 3
    }
    const p = (k: string, v: string) => ['--param', `${k}=${v}`]
    // outside every shot the default camera b draws, without the shot's change (version 2 meaning)
    const outside = await mean(p('time', '0.5'), 'outside')
    const inside = await mean(p('time', '3'), 'inside')
    expect(inside).toBeLessThan(outside * 0.5)
    // camera a asked for: as it is in its own shot, darker during b's shot
    const aOwn = await mean([...p('time', '1.5'), ...p('camera', 'a')], 'a-own')
    const aDuring = await mean([...p('time', '3'), ...p('camera', 'a')], 'a-during')
    expect(aDuring).toBeLessThan(aOwn * 0.5)
    // no camera (`view`): the same
    const vOutside = await mean([...p('time', '0.5'), ...p('view', 'front')], 'view-outside')
    const vDuring = await mean([...p('time', '3'), ...p('view', 'front')], 'view-during')
    expect(vDuring).toBeLessThan(vOutside * 0.5)
    // and camera b asked for outside the shot is the default picture
    expect(await mean([...p('time', '0.5'), ...p('camera', 'b')], 'b-outside')).toBe(outside)
  }, 120_000)

  it('⑤ time input on static model (no clips) + deterministic default + frames/fps sequence export', async () => {
    const tDef = path.join(tmp, 'time-def.png')
    const t0 = path.join(tmp, 'time-0.png')
    const tHalf = path.join(tmp, 'time-half.png')
    const t1a = path.join(tmp, 'time-1a.png')
    const t1b = path.join(tmp, 'time-1b.png')

    expect((await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--size', '64x64', '--out', tDef])).code).toBe(0)
    expect((await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--param', 'time=0', '--size', '64x64', '--out', t0])).code).toBe(0)
    expect((await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--param', 'time=0.5', '--size', '64x64', '--out', tHalf])).code).toBe(0)
    expect((await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--param', 'time=1', '--size', '64x64', '--out', t1a])).code).toBe(0)
    expect((await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--param', 'time=1', '--size', '64x64', '--out', t1b])).code).toBe(0)

    // Default time is 0, repeated renders are byte-identical, t=0 differs clearly from t=1
    expect(fs.readFileSync(tDef).equals(fs.readFileSync(t0))).toBe(true)
    expect(fs.readFileSync(t1a).equals(fs.readFileSync(t1b))).toBe(true)
    expect(fs.readFileSync(t0).equals(fs.readFileSync(t1a))).toBe(false)

    // Check center pixel red/blue swap between t=0 and t=1, and background green increase
    const img0 = await decodeRgba(fs.readFileSync(t0))
    const img1 = await decodeRgba(fs.readFileSync(t1a))
    const mid = (32 * 64 + 32) * 4
    expect(img0.data[mid]!).toBeLessThan(20)
    expect(img0.data[mid + 2]!).toBeGreaterThan(220)
    expect(img1.data[mid]!).toBeGreaterThan(220)
    expect(img1.data[mid + 2]!).toBeLessThan(20)
    // Corner background pixel green rises from 0 at t=0 to ~128 at t=1
    expect(img1.data[1]! - img0.data[1]!).toBeGreaterThan(100)

    // Sequence export: --param frames=4 --param fps=4 produces seq-000..003.png, frame 2 (t=0.5) matches standalone time=0.5 byte-for-byte!
    const seqOut = path.join(tmp, 'seq.png')
    const rSeq = await cli(['render', 'models/box-a.glb', '--param', 'lookdev=looks/time.lookdev.json', '--param', 'frames=4', '--param', 'fps=4', '--size', '64x64', '--out', seqOut, '--json'])
    expect(rSeq.err).toBe('')
    expect(rSeq.code).toBe(0)
    expect(rSeq.json.frames).toBe(4)
    expect(rSeq.json.paths).toEqual([0, 1, 2, 3].map(i => path.join(tmp, `seq-00${i}.png`)))
    const f0 = fs.readFileSync(path.join(tmp, 'seq-000.png'))
    const f2 = fs.readFileSync(path.join(tmp, 'seq-002.png'))
    const f3 = fs.readFileSync(path.join(tmp, 'seq-003.png'))
    expect(f0.equals(fs.readFileSync(t0))).toBe(true)
    expect(f2.equals(fs.readFileSync(tHalf))).toBe(true)
    expect(f0.equals(f3)).toBe(false)
  }, 120_000)
})
