import { describe, expect, it } from 'vitest'
import { runWithin } from '@bowerbird/plugin-sdk/testing'
import type { CodeLang } from '../../shared/text.js'
import { highlightLines, MAX_HIGHLIGHT, MAX_LINE, tokenizeLine, type Token } from './highlight.js'

/** Only the marked runs of a line: `type:text`. */
const marks = (tokens: Token[]) => tokens.filter(t => t[0]).map(t => `${t[0]}:${t[1]}`)
const line = (lang: CodeLang, src: string, state = '') => marks(tokenizeLine(lang, src, state).tokens)
const whole = (lang: CodeLang, src: string) => highlightLines(lang, src.split('\n'), src.length)!.map(marks)
/** Whatever is marked, the text itself is never changed. */
const text = (tokens: Token[]) => tokens.map(t => t[1]).join('')

describe('C-like shader languages', () => {
  it('GLSL: comments, preprocessor, keywords, types, numbers', () => {
    expect(line('c', '#version 300 es')).toEqual(['meta:#version', 'number:300'])
    expect(line('c', '  #  define SAMPLES 4 // taps')).toEqual(['meta:#  define', 'number:4', 'comment:// taps'])
    expect(line('c', 'uniform vec3 toonSky; // 天色')).toEqual(['keyword:uniform', 'type:vec3', 'comment:// 天色'])
    expect(line('c', 'float lit = floor(x * 3.0 + .5) / 1e-3;')).toEqual(['type:float', 'number:3.0', 'number:.5', 'number:1e-3'])
    expect(line('c', 'if (n < 0x1F) { discard; } else return vec4(a.xyz, 1.0);')).toEqual(['keyword:if', 'number:0x1F', 'keyword:discard', 'keyword:else', 'keyword:return', 'type:vec4', 'number:1.0'])
    expect(line('c', 'mat4x3 m; sampler2DShadow s; ivec2 i; myvec3 v; vec5 w;')).toEqual(['type:mat4x3', 'type:sampler2DShadow', 'type:ivec2'])
  })
  it('a block comment runs over lines and ends where it ends', () => {
    expect(whole('c', 'a /* one\ntwo\nthree */ float b;\nint c; /* x */ /* y')).toEqual([['comment:/* one'], ['comment:two'], ['comment:three */', 'type:float'], ['type:int', 'comment:/* x */', 'comment:/* y']])
    expect(tokenizeLine('c', 'still inside', 'comment')).toEqual({ tokens: [['comment', 'still inside']], state: 'comment' })
    // `//` inside a block comment does not end it, and a line comment does not start a block
    expect(tokenizeLine('c', '// not /* open').state).toBe('')
  })
  it('HLSL, WGSL, ShaderLab and Godot shaders', () => {
    expect(line('c', 'Texture2D NormalMap : register(t0);')).toEqual(['type:Texture2D', 'keyword:register'])
    expect(line('c', 'float4 PSMain(float2 uv : TEXCOORD0) : SV_Target {')).toEqual(['type:float4', 'type:float2'])
    expect(line('c', 'fn apply_fog(color: vec3f, distance: f32) -> vec3f {')).toEqual(['keyword:fn', 'type:vec3f', 'type:f32', 'type:vec3f'])
    expect(line('c', '  let amount = 1.0 - exp(-d);')).toEqual(['keyword:let', 'number:1.0'])
    expect(line('c', 'Shader "Xingluo/Grass"')).toEqual(['keyword:Shader', 'string:"Xingluo/Grass"'])
    expect(line('c', '_MainTex ("Base \\"Color\\"", 2D) = "white" {}')).toEqual(['string:"Base \\"Color\\""', 'number:2D', 'string:"white"'])
    expect(line('c', 'shader_type spatial;')).toEqual(['keyword:shader_type'])
  })
})

describe('YAML', () => {
  it('keys, strings, numbers, booleans, comments', () => {
    expect(line('yaml', '# 导出设置')).toEqual(['comment:# 导出设置'])
    expect(line('yaml', 'version: 2')).toEqual(['key:version', 'number:2'])
    expect(line('yaml', '  compress: true   # 压缩')).toEqual(['key:compress', 'keyword:true', 'comment:# 压缩'])
    expect(line('yaml', '  - name: mobile')).toEqual(['key:name'])
    expect(line('yaml', '    notes: "原尺寸: 导出"')).toEqual(['key:notes', 'string:"原尺寸: 导出"'])
    expect(line('yaml', "title: 'it''s'")).toEqual(['key:title', "string:'it''s'"])
    expect(line('yaml', 'scale: 0.5')).toEqual(['key:scale', 'number:0.5'])
    expect(line('yaml', 'empty: ~')).toEqual(['key:empty', 'keyword:~'])
    expect(line('yaml', '"quoted key": no')).toEqual(['key:"quoted key"', 'keyword:no'])
  })
  it('flow collections, anchors, document marks; no key in a URL or a time', () => {
    expect(line('yaml', 'suffixes: [basecolor, 2, "orm"]')).toEqual(['key:suffixes', 'number:2', 'string:"orm"'])
    expect(line('yaml', 'base: &defaults')).toEqual(['key:base', 'meta:&defaults'])
    expect(line('yaml', '  <<: *defaults')).toEqual(['key:<<', 'meta:*defaults'])
    expect(line('yaml', '---')).toEqual(['meta:---'])
    expect(line('yaml', '- http://example.com/a#b')).toEqual([])
    expect(line('yaml', 'at: 12:30')).toEqual(['key:at'])
    expect(line('yaml', 'a#b: c # d')).toEqual(['key:a#b', 'comment:# d'])
  })
})

describe('TOML and INI', () => {
  it('TOML: tables, keys, strings, numbers, dates, booleans, comments', () => {
    expect(line('toml', '[paths]')).toEqual(['section:[paths]'])
    expect(line('toml', '[[bundle]] # 一个包')).toEqual(['section:[[bundle]]', 'comment:# 一个包'])
    expect(line('toml', 'title = "星落镇"')).toEqual(['key:title', 'string:"星落镇"'])
    expect(line('toml', "output = 'build/out'")).toEqual(['key:output', "string:'build/out'"])
    expect(line('toml', 'release = 2026-11-25')).toEqual(['key:release', 'number:2026-11-25'])
    expect(line('toml', 'max_mb = 12.5#x')).toEqual(['key:max_mb', 'number:12.5', 'comment:#x'])
    expect(line('toml', 'compress = true')).toEqual(['key:compress', 'keyword:true'])
    expect(line('toml', 'include = ["chest.glb", 1_000, on]')).toEqual(['key:include', 'string:"chest.glb"', 'number:1_000'])
    expect(line('toml', '"a = b" = 1')).toEqual(['key:"a = b"', 'number:1'])
  })
  it('a TOML multi-line string runs over lines', () => {
    expect(whole('toml', 'text = """one\ntwo = 2\nend""" # done\nn = 1')).toEqual([['key:text', 'string:"""one'], ['string:two = 2'], ['string:end"""', 'comment:# done'], ['key:n', 'number:1']])
  })
  it('INI: sections, `;` and `#` comments, on / off words', () => {
    expect(line('ini', '; 预览窗口')).toEqual(['comment:; 预览窗口'])
    expect(line('ini', '[window]')).toEqual(['section:[window]'])
    expect(line('ini', 'width = 1280')).toEqual(['key:width', 'number:1280'])
    expect(line('ini', 'shadows=on ; 阴影')).toEqual(['key:shadows', 'keyword:on', 'comment:; 阴影'])
    expect(line('ini', 'size = 1280x720')).toEqual(['key:size'])
    expect(line('ini', 'device = "默认输出"')).toEqual(['key:device', 'string:"默认输出"'])
    expect(line('ini', 'path = a;b#c')).toEqual(['key:path'])
  })
})

describe('XML', () => {
  it('tags, attributes, strings, comments, declarations', () => {
    expect(line('xml', '<?xml version="1.0" encoding="UTF-8"?>')).toEqual(['meta:<?xml version="1.0" encoding="UTF-8"?>'])
    expect(line('xml', '<!-- 对话 -->')).toEqual(['comment:<!-- 对话 -->'])
    expect(line('xml', '<dialogue npc="merchant" start=\'greet\'>')).toEqual(['tag:dialogue', 'attr:npc', 'string:"merchant"', 'attr:start', "string:'greet'"])
    expect(line('xml', '  <line id="greet">欢迎光临 a < b</line>')).toEqual(['tag:line', 'attr:id', 'string:"greet"', 'tag:line'])
    expect(line('xml', '<br/><ns:item hidden />')).toEqual(['tag:br', 'tag:ns:item', 'attr:hidden'])
    expect(line('xml', '<!DOCTYPE dialogue>')).toEqual(['meta:<!DOCTYPE dialogue>'])
    expect(line('xml', '<text><![CDATA[价格 < 100]]></text>')).toEqual(['tag:text', 'meta:<![CDATA[', 'meta:]]>', 'tag:text'])
  })
  it('comments, attribute values and tags run over lines', () => {
    expect(whole('xml', '<!-- one\ntwo --><a\n  href="x\ny" b="1">t</a>')).toEqual([['comment:<!-- one'], ['comment:two -->', 'tag:a'], ['attr:href', 'string:"x'], ['string:y"', 'attr:b', 'string:"1"', 'tag:a']])
  })
})

describe('limits', () => {
  const SAMPLES: Array<[CodeLang, string]> = [
    ['c', 'vec3 toonShade(vec3 baseColor) { /* a */ return baseColor * 1.5; } // b'],
    ['yaml', '  - name: "mobile"   # 手机'],
    ['toml', 'include = ["a", 1.5, true] # c'],
    ['ini', 'shadows = on ; 阴影'],
    ['xml', '<line id="greet" next=\'offer\'>欢迎 &amp; 光临</line><!-- c -->'],
    ['plain', 'id,name,"a, b",12']
  ]
  it('never changes the text of a line', () => {
    for (const [lang, src] of SAMPLES) expect(text(tokenizeLine(lang, src).tokens), lang).toBe(src)
    for (const lang of ['c', 'yaml', 'toml', 'ini', 'xml'] as const) {
      for (const src of ['', ' ', '\t', '<', '</', '<<', '"', "'", '/*', '*/', '#', '[', ']', '=', ':', '- ', '-', '---', '"""', '/', '.', '..5', '1e+', '&', '*', '<!', '<?', '<![CDATA[', '😀 = 😀']) {
        for (const state of ['', 'comment', '"""', "'''", 'tag', 'attr"', "attr'", 'cdata', 'proc', 'decl']) {
          expect(text(tokenizeLine(lang, src, state).tokens), `${lang} ${JSON.stringify(src)} ${state}`).toBe(src)
        }
      }
    }
  })
  it('plain files, very long lines and very long files are shown without colours', () => {
    expect(tokenizeLine('plain', 'a,b,1')).toEqual({ tokens: [[null, 'a,b,1']], state: '' })
    expect(highlightLines('plain', ['a,b'], 3)).toBeNull()
    const long = 'x = 1; '.repeat(MAX_LINE)
    expect(tokenizeLine('c', long, 'comment')).toEqual({ tokens: [[null, long]], state: 'comment' })
    expect(highlightLines('c', ['int a;'], MAX_HIGHLIGHT + 1)).toBeNull()
    expect(highlightLines('c', ['int a;'], 6)).toEqual([[['type', 'int'], [null, ' a;']]])
  })
  it('stays linear on hostile lines', () => {
    const N = MAX_LINE
    const hostile = ['/'.repeat(N), '/*'.repeat(N / 2), '"'.repeat(N), '\\'.repeat(N), '#'.repeat(N), '<'.repeat(N), '</'.repeat(N / 2), '<!--'.repeat(N / 4), '<a '.repeat(N / 3),
      '='.repeat(N), '['.repeat(N), ']'.repeat(N), ':'.repeat(N), ': '.repeat(N / 2), '- '.repeat(N / 2), '&'.repeat(N), '1'.repeat(N), '1e'.repeat(N / 2), '.'.repeat(N), 'a.'.repeat(N / 2),
      ' '.repeat(N - 1) + 'x', "'".repeat(N), '"""'.repeat(N / 3), 'a='.repeat(N / 2), '_'.repeat(N), 'vec3 '.repeat(N / 5), '0x'.repeat(N / 2), '😀'.repeat(N / 2)]
    for (const lang of ['c', 'yaml', 'toml', 'ini', 'xml'] as const) {
      for (const src of hostile) {
        expect(src.length).toBeLessThanOrEqual(MAX_LINE)
        // 200 such lines in a row, each within the limit
        const out = runWithin(1000, () => highlightLines(lang, Array.from({ length: 200 }, () => src), 200 * src.length), `${lang} ${src.slice(0, 8)}`)
        expect(out).toHaveLength(200)
        expect(text(out![199]!)).toBe(src)
      }
    }
  })
})
