import { waitIdle, type Bowerbird } from './server'
import { startBB } from './b-server'
// @ts-expect-error — the sample generator is plain JS
import { writeModeling } from '../../fixtures/scripts/generate-modeling.mjs'

/**
 * The modeling tests' server: an empty library with the optional built-in `bowerbird.modeling` enabled and the
 * modeling sample (fixtures/scripts/lib/modeling.mjs: modeling/stool.model.ts, runaway.model.ts, escape.model.ts)
 * written in, scanned, every sample file registered and the pipeline idle — waited for like the `beforeAll` of
 * tests/b-scene-render.spec.ts. Call it from `test.beforeAll` (give it a few minutes) and `bb.stop()` after.
 */
export async function startModeling(): Promise<Bowerbird> {
  const bb = await startBB({ library: 'empty' })
  try {
    await bb.api.plugins.enable('bowerbird.modeling', bb.lib)
    const written: string[] = writeModeling(bb.root)
    await bb.api.libraries.rescan(bb.lib)
    const end = Date.now() + 120_000
    for (;;) {
      const r = await bb.api.search(bb.lib, { limit: 1 } as never) as { total: number }
      if (r.total >= written.length) break
      if (Date.now() > end) throw new Error(`the modeling sample was not registered (${r.total} of ${written.length})`)
      await new Promise(r => setTimeout(r, 300))
    }
    await waitIdle(bb, 120_000).catch(() => undefined)
  } catch (e) {
    // the caller never gets this server, so it could not stop it
    await bb.stop()
    throw e
  }
  return bb
}
