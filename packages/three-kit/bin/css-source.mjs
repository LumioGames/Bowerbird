#!/usr/bin/env node
// three-kit-css-source — gathers the files Tailwind reads for a plugin built on @bowerbird/three-kit.
//
//   three-kit-css-source [--from src/web] [--out node_modules/.cache/three-kit-css]
//
// `bowerbird-plugin-build --css-source <dir>` reads the utilities of one folder; a plugin's own web code and the
// kit's viewer, compare and LookDev components both use them, so this copies the two folders under one
// (`<out>/plugin`, `<out>/kit`), fresh each build, for the plugin's build script to hand on:
//
//   three-kit-css-source && bowerbird-plugin-build --css-source node_modules/.cache/three-kit-css
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const kitWeb = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/web')
function arg(name, def) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def }
const cwd = process.cwd()
const from = path.resolve(cwd, arg('--from', 'src/web'))
const out = path.resolve(cwd, arg('--out', 'node_modules/.cache/three-kit-css'))

fs.rmSync(out, { recursive: true, force: true })
for (const [src, dst] of [[from, path.join(out, 'plugin')], [kitWeb, path.join(out, 'kit')]]) {
  if (!fs.existsSync(src)) throw new Error(`three-kit-css-source: ${src} does not exist`)
  fs.cpSync(src, dst, { recursive: true })
}
