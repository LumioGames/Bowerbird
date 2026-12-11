/**
 * bowerbird.version-lore — the Lore version plugin (versioning.md「Lore 插件」, ADR-119): old content of asset files
 * from a Lore workspace, so the versions tab can preview, compare and restore.
 *
 * Optional, not enabled by default. Needs the `lore` command on this machine.
 * Only types are imported from the plugin SDK, so the built folder runs wherever it is copied to.
 */
import type { PluginContext, RouteResponse, ServerPlugin } from '@bowerbird/plugin-sdk'
import { LoreVersionStore } from './store.js'

const stores = new Set<LoreVersionStore>()

function refused(e: unknown): RouteResponse {
  return { status: 409, body: { error: { code: 'conflict', message: e instanceof Error ? e.message : String(e) } } }
}

const plugin: ServerPlugin = {
  activate(ctx: PluginContext) {
    const store = new LoreVersionStore({ root: ctx.library.root, dataDir: ctx.dataDir, settings: ctx.settings, log: ctx.log })
    stores.add(store)
    ctx.register.versionStore(store)
    // which way the store works for this library, why, and which workspace and server it uses
    ctx.register.route({ method: 'GET', path: 'status', handler: async () => ({ body: await store.describe() }) })
    // the managed way with a server only, and only when someone asks: take the server's revisions or push this computer's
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
