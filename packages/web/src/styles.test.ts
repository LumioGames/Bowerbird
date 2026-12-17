import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

/**
 * The shell's stylesheet through the same steps as `vite build` (@tailwindcss/vite: compile, then optimize with
 * Lightning CSS). Lightning CSS keeps only the last of `backdrop-filter` / `-webkit-backdrop-filter` when both are
 * written, so a prefixed one written last leaves Chromium with no blur at all.
 */
const src = import.meta.dirname
const fromVite = createRequire(createRequire(path.join(src, '../package.json')).resolve('@tailwindcss/vite'))
interface TailwindNode {
  compile(css: string, o: { base: string; onDependency(path: string): void }): Promise<{ build(candidates: string[]): string }>
  optimize(css: string, o: { minify?: boolean }): { code: string }
}
const { compile, optimize } = await import(fromVite.resolve('@tailwindcss/node')) as TailwindNode

async function built(candidates: string[]): Promise<string> {
  const css = fs.readFileSync(path.join(src, 'styles.css'), 'utf8')
  const compiler = await compile(css, { base: src, onDependency: () => {} })
  return optimize(compiler.build(candidates), { minify: true }).code
}
const rule = (css: string, selector: string) => css.match(new RegExp(`${selector.replace('.', '\\.')}\\{([^}]*)\\}`))?.[1] ?? ''

it('menus, popovers and bars keep the standard backdrop-filter (the blur Chromium draws) next to the -webkit- one', async () => {
  const css = await built(['backdrop-popover', 'backdrop-chrome'])
  for (const utility of ['.backdrop-popover', '.backdrop-chrome']) {
    const body = rule(css, utility)
    expect(body, utility).toMatch(/(^|;)backdrop-filter:blur\(/)
    expect(body, utility).toMatch(/(^|;)-webkit-backdrop-filter:blur\(/)
  }
  // 「减少透明度」turns both off
  expect(rule(css, '.bb-material')).toMatch(/(^|;)backdrop-filter:none!important/)
  expect(rule(css, '.bb-material')).toMatch(/(^|;)-webkit-backdrop-filter:none!important/)
})
