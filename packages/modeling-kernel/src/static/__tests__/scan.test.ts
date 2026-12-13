import { describe, expect, it } from 'vitest'
import { numberValue, scan, stringValue } from '../scan.js'
import type { Token } from '../scan.js'

function kinds(src: string): string[] {
  return scan(src).map((t) => `${t.kind}:${src.slice(t.start, t.end)}`)
}

function only(src: string): Token {
  const toks = scan(src)
  expect(toks).toHaveLength(1)
  return toks[0]!
}

describe('scan', () => {
  it('splits code into identifiers, punctuators, strings and numbers, and skips comments', () => {
    expect(kinds("import { a } from './a' // note\n/* block */ x = 1.5;")).toEqual([
      'ident:import', 'punct:{', 'ident:a', 'punct:}', 'ident:from', "string:'./a'", 'ident:x', 'punct:=', 'number:1.5', 'punct:;'
    ])
  })

  it('reads template literals with nested substitutions', () => {
    expect(kinds('`a${ {b: `c${d}`} }e` + `plain`')).toEqual([
      'template-head:`a${', 'punct:{', 'ident:b', 'punct::', 'template-head:`c${', 'ident:d', 'template-tail:}`', 'punct:}',
      'template-tail:}e`', 'punct:+', 'template:`plain`'
    ])
    expect(kinds('`x${1}y${2}z`')).toEqual(['template-head:`x${', 'number:1', 'template-middle:}y${', 'number:2', 'template-tail:}z`'])
  })

  it('tells regular expressions from division by what comes before', () => {
    expect(kinds('a = b / c / d')).toEqual(['ident:a', 'punct:=', 'ident:b', 'punct:/', 'ident:c', 'punct:/', 'ident:d'])
    expect(kinds('a = /b/g.test(c)')[2]).toBe('regex:/b/g')
    expect(kinds('return /[/]/')).toEqual(['ident:return', 'regex:/[/]/'])
    expect(kinds('x = (1) / 2')).toContain('punct:/')
    expect(kinds('i++ / 2')).toEqual(['ident:i', 'punct:+', 'punct:+', 'punct:/', 'number:2'])
  })

  it('ends an unterminated string or regular expression at the end of its line', () => {
    const toks = scan("a = 'open\nb = /open\nc")
    expect(toks.map((t) => t.kind)).toEqual(['ident', 'punct', 'string', 'ident', 'punct', 'punct', 'ident', 'ident'])
    expect(toks[2]!.closed).toBe(false)
    expect(stringValue("a = 'open\nb", toks[2]!)).toBeNull()
  })

  it('runs an unterminated comment or template to the end of the text', () => {
    expect(kinds('a /* never closed\nimport x from "y"')).toEqual(['ident:a'])
    const toks = scan('a = `never closed\nimport x from "y"')
    expect(toks).toHaveLength(3)
    expect(toks[2]!.closed).toBe(false)
  })

  it('skips a byte order mark, a hashbang and non-ASCII spaces, and reads non-ASCII identifiers', () => {
    expect(kinds('\ufeff#!/usr/bin/env node\n高度\u00a0= 𝑥1\u2028y')).toEqual(['ident:高度', 'punct:=', 'ident:𝑥1', 'ident:y'])
  })

  it('cooks string escapes', () => {
    expect(stringValue("'a\\'b\\n\\x41\\u0042\\u{1F600}\\\nc'", only("'a\\'b\\n\\x41\\u0042\\u{1F600}\\\nc'"))).toBe("a'b\nAB\u{1F600}c")
    expect(stringValue('"plain"', only('"plain"'))).toBe('plain')
    expect(stringValue('`t\r\nx`', only('`t\r\nx`'))).toBe('t\nx')
    expect(stringValue("'\\08'", only("'\\08'"))).toBeNull()
    expect(stringValue("'\\x4'", only("'\\x4'"))).toBeNull()
    expect(stringValue('x', only('x'))).toBeNull()
  })

  it('reads the value of numeric literals and refuses the ones that are not plain numbers', () => {
    const cases: Array<[string, number | null]> = [
      ['0', 0], ['12', 12], ['1.5', 1.5], ['.5', 0.5], ['5.', 5], ['1e3', 1000], ['2.5E-2', 0.025], ['1_000_000', 1e6],
      ['0x1F', 31], ['0X1_f', 31], ['0o17', 15], ['0b101', 5],
      ['1n', null], ['017', null], ['08', null], ['1__0', null], ['1_', null], ['0_1', null], ['1e', null], ['3in', null], ['0x', null]
    ]
    for (const [src, value] of cases) {
      const tok = scan(src)[0]!
      expect(tok.kind, src).toBe('number')
      expect(tok.end, src).toBe(src.length)
      expect(numberValue(src, tok), src).toBe(value)
    }
  })
})
