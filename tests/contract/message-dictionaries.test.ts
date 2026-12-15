import { readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { checkDictionaries } from './message-dictionaries.js'

const bareTagExemptions = new Set<string>()
const root = path.resolve(import.meta.dirname, '../..')

it('checks message dictionaries in packages and built-in plugins', () => {
  const files = new Map<string, string>()
  const sources = ts.sys.readDirectory(root, ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'],
    ['**/node_modules/**', '**/__tests__/**', '**/tests/**', '**/test/**', '**/*.test.*', '**/*.spec.*', '**/*.d.ts'],
    ['packages/*/src/**/*', 'plugins/*/src/**/*'])
  expect(sources.length).toBeGreaterThan(0)
  for (const file of sources) files.set(path.relative(root, file), readFileSync(file, 'utf8'))
  expect(checkDictionaries(files, bareTagExemptions)).toEqual([])
})

describe('message dictionary diagnostics', () => {
  function scan(entries: string, body = 'msg`失败：${x}`') {
    return checkDictionaries(new Map([
      ['app/src/use.tsx', "import { msg } from './dict.js'\n" + body],
      ['app/src/dict.ts', `export const en = {\n${entries}\n} as const\nexport const msg = createMessageTag(en)`]
    ]))
  }

  it('matches cooked text, literal braces, nested tags and reordered slots', () => {
    expect(scan("'参数 {{0} {0} {1}': '{1} {0} {{0}', '根': 'root'",
      'msg`参数 {0} ${msg`根`} ${x}`')).toEqual([])
    expect(scan("'{0}': '{0}'", 'msg`${x}`')).toEqual([])
  })

  it('locates missing entries', () => {
    expect(scan('')).toEqual(['app/src/use.tsx:2 「失败：{0}」 缺少英文词条 app/src/dict.ts'])
  })

  it('identifies missing and extra placeholders', () => {
    expect(scan("'失败：{0}': 'Failed: {1}'")).toEqual([
      'app/src/dict.ts:2 「失败：{0}」英文缺少占位符 {0}', 'app/src/dict.ts:2 「失败：{0}」英文多出占位符 {1}'
    ])
  })

  it('reports stale entries even in an unused dictionary', () => {
    expect(scan("'旧': 'old'", '')).toEqual(['app/src/dict.ts:2 「旧」过期词条，无源文件使用'])
  })

  it('allows a bare tag only in explicitly exempted files', () => {
    const files = new Map([['app.ts', "import { msg } from '@bowerbird/schema'\nmsg`错误`"]])
    expect(checkDictionaries(files)).toEqual(['app.ts:2 「错误」 使用裸标签 msg，需从词典引入'])
    expect(checkDictionaries(files, new Set(['app.ts']))).toEqual([])
    files.set('app.ts', "import { msg } from '@bowerbird/schema'")
    expect(checkDictionaries(files)).toEqual(['app.ts:1 引入裸标签 msg，需从词典引入'])
  })
})
