import * as React from 'react'
import { startRenderFromLocation } from './render-page'

/** `/render`: the headless page of `bb render` (ADR-077). Nothing is shown; the outcome is on `window.__bowerbirdRender`. */
export function RenderPage() {
  React.useEffect(() => { void startRenderFromLocation(window.location.search) }, [])
  return <div data-bb-render="" />
}
