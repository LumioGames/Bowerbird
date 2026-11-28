// Copies the bundled CC0 HDRs (ADR-078) next to the web module: dist/hdri/<id>.hdr, served with it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const from = path.join(root, 'assets', 'hdri')
const to = path.join(root, 'dist', 'hdri')
fs.mkdirSync(to, { recursive: true })
for (const f of fs.readdirSync(from)) if (f.endsWith('.hdr')) fs.copyFileSync(path.join(from, f), path.join(to, f))
