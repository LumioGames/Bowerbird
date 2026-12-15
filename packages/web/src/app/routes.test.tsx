import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation, useRoutes } from 'react-router'
import { setLocale } from '../lib/i18n'
import { router } from './routes'

vi.mock('../shell/ShellLayout', async () => ({ ShellLayout: (await import('react-router')).Outlet }))
vi.mock('../shell/RootRedirect', () => ({ RootRedirect: () => null }))
vi.mock('../browse/BrowsePage', () => ({ BrowseHome: () => null }))

afterEach(() => { cleanup(); setLocale('zh-CN'); vi.restoreAllMocks() })

function RoutesWithLocation() {
  const { pathname } = useLocation()
  return <>{useRoutes(router.routes)}<output>{pathname}</output></>
}

it.each([
  ['/unknown', '/'],
  ['/libraries/my%20library/unknown/nested', '/libraries/my%20library']
])('returns from %s to the current library or home', async (url, destination) => {
  render(<MemoryRouter initialEntries={[url]}><RoutesWithLocation /></MemoryRouter>)
  expect(screen.getByText('找不到这个页面')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '回到资产库' }))
  expect(await screen.findByText(destination)).toBeTruthy()
})

it('catches a broken route and keeps the reportable reason in collapsed details', async () => {
  setLocale('en')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  function BrokenPage(): never { throw new Error('Failed to load page.js') }
  const broken = createMemoryRouter([{ errorElement: router.routes[0]!.errorElement, children: [{ path: '/', element: <BrokenPage /> }] }])
  render(<RouterProvider router={broken} />)
  expect(await screen.findByRole('button', { name: 'Reload' })).toBeTruthy()
  const details = screen.getByText('Failed to load page.js').closest('details')!
  expect(details.open).toBe(false)
  fireEvent.click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  expect(document.body.textContent).not.toContain('Unexpected Application Error')
  broken.dispose()
})
