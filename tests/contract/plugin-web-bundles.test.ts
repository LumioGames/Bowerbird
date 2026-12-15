import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const bundles = globSync('plugins/*/dist/web.js', { cwd: root }).map(file => file.replaceAll('\\', '/'))
const fromZod = (source: string) => source.includes('node_modules/zod/')

// Exercise the current sources even if the plugin bundles on disk predate a schema change.
it('keeps zod out of the product writer and message runtime', async () => {
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: ['packages/schema/src/products.ts', 'packages/schema/src/message-runtime.ts'],
    bundle: true, format: 'esm', metafile: true, outdir: 'dist', write: false
  })
  for (const [file, output] of Object.entries(metafile.outputs)) {
    expect(Object.keys(output.inputs).find(fromZod), file).toBeUndefined()
  }
})

it.skipIf(!bundles.length)('built-in web bundles only include zod where THIRD_PARTY_NOTICES.md lists it', () => {
  const notices = readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8')
  const zodRows = notices.split('\n').filter(line => line.startsWith('| ') && line.includes('[zod]('))
  for (const file of bundles) {
    if (zodRows.some(row => row.includes(`\`${file}\``))) continue
    const bundle = path.join(root, file)
    const { sources }: { sources: string[] } = JSON.parse(readFileSync(bundle + '.map', 'utf8'))
    expect(sources.find(fromZod), file).toBeUndefined()
    expect(/\bZod(?:FirstPartyTypeKind|Error|Object|String)\b/.test(readFileSync(bundle, 'utf8')), file).toBe(false)
  }
})
