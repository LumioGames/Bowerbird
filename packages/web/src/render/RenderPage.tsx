import * as React from 'react'
import { startRenderFromLocation } from './render-page'

/** `/render`: the headless page of `bb render` (ADR-077) and, at `mode=build`, of `bb build` (ADR-123). Nothing is shown; the outcome is on `window.__bowerbirdRender`. */
export function RenderPage() {
  React.useEffect(() => { void startRenderFromLocation(window.location.search) }, [])
  return <div data-bb-render="" />
}
