import { Suspense } from 'react'
import { lazyPage } from '@renderer/lib/lazy-page'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import '@renderer/i18n'
import RouteError from '../RouteError'
import ControlAppShell from '../Control/ControlAppShell'

const checkpointAll = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@renderer/contexts/PresentationSessionRegistryContext', () => ({
  usePresentationSessionRegistry: () => ({ checkpointAll }),
  PresentationSessionRegistryProvider: ({ children }: React.PropsWithChildren) => children
}))
vi.mock('../Control/Header/PresentationCloseDecisionDialog', () => ({ default: () => null }))
vi.mock('@renderer/contexts/PresentationElectronCloseBridge', () => ({ default: () => null }))
vi.mock('../Control/FileExplorer/MediaImportStatus', () => ({ MediaImportStatus: () => null }))

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
})

function mount(missing = false): ReturnType<typeof createMemoryRouter> {
  const Favorites = lazyPage(async () => ({ default: () => <div>Favorites page</div> }))
  let fail = true
  const router = createMemoryRouter(
    [
      {
        element: <ControlAppShell />,
        children: [
          {
            path: '/favorites',
            element: (
              <Suspense fallback={null}>
                <Favorites />
              </Suspense>
            )
          },
          { path: '/files', element: <div>Files page</div> },
          {
            path: '*',
            ErrorBoundary: RouteError,
            element: <div>Recovered</div>,
            loader: () => {
              if (missing)
                throw new Response('private payload', { status: 404, statusText: 'secret' })
              if (fail) {
                fail = false
                throw new Error(
                  'Failed to fetch dynamically imported module https://test/?token=secret'
                )
              }
              return null
            }
          }
        ]
      }
    ],
    { initialEntries: ['/favorites'] }
  )
  render(<RouterProvider router={router} />)
  return router
}

it('returns to the last safe page after a missing URL and copies no route data', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const router = mount(true)
  await screen.findByText('Favorites page')
  await act(async () => router.navigate('/unknown/secret?token=private'))
  expect(screen.getByText(/Page not found/)).toBeInTheDocument()
  expect(screen.queryByText(/secret|private/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))
  expect(writeText).toHaveBeenCalledWith('HHC Presenter · notFound · online')
  fireEvent.click(screen.getByRole('button', { name: 'Return to a safe page' }))
  expect(await screen.findByText('Favorites page')).toBeInTheDocument()
  expect(checkpointAll).toHaveBeenCalledOnce()
})

it('keeps an offline draft if checkpointing fails and retries without replaying query data', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  const router = mount()
  await screen.findByText('Favorites page')
  await act(async () => router.navigate('/broken?token=secret'))
  expect(screen.getByText(/You are offline/)).toBeInTheDocument()
  expect(screen.queryByText(/secret|private/)).toBeNull()
  checkpointAll.mockRejectedValueOnce(new Error('private draft details'))
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('Unable to save presentation')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('Recovered')).toBeInTheDocument()
  expect(router.state.location.search).toBe('')
})

it('retries a failed lazy import once without replaying the original command', async () => {
  const load = vi.fn(async () => ({ default: () => <div>Ready again</div> }))
  load.mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
  const Page = lazyPage(load)
  const router = createMemoryRouter(
    [
      {
        path: '/files',
        ErrorBoundary: RouteError,
        element: (
          <Suspense fallback={null}>
            <Page />
          </Suspense>
        )
      }
    ],
    { initialEntries: ['/files?command=ignored'] }
  )
  render(<RouterProvider router={router} />)
  const retry = await screen.findByRole('button', { name: 'Try again' })
  expect(load).toHaveBeenCalledTimes(1)
  fireEvent.click(retry)
  expect(await screen.findByText('Ready again')).toBeInTheDocument()
  expect(load).toHaveBeenCalledTimes(2)
  expect(router.state.location.search).toBe('')
})
