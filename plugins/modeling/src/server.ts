/**
 * bowerbird.modeling — server part. Registers nothing yet: telling model sources apart and reading what they refer to
 * comes with its own card. The server never runs a model source (ADR-122): no `import()`, `eval`, `new Function` or
 * `vm` on library text, here or in anything this part loads.
 * Uses only @bowerbird/plugin-sdk (engineering.md hard rule 2).
 */
import { defineServerPlugin } from '@bowerbird/plugin-sdk'

export default defineServerPlugin({
  activate() {}
})
