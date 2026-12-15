import type { ServerPlugin } from '@bowerbird/plugin-sdk'
import { SnapshotStore } from './store.js'

const stores = new WeakMap<object, SnapshotStore>()
const plugin: ServerPlugin = {
  activate(ctx) {
    const store = new SnapshotStore(ctx.library, ctx.settings, (message, data) => ctx.log.warn(message, data), ctx.dataDir)
    stores.set(ctx, store)
    ctx.register.versionStore(store)
    ctx.register.route({ method: 'GET', path: 'usage', handler: async () => ({ body: await store.usage() }) })
    ctx.register.route({ method: 'POST', path: 'cleanup', handler: async req => {
      ctx.log.info('snapshot cleanup', { actor: req.actor })
      return { body: await store.cleanup() }
    } })
  },
  async deactivate(ctx) { if (ctx) await stores.get(ctx)?.stop() }
}

export default plugin
