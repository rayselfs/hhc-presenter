import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import type { SharedFolderRoot } from '@shared/personal-cloud'
import { createSyncRefreshGuard } from './sync-refresh-lifetime'
import type { CloudRefreshSummary, HhcLineCloudAuth } from './cloud-provider'
import { createPersonalCloudProvider } from './personal-cloud-provider'
import {
  PersonalShareProvider,
  personalShareConnectionId,
  personalShareRemoteId
} from './personal-share-provider'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { useSettingsStore } from '@renderer/stores/settings'
import { isElectron } from './env'
import {
  collectAvailableFileBlobIds,
  isFileBlobAvailable,
  openFileExplorerDB
} from './file-explorer-db'
import {
  getSyncCursor,
  getProviderConnection,
  getSyncEntryByLocalItem,
  deletePendingShareLeave,
  listPendingShareLeaves,
  listSyncEntriesByProviderConnection,
  listSyncOfflinePolicyOverrides,
  putPendingShareLeave,
  putSyncCursor,
  putSyncEntry
} from './sync-db'
import {
  applySyncRefreshPlan,
  buildSyncRefreshPlan,
  buildSyncDeltaRefreshPlan,
  collectSyncChangePages
} from './sync-refresh'
import { dispatchPlannedSyncDownloads } from './sync-transfer-dispatch'
import { refreshImportedMediaAssets } from './sync-media-preparation'
import { unlinkSyncRootFolderFromApp } from './sync-unlink'
import { getBlobId } from './blob-identity'
import { cancelSyncDownloadsAndWait, enqueueSyncDownload } from './sync-download-queue'

export function personalShareContainerId(recipientId: string): string {
  return `hhc-share-root:${recipientId}`
}

function localRootId(recipientId: string, grantId: string): string {
  return `hhc-share-folder:${recipientId}:${grantId}`
}

function publish(folder: FolderRecord): void {
  useFileExplorerStore.setState((state) => {
    const folders = { ...state.folders, [folder.id]: folder }
    const parent = folder.parentId ?? ''
    const previousParent = state.folders[folder.id]?.parentId ?? ''
    const siblings = [
      ...(state._childFoldersByParent[parent] ?? []).filter((item) => item.id !== folder.id),
      folder
    ].sort((a, b) => a.sortIndex - b.sortIndex)
    const childFoldersByParent = { ...state._childFoldersByParent, [parent]: siblings }
    if (previousParent !== parent) {
      childFoldersByParent[previousParent] = (childFoldersByParent[previousParent] ?? []).filter(
        (item) => item.id !== folder.id
      )
    }
    return {
      folders,
      _foldersArray: Object.values(folders),
      _childFoldersByParent: childFoldersByParent
    }
  })
}

function requireSession(
  auth: HhcLineCloudAuth
): NonNullable<ReturnType<HhcLineCloudAuth['getSession']>> {
  const session = auth.getSession()
  if (!session) {
    throw Object.assign(new Error('HHC account authentication required'), {
      classification: 'auth-required'
    })
  }
  return session
}

export async function createPersonalShareProvider(
  auth: HhcLineCloudAuth,
  recipientId: string
): Promise<PersonalShareProvider> {
  const cloud = createPersonalCloudProvider(auth, recipientId)
  return new PersonalShareProvider({
    api: {
      listSharedFolders: cloud.listSharedFolders,
      getSharedFolderSnapshot: cloud.getSharedFolderSnapshot,
      downloadSharedContent: (grantId, itemId, signal, targetBlobId) => {
        if (!targetBlobId) throw new Error('Shared download target is required')
        return cloud.downloadSharedSnapshot(grantId, itemId, targetBlobId, signal)
      }
    },
    getSession: () => (auth.getSession()?.userId === recipientId ? auth.getSession() : null)
  })
}

async function importOrRefresh(
  auth: HhcLineCloudAuth,
  recipientId: string,
  shared: SharedFolderRoot,
  provider: PersonalShareProvider,
  index: number,
  forceRetry = false
): Promise<{ reachable: string[]; summary: CloudRefreshSummary }> {
  const generation = auth.getAuthGeneration?.()
  const isCurrent = (): boolean =>
    auth.getSession()?.userId === recipientId && auth.getAuthGeneration?.() === generation
  const connectionId = personalShareConnectionId(recipientId)
  const rootRemoteFolderId = personalShareRemoteId(shared.grantId, shared.root.id)
  const rootId = localRootId(recipientId, shared.grantId)
  const db = await openFileExplorerDB()
  const existing = await db.get('folder-records', rootId)
  const offlinePolicy = useSettingsStore.getState().defaultSyncOfflinePolicy
  const root: FolderRecord = {
    ...(existing ?? { id: rootId, createdAt: Date.now(), expiresAt: null }),
    name: shared.root.name,
    parentId: personalShareContainerId(recipientId),
    sortIndex: index,
    sharedRecipientId: recipientId,
    syncLink: {
      providerConnectionId: connectionId,
      providerType: 'hhc-share',
      remoteFolderId: rootRemoteFolderId,
      offlinePolicy,
      status: 'active'
    }
  }
  await provider.connect()
  const cursor = await getSyncCursor(connectionId, rootRemoteFolderId)
  // Rebuild pre-v2 cursors once. Older clients may have discarded an unchanged snapshot.
  let scan = await collectSyncChangePages(
    provider,
    connectionId,
    rootRemoteFolderId,
    existing && cursor?.cursor.startsWith('v2:steady:') ? cursor.cursor.slice(3) : undefined
  )
  if (auth.getSession()?.userId !== recipientId) throw new Error('HHC account changed')
  const [folders, items, entries] = await Promise.all([
    db.getAll('folder-records'),
    db.getAll('folder-items'),
    listSyncEntriesByProviderConnection(connectionId)
  ])
  const rootEntries = entries.filter((entry) => entry.remoteItemId.startsWith(`${shared.grantId}:`))
  const input: Parameters<typeof buildSyncRefreshPlan>[0] = {
    forceRetry,
    providerConnectionId: connectionId,
    providerType: 'hhc-share',
    rootFolder: root,
    rootRemoteFolderId,
    offlinePolicy,
    platform: isElectron() ? 'electron' : 'web',
    existingFolders: folders,
    existingItems: items.filter((item): item is FileItemRecord => item.type === 'file'),
    existingEntries: rootEntries,
    offlinePolicyOverrides: await listSyncOfflinePolicyOverrides(connectionId),
    existingBlobIds: await collectAvailableFileBlobIds(rootEntries),
    remoteItems: scan.remoteItems
  }
  const delta = scan.usedCursor ? buildSyncDeltaRefreshPlan(input) : null
  if (delta?.needsFullScan) {
    scan = await collectSyncChangePages(provider, connectionId, rootRemoteFolderId)
    input.remoteItems = scan.remoteItems
  }
  const plan = delta && !delta.needsFullScan ? delta : buildSyncRefreshPlan(input)
  // Downloads are keyed by remote ID, which survives a content replacement.
  const previous = new Map(rootEntries.map((entry) => [entry.remoteItemId, entry]))
  const replaced = plan.syncEntries.filter((entry) => {
    const before = previous.get(entry.remoteItemId)
    return entry.kind === 'file' && before && before.contentHash !== entry.contentHash
  })
  for (const entry of [...plan.removedEntries, ...replaced]) {
    await cancelSyncDownloadsAndWait({
      providerConnectionId: connectionId,
      remoteItemId: entry.remoteItemId
    })
  }
  if (!isCurrent()) throw new Error('HHC account changed')
  plan.folders = plan.folders.map((folder) => ({ ...folder, sharedRecipientId: recipientId }))
  plan.items = plan.items.map((item) => ({ ...item, sharedRecipientId: recipientId }))
  await putSyncEntry({
    providerConnectionId: connectionId,
    remoteItemId: rootRemoteFolderId,
    parentRemoteItemId: null,
    kind: 'folder',
    name: shared.root.name,
    folderId: root.id,
    status: 'remote-only'
  })
  await applySyncRefreshPlan(plan, [], existing)
  if (!isCurrent()) throw new Error('HHC account changed')
  if (scan.nextCursor) {
    await putSyncCursor({
      providerConnectionId: connectionId,
      remoteFolderId: rootRemoteFolderId,
      cursor: `v2:${scan.nextCursor}`,
      updatedAt: Date.now()
    })
  }
  await db.put('folder-records', root)
  if (!isCurrent()) throw new Error('HHC account changed')
  publish(root)
  const active = createSyncRefreshGuard(root)
  dispatchPlannedSyncDownloads({
    provider,
    providerConnectionId: connectionId,
    rootRemoteFolderId,
    offlinePolicy,
    plan,
    remoteItems: scan.remoteItems,
    existingEntries: rootEntries,
    canCommit: () => isCurrent() && active(),
    onDownloaded: (item, canCommit) => refreshImportedMediaAssets([item], canCommit)
  })
  const visible = scan.usedCursor
    ? rootEntries.filter((entry) => entry.status !== 'deleted-pending-release')
    : scan.remoteItems
  return {
    reachable: visible.map((item) => item.remoteItemId.slice(shared.grantId.length + 1)),
    summary: {
      connectionId,
      rootFolderId: rootId,
      updatedItemCount: plan.items.length,
      removedItemCount: plan.removedItemIds.length,
      removedFolderCount: plan.removedFolderIds.length,
      downloadedCount: 0,
      failedFileCount: plan.syncEntries.filter(
        (entry) => entry.status === 'failed' || entry.status === 'insufficient-storage'
      ).length,
      disabledFileCount: plan.disabledCount,
      pendingFileCount: plan.fileTransfers.length,
      changedCount: plan.items.length + plan.folders.length + plan.removedEntries.length,
      usedCursor: scan.usedCursor
    }
  }
}

async function suppressCoveredRoot(folder: FolderRecord): Promise<void> {
  const hidden = { ...folder, parentId: null }
  await (await openFileExplorerDB()).put('folder-records', hidden)
  useFileExplorerStore.setState((state) => {
    const folders = { ...state.folders, [hidden.id]: hidden }
    const parent = folder.parentId ?? ''
    return {
      folders,
      _foldersArray: Object.values(folders),
      _childFoldersByParent: {
        ...state._childFoldersByParent,
        [parent]: (state._childFoldersByParent[parent] ?? []).filter(
          (item) => item.id !== folder.id
        )
      }
    }
  })
}

export async function reconcilePersonalShares(auth: HhcLineCloudAuth): Promise<string> {
  const recipientId = requireSession(auth).userId
  await navigator.locks.request(personalShareConnectionId(recipientId), () =>
    reconcile(auth, recipientId)
  )
  return personalShareContainerId(recipientId)
}

export async function refreshPersonalShareFolder(
  auth: HhcLineCloudAuth,
  rootFolderId: string,
  options: { forceRetry?: boolean } = {}
): Promise<CloudRefreshSummary> {
  const recipientId = requireSession(auth).userId
  const summary = await navigator.locks.request(personalShareConnectionId(recipientId), () =>
    reconcile(auth, recipientId, rootFolderId, options.forceRetry)
  )
  if (!summary) throw new Error('Shared folder is unavailable')
  return summary
}

async function reconcile(
  auth: HhcLineCloudAuth,
  recipientId: string,
  rootFolderId?: string,
  forceRetry = false
): Promise<CloudRefreshSummary | undefined> {
  if (auth.getSession()?.userId !== recipientId) throw new Error('HHC account changed')
  const cloud = createPersonalCloudProvider(auth, recipientId)
  for (const pending of await listPendingShareLeaves(recipientId)) {
    await cloud.leaveSharedFolder(pending.grantId)
    await deletePendingShareLeave(recipientId, pending.grantId)
  }
  const roots = await cloud.listSharedFolders()
  if (auth.getSession()?.userId !== recipientId) throw new Error('HHC account changed')
  await useFileExplorerStore.getState().initialize()
  const containerId = personalShareContainerId(recipientId)
  const db = await openFileExplorerDB()
  const container: FolderRecord = useFileExplorerStore.getState().folders[containerId] ?? {
    id: containerId,
    name: '與我分享',
    parentId: null,
    sortIndex: 0,
    createdAt: Date.now(),
    expiresAt: null,
    sharedRecipientId: recipientId
  }
  await db.put('folder-records', container)
  publish(container)
  const active = new Set(roots.map((root) => localRootId(recipientId, root.grantId)))
  const stale = (await db.getAll('folder-records')).filter(
    (folder) =>
      folder.sharedRecipientId === recipientId &&
      folder.id.startsWith(`hhc-share-folder:${recipientId}:`) &&
      folder.syncLink?.providerType === 'hhc-share' &&
      !active.has(folder.id)
  )
  const reachable = new Set<string>()
  let summary: CloudRefreshSummary | undefined
  let failure: unknown
  let grantError: unknown
  let refreshed = false
  for (const [index, root] of roots.entries()) {
    const id = localRootId(recipientId, root.grantId)
    if (rootFolderId && active.has(rootFolderId) && id !== rootFolderId) continue
    const provider = await createPersonalShareProvider(auth, recipientId)
    try {
      const result = await importOrRefresh(
        auth,
        recipientId,
        root,
        provider,
        index,
        forceRetry && id === rootFolderId
      )
      refreshed = true
      if (id === rootFolderId) summary = result.summary
      for (const itemId of result.reachable) reachable.add(itemId)
    } catch (error) {
      if (auth.getSession()?.userId !== recipientId) throw error
      if (provider.classifyError(error) === 'access-revoked') {
        const revoked = await db.get('folder-records', id)
        if (revoked) await unlinkSyncRootFolderFromApp(revoked)
        grantError ??= error
        continue
      }
      const cached = await listSyncEntriesByProviderConnection(
        personalShareConnectionId(recipientId)
      )
      for (const entry of cached) {
        if (
          entry.status !== 'deleted-pending-release' &&
          entry.remoteItemId.startsWith(`${root.grantId}:`)
        ) {
          reachable.add(entry.remoteItemId.slice(root.grantId.length + 1))
        }
      }
      failure ??= error
    }
  }
  for (const folder of stale) {
    if (rootFolderId && folder.id !== rootFolderId) continue
    if (auth.getSession()?.userId !== recipientId) throw new Error('HHC account changed')
    const remoteRootId = folder.syncLink!.remoteFolderId
    const itemId = remoteRootId.slice(remoteRootId.indexOf(':') + 1)
    if (reachable.has(itemId)) await suppressCoveredRoot(folder)
    else await unlinkSyncRootFolderFromApp(folder)
  }
  if (failure) throw failure
  if (grantError && !refreshed) throw grantError
  return summary
}

export async function leavePersonalShare(
  auth: HhcLineCloudAuth,
  folder: FolderRecord
): Promise<void> {
  const recipientId = requireSession(auth).userId
  if (folder.sharedRecipientId !== recipientId || folder.syncLink?.providerType !== 'hhc-share') {
    throw new Error('Shared folder is unavailable')
  }
  await navigator.locks.request(personalShareConnectionId(recipientId), async () => {
    if (auth.getSession()?.userId !== recipientId || !folder.syncLink)
      throw new Error('HHC account changed')
    const grantId = folder.syncLink.remoteFolderId.split(':', 1)[0]
    try {
      await createPersonalCloudProvider(auth, recipientId).leaveSharedFolder(grantId)
    } catch (error) {
      if (
        !(error instanceof TypeError) &&
        !(error && typeof error === 'object' && 'status' in error && error.status === 0)
      )
        throw error
      await putPendingShareLeave(recipientId, grantId)
    }
    await unlinkSyncRootFolderFromApp(folder)
  })
}

export async function ensurePersonalShareItemAvailableForPresentation(
  auth: HhcLineCloudAuth,
  item: FileItemRecord
): Promise<boolean | null> {
  const entry = await getSyncEntryByLocalItem(item.id)
  if (!entry) return null
  const connection = await getProviderConnection(entry.providerConnectionId)
  if (connection?.providerType !== 'hhc-share') return null
  const recipientId = requireSession(auth).userId
  if (
    connection.accountUserId !== recipientId ||
    item.sharedRecipientId !== recipientId ||
    !entry.parentRemoteItemId ||
    entry.status === 'deleted-pending-release'
  )
    return false
  const grantId = entry.remoteItemId.split(':', 1)[0]
  const db = await openFileExplorerDB()
  const root = await db.get('folder-records', localRootId(recipientId, grantId))
  if (!root?.syncLink || root.parentId !== personalShareContainerId(recipientId)) return false
  const active = createSyncRefreshGuard(root)
  const generation = auth.getAuthGeneration?.()
  const canCommit = async (): Promise<boolean> => {
    if (!(await active())) return false
    const current = await db.get('folder-items', item.id)
    return (
      current?.type === 'file' &&
      current.sharedRecipientId === recipientId &&
      !current.deletedAt &&
      current.url === item.url &&
      auth.getSession()?.userId === recipientId &&
      auth.getAuthGeneration?.() === generation
    )
  }
  if (
    entry.status === 'available-offline' &&
    entry.blobId === getBlobId(item) &&
    (await isFileBlobAvailable(entry.blobId))
  )
    return canCommit()
  const provider = await createPersonalShareProvider(auth, recipientId)
  const result = await enqueueSyncDownload({
    provider,
    request: {
      providerConnectionId: connection.id,
      rootRemoteFolderId: root.syncLink.remoteFolderId,
      remoteItemId: entry.remoteItemId,
      targetBlobId: getBlobId(item),
      offlinePolicy: 'on-demand'
    },
    entry: {
      providerConnectionId: connection.id,
      remoteItemId: entry.remoteItemId,
      parentRemoteItemId: entry.parentRemoteItemId,
      kind: 'file',
      name: entry.name,
      itemId: item.id,
      mimeType: entry.mimeType,
      size: entry.size,
      etag: entry.etag,
      contentHash: entry.contentHash
    },
    previousEntry: entry,
    priority: 'presentation',
    canCommit,
    onDownloaded: (_result, canCommit) => refreshImportedMediaAssets([item], canCommit)
  })
  return Boolean(result)
}
