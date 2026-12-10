/**
 * The plugin's compare view: model · model, or a model against an image (with or without a grid).
 * Pairs this plugin does not handle never reach it (compareModes returns null for them).
 */
import type { CompareProps } from '@bowerbird/plugin-sdk/web'
import { pairing, type Is3D } from '../lib/compare-modes'
import { ensureStyles } from '../viewer/styles'
import { ModelCompare } from './ModelCompare'
import { TurnaroundCompare } from './TurnaroundCompare'

/** `is3D`: the formats the plugin's `compareModes` took as 3D (default: models). */
export function ModelCompareView({ is3D, ...props }: CompareProps & { is3D?: Is3D }) {
  ensureStyles()
  const kind = pairing(props.left.asset, props.right.asset, is3D)
  if (kind === 'models') return <ModelCompare {...props} />
  if (kind === 'sheet' || kind === 'picture') return <TurnaroundCompare {...props} />
  return null
}
