import { useExplorerView } from '@renderer/stores/explorer-view'
import { useItemSelection } from '@renderer/hooks/useItemSelection'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DragEndEvent } from '@dnd-kit/core'
import { toast } from '@heroui/react/toast'
import { MemoryRouter, useLocation } from 'react-router-dom'
import FileBrowser from '../FileBrowser'
import * as syncDB from '@renderer/lib/sync-db'
import type { FileItemRecord, FolderRecord } from '@shared/types/folder'

const viewFixtures = vi.hoisted(() => ({
  thumbnails: {},
  move: vi.fn(),
  dragEnd: undefined as ((event: DragEndEvent) => Promise<void>) | undefined,
  orders: {},
  t: (_key: string, fallback?: string | { defaultValue?: string }) =>
    typeof fallback === 'string' ? fallback : (fallback?.defaultValue ?? _key)
}))

vi.mock('react-i18next', () => ({
  initReactI18next: {
    type: '3rdParty',
    init: vi.fn()
  },
  useTranslation: () => ({ t: viewFixtures.t })
}))

vi.mock('@heroui/react/toast', () => ({
  toast: { danger: vi.fn(), warning: vi.fn() }
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 120,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        key: index,
        index,
        size: 120,
        start: index * 120
      }))
  })
}))

vi.mock('@dnd-kit/core', async () => {
  return {
    DndContext: ({
      children,
      onDragEnd
    }: {
      children: React.ReactNode
      onDragEnd: (event: DragEndEvent) => Promise<void>
    }) => {
      viewFixtures.dragEnd = onDragEnd
      return <>{children}</>
    },
    DragOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    MouseSensor: vi.fn(),
    TouchSensor: vi.fn(),
    closestCenter: vi.fn(),
    pointerWithin: vi.fn(() => []),
    useDroppable: () => ({
      setNodeRef: vi.fn(),
      isOver: false
    }),
    useSensor: vi.fn(),
    useSensors: vi.fn()
  }
})

vi.mock('@dnd-kit/sortable', () => ({
  rectSortingStrategy: vi.fn(),
  verticalListSortingStrategy: vi.fn(),
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  arrayMove: vi.fn(),
  useSortable: () => ({
    setNodeRef: vi.fn(),
    attributes: {},
    listeners: {},
    transform: null,
    transition: undefined,
    isDragging: false
  })
}))

vi.mock('@dnd-kit/utilities', () => ({
  CSS: { Transform: { toString: () => undefined } }
}))

vi.mock('@renderer/hooks/useOsFileDrop', () => ({
  useOsFileDrop: () => ({
    isOsDragOver: false,
    osDragTargetFolderId: null,
    handlers: {
      onDragEnter: vi.fn(),
      onDragOver: vi.fn(),
      onDragLeave: vi.fn(),
      onDrop: vi.fn()
    }
  })
}))

vi.mock('@renderer/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: vi.fn()
}))

vi.mock('@renderer/hooks/useThumbnails', () => ({
  canHaveThumbnail: () => false,
  useThumbnails: () => viewFixtures.thumbnails
}))

vi.mock('@renderer/contexts/ConfirmDialogContext', () => ({
  useConfirm: () => vi.fn()
}))

vi.mock('@renderer/contexts/ProjectionContext', () => ({
  useProjection: () => ({ ensureProjectionOpen: vi.fn(() => Promise.resolve()) })
}))

const mockStartPresentation = vi.fn()
const mockStartPresentationWithReadiness = vi.fn().mockResolvedValue({
  summary: { ready: 1, preparing: 0, unsupported: 0, missing: 0, failed: 0 },
  items: [
    {
      itemId: 'file-1',
      blobId: 'file-1',
      status: 'ready',
      reason: 'ready',
      support: 'native'
    }
  ]
})

vi.mock('@renderer/stores/media-projection', () => ({
  useMediaProjectionStore: Object.assign(
    vi.fn(() => false),
    {
      getState: () => ({
        startPresentation: mockStartPresentation,
        startPresentationWithReadiness: mockStartPresentationWithReadiness
      })
    }
  )
}))

const renameMocks = vi.hoisted(() => ({ rename: vi.fn() }))

let viewMode = 'medium-icon'
const updateItem = vi.fn()
const updateFolder = vi.fn()

const fileItem: FileItemRecord = {
  id: 'file-1',
  parentId: 'file-root',
  type: 'file',
  name: 'slides.pdf',
  url: 'blob:file-1',
  mimeType: 'application/pdf',
  size: 100,
  sortIndex: 0,
  createdAt: 1,
  expiresAt: null
}

const folderItem: FolderRecord = {
  id: 'folder-1',
  parentId: 'file-root',
  name: 'Drama Audio',
  sortIndex: 0,
  createdAt: 1,
  expiresAt: null
}

const browserState = {
  folders: { [folderItem.id]: folderItem },
  currentFolderId: 'file-root',
  _childFoldersByParent: { 'file-root': [folderItem] },
  _itemsByParent: { 'file-root': [fileItem] },
  navigateToFolder: vi.fn(),
  toggleFavorite: vi.fn(),
  moveItem: vi.fn(),
  moveFolder: vi.fn(),
  updateItem,
  updateFolder
}
const browserActions = {
  folders: browserState.folders,
  updateItem,
  updateFolder,
  getItems: () => browserState._itemsByParent['file-root']
}

vi.mock('@renderer/stores/file-explorer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@renderer/stores/file-explorer')>()
  const store = (selector?: (state: typeof browserState) => unknown): unknown =>
    selector ? selector(browserState) : browserState
  store.getState = () => browserActions
  return {
    ...actual,
    renameExplorerEntry: renameMocks.rename,
    moveExplorerEntry: viewFixtures.move,
    FILE_EXPLORER_ROOT_ID: 'file-root',
    useCurrentFolderDisplay: () => ({
      viewMode,
      sortField: 'createdAt',
      sortDir: 'none',
      groupMode: 'none',
      setSortDir: vi.fn(),
      setSortFieldAndDir: vi.fn()
    }),
    deleteFolderFromStore: vi.fn(),
    removeFileItemFromStore: vi.fn(),
    useFileExplorerCustomOrder: (selector: (state: Record<string, unknown>) => unknown) =>
      selector({ orders: viewFixtures.orders, setOrder: vi.fn() }),
    useFileExplorerSearch: (selector: (state: Record<string, unknown>) => unknown) =>
      selector({ searchQuery: '', setSearchQuery: vi.fn() }),
    useFileExplorerSettings: Object.assign(
      (selector: (state: Record<string, unknown>) => unknown) =>
        selector({
          viewMode,
          sortField: 'createdAt',
          sortDir: 'none',
          setSortDir: vi.fn(),
          setSortFieldAndDir: vi.fn(),
          colWidths: { created: 112, size: 80, kind: 96 },
          setColWidths: vi.fn()
        }),
      { getState: actual.useFileExplorerSettings.getState }
    ),
    useFileExplorerStore: store
  }
})

function click(target: Element, now: number): void {
  vi.setSystemTime(now)
  fireEvent.pointerDown(target, { button: 0, clientX: 1, clientY: 1 })
  fireEvent.click(target, { button: 0, detail: 1 })
}

function flushRenameDelay(): void {
  act(() => {
    vi.advanceTimersByTime(320)
  })
}

function renderFileBrowser(): void {
  function LocationProbe(): React.JSX.Element {
    const location = useLocation()
    return <output data-testid="location">{location.pathname}</output>
  }

  render(
    <MemoryRouter>
      <SelectedFileBrowser />
      <LocationProbe />
    </MemoryRouter>
  )
}

beforeEach(() => useExplorerView.setState({ position: undefined }))

it('restores selection after leaving the media workspace without overwriting a new user selection', () => {
  useExplorerView.setState({
    position: { folderId: 'file-root', query: '', focusId: 'file-1', limit: 2, scrollTop: 0 }
  })
  renderFileBrowser()
  expect(screen.getByTestId('selected-ids')).toHaveTextContent('file-1')
  fireEvent.click(screen.getByText('Drama Audio'))
  expect(screen.getByTestId('selected-ids')).toHaveTextContent('folder-1')
})

it.each(['list', 'medium-icon'])(
  'only offers a writable empty %s folder the shared file picker',
  (mode) => {
    viewMode = mode
    browserState.currentFolderId = folderItem.id
    const choose = vi.fn()
    try {
      const view = render(
        <MemoryRouter>
          <SelectedFileBrowser onUploadFiles={choose} />
        </MemoryRouter>
      )
      fireEvent.click(screen.getByRole('button', { name: 'fileExplorer.empty.choose' }))
      expect(choose).toHaveBeenCalledOnce()
      view.rerender(
        <MemoryRouter>
          <SelectedFileBrowser onUploadFiles={choose} isCurrentFolderReadOnly />
        </MemoryRouter>
      )
      expect(screen.queryByRole('button', { name: 'fileExplorer.empty.choose' })).toBeNull()
    } finally {
      browserState.currentFolderId = 'file-root'
    }
  }
)

it.each(['list', 'medium-icon'])('provides a keyboard-accessible folder favorite in %s', (mode) => {
  viewMode = mode
  renderFileBrowser()
  const star = screen.getByRole('button', { name: 'fileExplorer.contextMenu.addFavorite' })
  star.focus()
  expect(star).toHaveFocus()
  fireEvent.click(star)
  expect(browserState.toggleFavorite).toHaveBeenCalledWith(folderItem.id)
  expect(screen.getByTestId('selected-ids')).toBeEmptyDOMElement()
})

it('offers a manual check and the last successful cursor time in an empty LINE folder', async () => {
  const link = {
    providerType: 'hhc-line' as const,
    providerConnectionId: 'line',
    remoteFolderId: 'photos',
    status: 'active' as const
  }
  const cursor = vi.spyOn(syncDB, 'getSyncCursor').mockResolvedValue({
    ...link,
    id: 'cursor',
    cursor: 'revision-1',
    updatedAt: 123456789
  })
  const refresh = vi.fn(async () => {})
  browserState.currentFolderId = folderItem.id
  folderItem.syncLink = link
  try {
    render(
      <MemoryRouter>
        <SelectedFileBrowser onRefreshSyncFolder={refresh} />
      </MemoryRouter>
    )
    expect(await screen.findByText('fileExplorer.empty.lastCheck')).toBeTruthy()
    expect(cursor).toHaveBeenCalledWith('line', 'photos')
    fireEvent.click(
      screen.getByRole('button', { name: 'fileExplorer.contextMenu.refreshSyncFolder' })
    )
    expect(refresh).toHaveBeenCalledWith(folderItem.id)
    expect(screen.queryByText('Upload files to get started')).toBeNull()
  } finally {
    cursor.mockRestore()
    delete folderItem.syncLink
    browserState.currentFolderId = 'file-root'
  }
})

describe('FileBrowser slow-click inline rename', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    renameMocks.rename.mockReset().mockResolvedValue(undefined)
    updateItem.mockClear()
    updateFolder.mockClear()
    mockStartPresentation.mockClear()
    mockStartPresentationWithReadiness.mockClear()
    viewMode = 'medium-icon'
  })

  it('shares parent clears, context targets and range selection with the rendered highlights', () => {
    renderFileBrowser()
    const file = screen.getByText('slides.pdf').closest('[data-file-item]')!
    const folder = screen.getByText('Drama Audio').closest('[data-file-item]')!
    click(file, 1000)
    expect(file).toHaveClass('bg-surface')
    expect(screen.getByTestId('selected-ids')).toHaveTextContent('file-1')

    fireEvent.click(screen.getByRole('button', { name: 'Clear parent selection' }))
    expect(file).not.toHaveClass('bg-surface')
    expect(screen.getByTestId('selected-ids')).toBeEmptyDOMElement()
    fireEvent.click(folder, { shiftKey: true })
    expect(screen.getByTestId('selected-ids')).toHaveTextContent(/^folder-1$/)
    fireEvent.click(file, { shiftKey: true })
    expect(file).toHaveClass('bg-surface')
    expect(folder).toHaveClass('bg-surface')
    expect(screen.getByTestId('selected-ids')).toHaveTextContent('folder-1,file-1')

    fireEvent.click(screen.getByRole('button', { name: 'Select file from parent' }))
    expect(file).toHaveClass('bg-surface')
    expect(folder).not.toHaveClass('bg-surface')
    expect(screen.getByTestId('selected-ids')).toHaveTextContent(/^file-1$/)
  })

  it('only starts rename from the file name region', () => {
    renderFileBrowser()

    const fileName = screen.getByText('slides.pdf')
    const item = fileName.closest('[data-file-item]')
    expect(item).not.toBeNull()

    click(item!, 1000)
    click(item!, 2000)

    expect(screen.queryByLabelText('Rename file')).toBeNull()

    click(fileName, 2500)
    flushRenameDelay()

    expect(screen.getByLabelText('Rename file')).toHaveValue('slides')
  })

  it('starts rename from a selected folder name region', () => {
    renderFileBrowser()

    const folderName = screen.getByText('Drama Audio')
    click(folderName, 1000)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    click(folderName, 6000)
    flushRenameDelay()

    expect(screen.getByLabelText('Rename folder')).toHaveValue('Drama Audio')
  })

  it('allows rename after the item has been selected for longer than the minimum delay', () => {
    renderFileBrowser()

    const fileName = screen.getByText('slides.pdf')
    click(fileName, 1000)
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    click(fileName, 6000)
    flushRenameDelay()

    expect(screen.getByLabelText('Rename file')).toHaveValue('slides')
  })

  it('projects instead of renaming when the selected file name is double-clicked', () => {
    renderFileBrowser()

    const fileName = screen.getByText('slides.pdf')
    click(fileName, 1000)

    act(() => {
      vi.advanceTimersByTime(1000)
    })

    vi.setSystemTime(2200)
    fireEvent.pointerDown(fileName, { button: 0, clientX: 1, clientY: 1 })
    fireEvent.click(fileName, { button: 0, detail: 1 })
    fireEvent.click(fileName, { button: 0, detail: 2 })
    fireEvent.doubleClick(fileName, { button: 0, detail: 2 })
    flushRenameDelay()

    expect(screen.queryByLabelText('Rename file')).toBeNull()
    expect(mockStartPresentationWithReadiness).toHaveBeenCalledOnce()
  })

  it('does not start rename after pointer movement', () => {
    renderFileBrowser()

    const fileName = screen.getByText('slides.pdf')
    click(fileName, 1000)

    act(() => {
      vi.advanceTimersByTime(1000)
    })

    vi.setSystemTime(2500)
    fireEvent.pointerDown(fileName, { button: 0, clientX: 1, clientY: 1 })
    fireEvent.pointerMove(fileName, { button: 0, clientX: 12, clientY: 1 })
    fireEvent.click(fileName, { button: 0, detail: 1 })
    flushRenameDelay()

    expect(screen.queryByLabelText('Rename file')).toBeNull()
  })
})

function SelectedFileBrowser(
  props: Omit<React.ComponentProps<typeof FileBrowser>, 'selection'> = {}
): React.JSX.Element {
  const selection = useItemSelection()
  return (
    <>
      <button onClick={selection.clearSelection}>Clear parent selection</button>
      <button onClick={() => selection.setSelectedIds(new Set(['file-1']))}>
        Select file from parent
      </button>
      <output data-testid="selected-ids">{[...selection.selectedIds].join(',')}</output>
      <FileBrowser {...props} selection={selection} />
    </>
  )
}

describe('durable rename editor ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    viewMode = 'medium-icon'
    renameMocks.rename.mockReset()
  })

  it.each([false, true])(
    'keeps a newer rename session when the old request completes (same item: %s)',
    async (sameItem) => {
      let finish!: () => void
      const pending = new Promise<void>((resolve) => {
        finish = resolve
      })
      renameMocks.rename.mockReturnValueOnce(pending)
      const view = render(
        <MemoryRouter>
          <SelectedFileBrowser />
        </MemoryRouter>
      )
      const fileName = screen.getByText('slides.pdf')
      click(fileName, 1000)
      click(fileName, 2000)
      flushRenameDelay()
      fireEvent.change(screen.getByLabelText('Rename file'), { target: { value: 'First draft' } })
      fireEvent.keyDown(screen.getByLabelText('Rename file'), { key: 'Enter' })
      expect(renameMocks.rename).toHaveBeenCalledWith('file', fileItem.id, 'First draft.pdf')
      if (sameItem) {
        viewMode = 'list'
        view.rerender(
          <MemoryRouter>
            <SelectedFileBrowser />
          </MemoryRouter>
        )
        viewMode = 'medium-icon'
        view.rerender(
          <MemoryRouter>
            <SelectedFileBrowser />
          </MemoryRouter>
        )
        view.rerender(
          <MemoryRouter>
            <SelectedFileBrowser renameItemRequestId={fileItem.id} />
          </MemoryRouter>
        )
        view.rerender(
          <MemoryRouter>
            <SelectedFileBrowser />
          </MemoryRouter>
        )
      } else {
        const folderName = screen.getByText('Drama Audio')
        click(folderName, 3000)
        click(folderName, 4000)
        flushRenameDelay()
      }
      const input = screen.getByLabelText(sameItem ? 'Rename file' : 'Rename folder')
      fireEvent.change(input, { target: { value: 'Keep this draft' } })
      await act(async () => {
        finish()
        await pending
      })
      expect(input).toBeInTheDocument()
      expect(input).toHaveValue('Keep this draft')
    }
  )
})

describe('FileBrowser durable drag move', () => {
  it('keeps the drag callback pending until the move settles and reports its failure', async () => {
    vi.useRealTimers()
    let reject!: (error: Error) => void
    viewFixtures.move.mockReset().mockReturnValue(
      new Promise<void>((_resolve, rejectPromise) => {
        reject = rejectPromise
      })
    )
    vi.mocked(toast.danger).mockClear()
    renderFileBrowser()
    let finished = false
    let pending!: Promise<void>
    await act(async () => {
      pending = viewFixtures.dragEnd!({
        active: {
          id: fileItem.id,
          data: { current: { type: 'file' } },
          rect: { current: { initial: null, translated: null } }
        },
        over: {
          id: 'drop-target',
          data: { current: { type: 'folder-dropzone', folderId: folderItem.id } },
          rect: { top: 0, left: 0, right: 1, bottom: 1, width: 1, height: 1 },
          disabled: false
        },
        activatorEvent: new Event('pointerup'),
        delta: { x: 1, y: 1 },
        collisions: null
      }).then(() => {
        finished = true
      })
      await Promise.resolve()
    })
    expect(viewFixtures.move).toHaveBeenCalledWith('file', fileItem.id, folderItem.id)
    expect(finished).toBe(false)
    await act(async () => {
      reject(new Error('Disk unavailable'))
      await pending
    })
    expect(finished).toBe(true)
    expect(toast.danger).toHaveBeenCalledWith('Disk unavailable')
  })
})
