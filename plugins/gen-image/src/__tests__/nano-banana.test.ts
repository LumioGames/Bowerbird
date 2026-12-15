/** Nano Banana 3 through the Gemini Interactions API (ADR-110): request shape, parameter rules, masks, replies, errors. */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestContext, type TestContext } from '@bowerbird/plugin-sdk/testing'
import { LocalizedError, type CandidateFile, type CreateRequest, type JobContext } from '@bowerbird/plugin-sdk'
import { messageSource } from '@bowerbird/schema'
import { alphaMaskToBinaryMask, createSolidPng, normalizeImagePng } from '@bowerbird/pipeline-kit'
import plugin from '../server.js'
import { callNanoBanana, isNanoBanana3, nanoBananaMaskMargin, NANO_BANANA_ASPECTS } from '../nano-banana.js'

const MODEL = 'gemini-nano-banana-3'
const KEY = 'AIza-test-key-0123456789'
const BASE = 'https://generativelanguage.example/v1beta'
/** 32×32, alpha 0 on the central 16×16 square: what the canvas exports for a mask. */
const MASK_B64 = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAN0lEQVR4nO3OQQkAMAwEsLMxG/PvrRUxRinkkX9S59akCAgIbAjkkYCAgICAgMD+wFcCAgLjgQaF4SV5V7AaQwAAAABJRU5ErkJggg=='
const MARKUP_B64 = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAOklEQVR4nO3OwQkAIAwEwbRhG/bfW2xBkHAI89j3TvXalSw6BwAAuAX0YwAAAAAAAAD/A0YDAACIAw6yDydbpCgLMQAAAABJRU5ErkJggg=='

const pngSize = (png: Uint8Array) => { const b = Buffer.from(png); return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } }

/** The same PNG with an orientation tag (an `eXIf` chunk right after the header), as a camera or an editor may write it. */
function withOrientation(png: Buffer, orientation: number): Buffer {
  const exif = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0])
  const typeAndData = Buffer.concat([Buffer.from('eXIf'), exif])
  const chunk = Buffer.alloc(typeAndData.length + 8)
  chunk.writeUInt32BE(exif.length, 0)
  typeAndData.copy(chunk, 4)
  chunk.writeUInt32BE(zlib.crc32(typeAndData), chunk.length - 4)
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
}

/** A red 8-bit RGBA PNG, opaque except where `alphaAt(x, y)` says otherwise. */
function rgbaPng(width: number, height: number, alphaAt: (x: number, y: number) => number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const typeAndData = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(typeAndData.length + 8)
    out.writeUInt32BE(data.length, 0)
    typeAndData.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(typeAndData), out.length - 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const rows = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set([210, 80, 40, alphaAt(x, y)], y * (1 + width * 4) + 1 + x * 4)
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

afterEach(async () => {
  vi.restoreAllMocks()
  await plugin.deactivate?.()
})

interface Sent { url: URL; method: string; headers: Headers; body: Record<string, any> }

/** A fake Gemini: records what was sent and answers with `reply(callIndex)`. */
function fakeGemini(reply: (call: number) => Response | Promise<Response>): Sent[] {
  const sent: Sent[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init)
    sent.push({ url: new URL(req.url), method: req.method, headers: req.headers, body: await req.json() })
    return reply(sent.length - 1)
  })
  return sent
}

const imageReply = (pngs: Buffer[], extra: Record<string, unknown> = {}) => Response.json({
  status: 'completed',
  steps: [
    // drafts made while thinking must not be taken for results
    { type: 'thought', content: [{ type: 'image', mime_type: 'image/png', data: Buffer.from('draft').toString('base64') }, { type: 'text', text: 'planning' }] },
    { type: 'model_output', content: pngs.map(png => ({ type: 'image', mime_type: 'image/png', data: png.toString('base64') })) }
  ],
  usage: { total_tokens: 1420, output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }] },
  ...extra
})

async function activate(settings: Record<string, unknown> = {}): Promise<TestContext> {
  const ctx = createTestContext({ pluginId: 'bowerbird.gen-image', settings: {
    profiles: [{ id: 'google', name: 'Google', protocol: 'google-gemini', baseUrl: BASE, apiKey: KEY, models: [MODEL, 'gemini-2.5-flash-image'] }],
    defaultProfileId: 'google', defaultModel: MODEL, ...settings
  } })
  await plugin.activate(ctx)
  return ctx
}

/** Run the creator in pick mode; returns the staged candidates and the last progress message. */
async function run(ctx: TestContext, request: Partial<CreateRequest>): Promise<{ candidates: CandidateFile[]; message: string }> {
  let candidates: CandidateFile[] = []
  let message = ''
  const job: JobContext = {
    id: `job-${Math.random().toString(36).slice(2)}`, delivery: 'pick', signal: new AbortController().signal,
    progress(_v, m) { message = messageSource(m ?? '') },
    async stageCandidates(items) { candidates = items },
    async register() { throw new Error('unexpected registration') }
  }
  await ctx.registered.creators[0]!.run({ params: {}, inputs: [], delivery: 'pick', actor: 'agent:test', ...request }, job)
  return { candidates, message }
}

function candidateInput(ctx: TestContext, name: string, bytes: Buffer, mime = 'image/png') {
  const file = path.join(ctx.tmpDir, name)
  fs.writeFileSync(file, bytes)
  return { role: 'reference', candidate: { path: file, kind: 'image' as const, name, mime } }
}

describe('gemini-nano-banana-3 · form and routing', () => {
  it.each([
    ['auto', undefined, 1], ['pick', 'asset', 1], ['pick', undefined, 4]
  ] as const)('defaults to the right number of calls for %s, target %s', async (delivery, replaceAssetId, count) => {
    const ctx = await activate()
    let preview = ''
    await ctx.registered.creators[0]!.run({ params: { prompt: 'oak' }, actor: 'agent:test', inputs: [], dryRun: true, delivery }, {
      id: 'preview', delivery, replaceAssetId, signal: new AbortController().signal,
      progress(_, value) { preview = messageSource(value ?? '') },
      async register() { throw new Error('unexpected registration') }
    })
    expect(JSON.parse(preview).preview.calls).toBe(count)
  })

  it('is offered by default and gets its own form: 14 aspect ratios, size tiers, thinking level, mask edit', async () => {
    const ctx = createTestContext({ pluginId: 'bowerbird.gen-image' })
    await plugin.activate(ctx)
    const creator = ctx.registered.creators[0]!
    const text = await creator.getParams!({ modelId: MODEL, inputKinds: [], inputCount: 0 })
    const props = text.schema.properties as Record<string, Record<string, unknown>>
    expect(props.model!.enum).toContain(MODEL)
    expect(props.model!.enum).not.toContain('imagen-3.0-generate-002')
    expect(text).toMatchObject({ endpointLabel: 'Interactions', refControlMode: 'prompt-ref', editMaskMode: 'alpha-mask' })
    expect(props.aspect!.enum).toEqual(['auto', ...NANO_BANANA_ASPECTS])
    expect(NANO_BANANA_ASPECTS).toHaveLength(14)
    expect(props.res!.enum).toEqual(['1k', '2k', '4k', '8k'])
    expect(props.complexity!.enum).toEqual(['low', 'medium', 'high'])
    expect(props.background!.enum).toEqual(['auto', 'opaque', 'transparent'])
    for (const absent of ['size', 'customSize', 'quality', 'moderation', 'outputFormat', 'outputCompression', 'cfg', 'seed', 'inputFidelity', 'compositeOutsideMask']) {
      expect(absent in props, absent).toBe(false)
    }
    const edit = await creator.getParams!({ modelId: MODEL, inputKinds: ['image'], inputCount: 1 })
    expect('compositeOutsideMask' in (edit.schema.properties as object)).toBe(true)

    // the other Gemini models keep their form: no mask edit, generateContent
    const flash = await creator.getParams!({ modelId: 'gemini-2.5-flash-image', inputKinds: ['image'], inputCount: 1 })
    expect(flash).toMatchObject({ endpointLabel: 'Gemini', editMaskMode: 'none' })
  })

  it('only the exact model name takes the Interactions road', () => {
    expect(isNanoBanana3('gemini-nano-banana-3')).toBe(true)
    expect(isNanoBanana3(' models/Gemini-Nano-Banana-3 ')).toBe(true)
    for (const other of ['gemini-nano-banana-2.1', 'nano-banana-pro-preview', 'gemini-3.1-flash-image', 'gemini-2.5-flash-image', 'gemini-nano-banana-3-lite']) {
      expect(isNanoBanana3(other), other).toBe(false)
    }
  })
})

describe('gemini-nano-banana-3 · request', () => {
  it('dry run previews the request as it will be sent, without the key, image data or any network call', async () => {
    const sent = fakeGemini(() => { throw new Error('dry run must not call out') })
    const ctx = await activate({ styleAnchor: 'chunky pixel art' })
    const ref = candidateInput(ctx, 'ref.png', await createSolidPng(16, 16, { r: 1, g: 2, b: 3 }))
    const { message } = await run(ctx, {
      params: { model: MODEL, prompt: 'a brass key', kind: 'icon', res: '2k', complexity: 'low', n: 2 },
      sourceInputs: [ref], dryRun: true
    })
    expect(sent).toHaveLength(0)
    expect(message).not.toContain(KEY)
    const { dryRun, profile, preview } = JSON.parse(message)
    expect(dryRun).toBe(true)
    expect(profile).toBe('Google')
    expect(preview.url).toBe(`${BASE}/interactions`)
    expect(preview.method).toBe('POST')
    expect(Object.keys(preview.headers).sort()).toEqual(['Api-Revision', 'Content-Type', 'x-goog-api-key'])
    expect(preview.headers).toMatchObject({ 'Api-Revision': '2026-05-20', 'Content-Type': 'application/json' })
    expect(preview.calls).toBe(2)
    expect(Object.keys(preview.body).sort()).toEqual(['generation_config', 'input', 'model', 'response_format', 'store'])
    expect(preview.body).toMatchObject({
      model: MODEL,
      // the icon preset: 1024x1024 → 1:1, transparent background
      response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: '1:1', image_size: '2K', background: 'transparent' },
      generation_config: { thinking_level: 'minimal' },
      store: false
    })
    expect(preview.body.input).toHaveLength(2)
    expect(preview.body.input[0]).toMatchObject({ type: 'image', mime_type: 'image/png' })
    expect(preview.body.input[0].data).toContain('已省略')
    expect(preview.body.input[0]).not.toHaveProperty('annotations')
    expect(preview.body.input[1].type).toBe('text')
    expect(preview.body.input[1].text).toContain('a brass key')
    expect(preview.body.input[1].text).toContain('chunky pixel art')
  })

  it('posts to /interactions with the three headers, calls once per candidate asked for and keeps every picture of every reply', async () => {
    const png = await createSolidPng(48, 32, { r: 20, g: 90, b: 60 })
    const sent = fakeGemini(() => imageReply([png, png]))
    const ctx = await activate()
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'mossy stone', kind: 'texture', aspect: '3:2', res: '4k', complexity: 'high', n: 2 } })

    expect(sent).toHaveLength(2)
    const req = sent[0]!
    expect(req.method).toBe('POST')
    expect(req.url.href).toBe(`${BASE}/interactions`)
    expect(req.headers.get('x-goog-api-key')).toBe(KEY)
    expect(req.headers.get('content-type')).toBe('application/json')
    expect(req.headers.get('api-revision')).toBe('2026-05-20')
    expect(req.headers.has('authorization')).toBe(false)
    expect(req.body).toEqual({
      model: MODEL,
      input: [{ type: 'text', text: expect.stringContaining('mossy stone') }],
      response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: '3:2', image_size: '4K', background: 'opaque' },
      generation_config: { thinking_level: 'high' },
      store: false
    })

    // 2 calls × 2 pictures; the thought step's draft is not a candidate
    expect(candidates).toHaveLength(4)
    expect(candidates.every(c => c.mime === 'image/png' && c.meta?.width === 48 && c.meta?.height === 32)).toBe(true)
    expect(candidates[0]!.meta).toMatchObject({ model: MODEL, endpoint: 'gemini.interactions', requestId: '(无)' })
    expect(candidates[0]!.registerDefaults?.provenance?.params).toMatchObject({
      endpoint: 'gemini.interactions', aspect_ratio: '3:2', image_size: '4K', thinking_level: 'high', background: 'opaque',
      usage: { total_tokens: 1420 }
    })
  })

  it('uses the form defaults for the art type, resolution and thinking level', async () => {
    const sent = fakeGemini(async () => imageReply([await createSolidPng(8, 8, { r: 0, g: 0, b: 0 })]))
    const ctx = await activate()
    await run(ctx, { params: { model: MODEL, prompt: 'anything', aspect: 'auto', background: 'auto' } })
    expect(sent[0]!.body).toEqual({
      model: MODEL, input: [{ type: 'text', text: 'anything.' }], generation_config: { thinking_level: 'medium' },
      response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: '3:2', image_size: '1K' }, store: false
    })
  })

  it('leaves out parameters the model does not have, and says so in the preview and on the candidates', async () => {
    const png = await createSolidPng(8, 8, { r: 5, g: 5, b: 5 })
    const sent = fakeGemini(() => imageReply([png]))
    const ctx = await activate()
    const params = { model: MODEL, prompt: 'x', size: '1536x1024', quality: 'high', outputFormat: 'webp', moderation: 'low', seed: 7 }
    const dry = JSON.parse((await run(ctx, { params, dryRun: true })).message)
    expect(dry.preview.ignoredParams).toEqual(['size', 'quality', 'moderation', 'outputFormat', 'seed'])
    const { candidates } = await run(ctx, { params })
    expect(Object.keys(sent[0]!.body).sort()).toEqual(['generation_config', 'input', 'model', 'response_format', 'store'])
    expect(sent[0]!.body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '1K', aspect_ratio: '3:2', background: 'opaque' })
    expect(candidates[0]!.meta!.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/已忽略.*size、quality、moderation、outputFormat、seed/)]))
    // what was not sent is not recorded as used either
    const recorded = candidates[0]!.registerDefaults!.provenance!.params as Record<string, unknown>
    for (const key of ['size', 'quality', 'moderation', 'seed']) expect(recorded, key).not.toHaveProperty(key)
    expect(recorded.output_format).toBe('png')
  })

  it('a value left over from this model\'s form means the same on the others: `auto` is "not chosen", not an error', async () => {
    // another Gemini model still goes to generateContent, with its own default aspect ratio
    const png = await createSolidPng(8, 8, { r: 5, g: 5, b: 5 })
    const sent = fakeGemini(() => Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] }))
    const ctx = await activate({ profiles: [
      { id: 'google', name: 'Google', protocol: 'google-gemini', baseUrl: BASE, apiKey: KEY, models: [MODEL, 'gemini-2.5-flash-image'] },
      { id: 'openai', name: 'OpenAI', protocol: 'openai-images', baseUrl: 'https://api.openai.example/v1', apiKey: 'sk-test', models: ['gpt-image-2.6-flare'] }
    ] })
    await run(ctx, { params: { model: 'gemini-2.5-flash-image', prompt: 'x', aspect: 'auto' } })
    expect(sent).toHaveLength(4)
    expect(sent[0]!.url.href).toBe(`${BASE}/models/gemini-2.5-flash-image:generateContent`)
    expect(sent[0]!.headers.has('api-revision')).toBe(false)
    expect(sent[0]!.body.generationConfig.imageConfig.aspectRatio).toBe('1:1')
    expect(sent[0]!.body).not.toHaveProperty('response_format')

    // a GPT model keeps the size its own form shows
    const dry = JSON.parse((await run(ctx, { params: { model: 'gpt-image-2.6-flare', prompt: 'x', size: '1536x1024', aspect: 'auto' }, dryRun: true })).message)
    expect(dry.preview.endpoint).toBe('generations')
    expect(dry.preview.fields.size).toBe('1536x1024')
  })
})

describe('gemini-nano-banana-3 · what it refuses', () => {
  it.each([
    ['an aspect ratio outside the 14', { aspect: '2:1' }, /没有 2:1 这个画幅/],
    ['the panorama preset, whose 2:1 it does not have', { kind: 'panorama' }, /2:1 全景图.*2:1.*没有这个画幅/],
    ['an unknown size tier', { res: '16k' }, /清晰度只能是 1k \/ 2k \/ 4k \/ 8k/],
    ['an unknown thinking level', { complexity: 'max' }, /复杂度只能是/],
    ['an unknown background', { background: 'checker' }, /背景只能是/]
  ])('refuses %s without calling out or picking something else', async (_name, extra, error) => {
    const sent = fakeGemini(() => { throw new Error('must not call out') })
    const ctx = await activate()
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', ...extra } })).rejects.toThrow(error)
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', ...extra }, dryRun: true })).rejects.toThrow(error)
    expect(sent).toHaveLength(0)
  })

  it('refuses a gateway address that carries a login, so previews and errors never show one', async () => {
    const sent = fakeGemini(() => { throw new Error('must not call out') })
    const ctx = await activate({ profiles: [
      { id: 'google', name: 'Google', protocol: 'google-gemini', baseUrl: 'https://someone:s3cret@generativelanguage.example/v1beta', apiKey: KEY, models: [MODEL] }
    ] })
    for (const dryRun of [true, false]) {
      const failure = await run(ctx, { params: { model: MODEL, prompt: 'x' }, dryRun }).catch(e => e as Error)
      expect((failure as Error).message).toContain('账号密码')
    }
    expect(sent).toHaveLength(0)
  })

  it('an explicit aspect ratio overrides a preset the model cannot do', async () => {
    const sent = fakeGemini(() => { throw new Error('dry run') })
    const ctx = await activate()
    const dry = JSON.parse((await run(ctx, { params: { model: MODEL, prompt: 'sky', kind: 'panorama', aspect: '21:9' }, dryRun: true })).message)
    expect(dry.preview.body.response_format.aspect_ratio).toBe('21:9')
    expect(sent).toHaveLength(0)
  })

  it('has no markup layer, and a mask needs a base picture with something painted on it', async () => {
    const sent = fakeGemini(() => { throw new Error('must not call out') })
    const ctx = await activate()
    const base = candidateInput(ctx, 'base.png', await createSolidPng(32, 32, { r: 9, g: 9, b: 9 }))
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', markupPngBase64: MARKUP_B64 }, sourceInputs: [base] })).rejects.toThrow(/没有标注图层（markup）/)
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 } })).rejects.toThrow(/底图/)
    // fully opaque = nothing painted
    const untouched = (await createSolidPng(32, 32, { r: 255, g: 255, b: 255, alpha: 1 })).toString('base64')
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: untouched }, sourceInputs: [base] })).rejects.toThrow(/没有涂抹任何区域/)
    // a mask of another size than the base
    const wrongSize = (await createSolidPng(16, 16, { r: 0, g: 0, b: 0, alpha: 0 })).toString('base64')
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: wrongSize }, sourceInputs: [base] })).rejects.toThrow(/同尺寸/)
    expect(sent).toHaveLength(0)
  })
})

describe('gemini-nano-banana-3 · masked edit', () => {
  it.each(['image/png', 'image/jpeg'])('sends the base (%s) and a black-and-white mask, each marked, then pastes only the masked part back', async baseMime => {
    const base = await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 1 })
    // the model's answer: fully transparent, so whatever was taken from it shows up as clear pixels
    const edit = await createSolidPng(32, 32, { r: 40, g: 80, b: 210, alpha: 0 })
    const sent = fakeGemini(() => Response.json({ steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: edit.toString('base64') }] }] }))
    const ctx = await activate()
    const basePath = path.join(ctx.tmpDir, 'plank.png')
    fs.writeFileSync(basePath, base)
    const ref = candidateInput(ctx, 'style.png', await createSolidPng(8, 8, { r: 1, g: 1, b: 1 }))
    const params = { model: MODEL, prompt: 'a square hole showing lake water', kind: 'concept', aspect: '16:9', res: '1k', maskPngBase64: `data:image/png;base64,${MASK_B64}` }
    const sourceInputs = [{ role: 'base', candidate: { path: basePath, kind: 'image' as const, name: 'plank.png', mime: baseMime } }, ref]

    const dry = JSON.parse((await run(ctx, { params, sourceInputs, dryRun: true })).message)
    expect(dry.preview.body.input.map((part: any) => part.annotations?.[0]?.reference_type ?? part.type)).toEqual(['base_image', 'mask', 'image', 'text'])
    expect(dry.preview.body.input[1].data).toMatch(/黑白遮罩 32x32.*白处重画，占 25\.0%/)
    // the 16:9 picked in the form and the preset's background are not sent next to a mask, and that is said
    expect(dry.preview.ignoredParams).toEqual(['aspect', 'background'])
    expect(sent).toHaveLength(0)

    const { candidates } = await run(ctx, { params, sourceInputs })
    const body = sent[0]!.body
    const [basePart, maskPart, refPart, textPart] = body.input
    // base: upright lossless PNG, marked as the picture to change
    expect(basePart).toMatchObject({ type: 'image', mime_type: 'image/png', annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] })
    const sentBase = Buffer.from(basePart.data, 'base64')
    expect(sentBase.subarray(0, 8)).toEqual(base.subarray(0, 8))
    expect(pngSize(sentBase)).toEqual({ width: 32, height: 32 })
    expect(sentBase).toEqual(Buffer.from(await normalizeImagePng(base)))
    // mask: the canvas's alpha cut-out turned into white-where-redrawn, same size, exactly one
    const expectedMask = await alphaMaskToBinaryMask(Buffer.from(MASK_B64, 'base64'))
    expect(maskPart).toMatchObject({ type: 'image', mime_type: 'image/png', annotations: [{ type: 'image_metadata', reference_type: 'mask' }] })
    expect(Buffer.from(maskPart.data, 'base64')).toEqual(Buffer.from(expectedMask.png))
    expect(expectedMask).toMatchObject({ width: 32, height: 32, selected: 256 })
    expect(Buffer.from(maskPart.data, 'base64')).not.toEqual(Buffer.from(MASK_B64, 'base64'))
    // a plain reference after them, then the words
    expect(refPart).toMatchObject({ type: 'image', mime_type: 'image/png' })
    expect(refPart).not.toHaveProperty('annotations')
    expect(textPart.type).toBe('text')
    expect(body.input).toHaveLength(4)
    // the result has to match the base picture: no aspect ratio and no background are sent, whatever the form or preset says
    expect(body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '1K' })

    // 32 px picture → margin of 0 px kept + 1 px faded: exactly the 16×16 selection is taken, nothing outside it
    expect(nanoBananaMaskMargin(32, 32)).toEqual({ solidPx: 0, fadePx: 1 })
    const alpha = candidates[0]!.meta!.alphaStats as { clear: number; partial: number; solid: number }
    expect(alpha).toEqual({ clear: 0.25, partial: 0, solid: 0.75 })
    expect(candidates[0]!.meta).toMatchObject({ width: 32, height: 32 })
    expect(candidates[0]!.meta!.warnings).toEqual(expect.arrayContaining(['带遮罩时画幅跟底图走，没有采用所选的 16:9']))
  })

  it('turns a base picture stored on its side upright, so it has the size of the mask painted over it', async () => {
    // stored 32×16 with "rotate a quarter turn" → shown, and painted on, as 16×32
    const stored = withOrientation(await createSolidPng(32, 16, { r: 210, g: 80, b: 40, alpha: 1 }), 6)
    expect(pngSize(stored)).toEqual({ width: 32, height: 16 })
    const maskRaw = await createSolidPng(16, 32, { r: 255, g: 255, b: 255, alpha: 0 })
    const sent = fakeGemini(async () => imageReply([await createSolidPng(16, 32, { r: 40, g: 80, b: 210, alpha: 1 })]))
    const ctx = await activate()
    const base = candidateInput(ctx, 'sideways.png', stored)
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: maskRaw.toString('base64') }, sourceInputs: [base] })
    const [basePart, maskPart] = sent[0]!.body.input
    expect(pngSize(Buffer.from(basePart.data, 'base64'))).toEqual({ width: 16, height: 32 })
    expect(pngSize(Buffer.from(maskPart.data, 'base64'))).toEqual({ width: 16, height: 32 })
    // sent without the tag: turned for real, not marked to be turned
    expect(Buffer.from(basePart.data, 'base64').includes('eXIf')).toBe(false)
    expect(candidates[0]!.meta).toMatchObject({ width: 16, height: 32 })
  })

  it('refuses a base picture that is not fully opaque before anything is sent, in a dry run too', async () => {
    const sent = fakeGemini(() => { throw new Error('must not call out') })
    const ctx = await activate()
    // what the model itself makes for an icon: mostly clear; and a picture that is see-through all over
    const clear = candidateInput(ctx, 'icon.png', await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 0 }))
    const glass = candidateInput(ctx, 'glass.png', await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 0.5 }))
    for (const base of [clear, glass]) {
      for (const dryRun of [true, false]) {
        const failure = await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 }, sourceInputs: [base], dryRun }).catch(e => e as Error)
        expect(failure).toBeInstanceOf(LocalizedError)
        const en = (failure as LocalizedError).errorI18n.translations.en!
        expect(en).toContain(base.candidate.name)
        expect(en).toContain('100.0%')
        expect(en.includes('untested')).toBe(base === glass)
        expect(en).not.toMatch(/\p{Script=Han}/u)
        const text = (failure as Error).message
        expect(text).toContain(`底图「${base.candidate.name}」有透明或半透明的像素（100.0%）`)
        expect(text).toContain('只接受完全不透明的底图')
        expect(text).toContain('垫上不透明的底色')
        // what was measured is said as measured; a picture with half-clear pixels only was never tried, and that is said
        expect(text.includes('只有半透明像素的没有测过')).toBe(base === glass)
      }
    }
    expect(sent).toHaveLength(0)

    // a mostly opaque picture is refused as well: a corner of clear pixels, or a single pixel one step below opaque
    const corner = candidateInput(ctx, 'corner.png', rgbaPng(32, 32, (x, y) => (x < 4 && y < 4 ? 0 : 255)))
    const edge = candidateInput(ctx, 'edge.png', rgbaPng(32, 32, (x, y) => (x === 9 && y === 3 ? 254 : 255)))
    const refusal = async (base: ReturnType<typeof candidateInput>) =>
      await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 }, sourceInputs: [base], dryRun: true }).catch(e => e) as LocalizedError
    const solid = await refusal(corner)
    expect(solid.message).toContain('有透明或半透明的像素（1.6%）')
    expect(solid.message).toContain('实测接口遇到带透明像素的底图会直接拒绝')
    // 1 pixel in 1024 is not shown as 0.0%
    const translucent = await refusal(edge)
    expect(translucent.message).toContain('有透明或半透明的像素（不到 0.1%）')
    expect(translucent.message).toContain('只有半透明像素的没有测过')
    expect(translucent.errorI18n.translations.en).toContain('less than 0.1%')
    // the same picture without that pixel goes through
    const whole = candidateInput(ctx, 'whole.png', rgbaPng(32, 32, () => 255))
    const fine = JSON.parse((await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 }, sourceInputs: [whole], dryRun: true })).message)
    expect(fine.preview.body.input).toHaveLength(3)
    expect(sent).toHaveLength(0)

    // without a mask the same picture is an ordinary reference: nothing is known against that, so it is not refused
    const dry = JSON.parse((await run(ctx, { params: { model: MODEL, prompt: 'x' }, sourceInputs: [clear], dryRun: true })).message)
    expect(dry.preview.body.input).toHaveLength(2)
    expect(sent).toHaveLength(0)
  })

  it('lets a base picture through whose alpha channel is there but opaque everywhere', async () => {
    const png = await createSolidPng(32, 32, { r: 40, g: 80, b: 210, alpha: 1 })
    const sent = fakeGemini(() => imageReply([png]))
    const ctx = await activate()
    // createSolidPng writes four channels: an alpha channel that is 255 throughout
    const base = candidateInput(ctx, 'padded.png', await createSolidPng(32, 32, { r: 255, g: 255, b: 255, alpha: 1 }))
    expect(base.candidate.path && fs.readFileSync(base.candidate.path)[25]).toBe(6)
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 }, sourceInputs: [base] })
    expect(sent).toHaveLength(4)
    expect(candidates).toHaveLength(4)
  })

  it('sends no background next to a mask and says the result will not be transparent', async () => {
    const png = await createSolidPng(32, 32, { r: 40, g: 80, b: 210, alpha: 1 })
    const sent = fakeGemini(() => imageReply([png]))
    const ctx = await activate()
    const base = candidateInput(ctx, 'padded.png', await createSolidPng(32, 32, { r: 255, g: 255, b: 255, alpha: 1 }))
    // the icon preset asks for a transparent background on its own
    const params = { model: MODEL, prompt: 'x', kind: 'icon', maskPngBase64: MASK_B64 }
    const dry = JSON.parse((await run(ctx, { params, sourceInputs: [base], dryRun: true })).message)
    expect(dry.preview.body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '1K' })
    expect(dry.preview.ignoredParams).toEqual(['background'])

    const { candidates } = await run(ctx, { params, sourceInputs: [base] })
    expect(sent[0]!.body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '1K' })
    const warnings = candidates[0]!.meta!.warnings as string[]
    expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining('带遮罩时出不了透明底')]))
    // and nothing complains that the opaque result is not transparent
    expect(warnings.some(w => w.includes('已请求透明背景'))).toBe(false)
    expect(candidates[0]!.registerDefaults!.provenance!.params).not.toHaveProperty('background')

    // an explicit opaque is not sent either; the result is opaque anyway, so there is nothing to warn about
    const opaque = await run(ctx, { params: { ...params, background: 'opaque' }, sourceInputs: [base] })
    expect(sent[1]!.body.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '1K' })
    expect((opaque.candidates[0]!.meta!.warnings as string[]).some(w => w.includes('透明底'))).toBe(false)
  })

  it('returns the model picture untouched when the lock is switched off', async () => {
    const edit = await createSolidPng(32, 32, { r: 40, g: 80, b: 210, alpha: 0 })
    fakeGemini(() => imageReply([edit]))
    const ctx = await activate()
    const base = candidateInput(ctx, 'base.png', await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 1 }))
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64, compositeOutsideMask: false }, sourceInputs: [base] })
    expect(fs.readFileSync(candidates[0]!.tempPath)).toEqual(edit)
  })

  it('says so when the model answers at another size than the base picture', async () => {
    fakeGemini(async () => imageReply([await createSolidPng(16, 16, { r: 40, g: 80, b: 210 })]))
    const ctx = await activate()
    const base = candidateInput(ctx, 'base.png', await createSolidPng(32, 32, { r: 210, g: 80, b: 40, alpha: 1 }))
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'x', maskPngBase64: MASK_B64 }, sourceInputs: [base] })
    expect(candidates[0]!.meta).toMatchObject({ width: 32, height: 32 })
    expect(candidates[0]!.meta!.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/底图 32x32，模型返回 16x16/)]))
  })

  it('keeps 8 px whole and fades out by 32 px on a 1024 px picture, in proportion on larger ones', () => {
    expect(nanoBananaMaskMargin(1024, 1024)).toEqual({ solidPx: 8, fadePx: 24 })
    expect(nanoBananaMaskMargin(2048, 1024)).toEqual({ solidPx: 16, fadePx: 48 })
    expect(nanoBananaMaskMargin(512, 512)).toEqual({ solidPx: 4, fadePx: 12 })
  })
})

describe('gemini-nano-banana-3 · replies and errors', () => {
  it('passes the API\'s own error text on, with the key removed, and does not retry a request that has to change', async () => {
    const sent = fakeGemini(() => Response.json(
      { error: { status: 'invalid_request', code: 'unused-code', message: `response_format.image_size must be one of 1K, 2K, 4K, 8K (key ${KEY})` } },
      { status: 400, headers: { 'x-request-id': 'req_abc' } }
    ))
    const ctx = await activate()
    const failure = await run(ctx, { params: { model: MODEL, prompt: 'x' } }).catch(e => e as Error)
    expect(failure).toBeInstanceOf(LocalizedError)
    const translated = (failure as LocalizedError).errorI18n.translations.en!
    expect(translated).toContain('req_abc')
    expect(translated).toContain('invalid_request: response_format.image_size must be one of 1K, 2K, 4K, 8K (key [redacted])')
    expect(translated).not.toContain(KEY)
    const text = (failure as Error).message
    expect(text).toContain('Gemini HTTP 400')
    expect(text).toContain('req_abc')
    expect(text).toContain('invalid_request: response_format.image_size must be one of 1K, 2K, 4K, 8K')
    expect(text).not.toContain(KEY)
    expect(text).toContain('[redacted]')
    expect(sent).toHaveLength(4)
  })

  it('discards long unexpected replies on both success and failure', async () => {
    // a proxy's error page echoing the request header, with the key lying across the 500th / 300th character
    const page = (cut: number) => `${'x'.repeat(cut - 12)}x-goog-api-key: ${KEY} ${'y'.repeat(200)} Bearer private denied`.slice('x-goog-api-key: '.length)
    const ctx = await activate()
    // 404: not retried, so nothing waits out the back-off
    for (const [status, cut] of [[404, 500], [200, 300]] as const) {
      vi.restoreAllMocks()
      const text = page(cut)
      // the key starts before the cut and ends after it
      expect(text.indexOf(KEY)).toBeLessThan(cut)
      expect(text.indexOf(KEY) + KEY.length).toBeGreaterThan(cut)
      fakeGemini(() => new Response(text, { status }))
      const failure = await callNanoBanana({ url: `${BASE}/interactions`, apiKey: KEY, body: {}, retryDelayMs: 1, maxRetries: 0 }).catch(e => e as Error)
      const message = (failure as Error).message
      expect(message).toContain(`HTTP ${status}`)
      expect(message).toContain('格式')
      expect(message).not.toMatch(/xxxxx|yyyyy|Bearer|denied/)
      for (let n = 6; n <= KEY.length; n++) expect(message, `first ${n} characters of the key`).not.toContain(KEY.slice(0, n))
      // and through the creator, as the user gets it
      const viaJob = await run(ctx, { params: { model: MODEL, prompt: 'x' } }).catch(e => e as Error)
      expect((viaJob as Error).message).not.toContain(KEY.slice(0, 8))
    }
  })

  it('omits proxy pages and generated text from error messages', async () => {
    fakeGemini(call => call === 0
      ? new Response('<html>Bad Gateway upstream</html>', { status: 404 })
      : Response.json({ status: 'completed', steps: [{ type: 'thought', content: [{ type: 'image', data: 'AAAA' }] }, { type: 'model_output', content: [{ type: 'text', text: 'I can only describe that.' }] }] }))
    const ctx = await activate()
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x' } })).rejects.toThrow('网关返回的格式不符合预期（HTTP 404）')
    const noImage = await run(ctx, { params: { model: MODEL, prompt: 'x' } }).catch(e => e)
    expect(noImage.message).toBe('Gemini 接口没有返回图片（HTTP 200）')
    expect(noImage.errorI18n.translations.en).toBe('Gemini returned no image (HTTP 200).')
    expect(JSON.stringify(noImage)).not.toContain('I can only describe that.')

    vi.restoreAllMocks()
    fakeGemini(() => new Response('<html>Sign in to continue</html>', { status: 200 }))
    await expect(run(ctx, { params: { model: MODEL, prompt: 'x' } })).rejects.toThrow('网关返回的格式不符合预期（HTTP 200）')
  })

  it('keeps the pictures that came back when one of several calls fails, and says how many failed', async () => {
    const png = await createSolidPng(8, 8, { r: 3, g: 3, b: 3 })
    const sent = fakeGemini(call => call === 0 ? imageReply([png]) : Response.json({ error: { status: 'image_safety', message: 'blocked' } }, { status: 400 }))
    const ctx = await activate()
    const { candidates } = await run(ctx, { params: { model: MODEL, prompt: 'x', n: 2 } })
    expect(sent).toHaveLength(2)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]!.meta!.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/2 次调用里有 1 次失败：Gemini HTTP 400：image_safety: blocked/)]))
  })

  it('retries rate limits and server errors, not quota errors; the reply id is used when there is one', async () => {
    const png = await createSolidPng(4, 4, { r: 1, g: 1, b: 1 })
    const body = { model: MODEL, input: [{ type: 'text', text: 'x' }], store: false }
    let sent = fakeGemini(call => call < 2
      ? Response.json({ error: { code: call ? 'rate_limit_exceeded' : 'service_unavailable', message: 'busy' } }, { status: call ? 429 : 503 })
      : imageReply([png], { id: 'int_123' }))
    const ok = await callNanoBanana({ url: `${BASE}/interactions`, apiKey: KEY, body, retryDelayMs: 1 })
    expect(sent).toHaveLength(3)
    expect(ok).toMatchObject({ retries: 2, requestId: 'int_123', usage: { total_tokens: 1420 } })
    expect(ok.images).toHaveLength(1)

    vi.restoreAllMocks()
    sent = fakeGemini(() => Response.json({ error: { code: 'quota_exceeded', message: 'daily quota used up' } }, { status: 429 }))
    await expect(callNanoBanana({ url: `${BASE}/interactions`, apiKey: KEY, body, retryDelayMs: 1 })).rejects.toThrow(/Gemini HTTP 429：daily quota used up/)
    expect(sent).toHaveLength(1)

    vi.restoreAllMocks()
    sent = fakeGemini(() => Response.json({ error: { message: 'still down' } }, { status: 500 }))
    await expect(callNanoBanana({ url: `${BASE}/interactions`, apiKey: KEY, body, retryDelayMs: 1, maxRetries: 2 })).rejects.toThrow(/Gemini HTTP 500：still down/)
    expect(sent).toHaveLength(3)
  })
})
