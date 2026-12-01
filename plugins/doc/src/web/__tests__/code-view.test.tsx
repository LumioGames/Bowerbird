/**
 * Source and config files in the page (ADR-093, ADR-094): the viewer shows them monospace with line numbers and
 * colours, the grid cell shows their opening lines as lines. Rendered in jsdom with a file source that hands out
 * the text.
 */
import * as React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { AssetDetail, AssetSummary } from '@bowerbird/schema'
import type { FileSource } from '@bowerbird/plugin-sdk/web'
import web from '../index'
import { DocViewer } from '../Viewer'
import { DocGridCell } from '../GridCell'
import { CodeView, PAGE } from '../code'

afterEach(cleanup)

const GLSL = '// 卡通着色\nuniform vec3 toonSky;\n\nvec3 toonShade(vec3 baseColor) {\n\treturn baseColor * 1.5; /* 提亮 */\n}\n'

function sourceOf(text: string): FileSource {
  return {
    url: '/file', version: null,
    fetch: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
    slotUrl: () => null, fetchSlot: async () => null, bundleUrl: inner => '/bundle/' + inner
  }
}
const asset = (name: string, extra: Partial<AssetDetail> = {}) => ({ id: 'a1', name, path: 'looks/' + name, format: 'doc', bundle: false, tech: {}, ...extra }) as unknown as AssetDetail

/** The text of each rendered line, without its number. */
const lineTexts = (root: Element) => [...root.querySelectorAll('[data-line]')].map(n => n.nextElementSibling!.textContent)

describe('viewer: a shader file', () => {
  it('shows every line behind its number, monospace, with colours', async () => {
    const { container } = render(<DocViewer asset={asset('town-toon.glsl')} source={sourceOf(GLSL)} />)
    const code = await waitFor(() => { const el = container.querySelector('[data-code]'); expect(el).not.toBeNull(); return el! })
    expect(code.getAttribute('data-code')).toBe('c')
    expect(code.className).toContain('font-mono')
    expect([...code.querySelectorAll('[data-line]')].map(n => n.textContent)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(lineTexts(code)).toEqual(['// 卡通着色', 'uniform vec3 toonSky;', '', 'vec3 toonShade(vec3 baseColor) {', '\treturn baseColor * 1.5; /* 提亮 */', '}'])
    // line numbers are not text: hidden from assistive technology and left out of a selection
    for (const n of code.querySelectorAll('[data-line]')) {
      expect(n.getAttribute('aria-hidden')).toBe('true')
      expect(n.className).toContain('select-none')
    }
    // an empty line still takes a row (and a line break when copied)
    expect(code.querySelectorAll('[data-line="3"] + span br')).toHaveLength(1)
    const marks = (type: string) => [...code.querySelectorAll(`[data-tok="${type}"]`)].map(n => n.textContent)
    expect(marks('comment')).toEqual(['// 卡通着色', '/* 提亮 */'])
    expect(marks('keyword')).toEqual(['uniform', 'return'])
    expect(marks('type')).toEqual(['vec3', 'vec3', 'vec3'])
    expect(marks('number')).toEqual(['1.5'])
  })

  it('has no display switch (there is one way to show it), in the detail page or the quick look', async () => {
    const detail = render(<DocViewer asset={asset('town-toon.glsl')} source={sourceOf(GLSL)} />)
    await waitFor(() => expect(detail.container.querySelector('[data-code]')).not.toBeNull())
    expect(detail.container.querySelector('[role="radiogroup"]')).toBeNull()
    cleanup()
    const quick = render(<DocViewer asset={asset('town-toon.glsl')} source={sourceOf(GLSL)} mode="quicklook" />)
    await waitFor(() => expect(quick.container.querySelectorAll('[data-line]')).toHaveLength(6))
    expect(quick.container.querySelector('[role="toolbar"]')).toBeNull()
  })

  it('each format gets its own colouring; CSV has none', async () => {
    const shown = async (name: string, text: string) => {
      const { container } = render(<DocViewer asset={asset(name)} source={sourceOf(text)} />)
      const code = await waitFor(() => { const el = container.querySelector('[data-code]'); expect(el).not.toBeNull(); return el! })
      const out = { lang: code.getAttribute('data-code'), marks: [...code.querySelectorAll('[data-tok]')].map(n => `${n.getAttribute('data-tok')}:${n.textContent}`), lines: lineTexts(code) }
      cleanup()
      return out
    }
    expect(await shown('export.yaml', 'version: 2 # v\n')).toEqual({ lang: 'yaml', marks: ['key:version', 'number:2', 'comment:# v'], lines: ['version: 2 # v'] })
    expect(await shown('build.toml', '[paths]\nout = "b"\n')).toMatchObject({ lang: 'toml', marks: ['section:[paths]', 'key:out', 'string:"b"'] })
    expect(await shown('settings.ini', '; c\non = yes\n')).toMatchObject({ lang: 'ini', marks: ['comment:; c', 'key:on', 'keyword:yes'] })
    expect(await shown('dialogue.xml', '<a b="c">t</a>\n')).toMatchObject({ lang: 'xml', marks: ['tag:a', 'attr:b', 'string:"c"', 'tag:a'] })
    expect(await shown('items.csv', 'id,name\r\n1,"a, b"\r\n')).toEqual({ lang: 'plain', marks: [], lines: ['id,name', '1,"a, b"'] })
  })

  it('TXT, JSON and Markdown are shown as before', async () => {
    const txt = render(<DocViewer asset={asset('notes.txt')} source={sourceOf('一行\n两行\n')} />)
    await waitFor(() => expect(txt.container.querySelector('pre')?.textContent).toBe('一行\n两行\n'))
    expect(txt.container.querySelector('[data-code]')).toBeNull()
    cleanup()
    const json = render(<DocViewer asset={asset('day.lookdev.json')} source={sourceOf('{"bowerbird":"lookdev","version":1}')} />)
    await waitFor(() => expect(json.container.querySelector('details')).not.toBeNull())
    expect(json.container.querySelector('[data-code]')).toBeNull()
    expect(json.container.querySelector('[role="radiogroup"]')).not.toBeNull()
  })
})

describe('code view', () => {
  it('copying everything gives the file itself', () => {
    const { container } = render(<CodeView text={GLSL} lang="c" />)
    const code = container.querySelector('[data-code]')!
    const range = document.createRange()
    range.selectNodeContents(code)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    let copied: string | null = null
    fireEvent.copy(code, { clipboardData: { setData: (_type: string, data: string) => { copied = data } } })
    expect(copied).toBe(GLSL)
    // a part of it copies what the browser selected
    range.selectNodeContents(code.querySelector('[data-line="2"]')!.nextElementSibling!)
    sel.removeAllRanges()
    sel.addRange(range)
    copied = null
    fireEvent.copy(code, { clipboardData: { setData: (_type: string, data: string) => { copied = data } } })
    expect(copied).toBeNull()
  })

  it('a long file shows its first lines and more on request', () => {
    const n = PAGE * 2 + 10
    const text = Array.from({ length: n }, (_, i) => `row ${i + 1}`).join('\n')
    const { container, getByRole } = render(<CodeView text={text} lang="plain" />)
    expect(container.querySelectorAll('[data-line]')).toHaveLength(PAGE)
    // the gutter fits the last line number of the whole file
    expect((container.querySelector('[data-code]') as HTMLElement).style.getPropertyValue('--bb-gutter')).toBe(`${String(n).length + 3}ch`)
    expect(getByRole('button').textContent).toBe(`再显示 5,000 行（还有 5,010 行）`)
    fireEvent.click(getByRole('button'))
    expect(container.querySelectorAll('[data-line]')).toHaveLength(PAGE * 2)
    expect(getByRole('button').textContent).toBe('再显示 10 行（还有 10 行）')
    fireEvent.click(getByRole('button'))
    expect(container.querySelectorAll('[data-line]')).toHaveLength(n)
    expect(container.querySelector('button')).toBeNull()
    expect(container.querySelector(`[data-line="${n}"]`)!.nextElementSibling!.textContent).toBe(`row ${n}`)
  })
})

describe('grid cell', () => {
  const summary = (name: string, cellText: AssetSummary['cellText'], extra: Partial<AssetSummary> = {}) => ({ id: 'a1', name, path: name, format: 'doc', bundle: false, cellText, ...extra }) as unknown as AssetSummary
  const cell = (a: AssetSummary, size = 168) => render(<DocGridCell asset={a} size={size} hover={{ active: false, x: 0 }} thumbnail={null} />).container.firstElementChild as HTMLElement

  it('a source file: the name, then its opening lines as lines, monospace', () => {
    const el = cell(summary('town-toon.glsl', { title: 'town-toon.glsl', excerpt: '// 卡通着色\nuniform vec3 toonSky;\n  float a;' }))
    expect(el.getAttribute('data-doc-kind')).toBe('source')
    expect(el.querySelector('b')!.textContent).toBe('town-toon.glsl')
    const pre = el.querySelector('pre')!
    expect(pre.textContent).toBe('// 卡通着色\nuniform vec3 toonSky;\n  float a;')
    expect(pre.className).toContain('font-mono')
    expect(pre.className).toContain('whitespace-pre')
    expect(el.querySelector('p')).toBeNull()
  })
  it('JSON is monospace too; prose stays as it was', () => {
    const json = cell(summary('export_presets.json', { title: 'export_presets.json', excerpt: '{ "version": 2 }' }))
    expect(json.getAttribute('data-doc-kind')).toBe('json')
    expect(json.querySelector('p')!.className).toContain('font-mono')
    cleanup()
    const md = cell(summary('chest.md', { title: '宝箱', excerpt: '新手村第一个可以打开的容器。' }))
    expect(md.getAttribute('data-doc-kind')).toBe('markdown')
    expect(md.querySelector('b')!.textContent).toBe('宝箱')
    expect(md.querySelector('p')!.textContent).toBe('新手村第一个可以打开的容器。')
    expect(md.querySelector('p')!.className).not.toContain('font-mono')
    expect(md.querySelector('pre')).toBeNull()
    cleanup()
    const bundle = cell(summary('shop_v2', { title: '商店界面原型' }, { bundle: true }))
    expect(bundle.getAttribute('data-doc-kind')).toBe('html')
    expect(bundle.querySelector('p')).toBeNull()
  })
  it('the type mark is the badge as the server wrote it, in every language', () => {
    // the shell draws `asset.badge` in the cell's corner; without `formatBadge` it is shown as it is
    expect(web.formats!.doc!.formatBadge).toBeUndefined()
    expect(web.formats!.doc!.GridCell).toBe(DocGridCell)
  })
})
