import { invalidateSyncRefresh, withSyncConnectionMutation } from './sync-refresh-lifetime'
import type { FolderRecord } from '@shared/types/folder'
import { listResourceCleanupRecords, retryResourceCleanup } from './resource-cleanup-journal'
import { isElectron } from './env'
import {
  cleanupFileResources,
  listFileResourceCleanupItemIds,
  type CleanupResult
} from './file-resource-cleanup'
import { openFileExplorerDB } from './file-explorer-db'
import { removeCleanedEntriesFromStore } from '@renderer/stores/file-explorer'
import { cancelSyncDownloads, cancelSyncDownloadsAndWait } from './sync-download-queue'
import { cancelVideoPosterJobsAndWait, fenceVideoPosterScope } from './video-poster-jobs'
import {
  getSyncEntryByRemoteItem,
  deleteProviderConnection,
  deleteSyncCursor,
  deleteSyncCursorsByProviderConnection,
  deleteSyncEntries,
  deleteSyncEntriesByProviderConnection,
  deleteSyncEntryPreferences,
  deleteSyncEntryPreferencesByProviderConnection,
  deleteSyncTombstones,
  listHhcLineProviderConnectionsByAccountUser,
  listSyncEntriesByProviderConnection,
  listSyncTombstones,
  putSyncTombstone,
  SYNC_CONNECTION_UNLINK_MARKER,
  type SyncEntryRecord,
  type SyncTombstoneRecord
} from './sync-db'

export interface UnlinkSyncConnectionResult extends CleanupResult {
  tombstoneCount: number
}

export interface ConvertSyncedFolderResult {
  folderIds: string[]
  itemIds: string[]
  removedSyncEntryCount: number
}

export interface SyncResourceRecoveryResult extends CleanupResult {
  tombstoneCount: number
}

function collectEntrySubtree(
  entries: SyncEntryRecord[],
  rootRemoteItemId: string
): SyncEntryRecord[] {
  const result = new Set<string>([rootRemoteItemId])
  let changed = true
  while (changed) {
    changed = false
    for (const entry of entries) {
      if (entry.parentRemoteItemId && result.has(entry.parentRemoteItemId)) {
        changed ||= !result.has(entry.remoteItemId)
        result.add(entry.remoteItemId)
      }
    }
  }
  return entries.filter((entry) => result.has(entry.remoteItemId))
}

async function listTombstonesForScope(
  providerConnectionId: string,
  remoteItemIds?: Set<string>
): Promise<SyncTombstoneRecord[]> {
  const tombstones = await listSyncTombstones()
  return tombstones.filter(
    (tombstone) =>
      tombstone.providerConnectionId === providerConnectionId &&
      (!remoteItemIds || remoteItemIds.has(tombstone.remoteItemId))
  )
}

async function releaseUnlinkedBlobs(entries: SyncEntryRecord[]): Promise<void> {
  const ids = new Set(entries.flatMap((entry) => (entry.blobId ? [entry.blobId] : [])))
  if (!ids.size) return
  // The first cleanup pass preserved these blobs until their sync references were removed.
  const pending = (await listResourceCleanupRecords()).filter(
    (record) => record.deleteBlobRecord && ids.has(record.blobId)
  )
  await Promise.allSettled(pending.map((record) => retryResourceCleanup(record.id)))
}

async function cleanupSyncFileResources(
  input: {
    folderIds: string[]
    itemIds: string[]
  },
  extraCancellationItemIds: string[] = []
): Promise<CleanupResult> {
  const itemIds = [
    ...new Set([...(await listFileResourceCleanupItemIds(input)), ...extraCancellationItemIds])
  ]
  await cancelVideoPosterJobsAndWait(itemIds)
  return cleanupFileResources(input)
}

export async function unlinkSyncConnectionFromApp(
  providerConnectionId: string
): Promise<UnlinkSyncConnectionResult> {
  invalidateSyncRefresh(providerConnectionId)
  await cancelSyncDownloadsAndWait({ providerConnectionId })
  if (
    !providerConnectionId.startsWith('onedrive:') &&
    !providerConnectionId.startsWith('hhc-line:')
  )
    return runSyncConnectionUnlink(providerConnectionId)
  return withSyncConnectionMutation(providerConnectionId, () =>
    runSyncConnectionUnlink(providerConnectionId)
  )
}

async function runSyncConnectionUnlink(
  providerConnectionId: string
): Promise<UnlinkSyncConnectionResult> {
  const releaseFence = fenceVideoPosterScope(providerConnectionId)
  try {
    const entries = await listSyncEntriesByProviderConnection(providerConnectionId)
    const linkedRoots = (await (await openFileExplorerDB()).getAll('folder-records')).filter(
      (folder) => folder.syncLink?.providerConnectionId === providerConnectionId
    )
    const folderIds = linkedRoots.map((folder) => folder.id)

    await Promise.all(
      [
        ...entries.map((entry) => ({
          providerConnectionId,
          remoteItemId: entry.remoteItemId,
          itemId: entry.itemId,
          blobId: entry.blobId,
          reason: 'unlink' as const
        })),
        ...linkedRoots.map((folder) => ({
          providerConnectionId,
          remoteItemId: folder.syncLink!.remoteFolderId,
          folderId: folder.id,
          unlinkScope: 'root' as const,
          reason: 'unlink' as const
        }))
      ].map((record) => putSyncTombstone(record))
    )
    await putSyncTombstone({
      providerConnectionId,
      remoteItemId: SYNC_CONNECTION_UNLINK_MARKER,
      unlinkScope: 'connection',
      reason: 'unlink'
    })

    const tombstones = await listTombstonesForScope(providerConnectionId)
    const cleanupResult = await cleanupSyncFileResources({
      folderIds: [
        ...folderIds,
        ...tombstones.flatMap((record) =>
          record.reason !== 'unlink' && record.folderId ? [record.folderId] : []
        )
      ],
      itemIds: tombstones.flatMap((record) =>
        record.reason !== 'unlink' && record.itemId ? [record.itemId] : []
      )
    })
    removeCleanedEntriesFromStore(cleanupResult)

    await deleteSyncEntryPreferencesByProviderConnection(providerConnectionId)
    await deleteSyncCursorsByProviderConnection(providerConnectionId)
    await deleteSyncEntriesByProviderConnection(providerConnectionId)
    await deleteProviderConnection(providerConnectionId)
    await releaseUnlinkedBlobs(entries)
    await deleteSyncTombstones(tombstones.map((record) => record.id))

    return {
      ...cleanupResult,
      tombstoneCount: entries.length
    }
  } finally {
    releaseFence()
  }
}

export async function unlinkSyncRootFolderFromApp(
  rootFolder: FolderRecord
): Promise<UnlinkSyncConnectionResult> {
  const syncLink = rootFolder.syncLink
  if (!syncLink) throw new Error('Folder is not a sync root')

  if (syncLink.providerType === 'local-fs') {
    const result = await unlinkSyncConnectionFromApp(syncLink.providerConnectionId)
    if (isElectron() && window.api?.localSync) {
      await window.api.localSync.disconnectFolder(syncLink.providerConnectionId)
    }
    return result
  }

  invalidateSyncRefresh(syncLink.providerConnectionId, rootFolder.id)
  await cancelSyncDownloadsAndWait({
    providerConnectionId: syncLink.providerConnectionId,
    rootRemoteFolderId: syncLink.remoteFolderId
  })
  if (syncLink.providerType !== 'onedrive' && syncLink.providerType !== 'hhc-line')
    return runSyncRootUnlink(rootFolder)
  return withSyncConnectionMutation(syncLink.providerConnectionId, () =>
    runSyncRootUnlink(rootFolder)
  )
}

async function runSyncRootUnlink(rootFolder: FolderRecord): Promise<UnlinkSyncConnectionResult> {
  const syncLink = rootFolder.syncLink!
  const releaseFence = fenceVideoPosterScope(syncLink.providerConnectionId, syncLink.remoteFolderId)
  try {
    const entries = await listSyncEntriesByProviderConnection(syncLink.providerConnectionId)
    const targetEntries = collectEntrySubtree(entries, syncLink.remoteFolderId)

    await Promise.all(
      targetEntries.map((entry) =>
        putSyncTombstone({
          providerConnectionId: entry.providerConnectionId,
          remoteItemId: entry.remoteItemId,
          itemId: entry.itemId,
          blobId: entry.blobId,
          reason: 'unlink'
        })
      )
    )

    await putSyncTombstone({
      providerConnectionId: syncLink.providerConnectionId,
      remoteItemId: syncLink.remoteFolderId,
      folderId: rootFolder.id,
      unlinkScope: 'root',
      reason: 'unlink'
    })

    const tombstones = await listTombstonesForScope(
      syncLink.providerConnectionId,
      new Set([syncLink.remoteFolderId, ...targetEntries.map((entry) => entry.remoteItemId)])
    )
    const cleanupResult = await cleanupSyncFileResources({
      folderIds: [rootFolder.id],
      itemIds: []
    })
    removeCleanedEntriesFromStore(cleanupResult)
    await deleteSyncEntryPreferences(
      syncLink.providerConnectionId,
      targetEntries.map((entry) => entry.remoteItemId)
    )
    await deleteSyncCursor(syncLink.providerConnectionId, syncLink.remoteFolderId)
    await deleteSyncEntries(targetEntries.map((entry) => entry.id))
    await releaseUnlinkedBlobs(targetEntries)
    await deleteSyncTombstones(tombstones.map((record) => record.id))

    return {
      ...cleanupResult,
      tombstoneCount: targetEntries.length
    }
  } finally {
    releaseFence()
  }
}

export async function unlinkHhcLineAccountFromApp(accountUserId: string): Promise<void> {
  const connections = await listHhcLineProviderConnectionsByAccountUser(accountUserId)
  for (const connection of connections) {
    await unlinkSyncConnectionFromApp(connection.id)
  }
}

export async function convertSyncConnectionToNormalFolder(
  providerConnectionId: string
): Promise<ConvertSyncedFolderResult> {
  const entries = await listSyncEntriesByProviderConnection(providerConnectionId)
  const unavailable = entries.filter(
    (entry) => entry.kind === 'file' && (entry.status !== 'available-offline' || !entry.blobId)
  )
  if (unavailable.length > 0) {
    throw new Error('Cannot keep synced files before every file is available offline')
  }

  const folderIds = entries.flatMap((entry) => (entry.folderId ? [entry.folderId] : []))
  const itemIds = entries.flatMap((entry) => (entry.itemId ? [entry.itemId] : []))
  const db = await openFileExplorerDB()
  const tx = db.transaction('folder-records', 'readwrite')
  await Promise.all(
    folderIds.map(async (folderId) => {
      const folder = await tx.store.get(folderId)
      if (!folder?.syncLink || folder.syncLink.providerConnectionId !== providerConnectionId) {
        return
      }
      const { syncLink: _syncLink, ...normalFolder } = folder
      await tx.store.put(normalFolder)
    })
  )
  await tx.done

  await Promise.all([
    deleteSyncEntriesByProviderConnection(providerConnectionId),
    deleteSyncEntryPreferencesByProviderConnection(providerConnectionId),
    deleteSyncCursorsByProviderConnection(providerConnectionId),
    deleteProviderConnection(providerConnectionId)
  ])

  return {
    folderIds,
    itemIds,
    removedSyncEntryCount: entries.length
  }
}

export async function recoverPendingSyncResourceCleanups(): Promise<SyncResourceRecoveryResult> {
  const pending = await listSyncTombstones()
  const tombstones: SyncTombstoneRecord[] = []
  for (const record of pending) {
    if (record.reason === 'remote-delete') {
      const current = await getSyncEntryByRemoteItem(
        record.providerConnectionId,
        record.remoteItemId
      )
      if (
        current &&
        current.status !== 'deleted-pending-release' &&
        ((record.itemId && record.itemId === current.itemId) ||
          (record.folderId && record.folderId === current.folderId))
      ) {
        await deleteSyncTombstones([record.id])
        continue
      }
    }
    tombstones.push(record)
  }
  if (tombstones.length === 0) {
    return {
      folderIds: [],
      itemIds: [],
      tombstoneCount: 0
    }
  }

  const db = await openFileExplorerDB()
  const folders = new Map((await db.getAll('folder-records')).map((folder) => [folder.id, folder]))
  const folderIds = tombstones.flatMap((tombstone) => {
    if (!tombstone.folderId) return []
    if (tombstone.reason !== 'unlink') return [tombstone.folderId]
    if (tombstone.unlinkScope !== 'root') return []
    const folder = folders.get(tombstone.folderId)
    return folder?.syncLink?.providerConnectionId === tombstone.providerConnectionId &&
      folder.syncLink.remoteFolderId === tombstone.remoteItemId
      ? [tombstone.folderId]
      : []
  })
  const itemIds = tombstones.flatMap((tombstone) =>
    tombstone.reason !== 'unlink' && tombstone.itemId ? [tombstone.itemId] : []
  )
  const cancellationItemIds = tombstones.flatMap((tombstone) =>
    tombstone.itemId ? [tombstone.itemId] : []
  )
  const releaseFences = [
    ...new Set(tombstones.map((tombstone) => tombstone.providerConnectionId))
  ].map((providerConnectionId) => fenceVideoPosterScope(providerConnectionId))
  try {
    const cleanupResult =
      folderIds.length > 0 || itemIds.length > 0
        ? await cleanupSyncFileResources({ folderIds, itemIds }, cancellationItemIds)
        : { folderIds: [], itemIds: [] }
    removeCleanedEntriesFromStore(cleanupResult)

    await deleteSyncTombstones(tombstones.map((tombstone) => tombstone.id))

    return {
      ...cleanupResult,
      tombstoneCount: tombstones.length
    }
  } finally {
    releaseFences.forEach((release) => release())
  }
}

export async function removeRevokedSyncItem(
  connectionId: string,
  remoteItemId: string
): Promise<void> {
  await withSyncConnectionMutation(connectionId, async () => {
    const entry = await getSyncEntryByRemoteItem(connectionId, remoteItemId)
    if (!entry?.itemId) return
    const tombstone = await putSyncTombstone({
      providerConnectionId: connectionId,
      remoteItemId,
      itemId: entry.itemId,
      blobId: entry.blobId,
      reason: 'remote-delete'
    })
    // A download may report its own revocation; abort without waiting on that same task.
    cancelSyncDownloads({ providerConnectionId: connectionId, remoteItemId })
    const result = await cleanupSyncFileResources({ folderIds: [], itemIds: [entry.itemId] })
    removeCleanedEntriesFromStore(result)
    await deleteSyncTombstones([tombstone.id])
  })
}
