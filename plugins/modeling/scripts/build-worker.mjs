#!/usr/bin/env node
// Builds the sandbox's worker: src/sandbox-worker/entry.ts and the modeling kernel it pulls in, bundled with esbuild as
// one classic script (IIFE) at dist/sandbox-worker.js. The sandbox frame starts it from a blob: URL, so it must not
// import anything at run time. Minified unless BB_PLUGIN_MINIFY=0, like bowerbird-plugin-build's web bundle. The source
// map is written next to it (scripts/third-party-notices.mjs reads it) but not linked from the script: a Worker started
// from a blob: URL cannot resolve a relative `sourceMappingURL`.
//
//   node scripts/build-worker.mjs        (from plugins/modeling, part of `pnpm build`)
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'dist/sandbox-worker.js')

await build({
  entryPoints: [path.join(root, 'src/sandbox-worker/entry.ts')],
  outfile: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: process.env.BB_PLUGIN_MINIFY !== '0',
  sourcemap: 'external',
  logLevel: 'warning'
})
console.log(`bowerbird.modeling: sandbox worker → ${path.relative(root, out)}`)
