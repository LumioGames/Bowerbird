/**
 * What `bb render`, the build and agents ask of a model source, spread into its `FormatView` next to the viewer.
 * Empty for now; the agent card replaces this file.
 */
import type { FormatView } from '@bowerbird/plugin-sdk/web'

export const agentView: Omit<Partial<FormatView>, 'Viewer'> = {}
