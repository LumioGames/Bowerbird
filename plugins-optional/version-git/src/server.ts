/**
 * bowerbird.version-git — the Git LFS version plugin (versioning.md「Git LFS 插件」, ADR-096): old content of asset
 * files from a Git repository, so the versions tab can preview, compare and restore.
 *
 * Optional, not enabled by default. Needs `git` on this machine; the managed way also needs `git-lfs`.
 * Only types are imported from the plugin SDK, so the built folder runs wherever it is copied to.
 */
import type { PluginContext, RouteResponse, ServerPlugin } from '@bowerbird/plugin-sdk'
import { GitVersionStore } from './store.js'

const stores = new Set<GitVersionStore>()

function refused(e: unknown): RouteResponse {
  return { status: 409, body: { error: { code: 'conflict', message: e instanceof Error ? e.message : String(e) } } }
}

const plugin: ServerPlugin = {
  activate(ctx: PluginContext) {
    const store = new GitVersionStore({ root: ctx.library.root, dataDir: ctx.dataDir, settings: ctx.settings, log: ctx.log })
    stores.add(store)
    ctx.register.versionStore(store)
    // which way the store works for this library, and why
    ctx.register.route({ method: 'GET', path: 'status', handler: async () => ({ body: await store.describe() }) })
    // the managed way only, and only when someone asks: fast-forward from the remote or push to it
    ctx.register.route({
      method: 'POST', path: 'sync',
      handler: async () => { try { return { body: await store.sync() } } catch (e) { return refused(e) } }
    })
  },
  async deactivate() {
    const all = [...stores]
    stores.clear()
    await Promise.all(all.map(s => s.close()))
  }
}

export default plugin
