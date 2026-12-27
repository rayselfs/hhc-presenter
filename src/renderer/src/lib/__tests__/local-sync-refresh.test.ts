import { afterEach, expect, it, vi } from 'vitest'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '../file-explorer-db'
import { buildLocalSyncImportPlan, refreshLocalSyncConnection } from '../local-sync-import'
import { listSyncTombstones, putSyncEntry, resetSyncDBForTests } from '../sync-db'

afterEach(() => {
  Reflect.deleteProperty(window, 'api')
})

it('preserves the catalog on partial scans, checks only local native files and reconciles after recovery', async () => {
  await Promise.all([resetFileExplorerDBForTests(), resetSyncDBForTests()])
  useFileExplorerStore.setState({ ...useFileExplorerStore.getInitialState(), isInitialized: true })
  const connection = {
    id: 'local',
    displayName: 'Local',
    rootName: 'Local',
    createdAt: 1,
    updatedAt: 1
  }
  const remote = {
    remoteItemId: 'photo',
    parentRemoteItemId: null,
    kind: 'file' as const,
    name: 'photo.png',
    size: 3
  }
  const plan = buildLocalSyncImportPlan({
    connection,
    platform: 'electron',
    existingRootFolderNames: [],
    remoteItems: [remote]
  })
  const [item] = plan.items
  const db = await openFileExplorerDB()
  await db.put('folder-records', plan.rootFolder)
  await db.put('folder-items', item)
  for (const entry of plan.syncEntries) await putSyncEntry(entry)
  for (const id of [item.id, 'paused-line'])
    await db.put('file-blobs', { id, storage: 'native-fs', refCount: 1 })
  const exists = vi.fn(async (id: string) => {
    if (id === 'paused-line') throw new Error('423')
    return true
  })
  const scanFolder = vi.fn()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      localSync: { listFolders: async () => [connection], scanFolder },
      nativeFs: { exists, delete: vi.fn() }
    }
  })
  for (const truncated of [false, true]) {
    scanFolder.mockResolvedValueOnce({
      items: [],
      truncated,
      unreadableRemoteIds: truncated ? [] : ['photo']
    })
    expect(await refreshLocalSyncConnection('local')).toMatchObject({
      incomplete: true,
      removedItemCount: 0
    })
    expect(await db.get('folder-items', item.id)).toEqual(item)
    expect(await db.get('file-blobs', item.id)).toBeDefined()
  }
  expect(exists.mock.calls).toEqual([[item.id], [item.id]])
  expect(await listSyncTombstones()).toEqual([])
  scanFolder.mockResolvedValueOnce({ items: [remote], truncated: false, unreadableRemoteIds: [] })
  expect(await refreshLocalSyncConnection('local')).toMatchObject({
    incomplete: false,
    removedItemCount: 0
  })
  scanFolder.mockResolvedValueOnce({ items: [], truncated: false, unreadableRemoteIds: [] })
  expect(await refreshLocalSyncConnection('local')).toMatchObject({
    incomplete: false,
    removedItemCount: 1
  })
  expect(await db.get('folder-items', item.id)).toBeUndefined()
})
