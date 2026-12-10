/**
 * bowerbird.scene — server part: `*.scene.json` identification (ahead of `bowerbird.doc`), its members, cameras and
 * relations, the agent summary text, and what its browser-rendered thumbnail depends on (server/scene.ts). The
 * preview look a scene's thumbnail is drawn with follows the model plugin's settings (server/settings.ts).
 * Uses only @bowerbird/plugin-sdk and the shared @bowerbird/three-kit (engineering.md hard rule 2).
 */
import { defineServerPlugin } from '@bowerbird/plugin-sdk'
import { sceneHandler } from './server/scene.js'
import { readModelSettings } from './server/settings.js'

export default defineServerPlugin({
  activate(ctx) {
    ctx.register.format(sceneHandler({ library: ctx.library, settings: readModelSettings(ctx) }))
  }
})
