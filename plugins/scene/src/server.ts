/**
 * bowerbird.scene — server part: `*.scene.json` identification (ahead of `bowerbird.doc`), its objects, cameras and
 * relations, the agent summary text, what its browser-rendered thumbnail depends on (server/scene.ts) and the upgrade
 * action (server/upgrade.ts). Components other plugins contribute to `bowerbird.scene:components` are read through
 * `ctx.contributions` and check the `plugin:type` components of a file (server/components.ts). The preview look a
 * scene's thumbnail is drawn with follows the model plugin's settings, read through `ctx.settingsOf`.
 * Uses only @bowerbird/plugin-sdk and the shared @bowerbird/three-kit (engineering.md hard rule 2).
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineServerPlugin } from '@bowerbird/plugin-sdk'
import { declsFromContributions } from './server/components.js'
import { sceneCreator } from './server/creator.js'
import { sceneHandler, type SceneHandlerContext } from './server/scene.js'
import { modelSettings } from './server/settings.js'
import { placeAction } from './server/place.js'
import { upgradeAction } from './server/upgrade.js'

/** This plugin's folder (`dist/server.js` sits one level below it): its component schema files are read from here. */
const OWN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export default defineServerPlugin({
  activate(ctx) {
    const warned = new Set<string>()
    const warn = (m: string): void => { if (!warned.has(m)) { warned.add(m); ctx.log.warn(m) } }
    const handler: SceneHandlerContext = {
      library: ctx.library,
      settings: modelSettings(ctx),
      components: () => declsFromContributions(ctx.contributions('bowerbird.scene:components'), { ownDir: OWN_DIR, warn })
    }
    ctx.register.format(sceneHandler(handler))
    ctx.register.creator(sceneCreator)
    ctx.register.action(upgradeAction(handler))
    ctx.register.action(placeAction(handler))
  }
})
