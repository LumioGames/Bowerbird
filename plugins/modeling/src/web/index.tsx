/**
 * bowerbird.modeling — web part: a model source (`model-source`) opened in the editor (`./editor/Viewer`), and what
 * `bb render` and agents ask of it (`./agent/view`). Both are stand-ins for now; the editor and agent cards replace
 * their own file.
 */
import { defineWebPlugin } from '@bowerbird/plugin-sdk/web'
import { Viewer } from './editor/Viewer'
import { agentView } from './agent/view'

export default defineWebPlugin({
  formats: { 'model-source': { Viewer, ...agentView } }
})
