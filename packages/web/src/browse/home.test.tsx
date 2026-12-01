import * as React from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams, useSearchParams, type NavigateFunction } from 'react-router'
import { api, setApiFetch } from '../lib/api'
import { qk } from '../lib/keys'
import { rememberLibrary } from '../lib/library'
import { libPath } from '../shell/runtime'
import { RootRedirect } from '../shell/RootRedirect'
import { HomeGate } from './Home'
import { endArrival, expectArrival, getPlace, resetPlaceCache, setPlace } from './place'
import { stateFromParams } from './query'

/**
 * Arriving at a library's home (ADR-080), with the timing a real page has: the folder tree of the library being
 * arrived at is not loaded yet, the browse page of the library being left is still on screen, history is walked
 * back. The page is a stand-in that does what BrowsePage does for this: it records the location it shows.
 */
const folder = (path: string, children: unknown[] = []) => ({ path, name: path.split('/').pop() ?? '', count: 1, modified: null, effectiveDefaults: { from: {} }, children })
let failFolders = false
/** When set, the folder tree request waits for it (to look at the page while the check is still out). */
let holdFolders: Promise<void> | null = null
function serve() {
  setApiFetch(async (url: string | URL | Request) => {
    const u = String(url)
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    await new Promise(r => setTimeout(r, 15))
    if (/\/libraries$/.test(u)) return json(200, { libraries: [{ id: 'L', name: 'L', root: '/l' }, { id: 'M', name: 'M', root: '/m' }], defaultId: 'L' })
    if (/\/folders$/.test(u) && holdFolders) await holdFolders
    if (/\/folders$/.test(u)) return failFolders ? json(500, { error: { code: 'internal', message: 'x' } }) : json(200, { root: folder('', [folder('props', [folder('props/chest')])]) })
    if (/\/views$/.test(u)) return json(200, { views: [{ name: '成品', query: {} }] })
    return json(404, { error: { code: 'not_found', message: u } })
  })
}

function Page() {
  const lib = useParams().lib!
  const [sp] = useSearchParams()
  const loc = stateFromParams(sp).loc
  const key = JSON.stringify(loc)
  React.useEffect(() => { setPlace(lib, { loc }) }, [lib, key]) // eslint-disable-line react-hooks/exhaustive-deps
  // the side bar asks for the folder tree on every page
  useQuery({ queryKey: qk.folders(lib), queryFn: () => api.folders.tree(lib), retry: false })
  return <div data-testid="page">{lib} {key}</div>
}

let nav: NavigateFunction
let here = ''
function Probe() { nav = useNavigate(); const l = useLocation(); here = l.pathname + l.search; return null }
/** Let requests answer and React follow, several times over: an arrival is a chain (libraries → navigate → folder tree → redirect), and React only renders what happened inside an `act` when that `act` ends. */
const settle = async (rounds = 6) => { for (let i = 0; i < rounds; i++) await act(async () => { await new Promise(r => setTimeout(r, 25)) }) }
const go = async (to: string | number, opts?: { replace?: boolean }) => { await act(async () => { await (nav as (t: string | number, o?: unknown) => unknown)(to, opts) }); await settle() }

function mount(initial: string, strict = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initial]}>
        <Probe />
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/libraries/:lib">
            <Route index element={<HomeGate waiting={<div data-testid="waiting" />}><Page /></HomeGate>} />
            <Route path="settings" element={<div data-testid="page">settings</div>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree)
}

beforeAll(() => {
  // the root page asks for the system theme (lib/theme.tsx); jsdom has no matchMedia
  ;(window as unknown as { matchMedia?: unknown }).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
})
beforeEach(() => { localStorage.clear(); resetPlaceCache(); endArrival(); failFolders = false; holdFolders = null; serve(); rememberLibrary('L') })
afterEach(cleanup)

describe('arriving at a library’s home (ADR-080)', () => {
  it('the root address leads to the remembered folder', async () => {
    setPlace('L', { loc: { type: 'folder', path: 'props/chest' } })
    mount('/')
    await settle()
    expect(here).toBe('/libraries/L?folder=props%2Fchest')
    expect(screen.getByTestId('page').textContent).toContain('props/chest')
  })

  it('nothing remembered:「全部」; then a folder, then Back — back on「全部」, not bounced to the folder', async () => {
    mount('/')
    await settle()
    expect(here).toBe('/libraries/L')
    await go(libPath('L', '?folder=props'))
    expect(getPlace('L').loc).toEqual({ type: 'folder', path: 'props' })
    await go(-1)
    expect(here).toBe('/libraries/L')
    expect(screen.getByTestId('page').textContent).toContain('"all"')
    // and forward again is the folder
    await go(1)
    expect(here).toBe('/libraries/L?folder=props')
  })

  it('a click on「全部」inside the app is「全部」, whatever is remembered', async () => {
    mount('/libraries/L?folder=props')
    await settle()
    await go(libPath('L'))
    expect(here).toBe('/libraries/L')
    expect(screen.getByTestId('page').textContent).toContain('"all"')
    expect(getPlace('L').loc).toEqual({ type: 'all' })
  })

  it('switching library from the browse page: the other library opens where it was left, its folder tree not loaded yet', async () => {
    setPlace('M', { loc: { type: 'folder', path: 'props' } })
    mount('/libraries/L?folder=props%2Fchest')
    await settle()
    // flows/library.tsx `arriveAt`
    expectArrival(libPath('M'))
    await go(libPath('M'))
    expect(here).toBe('/libraries/M?folder=props')
    expect(getPlace('M').loc).toEqual({ type: 'folder', path: 'props' })
    // L keeps its own place, and switching back finds it
    expect(getPlace('L').loc).toEqual({ type: 'folder', path: 'props/chest' })
    expectArrival(libPath('L'))
    await go(libPath('L'))
    expect(here).toBe('/libraries/L?folder=props%2Fchest')
  })

  it('switching library from another page works the same; a smart folder is checked against the saved views', async () => {
    setPlace('M', { loc: { type: 'smart', name: '成品' } })
    mount('/libraries/L/settings')
    await settle()
    expectArrival(libPath('M'))
    await go(libPath('M'))
    expect(here).toBe('/libraries/M?smart=' + encodeURIComponent('成品'))
  })

  it('a folder or smart folder that is gone leads to「全部」, without showing「全部」first while it is being checked', async () => {
    setPlace('L', { loc: { type: 'folder', path: 'props/deleted' } })
    let release!: () => void
    holdFolders = new Promise<void>(r => { release = r })
    const ui = mount('/')
    // until the folder tree has answered nothing is shown: no flash of「全部」(which would also overwrite the place)
    await settle()
    expect(here).toBe('/libraries/L')
    expect(ui.queryByTestId('page')).toBeNull()
    expect(ui.queryByTestId('waiting')).not.toBeNull()
    expect(getPlace('L').loc).toEqual({ type: 'folder', path: 'props/deleted' })
    release()
    holdFolders = null
    await settle()
    expect(here).toBe('/libraries/L')
    expect(screen.getByTestId('page').textContent).toContain('"all"')
    setPlace('M', { loc: { type: 'smart', name: '删掉了' } })
    expectArrival(libPath('M'))
    await go(libPath('M'))
    expect(here).toBe('/libraries/M')
  })

  it('when the check cannot be made (the request fails) the place is kept: the page there has its own error and retry', async () => {
    failFolders = true
    setPlace('L', { loc: { type: 'folder', path: 'props' } })
    mount('/')
    await settle()
    expect(here).toBe('/libraries/L?folder=props')
    expect(getPlace('L').loc).toEqual({ type: 'folder', path: 'props' })
  })

  it('an address with parameters opens as written, and an arrival announced for it is forgotten', async () => {
    setPlace('L', { loc: { type: 'folder', path: 'props' } })
    expectArrival(libPath('L'))
    mount('/libraries/L?view=pending')
    await settle()
    expect(here).toBe('/libraries/L?view=pending')
    await go(libPath('L'))
    expect(here).toBe('/libraries/L')
  })

  it('behaves the same with effects run twice (StrictMode)', async () => {
    setPlace('M', { loc: { type: 'folder', path: 'props' } })
    mount('/libraries/L?folder=props%2Fchest', true)
    await settle()
    expectArrival(libPath('M'))
    await go(libPath('M'))
    expect(here).toBe('/libraries/M?folder=props')
    await go(libPath('M'))
    expect(here).toBe('/libraries/M')
    await go(-1)
    expect(here).toBe('/libraries/M?folder=props')
  })
})

describe('two tabs of one browser', () => {
  it('a page that arrived and stayed on「全部」does not jump when another tab goes to a folder of the same library', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <Probe />
          <Routes>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/libraries/:lib"><Route index element={<HomeGate waiting={<div data-testid="waiting" />}><Page /></HomeGate>} /></Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
    await settle()
    expect(here).toBe('/libraries/L')
    // the other tab: same library, opens props
    localStorage.setItem('bowerbird.places', JSON.stringify({ L: { loc: { type: 'folder', path: 'props' } } }))
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'bowerbird.places' })) })
    await settle(2)
    // something changes the folder tree here (counts change with any upload): this page renders again
    await act(async () => { qc.setQueryData(qk.folders('L'), { root: folder('', [folder('props', [folder('props/chest')]), folder('new')]) }) })
    await settle(2)
    expect(here).toBe('/libraries/L')
    expect(screen.getByTestId('page').textContent).toContain('"all"')
  })

  it('a write keeps what another tab stored meanwhile, for this library and for others', () => {
    setPlace('L', { loc: { type: 'folder', path: 'a' } })
    // another tab: its own library, and this library's switch
    localStorage.setItem('bowerbird.places', JSON.stringify({ L: { loc: { type: 'folder', path: 'a' }, finishedOnly: true }, M: { loc: { type: 'view', id: 'pending' } } }))
    setPlace('L', { loc: { type: 'folder', path: 'b' } })
    expect(JSON.parse(localStorage.getItem('bowerbird.places')!)).toEqual({ L: { loc: { type: 'folder', path: 'b' }, finishedOnly: true }, M: { loc: { type: 'view', id: 'pending' } } })
  })

  it('what another tab writes shows here: the storage event refreshes what is remembered', () => {
    setPlace('L', { finishedOnly: false, loc: { type: 'all' } })
    expect(getPlace('L').finishedOnly).toBeUndefined()
    localStorage.setItem('bowerbird.places', JSON.stringify({ L: { loc: { type: 'all' }, finishedOnly: true } }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'bowerbird.places' }))
    expect(getPlace('L').finishedOnly).toBe(true)
  })
})
