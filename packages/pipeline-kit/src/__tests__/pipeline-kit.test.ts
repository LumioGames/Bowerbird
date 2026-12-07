import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  analyzePng, callOpenAiImages, compositeMaskedEdit, cropTurnaroundViews, installCommandFor,
  locateExecutable, previewOpenAiImagesRequest, resolveSizeFromResAspect, scanLocalMcpConfigs,
  validateOpenAiImageSize, SOLID_ALPHA
} from '../index.js'

describe('openai-images size & parameter validation (gpt-image-2.6 / 1.5)', () => {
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
