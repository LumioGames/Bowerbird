/**
 * bowerbird.scene — web part: a `*.scene.json` opened as its file says (ADR-113, scenes.md「打开即所见」), the grid
 * cell playing its timeline, the browser-rendered thumbnail and summary picture (ADR-025), `bb render` (ADR-077;
 * frames streamed one by one, as its file says) and the compare views of a scene against a model, a scene or an
 * image — drawn on the model's stage with LookDev presets (ADR-075), with the shared `@bowerbird/three-kit`.
 */
import { defineWebPlugin, type FormatView } from '@bowerbird/plugin-sdk/web'
import type { AssetDetail } from '@bowerbird/schema'
import { ModelCompareView } from '@bowerbird/three-kit/web/compare/CompareView'
import { compareModes, MODEL_FORMAT, type Is3D } from '@bowerbird/three-kit/web/lib/compare-modes'
import { SceneViewer } from './viewer/Viewer'
import { SceneGridCell } from './GridCell'
import { renderSummary, renderThumbnail } from './thumbnail'
import { renderScene, renderSceneSequence, renderSceneStream } from './render'
import { inLocale, t, type T } from './i18n'
import { sceneBadgeText } from './lib/check'
import { FORMAT_SCENE } from '../shared/scene/format'
// a scene's own look and its errors, known to the kit before anything is drawn
import './lookdev/catalog'
import './failure'

/** A scene compares with models and other scenes, in 3D. */
const isSceneOr3D: Is3D = format => format === MODEL_FORMAT || format === FORMAT_SCENE

export function sceneTechRows(asset: AssetDetail, tr: T): Array<[string, string]> | null {
  const tech = asset.tech
  // `objects` since version 3 scenes; `items` is what an older cache still holds
  const count = typeof tech.objects === 'number' ? tech.objects : tech.items
  if (typeof count !== 'number') return null
  const rows: Array<[string, string]> = [
    typeof tech.objects === 'number' ? [tr('tech.objects'), String(count)] : [tr('tech.items'), String(count)],
    [tr('tech.cameras'), String(typeof tech.cameras === 'number' ? tech.cameras : 0)]
  ]
  if (typeof tech.coordinates === 'string') rows.push([tr('tech.coordinates'), tech.coordinates])
  return rows
}

const SCENE_TECH_KEYS = ['objects', 'items', 'models', 'cameras', 'coordinates'] as const

export const sceneFormat: FormatView = {
  Viewer: SceneViewer,
  Compare: props => <ModelCompareView {...props} is3D={isSceneOr3D} />,
  compareModes: (left, right) => compareModes(left, right, t, isSceneOr3D),
  GridCell: SceneGridCell,
  renderThumbnail,
  renderSummary,
  render: renderScene,
  renderSequence: renderSceneSequence,
  renderStream: renderSceneStream,
  get techLabels() { return Object.fromEntries(SCENE_TECH_KEYS.map(k => [k, t(`tech.${k}`)])) },
  formatBadge: (badge, locale) => sceneBadgeText(badge, inLocale(locale)),
  techRows: (asset, locale) => sceneTechRows(asset, inLocale(locale)),
  intro: locale => inLocale(locale)('intro.scene')
}

export default defineWebPlugin({
  formats: { [FORMAT_SCENE]: sceneFormat }
})
