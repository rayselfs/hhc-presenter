import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import '@renderer/i18n'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '@renderer/lib/file-explorer-db'
import { ShareFolderDialog } from '../ShareFolderDialog'

const api = vi.hoisted(() => ({
  listFolderShares: vi.fn(),
  createFolderShare: vi.fn(),
  revokeFolderShare: vi.fn(),
  resolve: vi.fn()
}))
vi.mock('@renderer/lib/personal-cloud-provider', () => ({ createPersonalCloudProvider: () => api }))
vi.mock('@renderer/lib/personal-share-account', () => ({ resolvePersonalShareTarget: api.resolve }))
const folder = {
  id: 'personal:space:folder',
  personalOwnerId: 'owner',
  name: 'Sunday',
  parentId: 'root',
  sortIndex: 0,
  createdAt: 1,
  expiresAt: null
}
const node = {
  id: folder.id,
  ownerId: 'owner',
  remoteId: 'folder',
  kind: 'folder' as const,
  localRevision: 0,
  syncedLocalRevision: 0,
  remoteRevision: 3
}
const auth = {
  getSession: () => ({ userId: 'owner', displayName: 'Owner', roles: [] }),
  getAccessToken: vi.fn(),
  refreshAfterUnauthorized: vi.fn(),
  endSession: vi.fn()
}
beforeEach(async () => {
  vi.resetAllMocks()
  await resetFileExplorerDBForTests()
  const db = await openFileExplorerDB()
  await db.put('folder-records', folder)
  await db.put('personal-sync-nodes', node)
  api.listFolderShares.mockResolvedValue([])
})

it('uses remote IDs for grants and ignores stale recipient results after editing the email', async () => {
  const user = userEvent.setup()
  const view = render(<ShareFolderDialog folder={folder} auth={auth} onClose={vi.fn()} />)
  const email = await screen.findByRole('textbox')
  await waitFor(() => expect(email).toBeEnabled())
  expect(api.listFolderShares).toHaveBeenCalledWith('folder')
  const find = screen.getByRole('button', { name: 'Find' })
  const first = { userId: 'one', displayName: 'One', email: 'one@example.test' }
  const second = { userId: 'two', displayName: 'Two', email: 'two@example.test' }
  let delayed!: (value: typeof first) => void
  api.resolve
    .mockReturnValueOnce(
      new Promise((resolve) => {
        delayed = resolve
      })
    )
    .mockResolvedValue(second)
  fireEvent.change(email, { target: { value: first.email } })
  await user.click(find)
  fireEvent.change(email, { target: { value: second.email } })
  await user.click(find)
  expect(await screen.findByText(second.email)).toBeInTheDocument()
  await act(async () => delayed(first))
  expect(screen.queryByText(first.email)).not.toBeInTheDocument()
  fireEvent.change(email, { target: { value: first.email } })
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument()
  fireEvent.change(email, { target: { value: second.email } })
  await user.click(find)
  expect(await screen.findByText(/read-only access to .*Sunday/)).toBeInTheDocument()
  api.createFolderShare.mockResolvedValue({
    id: 'grant',
    ownerUserId: 'owner',
    folderItemId: 'folder',
    granteeUserId: 'two'
  })
  await user.click(screen.getByRole('button', { name: 'Share' }))
  await user.click(await screen.findByRole('button', { name: 'Stop sharing' }))
  expect(api.createFolderShare).toHaveBeenCalledWith('folder', 'two')
  await waitFor(() => expect(api.revokeFolderShare).toHaveBeenCalledWith('folder', 'grant'))
  view.rerender(
    <ShareFolderDialog
      folder={folder}
      auth={{ ...auth, getSession: () => null }}
      onClose={vi.fn()}
    />
  )
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})

it('blocks sharing until a new folder is acknowledged', async () => {
  await (await openFileExplorerDB()).put('personal-sync-nodes', { ...node, remoteRevision: 0 })
  render(<ShareFolderDialog folder={folder} auth={auth} onClose={vi.fn()} />)
  expect(await screen.findByText(/once it has synced/)).toBeInTheDocument()
  expect(api.listFolderShares).not.toHaveBeenCalled()
})
