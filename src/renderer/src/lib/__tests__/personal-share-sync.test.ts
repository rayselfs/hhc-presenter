import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PersonalCloudHttpError, type SharedFolderRoot } from '@shared/personal-cloud'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { useSettingsStore } from '@renderer/stores/settings'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '../file-explorer-db'
import {
  getSyncEntryByLocalItem,
  listSyncTombstones,
  putSyncCursor,
  putSyncEntry,
  putSyncTombstone,
  resetSyncDBForTests
} from '../sync-db'
import { recoverPendingSyncResourceCleanups } from '../sync-unlink'
import {
  reconcilePersonalShares,
  refreshPersonalShareFolder,
  ensurePersonalShareItemAvailableForPresentation
} from '../personal-share-sync'

const api = vi.hoisted(() => ({
  listSharedFolders: vi.fn(),
  getSharedFolderSnapshot: vi.fn(),
  downloadSharedSnapshot: vi.fn()
}))
vi.mock('../personal-cloud-provider', () => ({ createPersonalCloudProvider: () => api }))
vi.mock('../sync-media-preparation', () => ({ refreshImportedMediaAssets: vi.fn() }))

const shared: SharedFolderRoot = {
  grantId: 'grant',
  ownerUserId: 'owner',
  collectionRevision: 4,
  root: { id: 'folder', collectionId: 'collection', kind: 'folder', name: 'Folder', revision: 3 }
}
const rootId = 'hhc-share-folder:recipient:grant'
const file = {
  ...shared.root,
  parentId: 'folder',
  id: 'photo',
  name: 'photo.png',
  kind: 'file',
  mimeType: 'image/png',
  sizeBytes: 3
}
const snapshot = {
  items: [shared.root, file],
  grantId: 'grant',
  collectionRevision: 4,
  reset: true,
  nextCursor: '',
  hasMore: false
}
const auth = {
  getSession: () => ({ userId: 'recipient', displayName: 'Recipient', roles: [] }),
  getAccessToken: vi.fn(),
  refreshAfterUnauthorized: vi.fn(),
  endSession: vi.fn()
}

beforeEach(async () => {
  vi.resetAllMocks()
  await Promise.all([resetSyncDBForTests(), resetFileExplorerDBForTests()])
  useFileExplorerStore.setState({ ...useFileExplorerStore.getInitialState(), isInitialized: true })
  useSettingsStore.setState({ defaultSyncOfflinePolicy: 'on-demand' })
  api.listSharedFolders.mockResolvedValue([shared])
  api.getSharedFolderSnapshot.mockResolvedValue(snapshot)
  vi.stubGlobal('navigator', {
    locks: {
      request: (_name: string, options: unknown, callback?: (lock: object) => Promise<void>) =>
        typeof options === 'function' ? options() : callback?.({})
    }
  })
})
afterEach(() => vi.unstubAllGlobals())

async function seedOffline(): Promise<import('@shared/types/folder').FileItemRecord> {
  await reconcilePersonalShares(auth)
  const db = await openFileExplorerDB()
  const [item] = await db.getAll('folder-items')
  if (item.type !== 'file') throw new Error('Expected file')
  const entry = await getSyncEntryByLocalItem(item.id)
  await db.put('file-blobs', { id: item.id, blob: new Blob(['abc']), refCount: 1 })
  await putSyncEntry({ ...entry!, blobId: item.id, status: 'available-offline' })
  return item
}

it('keeps three idle refreshes and a reconnect offline, then unlinks an explicitly revoked grant', async () => {
  const item = await seedOffline()
  const db = await openFileExplorerDB()
  for (let i = 0; i < 3; i++) {
    expect(await refreshPersonalShareFolder(auth, rootId, { forceRetry: true })).toMatchObject({
      changedCount: 0,
      pendingFileCount: 0
    })
  }
  api.listSharedFolders.mockRejectedValueOnce(new TypeError('offline'))
  await expect(reconcilePersonalShares(auth)).rejects.toThrow('offline')
  await reconcilePersonalShares(auth)
  expect(api.getSharedFolderSnapshot).toHaveBeenCalledTimes(1)
  expect(await db.get('folder-items', item.id)).toEqual(item)
  expect(await db.get('file-blobs', item.id)).toBeDefined()
  expect(await listSyncTombstones()).toEqual([])
  expect(await ensurePersonalShareItemAvailableForPresentation(auth, item)).toBe(true)
  expect(
    await ensurePersonalShareItemAvailableForPresentation(
      { ...auth, getSession: () => ({ ...auth.getSession(), userId: 'other' }) },
      item
    )
  ).toBe(false)
  api.listSharedFolders.mockResolvedValue([])
  await reconcilePersonalShares(auth)
  expect(await db.get('folder-items', item.id)).toBeUndefined()
  expect(await db.get('file-blobs', item.id)).toBeUndefined()
})

it.each([403, 404, 410])('revokes the cached grant on a snapshot HTTP %i', async (status) => {
  const item = await seedOffline()
  const db = await openFileExplorerDB()
  api.listSharedFolders.mockResolvedValue([{ ...shared, collectionRevision: 5 }])
  const error = new PersonalCloudHttpError(status, 'access-denied')
  api.getSharedFolderSnapshot.mockRejectedValueOnce(error)
  await expect(reconcilePersonalShares(auth)).rejects.toBe(error)
  expect(await db.get('folder-records', rootId)).toBeUndefined()
  expect(await db.get('folder-items', item.id)).toBeUndefined()
  expect(await db.get('file-blobs', item.id)).toBeUndefined()
  expect(await ensurePersonalShareItemAvailableForPresentation(auth, item)).not.toBe(true)
})

it.each([0, 401, 429, 503])(
  'preserves the cache on a snapshot HTTP %i without explicit revocation',
  async (status) => {
    const item = await seedOffline()
    api.listSharedFolders.mockResolvedValue([{ ...shared, collectionRevision: 5 }])
    const error = new PersonalCloudHttpError(status, 'snapshot-unavailable')
    api.getSharedFolderSnapshot.mockRejectedValueOnce(error)
    await expect(reconcilePersonalShares(auth)).rejects.toBe(error)
    expect(await (await openFileExplorerDB()).get('file-blobs', item.id)).toBeDefined()
    expect(await listSyncTombstones()).toEqual([])
  }
)

it('rebuilds a damaged legacy cursor without replaying its stale deletion on restart', async () => {
  const item = await seedOffline()
  const db = await openFileExplorerDB()
  const entry = (await getSyncEntryByLocalItem(item.id))!
  await db.delete('folder-items', item.id)
  await db.delete('file-blobs', item.id)
  await putSyncEntry({ ...entry, status: 'deleted-pending-release' })
  await putSyncTombstone({ ...entry, reason: 'remote-delete' })
  await putSyncCursor({
    providerConnectionId: entry.providerConnectionId,
    remoteFolderId: 'grant:folder',
    cursor: 'steady:4',
    updatedAt: 1
  })
  await reconcilePersonalShares(auth)
  await recoverPendingSyncResourceCleanups()
  expect(await db.get('folder-items', item.id)).toMatchObject({
    name: 'photo.png',
    sharedRecipientId: 'recipient'
  })
  expect(await getSyncEntryByLocalItem(item.id)).toMatchObject({ status: 'remote-only' })
  expect(await listSyncTombstones()).toEqual([])
})

it('keeps a covered child grant through an idle parent refresh, then restores it when the parent disappears', async () => {
  const item = await seedOffline()
  const parent = { ...shared, grantId: 'parentGrant', root: { ...shared.root, id: 'parent' } }
  api.listSharedFolders.mockResolvedValue([parent])
  api.getSharedFolderSnapshot.mockResolvedValue({
    ...snapshot,
    grantId: 'parentGrant',
    items: [parent.root, { ...shared.root, parentId: 'parent' }, file]
  })
  await reconcilePersonalShares(auth)
  await reconcilePersonalShares(auth)
  const db = await openFileExplorerDB()
  expect(await db.get('folder-records', rootId)).toMatchObject({ parentId: null })
  expect(await db.get('file-blobs', item.id)).toBeDefined()
  api.listSharedFolders.mockResolvedValue([shared])
  await reconcilePersonalShares(auth)
  expect(await db.get('folder-records', rootId)).toMatchObject({
    parentId: 'hhc-share-root:recipient'
  })
  expect(await ensurePersonalShareItemAvailableForPresentation(auth, item)).toBe(true)
})

it('queues a manual storage retry without a version change, then opens from the repaired cache', async () => {
  const item = await seedOffline()
  const db = await openFileExplorerDB()
  const entry = (await getSyncEntryByLocalItem(item.id))!
  await db.delete('file-blobs', item.id)
  await putSyncEntry({ ...entry, blobId: undefined, status: 'insufficient-storage' })
  api.downloadSharedSnapshot.mockResolvedValue({
    id: item.id,
    storage: 'indexed-db',
    mimeType: 'image/png',
    blob: new Blob(['abc']),
    size: 3
  })
  await reconcilePersonalShares(auth)
  expect(api.downloadSharedSnapshot).not.toHaveBeenCalled()
  const result = await refreshPersonalShareFolder(auth, rootId, { forceRetry: true })
  expect(result).toMatchObject({ pendingFileCount: 1, downloadedCount: 0 })
  await vi.waitFor(async () => {
    expect(await getSyncEntryByLocalItem(item.id)).toMatchObject({
      status: 'available-offline',
      blobId: item.id
    })
  })
  expect(await ensurePersonalShareItemAvailableForPresentation(auth, item)).toBe(true)
  expect(api.downloadSharedSnapshot).toHaveBeenCalledTimes(1)
})

it('keeps a known file on an interrupted snapshot and removes it only after a complete snapshot', async () => {
  const item = await seedOffline()
  const db = await openFileExplorerDB()
  api.listSharedFolders.mockResolvedValue([{ ...shared, collectionRevision: 5 }])
  api.getSharedFolderSnapshot
    .mockResolvedValueOnce({
      ...snapshot,
      items: [shared.root],
      collectionRevision: 5,
      hasMore: true,
      nextCursor: 'page2'
    })
    .mockRejectedValueOnce(new TypeError('interrupted'))
  await expect(reconcilePersonalShares(auth)).rejects.toThrow('interrupted')
  expect(await db.get('folder-items', item.id)).toEqual(item)
  expect(await db.get('file-blobs', item.id)).toBeDefined()
  api.getSharedFolderSnapshot.mockResolvedValue({
    ...snapshot,
    items: [shared.root],
    collectionRevision: 5
  })
  await reconcilePersonalShares(auth)
  expect(await db.get('folder-items', item.id)).toBeUndefined()
})

it('keeps other grants accessible when a single snapshot is revoked', async () => {
  await seedOffline()
  api.listSharedFolders.mockResolvedValue([
    { ...shared, collectionRevision: 5 },
    { ...shared, grantId: 'second' }
  ])
  api.getSharedFolderSnapshot
    .mockRejectedValueOnce(new PersonalCloudHttpError(403, 'revoked'))
    .mockResolvedValue({ ...snapshot, grantId: 'second' })
  await reconcilePersonalShares(auth)
  const db = await openFileExplorerDB()
  expect(await db.get('folder-records', rootId)).toBeUndefined()
  expect(await db.get('folder-records', 'hhc-share-folder:recipient:second')).toBeDefined()
})

it('cancels an older download before replacing a file with the same size', async () => {
  useSettingsStore.setState({ defaultSyncOfflinePolicy: 'always-offline' })
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const bytes = (text: string): import('../file-explorer-db').FileBlobRecord => ({
    id: api.downloadSharedSnapshot.mock.calls.at(-1)![2],
    storage: 'indexed-db',
    blob: new Blob([text]),
    size: 3
  })
  api.downloadSharedSnapshot
    .mockImplementationOnce(async () => {
      await gate
      return bytes('old')
    })
    .mockImplementation(async () => bytes('new'))
  await reconcilePersonalShares(auth)
  await vi.waitFor(() => expect(api.downloadSharedSnapshot).toHaveBeenCalledOnce())
  api.listSharedFolders.mockResolvedValue([{ ...shared, collectionRevision: 5 }])
  api.getSharedFolderSnapshot.mockResolvedValue({
    ...snapshot,
    collectionRevision: 5,
    items: [shared.root, { ...file, revision: 4 }]
  })
  const updated = reconcilePersonalShares(auth)
  try {
    await vi.waitFor(() => expect(api.downloadSharedSnapshot.mock.calls[0][3].aborted).toBe(true))
  } finally {
    release()
    await updated
  }
  const db = await openFileExplorerDB()
  const [item] = await db.getAll('folder-items')
  await vi.waitFor(async () =>
    expect(await getSyncEntryByLocalItem(item.id)).toMatchObject({
      status: 'available-offline',
      contentHash: '4:'
    })
  )
  expect(api.downloadSharedSnapshot).toHaveBeenCalledTimes(2)
})
