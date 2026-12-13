// The modeling sample: the model sources kept with the modeling kernel (packages/modeling-kernel/fixtures/*.model.ts)
// — the stool from modeling-plugin.md, one that never finishes and one that tries to get out of the sandbox — placed
// under `modeling/`. Read as they are; nothing is generated or copied from elsewhere.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/modeling-kernel/fixtures')

/** `[library-relative path, bytes][]`, one per `*.model.ts`, in name order. */
export function modelingFiles() {
  return fs.readdirSync(SOURCES)
    .filter(name => name.endsWith('.model.ts'))
    .sort()
    .map(name => [`modeling/${name}`, new Uint8Array(fs.readFileSync(path.join(SOURCES, name)))])
}
