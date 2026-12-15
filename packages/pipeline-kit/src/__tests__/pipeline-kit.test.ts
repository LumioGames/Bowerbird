import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { createMessageTag, formatMessage, messageOf } from '@bowerbird/schema'
import {
  alphaMaskToBinaryMask, analyzePng, callOpenAiImages, compositeMaskedEdit, countTransparentPixels, cropTurnaroundViews, installCommandFor,
  gatewayFailureMessage, readGatewayJson, redactGatewayText, locateExecutable, McpClientPool, previewOpenAiImagesRequest, resolveSizeFromResAspect, scanLocalMcpConfigs,
  validateEditLayer, validateOpenAiImageSize, SOLID_ALPHA
} from '../index.js'

it('redacts keys, bearer tokens and signed URLs in Gemini and Tripo gateway details in both languages', async () => {
  const msg = createMessageTag({ '请求失败': 'Request failed.' })
  const reply = Response.json({ error: {
    message: 'Denied. Key test-key. Authorization: Bearer test-token\nhttps://cdn.example.invalid/file?X-Amz-Signature=test-signature'
  } }, { status: 403 })
  const failure = gatewayFailureMessage(msg`请求失败`, await readGatewayJson(reply, 'test-key'), 'test-key', 'gemini')
  for (const text of [failure.source, failure.translations.en]) {
    expect(text).toContain('\nDenied.')
    expect.soft(text).not.toMatch(/test-key|test-token|test-signature/)
  }
})

describe('gateway diagnostics', () => {
  it.each([
    ['Bearer unrelated+/==', 'Bearer [redacted]'],
    ['Authorization: Basic QWxhZGRpbjpvcGVu', 'Authorization: [redacted]'],
    ['x-api-key: private', 'x-api-key: [redacted]'],
    ['API-Key: private', 'API-Key: [redacted]'],
    ['x-goog-api-key: private', 'x-goog-api-key: [redacted]'],
    ['sk-proj-example0123 AIzaExample_123456789 tsk_example01234567', '[redacted] [redacted] [redacted]'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.fake-signature', '[redacted]'],
    ['configured.secret', '[redacted]'],
    ['Authorization: Digest username="test", response="private"\\nretry', 'Authorization: [redacted]\\nretry']
  ])('removes %s from both translations without dropping the explanation', async (input, expected) => {
    const msg = createMessageTag({ '失败': 'Failed' })
    const result = gatewayFailureMessage(msg`失败`, { message: `HTTP 403 DENIED ${input}\n请重试` }, 'configured.secret', 'tripo')
    expect(result.source).toBe(`失败\nHTTP 403 DENIED ${expected}\n请重试`)
    expect(result.translations.en).toBe(`Failed\nHTTP 403 DENIED ${expected}\n请重试`)
  })

  it.each([
    'key', 'api_key', 'apikey', 'token', 'access_token', 'sig', 'signature', 'X-Amz-Signature',
    'X-Amz-Credential', 'X-Amz-Security-Token', 'X-Goog-Signature', 'X-Goog-Credential', 'ACCESS%5Ftoken'
  ])('removes the whole query containing %s', name => {
    expect(redactGatewayText(`GET https://cdn.example.org/file?part=1&${name}=secret&more=data expired`))
      .toBe('GET https://cdn.example.org/file?[redacted] expired')
  })

  it('drops Azure SAS parameters on either side of sig and preserves ordinary text', () => {
    const plain = 'HTTP 429 quota_exceeded: API key required. Retry v1.2.3 at https://gateway.example.org/help?page=2&sort=date'
    expect(redactGatewayText(plain)).toBe(plain)
    expect(redactGatewayText('/upload?se=date&sp=w&sv=1&sig=private&sr=b&Expires=123，已过期')).toBe('/upload?[redacted]，已过期')
  })
})

describe('openai-images size & parameter validation (gpt-image-2.6 / 1.5)', () => {
  it('keeps legacy size strings and makes validation failures available in English', () => {
    const result = validateOpenAiImageSize('bad {0}')
    expect(result.error).toBe('尺寸格式应为 宽x高（如 1536x1024）或 auto，收到 "bad {0}"')
    expect(result.errorI18n?.source).toBe(result.error)
    expect(result.errorI18n?.translations.en).toContain('“bad {0}”')
    expect(() => previewOpenAiImagesRequest({ prompt: 'x', model: 'm', apiKey: '', size: 'bad {0}' }))
      .toThrow(expect.objectContaining({ message: result.error, errorI18n: result.errorI18n }))
  })

  it('preserves the provider detail and error fields, redacts the key and translates a missing request ID', async () => {
    const error = await callOpenAiImages({ prompt: 'x', model: 'm', apiKey: 'sk-secret',
      fetch: async () => Response.json({ error: { code: 'denied', message: '拒绝: {0} $& sk-secret', moderation_details: { flagged: true } } }, { status: 401 })
    }).catch(e => e)
    expect(error).toMatchObject({ status: 401, requestId: '(无)', code: 'denied', moderationDetails: { flagged: true } })
    expect(error.message).toBe('HTTP 401（request id: (无)）denied: 拒绝: {0} $& [redacted] | moderation_details: {"flagged":true}')
    const en = formatMessage(messageOf(error), 'ja')
    expect(en).toContain('denied: 拒绝: {0} $& [redacted] | moderation_details: {"flagged":true}')
    expect(en).not.toContain('(无)')
    expect(en).not.toContain('sk-secret')
  })

  it('redacts structured OpenAI error fields that can be logged separately', async () => {
    const error = await callOpenAiImages({ prompt: 'x', model: 'm', apiKey: 'sk-secret',
      fetch: async () => Response.json({ error: { code: 'denied', message: 'retry',
        moderation_details: { Authorization: 'private', url: '/file?sig=private', request: { prompt: 'raw-marker' },
          reason: 'blocked /file?sig=private', categories: ['violence', 'sk-secret'] }
      } }, { status: 403, headers: { 'x-request-id': 'Bearer private42' } })
    }).catch(e => e)
    expect(error).toMatchObject({ code: 'denied', requestId: 'Bearer [redacted]',
      moderationDetails: { reason: 'blocked /file?[redacted]', categories: ['violence', '[redacted]'] } })
    expect(JSON.stringify(error)).not.toMatch(/private|raw-marker|sk-secret|Authorization/)
  })

  it('validates multiples of 16, ratio 1:3..3:1, max edge 3840, total pixels 4K cap, and GIF rules', () => {
    expect(validateOpenAiImageSize('auto').ok).toBe(true)
    expect(validateOpenAiImageSize('1536x1024').ok).toBe(true)
    expect(validateOpenAiImageSize('2048x1536')).toMatchObject({ ok: true, normalized: '2048x1536', width: 2048, height: 1536 })
    expect(validateOpenAiImageSize('1000x1000').error).toContain('16')
    expect(validateOpenAiImageSize('4096x2048').error).toContain('3840')
    expect(validateOpenAiImageSize('3072x3072').error).toContain('4K')
    expect(validateOpenAiImageSize('1024x512').error).toContain('655,360')
    expect(validateOpenAiImageSize('3840x1024').error).toContain('3:1')
    // GIF frame size allows small multiples of 16
    expect(validateOpenAiImageSize('512x512', { format: 'gif' })).toMatchObject({ ok: true, width: 512, height: 512 })
    expect(resolveSizeFromResAspect('2k', '16:9')).toBe('2048x1152')
  })

  it('omits input_fidelity on gpt-image-2.6, includes it on gpt-image-1.5 edit, and enforces format/background combos', () => {
    const img = { bytes: new Uint8Array([1, 2, 3]), name: 'ref.png', mime: 'image/png' }
    const p26 = previewOpenAiImagesRequest({
      apiKey: 'sk-test',
      model: 'gpt-image-2.6-sunburst',
      prompt: 'style from @图1',
      quality: 'xhigh',
      complexity: 'high',
      inputFidelity: 'low',
      inputs: [img]
    })
    expect(p26.endpoint).toBe('edits')
    expect(p26.fields.complexity).toBe('high')
    expect(p26.fields.quality).toBe('xhigh')
    expect('input_fidelity' in p26.fields).toBe(false)

    const p15 = previewOpenAiImagesRequest({
      apiKey: 'sk-test',
      model: 'gpt-image-1.5',
      prompt: 'edit',
      quality: 'high',
      complexity: 'low',
      inputFidelity: 'low',
      inputs: [img]
    })
    expect(p15.fields.input_fidelity).toBe('low')
    expect('complexity' in p15.fields).toBe(false)

    expect(() => previewOpenAiImagesRequest({
      apiKey: 'sk-test', model: 'gpt-image-2.6-flare', prompt: 'x', background: 'transparent', outputFormat: 'jpeg'
    })).toThrow(/透明背景/)
    expect(() => previewOpenAiImagesRequest({
      apiKey: 'sk-test', model: 'gpt-image-1.5', prompt: 'x', quality: 'xhigh'
    })).toThrow(/quality/)
  })

  it('calls /images/generations and /images/edits with image[] for multi-ref and retries only transient errors', async () => {
    const png1x1 = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 20, g: 40, b: 80, alpha: 1 } } }).png().toBuffer()
    const b64 = png1x1.toString('base64')

    const seen: Array<{ url: string; contentType: string | null; keys?: string[] }> = []
    let calls = 0
    const fakeFetch: typeof fetch = async (input, init) => {
      calls++
      const url = String(input)
      const ct = (init?.headers as Record<string, string>)?.['Content-Type'] ?? null
      const keys = init?.body instanceof FormData ? [...init.body.keys()] : undefined
      seen.push({ url, contentType: ct, ...(keys ? { keys } : {}) })
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'slow down' } }), { status: 429, headers: { 'x-request-id': 'req_retry_1' } })
      }
      return new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), { status: 200, headers: { 'x-request-id': 'req_ok_2' } })
    }

    const r1 = await callOpenAiImages({
      apiKey: 'sk-test',
      model: 'gpt-image-2.6-flare',
      prompt: 'oak chest',
      maxRetries: 2,
      fetch: fakeFetch
    })
    expect(r1.endpoint).toBe('generations')
    expect(r1.retries).toBe(1)
    expect(r1.requestId).toBe('req_ok_2')
    expect(r1.images).toHaveLength(1)

    // Multi-ref uses image[] multipart fields
    const r2 = await callOpenAiImages({
      apiKey: 'sk-test',
      model: 'gpt-image-2.6-sunburst',
      prompt: 'combine @图1 and @图2',
      inputs: [
        { bytes: png1x1, name: 'a.png', mime: 'image/png' },
        { bytes: png1x1, name: 'b.png', mime: 'image/png' }
      ],
      markup: { bytes: png1x1, name: 'markup.png', mime: 'image/png' },
      fetch: fakeFetch
    })
    expect(r2.endpoint).toBe('edits')
    expect(seen.at(-1)?.keys).toContain('image[]')
    expect(seen.at(-1)?.keys).toContain('markup')

    // Non-transient insufficient_quota does NOT retry
    let quotaCalls = 0
    await expect(callOpenAiImages({
      apiKey: 'sk-test',
      model: 'gpt-image-2.6-flare',
      prompt: 'x',
      maxRetries: 3,
      fetch: async () => {
        quotaCalls++
        return new Response(JSON.stringify({ error: { code: 'insufficient_quota', message: 'no credits' } }), { status: 429, headers: { 'x-request-id': 'req_q' } })
      }
    })).rejects.toThrow(/insufficient_quota/)
    expect(quotaCalls).toBe(1)
  })
})

describe('png-inspect & sharp image-ops', () => {
  it('reports PNG limits and invalid edit layers with both languages', async () => {
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toBuffer()
    const failure = await validateEditLayer(png, png).catch(e => e)
    expect(failure.message).toBe('编辑图层必须是与原图同尺寸的透明 PNG')
    expect(formatMessage(messageOf(failure), 'en')).toContain('transparent PNG')
    png.writeUInt32BE(32_000_001, 16)
    expect(() => analyzePng(png)).toThrow(expect.objectContaining({
      message: 'PNG 超过体检尺寸上限',
      errorI18n: { source: 'PNG 超过体检尺寸上限', translations: { en: 'The PNG is too large to inspect.' } }
    }))
  })

  it('measures real dimensions, SOLID_ALPHA=250 alpha stats, transparent warnings, and seamless seam ratios', async () => {
    // 16x16 RGBA where half is clear (alpha 0) and half is solid alpha 253 (simulating gpt-image-2.6 solid pixels)
    const raw = Buffer.alloc(16 * 16 * 4)
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const i = (y * 16 + x) * 4
        raw[i] = 120; raw[i + 1] = 120; raw[i + 2] = 120
        raw[i + 3] = x < 8 ? 0 : Math.min(254, SOLID_ALPHA + 3)
      }
    }
    const png = await sharp(raw, { raw: { width: 16, height: 16, channels: 4 } }).png().toBuffer()
    const info = analyzePng(png, { expectTransparent: true })
    expect(info).not.toBeNull()
    expect(info!.width).toBe(16)
    expect(info!.height).toBe(16)
    expect(info!.alpha!.clear).toBeCloseTo(0.5, 2)
    expect(info!.alpha!.solid).toBeCloseTo(0.5, 2)
    expect(info!.alpha!.partial).toBe(0)
    expect(info!.warnings).toEqual([])

    // Opaque RGB image with expectTransparent triggers warning
    const opaque = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 80, g: 80, b: 80 } } }).png().toBuffer()
    const opInfo = analyzePng(opaque, { expectTransparent: true })
    expect(opInfo!.warnings.length).toBe(1)
  })

  it('locks unmasked pixels bit-exact in compositeMaskedEdit and slices 2x2 turnaround views', async () => {
    const orig = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer()
    const edited = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 240, g: 200, b: 100, alpha: 1 } } }).png().toBuffer()
    // Mask only right half (x >= 16)
    const mRaw = Buffer.alloc(32 * 32 * 4)
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const i = (y * 32 + x) * 4
        mRaw[i + 3] = x >= 20 ? 255 : 0
      }
    }
    const mask = await sharp(mRaw, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer()
    const comp = await compositeMaskedEdit(orig, edited, mask, { featherPx: 0 })
    const compRaw = await sharp(comp).ensureAlpha().raw().toBuffer()
    // Far left pixel (0,0) MUST stay bit-exact original (10,20,30)
    expect([compRaw[0], compRaw[1], compRaw[2]]).toEqual([10, 20, 30])
    // Far right pixel (31,0) MUST take edited (240,200,100)
    const rIdx = 31 * 4
    expect([compRaw[rIdx], compRaw[rIdx + 1], compRaw[rIdx + 2]]).toEqual([240, 200, 100])

    const feathered = await compositeMaskedEdit(orig, edited, mask, { featherPx: 4 })
    const pixels = await sharp(feathered).raw().toBuffer()
    expect([...pixels.subarray(19 * 4, 20 * 4)]).toEqual([10, 20, 30, 255])
    expect(pixels[20 * 4]).toBeGreaterThan(10)
    expect(pixels[20 * 4]).toBeLessThan(240)
    expect(pixels[31 * 4]).toBe(240)

    // 2x2 turnaround crop
    const sheet = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 50, g: 50, b: 50, alpha: 1 } } }).png().toBuffer()
    const views = await cropTurnaroundViews(sheet, { rows: 2, cols: 2, cells: ['front', 'side', 'back', 'top'] })
    expect(views.map(v => v.view)).toEqual(['front', 'side', 'back', 'top'])
    expect(views[0]!.width).toBeGreaterThan(28)
  })

  it('turns an alpha cut-out mask into a black-and-white one: white where the picture is to be redrawn', async () => {
    // alpha 0 on the central 16×16 square, a half-transparent column either side of the threshold, opaque elsewhere
    const raw = Buffer.alloc(32 * 32 * 4, 255)
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const inSquare = x >= 8 && x < 24 && y >= 8 && y < 24
        raw[(y * 32 + x) * 4 + 3] = inSquare ? 0 : x === 0 ? 127 : x === 1 ? 128 : 255
      }
    }
    const cutOut = await sharp(raw, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer()
    const mask = await alphaMaskToBinaryMask(cutOut)
    expect(mask).toMatchObject({ width: 32, height: 32, selected: 16 * 16 + 32 })
    const meta = await sharp(mask.png).metadata()
    // an ordinary opaque 8-bit PNG holding nothing but pure black and pure white
    expect(meta).toMatchObject({ format: 'png', width: 32, height: 32, hasAlpha: false, depth: 'uchar' })
    const rgb = await sharp(mask.png).raw().toBuffer({ resolveWithObject: true })
    expect(new Set(rgb.data)).toEqual(new Set([0, 255]))
    const grey = await sharp(mask.png).extractChannel(0).raw().toBuffer()
    expect(grey).toHaveLength(32 * 32)
    for (let i = 0; i < grey.length; i++) {
      const px = rgb.data.subarray(i * rgb.info.channels, (i + 1) * rgb.info.channels)
      expect(px.every(v => v === grey[i])).toBe(true)
    }
    const at = (x: number, y: number) => grey[y * 32 + x]
    expect([at(8, 8), at(23, 23), at(16, 16)]).toEqual([255, 255, 255])
    expect([at(7, 8), at(24, 23), at(31, 0), at(16, 7)]).toEqual([0, 0, 0, 0])
    // below half opaque counts as painted, half opaque and above does not
    expect([at(0, 0), at(1, 0)]).toEqual([255, 0])

    // nothing painted: nothing selected
    const untouched = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer()
    expect((await alphaMaskToBinaryMask(untouched)).selected).toBe(0)
  })

  it('counts the pixels of a picture that are not fully opaque, whatever its format', async () => {
    const rgba = (alphaAt: (i: number) => number) => {
      const raw = Buffer.alloc(16 * 16 * 4, 200)
      for (let i = 0; i < 16 * 16; i++) raw[i * 4 + 3] = alphaAt(i)
      return sharp(raw, { raw: { width: 16, height: 16, channels: 4 } })
    }
    // an alpha channel that is 255 everywhere is opaque
    expect(await countTransparentPixels(await rgba(() => 255).png().toBuffer())).toEqual({ total: 256, nonOpaque: 0, clear: 0 })
    // one pixel a single step below opaque is found
    expect(await countTransparentPixels(await rgba(i => (i === 37 ? 254 : 255)).png().toBuffer())).toEqual({ total: 256, nonOpaque: 1, clear: 0 })
    // clear and half-clear pixels are told apart
    const mixed = await rgba(i => (i < 64 ? 0 : i < 96 ? 128 : 255)).png().toBuffer()
    expect(await countTransparentPixels(mixed)).toEqual({ total: 256, nonOpaque: 96, clear: 64 })
    expect(await countTransparentPixels(await rgba(i => (i < 64 ? 0 : 255)).webp({ lossless: true }).toBuffer())).toEqual({ total: 256, nonOpaque: 64, clear: 64 })
    // no alpha channel at all: a three-channel PNG, a JPEG
    const opaque = sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    expect(await countTransparentPixels(await opaque.clone().png().toBuffer())).toEqual({ total: 256, nonOpaque: 0, clear: 0 })
    expect(await countTransparentPixels(await opaque.clone().jpeg().toBuffer())).toEqual({ total: 256, nonOpaque: 0, clear: 0 })
    // a file path works like bytes
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-alpha-')), 'mixed.png')
    fs.writeFileSync(file, mixed)
    expect(await countTransparentPixels(file)).toEqual({ total: 256, nonOpaque: 96, clear: 64 })
  })

  it('can keep the edit in a ring around the selection, fading out, with everything farther away bit-exact', async () => {
    const orig = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).png().toBuffer()
    const edited = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 240, g: 200, b: 100, alpha: 1 } } }).png().toBuffer()
    // alpha cut-out mask: the 16×16 square at (24..39, 24..39) is to be redrawn
    const raw = Buffer.alloc(64 * 64 * 4, 255)
    for (let y = 24; y < 40; y++) for (let x = 24; x < 40; x++) raw[(y * 64 + x) * 4 + 3] = 0
    const mask = await sharp(raw, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer()
    const out = await sharp(await compositeMaskedEdit(orig, edited, mask, { invertMaskAlpha: true, outside: { solidPx: 4, fadePx: 8 } })).raw().toBuffer()
    const red = (x: number, y: number) => out[(y * 64 + x) * 4]!
    const pixel = (x: number, y: number) => [...out.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]

    // the selection itself and the 4 px next to it: the edit, whole (no inward feather)
    expect(pixel(24, 24)).toEqual([240, 200, 100, 255])
    expect(pixel(39, 32)).toEqual([240, 200, 100, 255])
    for (const x of [40, 41, 42, 43]) expect(pixel(x, 32)).toEqual([240, 200, 100, 255])
    // the next 8 px: a blend that only ever gets closer to the original
    const fade = [44, 45, 46, 47, 48, 49, 50].map(x => red(x, 32))
    expect(fade[0]).toBeLessThan(240)
    expect(fade.at(-1)).toBeGreaterThan(10)
    for (let i = 1; i < fade.length; i++) expect(fade[i]!).toBeLessThan(fade[i - 1]!)
    // 12 px out and beyond: the original, exactly
    for (const x of [51, 52, 60, 63]) expect(pixel(x, 32)).toEqual([10, 20, 30, 255])
    expect(pixel(0, 0)).toEqual([10, 20, 30, 255])
    // distance is measured in a straight line: 4 px across is whole, 3 px across and 3 down (4.24 px) is not
    expect(red(43, 39)).toBe(240)
    expect(red(42, 42)).toBeLessThan(240)
    expect(red(42, 42)).toBeGreaterThan(fade[0]! - 1)
    // and round the corner it ends where a circle would, not a square
    expect(pixel(48, 48)).toEqual([10, 20, 30, 255])

    // every pixel farther than 12 px from the square is untouched
    const before = await sharp(orig).raw().toBuffer()
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const dx = Math.max(24 - x, 0, x - 39)
        const dy = Math.max(24 - y, 0, y - 39)
        if (Math.hypot(dx, dy) < 12) continue
        const i = (y * 64 + x) * 4
        expect(out.subarray(i, i + 4).equals(before.subarray(i, i + 4)), `${x},${y}`).toBe(true)
      }
    }

    // without `outside` nothing next to the selection changes, as before
    const strict = await sharp(await compositeMaskedEdit(orig, edited, mask, { invertMaskAlpha: true, featherPx: 4 })).raw().toBuffer()
    expect([...strict.subarray((32 * 64 + 40) * 4, (32 * 64 + 40) * 4 + 4)]).toEqual([10, 20, 30, 255])

    // a markup-style layer (opaque = selected) gets the same ring
    const markupRaw = Buffer.alloc(64 * 64 * 4)
    for (let y = 24; y < 40; y++) for (let x = 24; x < 40; x++) markupRaw[(y * 64 + x) * 4 + 3] = 255
    const markup = await sharp(markupRaw, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer()
    const viaMarkup = await sharp(await compositeMaskedEdit(orig, edited, markup, { outside: { solidPx: 4, fadePx: 8 } })).raw().toBuffer()
    expect(viaMarkup.equals(out)).toBe(true)

    // a ring of zero width: exactly the selection
    const none = await sharp(await compositeMaskedEdit(orig, edited, mask, { invertMaskAlpha: true, outside: { solidPx: 0, fadePx: 0 } })).raw().toBuffer()
    expect([...none.subarray((32 * 64 + 39) * 4, (32 * 64 + 39) * 4 + 4)]).toEqual([240, 200, 100, 255])
    expect([...none.subarray((32 * 64 + 40) * 4, (32 * 64 + 40) * 4 + 4)]).toEqual([10, 20, 30, 255])
  })
})

describe('diagnostics & read-only local MCP scanner', () => {
  it('returns OS install commands and scans local MCP config without exposing secret values', () => {
    expect(installCommandFor('uvx', 'darwin')).toBe('brew install uv')
    expect(locateExecutable(process.execPath)).toBe(process.execPath)

    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-mcp-scan-'))
    fs.writeFileSync(path.join(fakeHome, '.claude.json'), JSON.stringify({
      mcpServers: {
        tripo: { command: 'uvx', args: ['tripo-mcp'], env: { TRIPO_API_KEY: 'tsk_secret_never_return' } },
        other: { url: 'http://127.0.0.1:9999/mcp' }
      }
    }))
    const found = scanLocalMcpConfigs({ home: fakeHome, filter: /tripo/i })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ sourceApp: 'Claude Code', name: 'tripo', transport: 'mcp-stdio', command: 'uvx', args: ['tripo-mcp'], envKeys: ['TRIPO_API_KEY'] })
    expect(JSON.stringify(found)).not.toContain('tsk_secret_never_return')
    fs.rmSync(fakeHome, { recursive: true, force: true })
  })
})

it('reports a repeated MCP cursor in Chinese and English', async () => {
  const pool = new McpClientPool()
  const connect = vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined)
  const list = vi.spyOn(Client.prototype, 'listTools').mockResolvedValue({ tools: [], nextCursor: 'same' })
  try {
    await expect(pool.inspect({ kind: 'stdio', command: 'unused' })).rejects.toMatchObject({
      message: 'MCP 返回了重复的工具列表页',
      errorI18n: { source: 'MCP 返回了重复的工具列表页', translations: { en: 'MCP returned the same page of tools twice.' } }
    })
    expect(list).toHaveBeenCalledTimes(2)
    list.mockRejectedValueOnce(new Error('HTTP 401 configured Bearer other42 /page?sig=private'))
    await expect(pool.inspect({ kind: 'stdio', command: 'unused', env: { TRIPO_API_KEY: 'configured' } }))
      .rejects.toThrow('HTTP 401 [redacted] Bearer [redacted] /page?[redacted]')
  } finally {
    await pool.closeAll()
    list.mockRestore()
    connect.mockRestore()
  }
})

it('does not expose the HTTP body or JSON parser excerpts from the MCP transport', async () => {
  const pool = new McpClientPool()
  const mock = vi.spyOn(globalThis, 'fetch')
  try {
    for (const [status, type, text] of [
      [502, 'text/html', '<html>raw-marker</html>'], [200, 'application/json', 'raw-marker'],
      [200, 'text/html', 'raw-marker'], [201, 'text/plain', 'raw-marker'], [200, 'application/json', '{"different":"raw-marker"}']
    ] as const) {
      mock.mockImplementation(async () => new Response(text, { status, headers: { 'content-type': type } }))
      const err = await pool.inspect({ kind: 'http', url: 'https://gateway.invalid/mcp' }).catch(e => e)
      expect(err.message).toContain(`HTTP ${status}`)
      expect(err.errorI18n.translations.en).toContain('unexpected response format')
      expect(JSON.stringify(err)).not.toContain('raw-marker')
    }
    mock.mockImplementation(async (_url, init) => Response.json({
      jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, error: { code: -32602, message: 'raw-marker' }
    }))
    const rpc = await pool.inspect({ kind: 'http', url: 'https://gateway.invalid/mcp' }).catch(e => e)
    expect(rpc.message).toContain('-32602')
    expect(rpc.message).not.toContain('raw-marker')
  } finally {
    mock.mockRestore()
    await pool.closeAll()
  }
})
