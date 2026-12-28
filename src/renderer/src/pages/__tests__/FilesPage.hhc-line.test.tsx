import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudFolderListing } from '@renderer/lib/cloud-provider'
import type { AnyItemRecord, FolderRecord } from '@shared/types/folder'
import type { HhcSession } from '@shared/hhc-auth'
import { useExplorerView } from '@renderer/stores/explorer-view'
import { usePersonalSyncStore } from '@renderer/stores/personal-sync'

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(async () => {}),
  retrySession: vi.fn(async () => {}),
  listFolders: vi.fn<() => Promise<CloudFolderListing>>(),
  warning: vi.fn(),
  session: null as HhcSession | null,
  getAccessToken: vi.fn<() => Promise<string | null>>(),
  refreshAfterUnauthorized: vi.fn<() => Promise<string | null>>(),
  getCloudProviderAdapter: vi.fn((providerId: string) => ({
    id: providerId,
    supportsFolderNavigation: providerId === 'hhc-line' ? false : undefined,
    getConnectedAccount: vi.fn(async () => null),
    listFolders: vi.fn<() => Promise<CloudFolderListing>>(async () => []),
    importFolder: vi.fn(),
    refreshFolder: vi.fn()
  })),
  importFolder: vi.fn(),
  showEmptyAreaMenu: vi.fn(),
  confirm: vi.fn(),
  unlinkSyncRoot: vi.fn(),
  deleteResult: vi.fn(),
  deleteFolderFromStore: vi.fn<() => Promise<void>>(),
  removeFileItemFromStore: vi.fn<() => Promise<void>>(),
  moveExplorerEntry: vi.fn(),
  copyExplorerFolder: vi.fn(async () => 'copy'),
  copyExplorerFile: vi.fn(async () => 'file-copy'),
  createExplorerFolder: vi.fn(async () => 'folder'),
  fileState: {
    currentFolderId: 'file-root',
    navigateToFolder: vi.fn(),
    folders: {} as Record<string, FolderRecord>,
    items: {} as Record<string, AnyItemRecord>,
    _foldersArray: [],
    _itemsByParent: {},
    _childFoldersByParent: {},
    persistenceStatus: 'ready',
    persistenceError: null,
    pendingPersistenceCount: 0,
    isInitialized: true,
    getChildFolders: vi.fn(() => []),
    getItems: vi.fn(() => []),
    getFolderPath(id: string) {
      const result: FolderRecord[] = []
      let folder = this.folders[id]
      while (folder) {
        result.unshift(folder)
        if (!folder.parentId) break
        folder = this.folders[folder.parentId]
      }
      return result
    },
    addFolder: vi.fn(),
    ensureItemsLoaded: vi.fn(async () => undefined),
    moveItem: vi.fn(),
    moveFolder: vi.fn(),
    updateFolder: vi.fn(),
    retryInitialization: vi.fn(),
    retryPersistence: vi.fn()
  }
}))

vi.mock('@heroui/react/toast', () => ({
  toast: { warning: mocks.warning, danger: vi.fn(), success: vi.fn() }
}))

vi.mock('@renderer/contexts/HhcAuthContext', () => ({
  useHhcAuth: () => ({
    status: mocks.session ? 'authenticated' : 'anonymous',
    session: mocks.session,
    signIn: mocks.signIn,
    retrySession: mocks.retrySession,
    signOut: vi.fn(),
    getAccessToken: mocks.getAccessToken,
    refreshAfterUnauthorized: mocks.refreshAfterUnauthorized
  })
}))

vi.mock('react-router-dom', () => ({
  Outlet: () => null,
  useNavigate: () => vi.fn()
}))

vi.mock('@renderer/stores/file-explorer', () => ({
  copyExplorerFile: mocks.copyExplorerFile,
  moveExplorerEntry: mocks.moveExplorerEntry,
  createExplorerFolder: mocks.createExplorerFolder,
  copyExplorerFolder: mocks.copyExplorerFolder,
  FILE_EXPLORER_ROOT_ID: 'file-root',
  useFileExplorerStore: Object.assign(
    (selector: (state: typeof mocks.fileState) => unknown) => selector(mocks.fileState),
    { getState: () => mocks.fileState }
  ),
  deleteFolderFromStore: mocks.deleteFolderFromStore,
  removeFileItemFromStore: mocks.removeFileItemFromStore
}))

vi.mock('@renderer/components/Control/FileExplorer', () => ({
  FileExplorerShell: ({
    children,
    actionContent,
    selectedCount
  }: {
    children: React.ReactNode
    actionContent?: React.ReactNode
    selectedCount: number
  }) => (
    <>
      {children}
      {actionContent}
      <span data-testid="selected-count">{selectedCount}</span>
    </>
  ),
  useFileContextMenu: () => ({
    showItemMenu: vi.fn(),
    showFolderMenu: vi.fn(),
    showMultiSelectMenu: vi.fn(),
    showEmptyAreaMenu: mocks.showEmptyAreaMenu
  })
}))

vi.mock('@renderer/components/Control/FileExplorer/FileBrowser', () => ({
  default: ({
    onEmptyAreaContextMenu,
    onCopy,
    onCut,
    onDelete,
    selection
  }: {
    onEmptyAreaContextMenu: (event: React.MouseEvent) => void
    onCopy: (ids: Set<string>) => void
    onCut: (ids: Set<string>) => void
    onDelete: (ids: Set<string>) => Promise<boolean>
    selection: { setSelectedIds: (ids: Set<string>) => void }
  }) => (
    <>
      <button onClick={() => onEmptyAreaContextMenu({} as React.MouseEvent)}>
        Open file context menu
      </button>
      <button
        onClick={() => {
          selection.setSelectedIds(new Set(['A']))
          onCut(new Set(['A']))
        }}
      >
        Cut folder A
      </button>
      <button onClick={() => onCopy(new Set(['one', 'two', 'three']))}>Copy files</button>
      <button
        onClick={async () => {
          selection.setSelectedIds(new Set(['sync-root']))
          mocks.deleteResult(await onDelete(new Set(['sync-root'])))
        }}
      >
        Delete sync root
      </button>
      <button
        onClick={async () => {
          selection.setSelectedIds(new Set(['target']))
          mocks.deleteResult(await onDelete(new Set(['target'])))
        }}
      >
        Delete target
      </button>
      <button
        onClick={() => {
          selection.setSelectedIds(new Set(['A']))
          onCopy(new Set(['A']))
        }}
      >
        Copy folder A
      </button>
    </>
  )
}))
vi.mock('@renderer/components/Control/FileExplorer/FileExplorerFAB', () => ({
  default: ({
    onAddHhcLine,
    isAddHhcLineDisabled
  }: {
    onAddHhcLine?: () => void
    isAddHhcLineDisabled?: boolean
  }) => (
    <button disabled={isAddHhcLineDisabled} onClick={onAddHhcLine}>
      Sync LINE group
    </button>
  )
}))
vi.mock('@renderer/components/Control/FileExplorer/CloudFolderPickerDialog', () => ({
  default: ({
    provider,
    isOpen,
    onImport
  }: {
    provider: { providerType: string; displayName: string; icon: React.ReactNode }
    isOpen: boolean
    onImport: (folder: { remoteItemId: string; name: string; parentRemoteItemId: null }) => void
  }) =>
    provider.providerType === 'hhc-line' && isOpen ? (
      <div>
        {provider.icon}
        <span>{provider.displayName} picker open</span>
        <button
          onClick={() =>
            onImport({ remoteItemId: 'folder', name: 'Folder', parentRemoteItemId: null })
          }
        >
          Join selected
        </button>
      </div>
    ) : null
}))
vi.mock('@renderer/components/Control/FileExplorer/PersonalCloudStatus', () => ({
  PersonalCloudStatus: () => null
}))
vi.mock('@renderer/components/Control/Folder/FolderModal', () => ({ FolderModal: () => null }))
vi.mock('@renderer/components/Common/FolderPersistenceStatus', () => ({
  FolderPersistenceStatus: () => null
}))
vi.mock('@renderer/contexts/ConfirmDialogContext', () => ({ useConfirm: () => mocks.confirm }))
vi.mock('@renderer/lib/cloud-provider', () => ({
  getCloudProviderAdapter: mocks.getCloudProviderAdapter
}))
vi.mock('@renderer/lib/editable-presentation', () => ({ createEditablePresentation: vi.fn() }))
vi.mock('@renderer/lib/local-sync-import', () => ({
  connectLocalSyncFolder: vi.fn(),
  refreshLocalSyncConnection: vi.fn()
}))
vi.mock('@renderer/lib/upload-utils', () => ({
  getUploadMediaPlatform: () => 'web',
  uploadFiles: vi.fn(),
  uploadFolderFiles: vi.fn()
}))
vi.mock('@renderer/lib/presentation-item-actions', () => ({
  buildPresentationItemActions: () => []
}))
vi.mock('@renderer/stores/presentation-workspace', () => ({
  usePresentationWorkspaceStore: { getState: () => ({ openDocument: vi.fn() }) }
}))

vi.mock('@renderer/lib/sync-unlink', () => ({
  unlinkSyncRootFolderFromApp: mocks.unlinkSyncRoot
}))

import FilesPage from '../FilesPage'

describe('FilesPage HHC LINE role resolution', () => {
  beforeEach(() => {
    mocks.session = {
      userId: 'user-1',
      displayName: 'Ada',
      roles: ['media_sync_user']
    }
    mocks.listFolders
      .mockReset()
      .mockResolvedValue([{ remoteItemId: 'folder', name: 'Group', parentRemoteItemId: null }])
    mocks.getAccessToken.mockReset()
    mocks.refreshAfterUnauthorized.mockReset()
    mocks.getCloudProviderAdapter.mockReset()
    mocks.showEmptyAreaMenu.mockReset()
    mocks.getCloudProviderAdapter.mockImplementation((providerId: string) => ({
      id: providerId,
      supportsFolderNavigation: providerId === 'hhc-line' ? false : undefined,
      getConnectedAccount: vi.fn(async () => null),
      listFolders: mocks.listFolders,
      importFolder: mocks.importFolder,
      refreshFolder: vi.fn()
    }))
  })

  it('opens discovery on demand without a role or nonempty-list precondition', async () => {
    mocks.session = { userId: 'user-1', displayName: 'Ada', roles: ['reader'] }
    mocks.listFolders.mockResolvedValue([])
    render(<FilesPage />)
    const action = screen.getByRole('button', { name: 'Sync LINE group' })
    expect(action).toBeEnabled()
    expect(mocks.listFolders).not.toHaveBeenCalled()
    await userEvent.click(action)
    expect(screen.getByText('LINE group picker open')).toBeInTheDocument()
  })

  it('keeps discovery available when opening the picker without joining', async () => {
    const view = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Add LINE group folder' }))
    expect(screen.getByText('LINE group picker open')).toBeInTheDocument()
    view.unmount()
    render(<FilesPage />)
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument()
  })

  it('remembers skipping discovery on this device for only the signed-in account', async () => {
    const view = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Later' }))
    view.unmount()
    const nextView = render(<FilesPage />)
    expect(screen.queryByRole('button', { name: 'Later' })).not.toBeInTheDocument()
    mocks.session = { userId: 'user-2', displayName: 'Grace', roles: [] }
    nextView.rerender(<FilesPage />)
    expect(screen.getByRole('button', { name: 'Later' })).toBeInTheDocument()
  })
  it('navigates directly to the imported root on success', async () => {
    mocks.importFolder.mockResolvedValue({
      rootFolderId: 'actual-root',
      displayName: 'Folder',
      itemCount: 0
    })
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Sync LINE group' }))
    await userEvent.click(screen.getByRole('button', { name: 'Join selected' }))
    expect(mocks.fileState.navigateToFolder).toHaveBeenCalledWith('actual-root')
  })

  it('explains how to sign in without querying folders while signed out', async () => {
    mocks.session = null
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Sync LINE group' }))
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('HHC'))
    expect(mocks.listFolders).not.toHaveBeenCalled()
    expect(screen.queryByText('LINE group picker open')).not.toBeInTheDocument()
  })

  it('also explains sign-in for the root context action', async () => {
    mocks.session = null
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    const options = mocks.showEmptyAreaMenu.mock.calls[0][0]
    options.onAddHhcLine()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('HHC'))
    expect(screen.queryByText('LINE group picker open')).not.toBeInTheDocument()
  })

  it('closes the previous account picker when the signed-in user changes', async () => {
    const view = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Sync LINE group' }))
    expect(screen.getByText('LINE group picker open')).toBeInTheDocument()
    mocks.session = { userId: 'user-2', displayName: 'Ben', roles: [] }
    view.rerender(<FilesPage />)
    expect(screen.queryByText('LINE group picker open')).not.toBeInTheDocument()
  })

  it('opens the picker from the authorized root FAB', async () => {
    mocks.getAccessToken.mockResolvedValue('token')
    render(<FilesPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Sync LINE group' }))
    expect(screen.getByText('LINE group picker open')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'LINE' })).toBeInTheDocument()
  })
})

describe('FilesPage folder paste', () => {
  beforeEach(() => {
    mocks.session = null
    mocks.fileState.currentFolderId = 'file-root'
    useExplorerView.setState({ clipboard: null })
    mocks.fileState.folders = {
      'file-root': {
        id: 'file-root',
        parentId: null,
        name: 'Files',
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null
      },
      A: { id: 'A', parentId: 'file-root', name: 'A', sortIndex: 0, createdAt: 1, expiresAt: 1000 },
      B: { id: 'B', parentId: 'A', name: 'B', sortIndex: 0, createdAt: 1, expiresAt: 2000 }
    }
    mocks.moveExplorerEntry.mockReset().mockResolvedValue(undefined)
    mocks.createExplorerFolder.mockClear()
    mocks.copyExplorerFolder.mockClear()
    mocks.showEmptyAreaMenu.mockClear()
  })

  it.each(['personal', 'shared'] as const)(
    'offers login on a direct anonymous %s visit and refuses stale owners',
    async (mode) => {
      usePersonalSyncStore.setState({ activeOwnerId: 'previous' })
      const view = render(<FilesPage mode={mode} />)
      await userEvent.click(screen.getByRole('button', { name: 'Login' }))
      expect(mocks.signIn).toHaveBeenCalled()
      mocks.session = { userId: 'new', displayName: 'B', roles: [], permissions: [] }
      view.rerender(<FilesPage mode={mode} />)
      expect(screen.getByRole('status')).toHaveTextContent('Contact the owner')
      expect(screen.queryByRole('button', { name: 'Open file context menu' })).toBeNull()
      mocks.session.permissionAvailability = { status: 'unavailable' }
      view.rerender(<FilesPage mode={mode} />)
      expect(screen.getByRole('status')).not.toHaveTextContent('Contact the owner')
      await userEvent.click(screen.getByRole('button'))
      expect(mocks.retrySession).toHaveBeenCalled()
      usePersonalSyncStore.setState({ activeOwnerId: null })
    }
  )
  it.each(['A', 'B'])('rejects pasting A into %s before creating a folder', async (target) => {
    const view = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder A' }))
    mocks.fileState.currentFolderId = target
    view.rerender(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    const options = mocks.showEmptyAreaMenu.mock.calls.at(-1)![0]
    await act(async () => {
      await options.onPaste()
    })
    expect(mocks.createExplorerFolder).not.toHaveBeenCalled()
    expect(mocks.copyExplorerFolder).not.toHaveBeenCalled()
  })

  it('continues past a failed copy and retries only that file', async () => {
    mocks.fileState.items = Object.fromEntries(
      ['one', 'two', 'three'].map((id) => [
        id,
        {
          id,
          name: id + '.png',
          type: 'file',
          url: 'blob:' + id,
          size: 10,
          mimeType: 'image/png',
          parentId: 'file-root',
          createdAt: 1,
          expiresAt: null,
          sortIndex: 0
        }
      ])
    )
    mocks.copyExplorerFile
      .mockClear()
      .mockResolvedValueOnce('saved')
      .mockRejectedValueOnce(new Error('Storage full'))
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy files' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(screen.getByText(/two.png .*Storage full/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry failed items' }))
    expect(mocks.copyExplorerFile.mock.calls.map((args) => [...args].at(0))).toEqual([
      'one',
      'two',
      'three',
      'two'
    ])
    expect(screen.queryByText(/Storage full/)).not.toBeInTheDocument()
  })

  it('keeps only the current account clipboard when copying to personal storage', async () => {
    mocks.session = {
      userId: 'alice',
      displayName: 'Ada',
      roles: [],
      permissions: ['presenter:cloud:use']
    }
    usePersonalSyncStore.setState({ activeOwnerId: 'alice' })
    mocks.fileState.folders.personal = {
      ...mocks.fileState.folders.A,
      id: 'personal',
      name: 'Cloud',
      personalOwnerId: 'alice'
    }
    const local = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder A' }))
    local.unmount()
    mocks.fileState.currentFolderId = 'personal'
    const cloud = render(<FilesPage mode="personal" />)
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(mocks.copyExplorerFolder).toHaveBeenCalledWith(
      'A',
      'personal',
      expect.objectContaining({ name: 'A' })
    )
    cloud.unmount()
    usePersonalSyncStore.setState({ activeOwnerId: 'bob' })
    expect(useExplorerView.getState().clipboard).toBeNull()
    usePersonalSyncStore.setState({ activeOwnerId: null })
  })

  it.each(['cut', 'managed-copy'])('rejects a cross-space %s before writing', async (mode) => {
    mocks.session = {
      userId: 'alice',
      displayName: 'Ada',
      roles: [],
      permissions: ['presenter:cloud:use']
    }
    usePersonalSyncStore.setState({ activeOwnerId: 'alice' })
    mocks.fileState.folders.personal = {
      ...mocks.fileState.folders.A,
      id: 'personal',
      personalOwnerId: 'alice'
    }
    if (mode === 'managed-copy')
      mocks.fileState.folders.A.syncLink = {
        providerType: 'onedrive',
        providerConnectionId: 'c',
        remoteFolderId: 'r'
      }
    const local = render(<FilesPage />)
    await userEvent.click(
      screen.getByRole('button', { name: mode === 'cut' ? 'Cut folder A' : 'Copy folder A' })
    )
    local.unmount()
    mocks.fileState.currentFolderId = 'personal'
    const cloud = render(<FilesPage mode="personal" />)
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(mocks.moveExplorerEntry).not.toHaveBeenCalled()
    expect(mocks.copyExplorerFolder).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Retry failed items' })).toBeInTheDocument()
    cloud.unmount()
    usePersonalSyncStore.setState({ activeOwnerId: null })
  })

  it('reuses nested copy progress on retry even after leaving the page', async () => {
    mocks.copyExplorerFolder.mockRejectedValueOnce(new Error('Storage full'))
    const view = render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder A' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    view.unmount()
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Retry failed items' }))
    const calls: unknown[][] = mocks.copyExplorerFolder.mock.calls
    const progress = calls.map((args) => (args[2] as { progress: Map<string, string> }).progress)
    expect(progress[0]).toBeInstanceOf(Map)
    expect(progress[1]).toBe(progress[0])
  })

  it('routes a legal local paste through the guarded copy command', async () => {
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder A' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    const options = mocks.showEmptyAreaMenu.mock.calls.at(-1)![0]
    await act(async () => {
      await options.onPaste()
    })
    expect(mocks.createExplorerFolder).not.toHaveBeenCalled()
    expect(mocks.copyExplorerFolder).toHaveBeenCalledWith('A', 'file-root', {
      name: 'A',
      progress: expect.any(Map),
      signal: expect.any(AbortSignal)
    })
  })
  it('retains a failed cut clipboard and selection, then clears them after awaited move success', async () => {
    mocks.moveExplorerEntry.mockRejectedValueOnce(new Error('Disk unavailable'))
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Cut folder A' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1')
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(mocks.moveExplorerEntry).toHaveBeenCalledTimes(2)
    expect(mocks.moveExplorerEntry).toHaveBeenLastCalledWith('folder', 'A', 'file-root')
    expect(screen.getByTestId('selected-count')).toHaveTextContent('0')
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(mocks.moveExplorerEntry).toHaveBeenCalledTimes(2)
  })

  it('keeps the clipboard and selection available after a failed copy', async () => {
    mocks.copyExplorerFolder.mockRejectedValueOnce(new Error('Disk unavailable'))
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder A' }))
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1')
    await userEvent.click(screen.getByRole('button', { name: 'Open file context menu' }))
    await act(async () => {
      await mocks.showEmptyAreaMenu.mock.calls.at(-1)![0].onPaste()
    })
    expect(mocks.copyExplorerFolder).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('selected-count')).toHaveTextContent('0')
  })
})

describe('FilesPage sync-root deletion completion', () => {
  beforeEach(() => {
    mocks.session = null
    mocks.fileState.currentFolderId = 'file-root'
    mocks.fileState.folders = {
      'sync-root': {
        id: 'sync-root',
        name: 'Synced',
        parentId: 'file-root',
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null,
        syncLink: {
          providerType: 'onedrive',
          providerConnectionId: 'connection',
          remoteFolderId: 'remote'
        }
      }
    }
    mocks.confirm.mockReset()
    mocks.unlinkSyncRoot.mockReset()
    mocks.deleteResult.mockReset()
  })

  it.each(['cancel', 'failure', 'success'])(
    'reports %s without clearing a failed selection',
    async (outcome) => {
      mocks.confirm.mockResolvedValue(outcome !== 'cancel')
      if (outcome === 'failure')
        mocks.unlinkSyncRoot.mockRejectedValue(new Error('Disk unavailable'))
      else mocks.unlinkSyncRoot.mockResolvedValue(undefined)
      render(<FilesPage />)
      await userEvent.click(screen.getByRole('button', { name: 'Delete sync root' }))
      await waitFor(() => expect(mocks.deleteResult).toHaveBeenCalledWith(outcome === 'success'))
      expect(screen.getByTestId('selected-count')).toHaveTextContent(
        outcome === 'success' ? '0' : '1'
      )
      expect(mocks.unlinkSyncRoot).toHaveBeenCalledTimes(outcome === 'cancel' ? 0 : 1)
    }
  )
})

describe.each(['file', 'folder'] as const)('FilesPage ordinary %s deletion', (kind) => {
  beforeEach(() => {
    mocks.session = null
    mocks.fileState.currentFolderId = 'file-root'
    const root: FolderRecord = {
      id: 'file-root',
      parentId: null,
      name: 'Files',
      sortIndex: 0,
      createdAt: 1,
      expiresAt: null
    }
    mocks.fileState.folders = { [root.id]: root }
    mocks.fileState.items = {}
    if (kind === 'folder') {
      mocks.fileState.folders.target = {
        ...root,
        id: 'target',
        parentId: root.id,
        name: 'Audio folder'
      }
    } else {
      mocks.fileState.items.target = {
        ...root,
        id: 'target',
        parentId: root.id,
        type: 'file',
        name: 'Audio.wav',
        url: 'blob:audio',
        mimeType: 'audio/wav',
        size: 44
      }
    }
    mocks.confirm.mockReset()
    mocks.deleteResult.mockReset()
    mocks.deleteFolderFromStore.mockReset().mockResolvedValue(undefined)
    mocks.removeFileItemFromStore.mockReset().mockResolvedValue(undefined)
  })

  it.each(['cancel', 'failure', 'success'])(
    'preserves completion semantics on %s',
    async (outcome) => {
      mocks.confirm.mockResolvedValue(outcome !== 'cancel')
      const remove = kind === 'folder' ? mocks.deleteFolderFromStore : mocks.removeFileItemFromStore
      if (outcome === 'failure') remove.mockRejectedValueOnce(new Error('Disk unavailable'))
      render(<FilesPage />)
      await userEvent.click(screen.getByRole('button', { name: 'Delete target' }))
      await waitFor(() => expect(mocks.deleteResult).toHaveBeenCalledWith(outcome === 'success'))
      expect(mocks.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          description: expect.stringContaining(
            kind === 'folder' ? '/Home/Audio folder' : '/Home/Audio.wav'
          ),
          confirmLabel: 'Move to trash',
          status: 'danger'
        })
      )
      expect(remove).toHaveBeenCalledTimes(outcome === 'cancel' ? 0 : 1)
      if (outcome !== 'cancel')
        expect(remove).toHaveBeenCalledWith('target', [
          expect.objectContaining({
            id: 'target',
            kind,
            name: kind === 'folder' ? 'Audio folder' : 'Audio.wav',
            parentId: 'file-root'
          }),
          expect.objectContaining({ id: 'file-root', name: 'Files' })
        ])
      expect(
        kind === 'folder' ? mocks.removeFileItemFromStore : mocks.deleteFolderFromStore
      ).not.toHaveBeenCalled()
      expect(screen.getByTestId('selected-count')).toHaveTextContent(
        outcome === 'success' ? '0' : '1'
      )
    }
  )

  it('refuses a read-only sync descendant before confirmation or mutation', async () => {
    mocks.fileState.folders['file-root'].syncLink = {
      providerType: 'onedrive',
      providerConnectionId: 'connection',
      remoteFolderId: 'remote'
    }
    render(<FilesPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete target' }))
    await waitFor(() => expect(mocks.deleteResult).toHaveBeenCalledWith(false))
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.deleteFolderFromStore).not.toHaveBeenCalled()
    expect(mocks.removeFileItemFromStore).not.toHaveBeenCalled()
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1')
  })
})
