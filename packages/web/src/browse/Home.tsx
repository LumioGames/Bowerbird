import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Navigate, useLocation } from 'react-router'
import { api } from '../lib/api'
import { qk } from '../lib/keys'
import { useLibraryId } from '../lib/library'
import { libPath } from '../shell/runtime'
import { endArrival, getPlace, homeTarget, isArrival, locSearch } from './place'

/**
 * The library's home address (`/libraries/<id>`, no parameters). Arriving there — from the root address, a bookmark,
 * the library switcher — goes back to where this browser last was in this library: a folder, a built-in view or a
 * smart folder, while it still exists; otherwise, and for a click on「全部」inside the app, the page is shown as it is
 * (「全部」). Any address with parameters opens as written (ADR-080).
 *
 * An arrival is announced (place.ts `expectArrival`, or the address the document was opened at) and belongs to the
 * history entry it lands on: that entry takes it over — the announcement is then over — and answers it once: it goes
 * to the remembered place, or it stays, and staying is final. So going Back to「全部」stays on「全部」; an announcement
 * made while another library's page is still on screen (the switcher) is not lost to that page leaving; and a page
 * that stayed on「全部」does not jump when another tab of this browser goes somewhere else in the same library.
 */
export function HomeGate({ children, waiting = null }: { children: React.ReactNode; waiting?: React.ReactNode }) {
  const lib = useLibraryId()
  const loc = useLocation()
  const bare = loc.search === ''
  const [entry, setEntry] = React.useState<{ key: string; answered: boolean } | null>(null)
  const announced = bare && isArrival(libPath(lib))
  if (announced && entry?.key !== loc.key) setEntry({ key: loc.key, answered: false })
  React.useEffect(() => { if (entry !== null) endArrival() }, [entry])
  React.useEffect(() => {
    // the address moved on: this entry's arrival is over; an announcement for an address with parameters never was one
    setEntry(e => (e !== null && e.key !== loc.key ? null : e))
    if (!bare) endArrival()
  }, [loc.key]) // eslint-disable-line react-hooks/exhaustive-deps
  const arriving = bare && (entry?.key === loc.key ? !entry.answered : announced)

  const saved = arriving ? getPlace(lib).loc : undefined
  const folders = useQuery({ queryKey: qk.folders(lib), queryFn: () => api.folders.tree(lib), enabled: saved?.type === 'folder' && saved.path !== '' })
  const views = useQuery({ queryKey: qk.views(lib), queryFn: () => api.views.list(lib), enabled: saved?.type === 'smart' })
  // whether the place still exists could not be asked (the request failed): go there — that page has its own error
  // and retry — rather than forget the place over a hiccup
  const unknown = (saved?.type === 'folder' && folders.isError) || (saved?.type === 'smart' && views.isError)
  const target = unknown ? saved ?? null : homeTarget(saved, { folders: folders.data?.root, views: views.data?.views })
  // staying is an answer too, and it is given once: what is remembered may change while the page stays here
  // (another tab of this browser going elsewhere in this library) without this page following
  const stays = arriving && target === null
  React.useEffect(() => {
    if (stays) setEntry(e => (e !== null && e.key === loc.key && !e.answered ? { key: e.key, answered: true } : e))
  }, [stays, loc.key])
  if (target === undefined) return <>{waiting}</>
  if (target) return <Navigate to={libPath(lib) + locSearch(target)} replace />
  return <>{children}</>
}
