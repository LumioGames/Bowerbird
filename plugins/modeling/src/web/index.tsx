/**
 * bowerbird.modeling — web part: a model source (`model-source`) opened in the editor (`./editor/Viewer`), what
 * `bb render` and agents ask of it (`./agent/view`), and how the shell shows the design sheet's check
 * `sheet-consistency` (`./reference/check`).
 */
import { defineWebPlugin } from '@bowerbird/plugin-sdk/web'
import { Viewer } from './editor/Viewer'
import { agentView } from './agent/view'
import { sheetCheckView } from './reference/check'

export default defineWebPlugin({
  formats: { 'model-source': { Viewer, ...agentView } },
  validators: { 'sheet-consistency': sheetCheckView }
})
