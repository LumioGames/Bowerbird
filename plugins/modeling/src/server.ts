/**
 * bowerbird.modeling — server part: the sandbox frame's page (ADR-126, server/sandbox/page.ts) and the model-source
 * format (server/source.ts): claiming `*.model.ts`, reading its name, parameters and what it refers to from the text,
 * the agent summary and what a browser-drawn thumbnail depends on. The server never runs a model source (ADR-122):
 * library text is never loaded as a module, evaluated, turned into a function or handed to the vm module, here or in
 * anything this part loads.
 * Uses only @bowerbird/plugin-sdk and the shared @bowerbird/modeling-kernel and @bowerbird/three-kit (engineering.md
 * hard rule 2).
 */
import { defineServerPlugin } from '@bowerbird/plugin-sdk'
import { sandboxRoute } from './server/sandbox/page.js'
import { modelSettings } from './server/settings.js'
import { modelSourceHandler } from './server/source.js'

export default defineServerPlugin({
  activate(ctx) {
    ctx.register.route(sandboxRoute)
    ctx.register.format(modelSourceHandler({ library: ctx.library, settings: ctx.settings, modelSettings: modelSettings(ctx) }))
  }
})
