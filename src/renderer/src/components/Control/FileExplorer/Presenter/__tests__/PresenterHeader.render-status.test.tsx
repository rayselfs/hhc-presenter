import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import PresenterHeader from '../PresenterHeader'

const { state, retry } = vi.hoisted(() => {
  const retry = vi.fn()
  return {
    retry,
    state: {
      isEnded: false,
      currentIndex: 0,
      jumpTo: vi.fn(),
      endLiveSession: vi.fn(),
      sourceTransition: null as null | { itemId: string; name: string; status: string },
      session: { status: 'projecting', owner: 'media' },
      projectionRenderStatus: {
        itemId: 'pdf',
        blobId: 'blob',
        contentRevision: 2,
        status: 'failed',
        reason: 'source-unavailable'
      },
      lastReadinessReport: null,
      playlist: [{ id: 'pdf', name: 'Sunday.pdf' }],
      skippedReadinessIds: [],
      retryCurrentProjection: retry
    }
  }
})
vi.mock('@renderer/contexts/ProjectionContext', () => ({
  useProjection: () => ({
    isProjectionOpen: state.session.status === 'projecting',
    getProjectionSnapshot: () => ({ owner: state.session.owner }),
    sessionSummary: state.session
  })
}))
vi.mock('@renderer/stores/media-projection', () => ({
  useMediaProjectionStore: Object.assign(
    (selector: (input: typeof state) => unknown) => selector(state),
    { getState: () => state }
  )
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../ReadinessIssueDrawer', () => ({ default: () => null }))

it('identifies the failed projected file and retries projection rather than preview', () => {
  const { getByRole, queryByRole, unmount } = render(<PresenterHeader onExit={vi.fn()} />)
  expect(getByRole('status')).toHaveTextContent('Sunday.pdf')
  expect(getByRole('status')).toHaveTextContent(
    'fileExplorer.presenter.projectionFailure.source-unavailable'
  )
  fireEvent.click(getByRole('button', { name: 'fileExplorer.presenter.retryProjection' }))
  expect(retry).toHaveBeenCalledOnce()
  expect(queryByRole('button', { name: 'presenter.retryPreview' })).toBeNull()
  unmount()
})

it('distinguishes the currently projected file from a failed candidate and retries the candidate', () => {
  state.projectionRenderStatus.status = 'ready'
  state.playlist.push({ id: 'bad', name: 'bad.pdf' })
  state.sourceTransition = { itemId: 'bad', name: 'bad.pdf', status: 'failed' }
  const exit = vi.fn()
  const view = render(<PresenterHeader onExit={exit} />)
  const [current, next] = view.getAllByRole('status')
  expect(current).toHaveTextContent('Sunday.pdf')
  expect(next).toHaveTextContent('fileExplorer.presenter.nextFile')
  expect(next).toHaveTextContent('bad.pdf')
  fireEvent.click(view.getByRole('button', { name: 'fileExplorer.presenter.retryProjection' }))
  expect(state.jumpTo).toHaveBeenCalledWith(1)
  fireEvent.click(view.getByRole('button', { name: 'fileExplorer.presenter.endAndReturn' }))
  expect(exit).toHaveBeenCalledOnce()
})

it('suppresses preparation after a source failure or blocked window', () => {
  state.projectionRenderStatus.status = 'preparing'
  state.sourceTransition = { itemId: 'pdf', name: 'Sunday.pdf', status: 'failed' }
  const view = render(<PresenterHeader onExit={vi.fn()} />)
  expect(view.getByRole('status')).toHaveTextContent('projectionStatus.failed')
  state.session.status = 'failed'
  state.sourceTransition.status = 'preparing'
  view.rerender(<PresenterHeader onExit={vi.fn()} />)
  expect(view.getByRole('status')).toHaveTextContent('fileExplorer.presenter.notSent')
  expect(view.queryByText(/projectionStatus.preparing/)).toBeNull()
  expect(view.getByRole('button', { name: 'fileExplorer.presenter.backToFiles' })).toBeEnabled()
})

it('cancels a single pending item without closing an existing timer', () => {
  state.session = { status: 'projecting', owner: 'timer' }
  state.playlist = [{ id: 'video', name: 'Video' }]
  state.sourceTransition = { itemId: 'video', name: 'Video', status: 'preparing' }
  state.projectionRenderStatus.status = 'ready'
  const exit = vi.fn()
  const view = render(<PresenterHeader onExit={exit} />)
  fireEvent.click(view.getByRole('button', { name: 'fileExplorer.presenter.skipItem' }))
  expect(state.endLiveSession).toHaveBeenCalledOnce()
  expect(exit).not.toHaveBeenCalled()
})
