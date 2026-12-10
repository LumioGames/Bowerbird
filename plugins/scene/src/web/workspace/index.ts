/**
 * The scene viewer's outliner, details and timeline (scene-plugin.md「查看器：层级、检查器、时间轴」, ADR-117): display
 * and events only — no three.js, no files. The viewer (W2) feeds them and wires their callbacks.
 */
export { Outliner, type OutlinerProps } from './Outliner'
export { Details, type DetailsProps, type TransformPatch } from './Details'
export { Timeline, TIMELINE_MIN_HEIGHT, type TimelineProps } from './Timeline'
export {
  buildTimelineModel, groupKeys, trackId, componentLabel, fieldLabel, SHOT_COLOURS, TRANSFORM,
  type TimelineModel, type TimelineGroup, type TimelineRow, type TimelineShot, type TimelineClip, type TimelineHelpers, type ClipInfo
} from './timeline-model'
export {
  layoutKeys, clampView, fitView, zoomAt, panBy, shotView, zoomLevel, viewAtLevel, dragRangeEdge, wheelAction, rulerTicks,
  timecode, flagText, frameOf, snapToFrame, MERGE_PX, CLUSTER_PX, MAX_PX_PER_FRAME,
  type KeyMark, type KeyView, type TimeView, type TimeDisplay, type WheelMode, type WheelAction, type Tick
} from './time-view'
export { drawLanes, drawRuler, type LaneRow, type LaneTheme, type LaneFrame } from './draw'
