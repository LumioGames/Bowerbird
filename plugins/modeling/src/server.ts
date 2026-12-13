/**
 * bowerbird.modeling — server part. Registers only the sandbox frame's page for now (ADR-126); telling model sources
 * apart and reading what they refer to comes with its own card. The server never runs a model source (ADR-122): library
 * text is never loaded as a module, evaluated, turned into a function or handed to the vm module, here or in anything
 * this part loads.
 * Uses only @bowerbird/plugin-sdk (engineering.md hard rule 2).
 */
import { defineServerPlugin } from '@bowerbird/plugin-sdk'
import { sandboxRoute } from './server/sandbox/page.js'

export default defineServerPlugin({
  activate(ctx) {
    ctx.register.route(sandboxRoute)
  }
})
