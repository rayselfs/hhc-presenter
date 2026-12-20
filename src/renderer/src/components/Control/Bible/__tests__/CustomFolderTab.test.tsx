import { toast } from '@heroui/react/toast'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { FolderRecord, VerseItemRecord } from '@shared/types/folder'
import { CustomFolderTab } from '../CustomFolderTab'
import { ShortcutScopeProvider } from '@renderer/contexts/ShortcutScopeContext'

vi.mock('@heroui/react/toast', () => ({ toast: { warning: vi.fn() } }))

const mockNavigateTo = vi.fn()
const mockAddFolder = vi.fn()
const mockDeleteFolder = vi.fn()
const mockRemoveItem = vi.fn()
const mockNavigateToFolder = vi.fn(() => Promise.resolve())
const mockNavigateToRoot = vi.fn(() => Promise.resolve())
const mockMoveItem = vi.fn()
const mockReorderItems = vi.fn()
const mockAddItem = vi.fn()
const mockShowMenu = vi.hoisted(() => vi.fn())

const mockFolderA: FolderRecord = {
  id: 'folder-a',
  name: 'Sunday Worship',
  parentId: 'bible-root',
  sortIndex: 0,
  createdAt: Date.now(),
  expiresAt: null
}

const mockVerseItem: VerseItemRecord = {
  id: 'verse-1',
  type: 'verse',
  parentId: 'bible-root',
  sortIndex: 0,
  createdAt: Date.now(),
  expiresAt: null,
  versionId: 1,
  bookNumber: 1,
  chapter: 1,
  verse: 1,
  text: 'In the beginning God created.'
}

const folderSingleton = {
  folders: { 'folder-a': mockFolderA },
  items: { 'verse-1': mockVerseItem },
  loadedParents: new Set<string>(['bible-root']),
  currentFolderId: 'bible-root',
  isLoading: false,
  isInitialized: true,
  persistenceStatus: 'ready' as const,
  persistenceError: null,
  pendingPersistenceCount: 0,
  retryInitialization: vi.fn().mockResolvedValue(undefined),
  retryPersistence: vi.fn().mockResolvedValue(undefined),
  addFolder: mockAddFolder,
  deleteFolder: mockDeleteFolder,
  removeItem: mockRemoveItem,
  navigateToFolder: mockNavigateToFolder,
  navigateToRoot: mockNavigateToRoot,
  moveItem: mockMoveItem,
  reorderItems: mockReorderItems,
  addItem: mockAddItem,
  updateFolder: vi.fn(),
  moveFolder: vi.fn(),
  navigateUp: vi.fn(),
  initialize: vi.fn()
}

const bibleSingleton = {
  navigateTo: mockNavigateTo,
  versions: [{ id: 1, name: 'CUV' }]
}

vi.mock('@renderer/stores/folder', () => ({
  useBibleFolderStore: Object.assign(
    (selector?: (state: typeof folderSingleton) => unknown) =>
      typeof selector === 'function' ? selector(folderSingleton) : folderSingleton,
    {
      getState: () => folderSingleton
    }
  )
}))

let childFoldersResult: FolderRecord[] = [mockFolderA]
let itemsResult: VerseItemRecord[] = [mockVerseItem]

vi.mock('@renderer/stores/selectors/folder', () => ({
  useChildFolders: () => childFoldersResult,
  useItems: () => itemsResult
}))

vi.mock('@renderer/stores/bible', () => ({
  useBibleStore: Object.assign(vi.fn(), {
    getState: () => bibleSingleton
  })
}))

vi.mock('@renderer/stores/bible-settings', () => ({
  useBibleSettingsStore: Object.assign(vi.fn(), {
    getState: () => ({ selectedVersionId: 1, setSelectedVersionId: vi.fn() })
  })
}))

vi.mock('@renderer/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: vi.fn()
}))

vi.mock('@renderer/config/shortcuts', () => ({
  SHORTCUTS: {
    EDIT: {
      SELECT_ALL: { code: 'KeyA', metaOrCtrl: true },
      COPY: { code: 'KeyC', metaOrCtrl: true },
      CUT: { code: 'KeyX', metaOrCtrl: true },
      PASTE: { code: 'KeyV', metaOrCtrl: true },
      DELETE: { code: 'Backspace' },
      DELETE_ALT: { code: 'Delete' }
    }
  }
}))

vi.mock('@renderer/contexts/ProjectionContext', () => ({
  useProjection: () => ({
    isProjectionOpen: false,
    projectionReadyCount: 0,
    activeOwner: 'timer',
    claimProjection: vi.fn(),
    startProjection: vi.fn(() => Promise.resolve()),
    stopProjection: vi.fn(),
    releaseOwnership: vi.fn(),
    project: vi.fn(),
    closeProjection: vi.fn(),
    send: vi.fn(),
    on: vi.fn()
  })
}))

vi.mock('@renderer/lib/projection-actions', () => ({
  startBibleProjection: vi.fn((payloads, deps) => deps.startProjection('bible', payloads))
}))

vi.mock('@renderer/contexts/ContextMenuContext', () => ({
  useContextMenu: () => ({
    showMenu: mockShowMenu
  })
}))

const mockConfirm = vi.fn(() => Promise.resolve(true))
vi.mock('@renderer/contexts/ConfirmDialogContext', () => ({
  useConfirm: () => mockConfirm
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, opts: string | { defaultValue?: string } = {}) => {
      const bookMap: Record<string, string> = {
        'bible.books.gen.name': '創世記',
        'bible.books.joh.name': '約翰福音'
      }
      if (bookMap[key]) return bookMap[key]
      if (typeof opts === 'string') return opts
      return opts.defaultValue ?? key
    }
  })
}))

vi.mock('@heroui/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@heroui/react')>()
  return {
    ...actual,
    ScrollShadow: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
      <div {...props}>{children}</div>
    ),
    Modal: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
      Backdrop: ({ isOpen, children }: { isOpen?: boolean; children: React.ReactNode }) =>
        isOpen ? <div role="dialog">{children}</div> : null,
      Container: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Header: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Heading: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
      Body: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Footer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
    }),
    Breadcrumbs: Object.assign(
      ({ children }: { children: React.ReactNode }) => (
        <nav aria-label="breadcrumbs">{children}</nav>
      ),
      {
        Item: ({ children, onPress }: { children: React.ReactNode; onPress?: () => void }) => (
          <button type="button" onClick={onPress}>
            {children}
          </button>
        )
      }
    ),
    TextField: ({
      children,
      onChange
    }: {
      children: React.ReactNode
      value?: string
      onChange: (v: string) => void
    }) => <div onChange={(e) => onChange((e.target as HTMLInputElement).value)}>{children}</div>,
    Input: () => <input id="folder-name-input" aria-label="Folder Name" />,
    Label: ({ children }: { children: React.ReactNode }) => (
      <label htmlFor="folder-name-input">{children}</label>
    )
  }
})

vi.mock('@heroui/react/modal', () => ({
  Modal: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
    Backdrop: ({ isOpen, children }: { isOpen?: boolean; children: React.ReactNode }) =>
      isOpen ? <div role="dialog">{children}</div> : null,
    Container: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Header: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Heading: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    Body: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Footer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
  })
}))

vi.mock('@heroui/react/button', () => ({
  Button: ({
    children,
    onPress,
    disabled,
    isDisabled,
    isIconOnly: _isIconOnly,
    'aria-label': ariaLabel,
    ...rest
  }: {
    children: React.ReactNode
    onPress?: () => void
    disabled?: boolean
    isDisabled?: boolean
    isIconOnly?: boolean
    'aria-label'?: string
    [key: string]: unknown
  }) => (
    <button
      type="button"
      onClick={onPress}
      disabled={disabled ?? isDisabled}
      aria-label={ariaLabel}
      {...rest}
    >
      {children}
    </button>
  )
}))

vi.mock('@heroui/react/input', () => ({
  Input: () => <input id="folder-name-input" aria-label="Folder Name" />
}))

vi.mock('@heroui/react/textfield', () => ({
  TextField: ({
    children,
    onChange
  }: {
    children: React.ReactNode
    value?: string
    onChange: (v: string) => void
  }) => <div onChange={(e) => onChange((e.target as HTMLInputElement).value)}>{children}</div>
}))

vi.mock('@heroui/react/label', () => ({
  Label: ({ children }: { children: React.ReactNode }) => (
    <label htmlFor="folder-name-input">{children}</label>
  )
}))

vi.mock('@heroui/react/select', () => ({
  Select: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
    Trigger: ({ children }: { children: React.ReactNode }) => (
      <button type="button">{children}</button>
    ),
    Value: () => null,
    Indicator: () => null,
    Popover: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
  })
}))

vi.mock('@heroui/react/list-box', () => ({
  ListBox: Object.assign(({ children }: { children: React.ReactNode }) => <ul>{children}</ul>, {
    Item: ({ children }: { children: React.ReactNode }) => <li>{children}</li>,
    ItemIndicator: () => null
  })
}))

describe('CustomFolderTab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    childFoldersResult = [mockFolderA]
    itemsResult = [mockVerseItem]
    folderSingleton.currentFolderId = 'bible-root'
    folderSingleton.folders = { 'folder-a': mockFolderA }
    folderSingleton.items = { 'verse-1': mockVerseItem }
    folderSingleton.isLoading = false
    bibleSingleton.navigateTo = mockNavigateTo
    folderSingleton.addFolder = mockAddFolder
    folderSingleton.deleteFolder = mockDeleteFolder
    folderSingleton.removeItem = mockRemoveItem
    folderSingleton.navigateToFolder = mockNavigateToFolder
    folderSingleton.navigateToRoot = mockNavigateToRoot
  })

  it('renders folders in root', () => {
    render(<CustomFolderTab />)
    expect(screen.getByText('Sunday Worship')).toBeInTheDocument()
  })

  it('renders verse items in root', () => {
    render(<CustomFolderTab />)
    expect(screen.getByText('創世記 1:1')).toBeInTheDocument()
  })

  it('opens create folder modal when isModalOpen is true', async () => {
    render(
      <ShortcutScopeProvider>
        <CustomFolderTab isModalOpen={true} onModalOpenChange={vi.fn()} />
      </ShortcutScopeProvider>
    )
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })
    expect(screen.getByText('Create New Folder')).toBeInTheDocument()
  })

  it('keeps the current passage when the requested translation is not ready', () => {
    itemsResult = [{ ...mockVerseItem, versionId: 2 }]
    render(<CustomFolderTab />)
    fireEvent.doubleClick(screen.getByText('創世記 1:1').closest('[role="option"]')!)
    expect(mockNavigateTo).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledWith('toast.bibleVersionUnavailable')
  })

  it('clicking folder navigates into it', () => {
    render(<CustomFolderTab />)
    const folderButton = screen.getByText('Sunday Worship').closest('[role="option"]')!
    fireEvent.doubleClick(folderButton)
    expect(mockNavigateToFolder).toHaveBeenCalledWith('folder-a')
  })

  it('clicking verse item navigates to bible passage', () => {
    render(<CustomFolderTab />)
    const verseButton = screen.getByText('創世記 1:1').closest('[role="option"]')!
    fireEvent.doubleClick(verseButton)
    expect(mockNavigateTo).toHaveBeenCalledWith({ bookNumber: 1, chapter: 1, verse: 1 })
  })

  it('create folder modal calls onModalOpenChange(false) on cancel', async () => {
    const onModalOpenChange = vi.fn()
    render(
      <ShortcutScopeProvider>
        <CustomFolderTab isModalOpen={true} onModalOpenChange={onModalOpenChange} />
      </ShortcutScopeProvider>
    )
    await waitFor(() => {
      expect(screen.getByText('Cancel')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByText('Cancel'))
    expect(onModalOpenChange).toHaveBeenCalledWith(false)
  })

  it('delete folder button triggers confirm and calls deleteFolder', async () => {
    mockConfirm.mockResolvedValue(true)
    render(<CustomFolderTab />)
    const deleteBtn = screen.getByRole('button', { name: 'Delete Sunday Worship' })
    fireEvent.click(deleteBtn)
    await vi.waitFor(() => {
      expect(mockConfirm).toHaveBeenCalled()
    })
    await vi.waitFor(() => {
      expect(mockDeleteFolder).toHaveBeenCalledWith('folder-a')
    })
  })

  it('delete item button triggers confirm and calls removeItem', async () => {
    mockConfirm.mockResolvedValue(true)
    render(<CustomFolderTab />)
    const deleteBtn = screen.getByRole('button', { name: 'Delete 創世記 1:1' })
    fireEvent.click(deleteBtn)
    await vi.waitFor(() => {
      expect(mockRemoveItem).toHaveBeenCalledWith('verse-1')
    })
  })

  it('cancel confirm does not delete folder', async () => {
    mockConfirm.mockResolvedValue(false)
    render(<CustomFolderTab />)
    const deleteBtn = screen.getByRole('button', { name: 'Delete Sunday Worship' })
    fireEvent.click(deleteBtn)
    await vi.waitFor(() => {
      expect(mockConfirm).toHaveBeenCalled()
    })
    expect(mockDeleteFolder).not.toHaveBeenCalled()
  })

  it('shows empty state when folder has no items', () => {
    childFoldersResult = []
    itemsResult = []
    render(<CustomFolderTab />)
    expect(screen.getByText('Folder is empty')).toBeInTheDocument()
  })

  it('opens the empty-area menu from the empty-state message', () => {
    childFoldersResult = []
    itemsResult = []
    render(<CustomFolderTab />)

    fireEvent.contextMenu(screen.getByText('Folder is empty'))

    expect(mockShowMenu).toHaveBeenCalledOnce()
  })
})
