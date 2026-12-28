import type { ProviderConnectionRecord, SyncEntryRecord } from './sync-db'
import type { AnyItemRecord, FileItemRecord, FolderRecord } from '@shared/types/folder'

export const PPTX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
export const EDITABLE_PRESENTATION_MIME_TYPE = 'application/vnd.hhc.presenter+json'

export function isPresentationMimeType(mimeType: string | undefined): boolean {
  return mimeType === PPTX_MIME_TYPE || mimeType === EDITABLE_PRESENTATION_MIME_TYPE
}

export function isEditablePresentationMimeType(mimeType: string | undefined): boolean {
  return mimeType === EDITABLE_PRESENTATION_MIME_TYPE
}

export function isPresentationItem(item: FileItemRecord | undefined | null): boolean {
  return Boolean(
    item && isPresentationMimeType(item.mimeType) && !item.url.startsWith('unsupported:')
  )
}

export function isLinePresentation(item: FileItemRecord): boolean {
  return isPresentationMimeType(item.mimeType) && item.parentId.startsWith('hhc-line:')
}

export function lineRootFolderId(connectionId: string, collectionId: string): string {
  return `${connectionId}:collection:${collectionId}`
}

export function matchesLineDeck(
  item: FileItemRecord,
  entry: SyncEntryRecord,
  connection: ProviderConnectionRecord | undefined
): boolean {
  return (
    connection?.providerType === 'hhc-line' &&
    !!connection.accountUserId &&
    entry.providerConnectionId === `hhc-line:${connection.accountUserId}` &&
    entry.kind === 'file' &&
    !!entry.parentRemoteItemId &&
    item.parentId === lineRootFolderId(entry.providerConnectionId, entry.parentRemoteItemId) &&
    item.sourceExpiresAt === entry.sourceExpiresAt
  )
}

export function canAccessPresentation(
  item: FileItemRecord,
  userId: string | undefined,
  catalog: { folders: Record<string, FolderRecord>; items: Record<string, AnyItemRecord> }
): boolean {
  if (item.sharedRecipientId) {
    const current = catalog.items[item.id]
    if (
      userId !== item.sharedRecipientId ||
      current?.type !== 'file' ||
      current.deletedAt ||
      current.sharedRecipientId !== userId ||
      current.url !== item.url ||
      current.parentId !== item.parentId
    )
      return false
    const visited = new Set<string>()
    let folder: FolderRecord | undefined = catalog.folders[item.parentId]
    while (
      folder &&
      !visited.has(folder.id) &&
      !folder.deletedAt &&
      folder.sharedRecipientId === userId
    ) {
      const link = folder.syncLink
      if (
        link &&
        (link.providerType !== 'hhc-share' ||
          link.providerConnectionId !== 'hhc-share:' + userId ||
          (link.status !== undefined && link.status !== 'active') ||
          (link.sourceControl && link.sourceControl.state !== 'active'))
      )
        return false
      if (folder.parentId === 'hhc-share-root:' + userId) return link?.status === 'active'
      visited.add(folder.id)
      folder = folder.parentId ? catalog.folders[folder.parentId] : undefined
    }
    return false
  }
  if (!isLinePresentation(item)) return true
  const root = catalog.folders[item.parentId]
  const current = catalog.items[item.id]
  const link = root?.syncLink
  return Boolean(
    userId &&
    link?.providerType === 'hhc-line' &&
    link.providerConnectionId === `hhc-line:${userId}` &&
    !root.deletedAt &&
    link.status === 'active' &&
    (!link.sourceControl || link.sourceControl.state === 'active') &&
    current?.type === 'file' &&
    !current.deletedAt &&
    current.parentId === item.parentId &&
    current.url === item.url &&
    current.sourceExpiresAt === item.sourceExpiresAt &&
    (item.sourceExpiresAt === undefined ||
      (Number.isFinite(item.sourceExpiresAt) && item.sourceExpiresAt > Date.now()))
  )
}

export function isPresentationWorkspaceItem(item: FileItemRecord): boolean {
  // Shared and LINE decks are read-only. Play them like other media instead of opening the editor.
  return (
    isPresentationItem(item) &&
    !(
      isEditablePresentationMimeType(item.mimeType) &&
      (item.sharedRecipientId || isLinePresentation(item))
    )
  )
}

export function getPresentationWorkspacePath(itemId: string): string {
  return `/presentations/${encodeURIComponent(itemId)}`
}
