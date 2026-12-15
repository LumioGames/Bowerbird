import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { assetFileFor, fileRefFor, sampleDir, SAMPLE_HTML, SAMPLE_JSON, SAMPLE_MARKDOWN, SAMPLE_TEXT } from '@bowerbird/plugin-sdk/testing'
import { docFormat } from './server.js'

const files = sampleDir('bb-doc-')
afterAll(() => files.cleanup())

describe('docFormat', () => {
  it('claims text documents by extension and refuses binary content', async () => {
    expect(await docFormat.match(fileRefFor(files.write('chest.md', SAMPLE_MARKDOWN)))).toEqual({ format: 'doc', confidence: 1 })
    expect(await docFormat.match(fileRefFor(files.write('bin.txt', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 1]))))).toBeNull()
    expect(await docFormat.match(fileRefFor(files.write('pic.png', 'text')))).toBeNull()
  })

  it('claims a bundle that has an index.html, and reads it', async () => {
    files.write('shop_v2/index.html', SAMPLE_HTML)
    files.write('shop_v2/shop.js', 'console.log(1)')
    files.write('plain/readme.txt', 'x')
    const ref = fileRefFor(files.dir + '/shop_v2')
    expect(ref.bundle).toBe(true)
    expect(await docFormat.match(ref)).toEqual({ format: 'doc', confidence: 0.9 })
    expect(await docFormat.match(fileRefFor(files.dir + '/plain'))).toBeNull()
    const p = await docFormat.probe!(assetFileFor(files.dir + '/shop_v2'))
    expect(p.tech.title).toBe('商店界面原型')
  })

  it('probes Markdown: title, counts, target size from front matter, text, excerpt', async () => {
    const p = await docFormat.probe!(assetFileFor(files.write('chest.md', SAMPLE_MARKDOWN)))
    expect(p.tech).toMatchObject({ title: '宝箱', targetWidth: 1.26, targetHeight: 0.95, targetDepth: 0.87, lines: 16 })
    expect(p.tech.words).toBeGreaterThan(20)
    expect(p.text!.startsWith('新手村第一个可以打开的容器')).toBe(true)
    expect(p.text!.endsWith('宝箱')).toBe(true)
    expect(p.text).not.toContain('size:')
    expect((p.analysis as { excerpt: string }).excerpt.startsWith('新手村第一个可以打开的容器')).toBe(true)
    expect(p.badge).toBe('MD')
  })

  it('reports relative images in Markdown as slot names', async () => {
    const p = await docFormat.probe!(assetFileFor(files.write('guide.md', '# 规范\n\n![](tex/chest_basecolor.png)\n![](https://x.y/z.png)\n')))
    expect(p.references).toEqual(['tex/chest_basecolor.png'])
  })

  it('probes HTML, TXT and JSON', async () => {
    const h = await docFormat.probe!(assetFileFor(files.write('shop.html', SAMPLE_HTML)))
    expect(h.tech).toMatchObject({ title: '商店界面原型', lines: 3 })
    expect(h.text).toContain('杂货铺')
    expect(h.text).not.toContain('document.title')
    // the grid cell shows the title and the page's visible text, never its source
    expect((h.analysis as { excerpt: string }).excerpt).toBe('杂货铺货架 4×2')
    const t = await docFormat.probe!(assetFileFor(files.write('changelog.txt', SAMPLE_TEXT)))
    expect(t.tech).toMatchObject({ title: 'changelog.txt', lines: 2 })
    const j = await docFormat.probe!(assetFileFor(files.write('export_presets.json', SAMPLE_JSON)))
    expect(j.tech).toMatchObject({ title: 'export_presets.json', valid: true, lines: 5 })
    expect((j.analysis as { excerpt: string }).excerpt.startsWith('{ "version": 2')).toBe(true)
    expect((await docFormat.probe!(assetFileFor(files.write('broken.json', '{ nope')))).tech.valid).toBe(false)
  })

  it('summarises the title, the target size and the opening lines', async () => {
    const s = await docFormat.summarize!(assetFileFor(files.write('chest.md', SAMPLE_MARKDOWN)))
    expect(s.text.split('\n').slice(0, 4)).toEqual(['标题：宝箱', '目标尺寸：1.26 × 0.95 × 0.87 m（宽 × 高 × 深）', '', '新手村第一个可以打开的容器。玩家在这里学会「靠近、交互、获得」。'])
    const t = await docFormat.summarize!(assetFileFor(files.write('n.txt', 'line one\nline two\n')))
    expect(t.text).toBe('标题：n.txt\n\nline one\nline two')
    expect(t.textI18n).toEqual({ source: t.text, translations: { en: 'The title is “n.txt”.\n\nline one\nline two' } })
    expect(s.textI18n?.translations.en?.split('\n').slice(0, 2)).toEqual(['The title is “宝箱”.', 'The target size is 1.26 × 0.95 × 0.87 m (width × height × depth).'])
    expect(s.textI18n?.translations.en?.split('\n').slice(2)).toEqual(s.text.split('\n').slice(2))
  })

  it('marks every document with its type (the grid badge, ADR-094)', async () => {
    const badge = async (name: string, data: string) => (await docFormat.probe!(assetFileFor(files.write(name, data)))).badge
    expect(await badge('shop.html', SAMPLE_HTML)).toBe('HTML')
    expect(await badge('changelog.txt', SAMPLE_TEXT)).toBe('TXT')
    expect(await badge('export_presets.json', SAMPLE_JSON)).toBe('JSON')
    expect(await badge('notes.markdown', '# x\n')).toBe('MD')
    expect((await docFormat.probe!(assetFileFor(files.dir + '/shop_v2'))).badge).toBe('HTML')
  })

  it('does not implement server thumbnails (thumbnail: none)', () => {
    expect(docFormat.thumbnail).toBeUndefined()
  })
})

/**
 * Shaders, YAML, TOML, INI, CSV and XML as plain text (ADR-093), on the samples `fixtures/scripts/generate-text-formats.mjs`
 * writes (a folder of files only, like one Bowerbird has never seen).
 */
describe('source and config files', () => {
  const REPO = path.resolve(import.meta.dirname, '../../..')
  const out = sampleDir('bb-doc-text-formats-')
  afterAll(() => out.cleanup())
  const generated = JSON.parse(execFileSync(process.execPath, [path.join(REPO, 'fixtures/scripts/generate-text-formats.mjs'), path.join(out.dir, 'lib'), '--json'], { encoding: 'utf8' })) as { target: string; files: Array<{ path: string; as: string | null }> }
  const abs = (rel: string) => path.join(generated.target, rel)
  const read = (rel: string) => fs.readFileSync(abs(rel), 'utf8')
  const claimed = generated.files.filter(f => f.as && !f.path.endsWith('.json'))

  it('the generator wrote the samples', () => {
    expect(claimed.map(f => f.path)).toEqual([
      'looks/town-toon.glsl', 'shaders/outline.vert', 'shaders/outline.frag', 'shaders/water.hlsl', 'shaders/fog.wgsl', 'shaders/grass.shader',
      'shaders/dissolve.gdshader', 'config/export.yaml', 'config/build.toml', 'config/settings.ini', 'config/engine.cfg', 'data/items.csv',
      'data/drops.tsv', 'data/dialogue.xml'
    ])
  })

  it.each(claimed)('claims $path as text and reads it ($as)', async f => {
    // half a document's confidence: a plugin that reads the format for what it is wins at the same priority
    expect(await docFormat.match(fileRefFor(abs(f.path)))).toEqual({ format: 'doc', confidence: 0.5 })
    const src = read(f.path)
    const p = await docFormat.probe!(assetFileFor(abs(f.path)))
    const name = path.basename(f.path)
    expect(p.badge).toBe(f.as)
    expect(p.tech).toMatchObject({ title: name, lines: src.split('\n').length - 1 })
    expect(p.tech.words).toBeGreaterThan(3)
    // the whole text goes to search, as written
    expect(p.text).toBe(src)
    expect(p.analysis).toMatchObject({ title: name, kind: 'source' })
    // the grid cell shows the opening lines as lines
    const excerpt = (p.analysis as { excerpt: string }).excerpt.split('\n')
    expect(excerpt.length).toBeGreaterThan(1)
    expect(excerpt.length).toBeLessThanOrEqual(8)
    expect(src.split('\n').filter(l => l.trim())[0]!.replace(/\t/g, '  ').startsWith(excerpt[0]!.replace(/…$/, ''))).toBe(true)
    // nothing that would tie the file to others or hide it
    expect(p.references).toBeUndefined()
    expect(p.embedded).toBeUndefined()
    expect(p.auxiliary).toBeUndefined()
  })

  it('reads the shader a LookDev names, and the LookDev itself as JSON', async () => {
    const glsl = await docFormat.probe!(assetFileFor(abs('looks/town-toon.glsl')))
    expect((glsl.analysis as { excerpt: string }).excerpt.split('\n').slice(0, 3)).toEqual([
      '// 星落镇 · 卡通着色：一层天光托底，一盏太阳，漫反射分三档，边缘提一圈亮边。',
      '// 数值由同目录的 town-day.lookdev.json 给，着色本身不认引擎。',
      'uniform vec3 toonSky;'
    ])
    expect(glsl.text).toContain('vec3 toonShade(vec3 baseColor, vec3 normal, vec3 viewDir)')
    const look = fileRefFor(abs('looks/town-day.lookdev.json'))
    expect(await docFormat.match(look)).toEqual({ format: 'doc', confidence: 1 })
    const json = await docFormat.probe!(assetFileFor(abs('looks/town-day.lookdev.json')))
    expect(json).toMatchObject({ badge: 'JSON', tech: { valid: true, title: 'town-day.lookdev.json' } })
    expect(json.references).toBeUndefined()
  })

  it('summarises a source file as its name and opening lines', async () => {
    const s = await docFormat.summarize!(assetFileFor(abs('config/engine.cfg')))
    expect(s.text).toBe('标题：engine.cfg\n\n# 引擎启动参数\nrenderer=forward\nshadows=on\nmax_fps=60')
  })

  it('refuses binary content behind a text extension', async () => {
    expect(generated.files.find(f => f.path === 'data/packed.cfg')!.as).toBeNull()
    expect(await docFormat.match(fileRefFor(abs('data/packed.cfg')))).toBeNull()
    expect(await docFormat.match(fileRefFor(out.write('blob.glsl', new Uint8Array([0x03, 0x02, 0x23, 0x07, 0, 0, 1, 0]))))).toBeNull()
    expect(await docFormat.match(fileRefFor(out.write('utf16.yaml', new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x3a, 0x00, 0x20, 0x00, 0x31, 0x00]))))).toEqual({ format: 'doc', confidence: 0.5 })
  })

  it('does not claim program source or style sheets', async () => {
    for (const name of ['app.js', 'tool.mjs', 'style.css', 'cut.py', 'view.ts']) expect(await docFormat.match(fileRefFor(out.write(name, 'x = 1\n'))), name).toBeNull()
  })

  it('only reads: matching, probing and summarising leave every file as it was, and write nothing', async () => {
    const snapshot = () => {
      const all: Record<string, string> = {}
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name)
          if (e.isDirectory()) walk(p)
          else all[path.relative(generated.target, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') + ':' + fs.statSync(p).mtimeMs
        }
      }
      walk(generated.target)
      return all
    }
    const before = snapshot()
    expect(Object.keys(before).sort()).toEqual(generated.files.map(f => f.path).sort())
    for (const f of generated.files.filter(x => x.as)) {
      await docFormat.match(fileRefFor(abs(f.path)))
      await docFormat.probe!(assetFileFor(abs(f.path)))
      await docFormat.summarize!(assetFileFor(abs(f.path)))
    }
    expect(snapshot()).toEqual(before)
  })
})
