import * as React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { AssetThumb } from './AssetThumb'
import { KIND_ICON, hasIcon, kindIcon } from './Icon'
import { gid, summary } from '../pages/shared/test/fake'

afterEach(cleanup)

describe('AssetThumb', () => {
  it('lays the picture out in one track that is exactly its box, so a thumbnail taller than the box is shown whole', () => {
    // jsdom does not lay out: the browser test (e2e a-shell-browse「检查器预览」) measures the boxes. This keeps the
    // rule the layout rests on — an explicit `minmax(0, 1fr)` row and column, the image filling it with object-fit.
    const { container } = render(<div style={{ width: 288, height: 180 }}><AssetThumb asset={summary({ id: gid(1), name: 'boy.glb', format: 'model', thumbnail: '/t/boy.webp', aspect: 387 / 512 })} /></div>)
    const box = container.querySelector('[data-thumb="ready"]')!
    expect(box.className).toContain('grid-rows-[minmax(0,1fr)]')
    expect(box.className).toContain('grid-cols-[minmax(0,1fr)]')
    expect(box.className).toContain('overflow-hidden')
    const img = box.querySelector('img')!
    expect(img.className).toContain('size-full')
    expect(img.className).toContain('object-contain')
  })
})

describe('format icons', () => {
  it('an animation file (skeleton and clips, no mesh) has its own icon, and every format icon is in the icon table', () => {
    expect(kindIcon('animation')).toBe('bone')
    for (const name of Object.values(KIND_ICON)) expect(hasIcon(name), name).toBe(true)
    // a format no plugin told the shell about still draws the generic file
    expect(kindIcon('community.spine/skeleton')).toBe('file')
    expect(kindIcon(null)).toBe('file')
  })

  it('without a thumbnail the animation shows that icon, not the generic file', () => {
    const { container } = render(<AssetThumb asset={summary({ id: gid(2), name: 'hero_walk.fbx', format: 'animation', plugin: 'bowerbird.model', thumbnail: null, thumbState: 'none' })} />)
    expect(container.querySelector('[data-thumb="none"] svg')!.getAttribute('class')).toContain('lucide-bone')
  })
})
