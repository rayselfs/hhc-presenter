import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import '@renderer/i18n'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '@renderer/lib/file-explorer-db'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { usePersonalSyncStore } from '@renderer/stores/personal-sync'
import TrashPage from '../TrashPage'

const mocks = vi.hoisted(() => ({
  showMenu: vi.fn(),
  purgeTrash: vi.fn(),
  warning: vi.fn(),
  confirm: vi.fn(async () => true)
}))

vi.mock('@renderer/lib/personal-cloud-provider', () => ({
  createPersonalCloudProvider: () => ({
    purgeTrash: mocks.purgeTrash,
    getUsage: async () => undefined
  })
}))
vi.mock('@renderer/contexts/HhcAuthContext', () => ({
  useHhcAuth: () => ({ session: { userId: 'alice' } })
}))
vi.mock('@renderer/contexts/ConfirmDialogContext', () => ({ useConfirm: () => mocks.confirm }))
vi.mock('@renderer/contexts/ContextMenuContext', () => ({
  useContextMenu: () => ({ showMenu: mocks.showMenu })
}))
vi.mock('@heroui/react/toast', () => ({ toast: { warning: mocks.warning, danger: vi.fn() } }))
vi.mock('@renderer/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: vi.fn() }))
vi.mock('@renderer/components/Control/FileExplorer/FileExplorerShell', () => ({
  default: ({ children, selectedCount }: { children: React.ReactNode; selectedCount: number }) => (
    <section>
      {selectedCount}
      {children}
    </section>
  )
}))
vi.mock('@renderer/components/Control/FileExplorer/views', () => ({
  GridView: () => <span>Trash entries</span>,
  ListView: () => <span>Trash entries</span>
}))

it('keeps local trash on a partial cloud purge and asks again before retrying the remainder', async () => {
  await resetFileExplorerDBForTests()
  useFileExplorerStore.setState({ ...useFileExplorerStore.getInitialState(), isInitialized: true })
  usePersonalSyncStore.getState().setAccount('authenticated', 'alice', true)
  const db = await openFileExplorerDB()
  await db.put('personal-sync-state', {
    ownerId: 'alice',
    collectionId: 'space',
    rootId: 'personal:space',
    collectionRevision: 1,
    sequence: 0
  })
  for (const id of ['cloud-a', 'cloud-b', 'local']) {
    const cloud = id !== 'local'
    await db.put('folder-records', {
      id,
      name: id,
      parentId: cloud ? 'personal:space' : 'file-root',
      personalOwnerId: cloud ? 'alice' : undefined,
      deletedAt: 100,
      createdAt: 1,
      expiresAt: null,
      sortIndex: 0
    })
    if (cloud)
      await db.put('personal-sync-nodes', {
        id,
        remoteId: id,
        ownerId: 'alice',
        kind: 'folder',
        localRevision: 0,
        syncedLocalRevision: 0,
        remoteRevision: 1
      })
  }
  mocks.purgeTrash
    .mockResolvedValueOnce({ purgedItemIds: ['cloud-a'] })
    .mockResolvedValueOnce({ purgedItemIds: ['cloud-b'] })
  render(<TrashPage />)
  const emptyTrash = async (): Promise<void> => {
    fireEvent.contextMenu(await screen.findByText('Trash entries'))
    act(() => mocks.showMenu.mock.calls.at(-1)![0][0].onAction())
  }
  await emptyTrash()
  await waitFor(() =>
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining('1 confirmed, 1 unconfirmed')
    )
  )
  expect(await db.get('folder-records', 'local')).toMatchObject({ deletedAt: 100 })
  expect(screen.getByText('2')).toBeInTheDocument()
  await emptyTrash()
  await waitFor(async () => expect(await db.get('folder-records', 'local')).toBeUndefined())
  expect(mocks.confirm).toHaveBeenCalledTimes(2)
  expect(mocks.purgeTrash.mock.calls[1][0].itemIds).toEqual(['cloud-b'])
})
