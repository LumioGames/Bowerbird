import { createBrowserRouter, isRouteErrorResponse, useNavigate, useParams, useRouteError, type RouteObject } from 'react-router'
import { Button } from '@bowerbird/plugin-sdk/web'
import { EmptyState } from '../components/EmptyState'
import { errorText } from '../lib/api'
import { t } from '../lib/i18n'
import { libPath } from '../shell/runtime'
import { RootRedirect } from '../shell/RootRedirect'
import { ShellLayout } from '../shell/ShellLayout'
import { BrowseHome } from '../browse/BrowsePage'

function NotFoundPage() {
  const { lib } = useParams()
  const navigate = useNavigate()
  return <EmptyState className="h-full" icon="file-question" title={t('page.notFound')}
    action={<Button variant="primary" onClick={() => navigate(lib ? libPath(lib) : '/', { replace: true })}>{t('page.backToLibrary')}</Button>} />
}

function RouteErrorPage() {
  const error = useRouteError()
  const reason = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText} ${errorText(error.data?.error ?? error.data ?? '')}`.trim()
    : errorText(error)
  return <EmptyState className="h-full overflow-auto" icon="circle-alert" title={t('page.crashed')}
    action={<div className="flex flex-col items-center gap-4">
      <Button variant="primary" onClick={() => window.location.reload()}>{t('page.reload')}</Button>
      <details className="max-w-[min(80vw,36rem)] text-left text-[12px]">
        <summary className="cursor-pointer">{t('page.errorDetails')}</summary>
        <pre className="whitespace-pre-wrap break-words select-text">{reason}</pre>
      </details>
    </div>} />
}

/**
 * Pages (web-shell.md「页面清单」). Every page belongs to a library: `/libraries/<lib>/…`.
 * ShellLayout (line web-1) is the persistent frame — sidebar, inspector, overlays — and renders pages in its outlet.
 * Browse keeps its query in the URL search params; detail keeps `?tab=`; compare keeps `?a=&b=&av=&bv=&mode=`.
 */
const pages: RouteObject[] = [
  { path: '/', element: <RootRedirect /> },
  // the headless page of `bb render` (ADR-077): no shell frame around it
  { path: '/render', lazy: () => import('../render/RenderPage').then(m => ({ Component: m.RenderPage })) },
  {
    path: '/libraries/:lib',
    element: <ShellLayout />,
    children: [
      { index: true, element: <BrowseHome /> },
      // every other page is its own chunk, loaded when first visited
      { path: 'asset/:id', lazy: () => import('../detail/DetailPage').then(m => ({ Component: m.DetailPage })) },
      { path: 'canvas/new', lazy: () => import('../canvas/CanvasPage').then(m => ({ Component: m.CanvasPage })) },
      { path: 'canvas/:workspaceId', lazy: () => import('../canvas/CanvasPage').then(m => ({ Component: m.CanvasPage })) },
      { path: 'compare', lazy: () => import('../compare/ComparePage').then(m => ({ Component: m.ComparePage })) },
      { path: 'review', lazy: () => import('../review/ReviewQueuePage').then(m => ({ Component: m.ReviewQueuePage })) },
      { path: 'issues', lazy: () => import('../pages/IssuesPage').then(m => ({ Component: m.IssuesPage })) },
      { path: 'trash', lazy: () => import('../pages/TrashPage').then(m => ({ Component: m.TrashPage })) },
      { path: 'tags', lazy: () => import('../pages/TagsPage').then(m => ({ Component: m.TagsPage })) },
      { path: 'settings', lazy: () => import('../pages/SettingsPage').then(m => ({ Component: m.SettingsPage })) },
      { path: 'settings/:section', lazy: () => import('../pages/SettingsPage').then(m => ({ Component: m.SettingsPage })) },
      { path: 'plugins/:plugin/:page', lazy: () => import('../shell/PluginPage').then(m => ({ Component: m.PluginPage })) },
      { path: '*', element: <NotFoundPage /> }
    ]
  },
  { path: '*', element: <NotFoundPage /> }
]

export const router = createBrowserRouter([{ errorElement: <RouteErrorPage />, children: pages }])
