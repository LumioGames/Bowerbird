// Copies the bundled CC0 HDRs (ADR-078) next to the modeling plugin's web module: dist/hdri/<id>.hdr, served with it.
// The preview look of a model source (thumbnails, bb render's preview shading, the editor's preview view) is drawn by
// the shared LookDev code (@bowerbird/three-kit), which loads them beside the bundle that runs it (S2b). The files
// themselves are kept once, with the model plugin (plugins/model/assets/hdri, listed in THIRD_PARTY_NOTICES.md).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const from = path.join(root, '..', 'model', 'assets', 'hdri')
const to = path.join(root, 'dist', 'hdri')
fs.mkdirSync(to, { recursive: true })
for (const f of fs.readdirSync(from)) if (f.endsWith('.hdr')) fs.copyFileSync(path.join(from, f), path.join(to, f))
