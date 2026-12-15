import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { BrowseToolbar } from '../browse/BrowseToolbar'
import { EMPTY_STATE } from '../browse/query'
import { DEFAULT_PREFS, getPrefs, setPrefs } from '../lib/prefs'
import { ShellHostsContext } from './hosts'
import { AssetThumb, FilmstripThumb } from './AssetThumb'
import { KIND_ICON, hasIcon, kindIcon } from './Icon'
import { gid, summary } from '../pages/shared/test/fake'

afterEach(cleanup)

describe('browse toolbar with the sidebar expanded', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setPrefs(DEFAULT_PREFS)
  })

  function mount(width: number) {
    vi.stubGlobal('innerWidth', width)
    let measure = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(el: Element) { if (el.getAttribute('role') === 'toolbar') measure = this.callback }
      unobserve() {}
      disconnect() {}
    })
    const qc = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    // jsdom has no flex layout. Model the portal spanning both columns, with the controls and
    // folder path taking 740px and the search box allowed to shrink from 180px to 48px.
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.getAttribute('role') === 'toolbar' ? window.innerWidth - DEFAULT_PREFS.sideWidth : 0
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const bar = this.closest('[role="toolbar"]')
      if (!bar || this !== bar.lastElementChild) return new DOMRect(0, 0, this.clientWidth, 48)
      const search = bar.querySelector('[data-onboard="search"]')!
      const minWidth = 740 + (search.classList.contains('min-w-[48px]') ? 48 : 180)
      const compact = bar.firstElementChild?.classList.contains('overflow-x-auto')
      const right = compact ? bar.clientWidth : Math.max(bar.clientWidth, minWidth)
      return new DOMRect(right - 28, 0, 28, 28)
    })
    function Frame({ folder }: { folder: string }) {
      const [toolbar, setToolbar] = React.useState<HTMLDivElement | null>(null)
      return <QueryClientProvider client={qc}><MemoryRouter>
        <ShellHostsContext.Provider value={{ toolbar, page: null }}>
          <BrowseToolbar lib="L" info={undefined} state={EMPTY_STATE} crumbs={[{ label: '星落镇' }, { label: folder }]}
            sort={{ sort: 'modified', order: 'desc' }} filterOpen={false} onFilterOpen={vi.fn()} onSort={vi.fn()}
            onSearch={vi.fn()} source={{}} searchRef={null} currentFolder={folder} selected={[]}
            finished={{ on: false, applies: true, userStage: false, onToggle: vi.fn() }} />
          <div ref={setToolbar} />
        </ShellHostsContext.Provider>
      </MemoryRouter></QueryClientProvider>
    }
    const view = render(<Frame folder="props/chest" />)
    const resize = (next: number) => {
      vi.stubGlobal('innerWidth', next)
      fireEvent.resize(window)
      act(() => measure())
    }
    return { ...view, resize, changeFolder: () => view.rerender(<Frame folder="props/lantern" />) }
  }

  it.each([1440, 1100])('keeps the inspector open at %ipx when the buttons fit', width => {
    const view = mount(width)
    const search = view.getByRole('combobox').closest('[data-onboard="search"]')!
    expect(search.classList.contains('min-w-[48px]')).toBe(width === 1100)
    expect(getPrefs().inspClosed).toBe(false)
    expect(view.getByRole('button', { name: '检查器' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('restores an automatically hidden inspector and never saves the temporary state', () => {
    setPrefs({ inspClosed: false })
    const view = mount(1440)
    view.resize(900)
    expect(getPrefs().inspClosed).toBe(true)
    act(() => setPrefs({ cellSize: 160 }))
    expect(JSON.parse(localStorage.getItem('bowerbird.prefs')!).inspClosed).toBe(false)
    view.resize(1440)
    expect(getPrefs().inspClosed).toBe(false)
  })

  it('keeps a manual close across a round trip', () => {
    const view = mount(1440)
    fireEvent.click(view.getByRole('button', { name: '检查器' }))
    view.resize(900)
    view.resize(1440)
    expect(getPrefs().inspClosed).toBe(true)
  })

  it('waits for 24px of spare space above the measured 1020px boundary', () => {
    const view = mount(1440)
    for (const width of [1019, 1023, 1017, 1022, 1043]) {
      view.resize(width)
      expect(getPrefs().inspClosed).toBe(true)
    }
    view.resize(1044)
    expect(getPrefs().inspClosed).toBe(false)
  })

  it('keeps a focusable search and the full path tooltip in compact mode', () => {
    const view = mount(820)
    const path = view.getByRole('navigation')
    expect(path.title).toBe('星落镇 / props/chest')
    expect(path.firstElementChild?.className).toContain('[@container_(min-width:3em)]:block')
    const input = view.getByRole('combobox')
    expect(input.className).toContain('[@container_(width<104px)]:not-focus:opacity-0')
    fireEvent.click(input.parentElement!)
    expect(document.activeElement).toBe(input)
    expect(input.parentElement?.className).toContain('focus-within:min-w-[180px]')
    fireEvent.change(input, { target: { value: 'chest' } })
    expect(input.className).not.toContain('opacity-0')
    view.resize(1300)
    expect(getPrefs().inspClosed).toBe(false)
  })

  it.each([800, 1100])('folds at 820px and honours reopening through refits until resizing to %ipx', width => {
    const view = mount(820)
    expect(getPrefs().inspClosed).toBe(true)
    fireEvent.click(view.getByRole('button', { name: '检查器' }))
    view.changeFolder()
    expect(getPrefs().inspClosed).toBe(false)
    vi.stubGlobal('innerWidth', width)
    fireEvent.resize(window)
    expect(getPrefs().inspClosed).toBe(width === 800)
  })
})

it('uses the format icon in the filmstrip without requesting unavailable thumbnails and after a load failure', () => {
  const asset = summary({ id: gid(7), name: 'chest.md', format: 'doc', thumbnail: '/thumb', thumbState: 'none' })
  const { container, rerender } = render(<FilmstripThumb asset={asset} />)
  expect(container.querySelector('img')).toBeNull()
  const icon = container.querySelector('svg')!.outerHTML
  rerender(<FilmstripThumb asset={{ ...asset, thumbState: 'ready' }} />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('svg')!.outerHTML).toBe(icon)
})

describe('AssetThumb', () => {
  it.each([undefined, 32, 128])('queries both cell dimensions before showing the failure label (size %s)', size => {
    const asset = summary({ id: gid(3), name: 'broken.png', thumbnail: null, thumbState: 'failed' })
    const { getByRole, getByText } = render(<div style={{ width: 88, height: 32 }}><AssetThumb asset={asset} size={size} /></div>)
    const cell = getByRole('img', { name: '处理失败' })
    expect(cell.title).toBe('处理失败')
    expect(cell.querySelector('svg')).toBeTruthy()
    // jsdom has no layout or container queries. The label is hidden until both dimensions fit.
    expect(cell.classList.contains('[container-type:size]')).toBe(true)
    const label = getByText('处理失败')
    expect(label.classList.contains('hidden')).toBe(true)
    expect(label.classList.contains('[@container_(min-width:56px)_and_(min-height:56px)]:block')).toBe(true)
  })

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
