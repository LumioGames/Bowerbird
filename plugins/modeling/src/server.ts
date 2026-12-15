/**
 * bowerbird.modeling — server part: the sandbox frame's page (ADR-126, server/sandbox/page.ts), the model-source
 * format (server/source.ts): claiming `*.model.ts`, reading its name, parameters and what it refers to from the text,
 * the agent summary and what a browser-drawn thumbnail depends on; and the design sheet's server half (ADR-124,
 * server/sheet/): the check `sheet-consistency` on turnaround pictures and the creator `blockout`, which writes a
 * model source of boxes from an ID map. The server never runs a model source (ADR-122): library text is never loaded
 * as a module, evaluated, turned into a function or handed to the vm module, here or in anything this part loads;
 * blockout only writes text.
 * Uses only @bowerbird/plugin-sdk and the shared @bowerbird/modeling-kernel, @bowerbird/three-kit and
 * @bowerbird/pipeline-kit (engineering.md hard rule 2).
 */
import { defineServerPlugin } from '@bowerbird/plugin-sdk'
import { sandboxRoute } from './server/sandbox/page.js'
import { modelSettings } from './server/settings.js'
import { blockoutCreator, ID_MAP_ROLE } from './server/sheet/blockout.js'
import { sheetValidator } from './server/sheet/validator.js'
import { modelSourceHandler } from './server/source.js'

export default defineServerPlugin({
  activate(ctx) {
    ctx.register.route(sandboxRoute)
    ctx.register.format(modelSourceHandler({ library: ctx.library, settings: ctx.settings, modelSettings: modelSettings(ctx) }))
    ctx.register.validator(sheetValidator({ library: ctx.library, settings: ctx.settings }))
    const blockout = blockoutCreator({ library: ctx.library })
    ctx.register.creator({
      ...blockout,
      inputs: blockout.inputs.map(input => input.role === ID_MAP_ROLE ? { ...input, displayName: 'ID 图' } : input)
    })
  }
})
