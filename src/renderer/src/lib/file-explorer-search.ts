import { linePhotoDisplayName } from './file-naming'
import { isPersonalRootFolder } from './sync-readonly'
import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import type { FolderStoreState } from '@renderer/stores/folder'

export type SearchResult =
  | { kind: 'file'; item: FileItemRecord; folderPath: string; displayName?: string }
  | { kind: 'folder'; folder: FolderRecord; folderPath: string }

export const SEARCH_PAGE_SIZE = 20

export function isAccessibleFolder(
  folderId: string,
  folders: Record<string, FolderRecord>
): boolean {
  const seen = new Set<string>()
  let current = folders[folderId]
  const recipient = current?.sharedRecipientId
  const owner = current?.personalOwnerId
  let hasGrant = false
  while (current) {
    if (current.id === 'file-root' && current.parentId !== null) return false
    if (seen.has(current.id) || current.deletedAt || current.syncLink?.status === 'access-revoked')
      return false
    if (
      current.sharedRecipientId !== recipient ||
      (current.id !== 'file-root' && current.personalOwnerId !== owner)
    )
      return false
    if (current.syncLink?.providerType === 'hhc-share') {
      if (!recipient || !current.parentId) return false
      hasGrant = true
    }
    if (!current.parentId)
      return recipient
        ? current.id === `hhc-share-root:${recipient}` &&
            current.sharedRecipientId === recipient &&
            (hasGrant || current.id === folderId)
        : current.id === 'file-root' && !current.personalOwnerId && !current.syncLink
    seen.add(current.id)
    current = folders[current.parentId]
  }
  return false
}

export function explorerPath(folderId: string, state: FolderStoreState, rootLabel: string): string {
  const path = state
    .getFolderPath(folderId)
    .filter((f) => f.parentId !== null && !isPersonalRootFolder(f))
  return '/' + [rootLabel, ...path.map((f) => f.name)].join('/')
}

export function searchAllItems(
  query: string,
  storeState: FolderStoreState,
  rootLabel: string,
  ownerId: string | null = null,
  shared = false,
  limit = SEARCH_PAGE_SIZE
): SearchResult[] {
  const lowerQuery = query.trim().toLowerCase()
  if (!lowerQuery) return []
  const results: SearchResult[] = []
  const inScope = (record: FileItemRecord | FolderRecord): boolean =>
    !record.deletedAt &&
    (record.personalOwnerId ?? null) === (shared ? null : ownerId) &&
    (record.sharedRecipientId ?? null) === (shared ? ownerId : null)

  for (const item of storeState._itemsArray) {
    if (item.type !== 'file' || !inScope(item)) continue
    const displayName = linePhotoDisplayName(
      item,
      storeState.folders[item.parentId]?.syncLink?.providerType
    )
    if (
      !item.name.toLowerCase().includes(lowerQuery) &&
      !displayName?.toLowerCase().includes(lowerQuery)
    )
      continue
    const parent = storeState.folders[item.parentId]
    if (
      !parent ||
      parent.personalOwnerId !== item.personalOwnerId ||
      parent.sharedRecipientId !== item.sharedRecipientId ||
      !isAccessibleFolder(item.parentId, storeState.folders)
    )
      continue
    results.push({
      kind: 'file',
      item,
      folderPath: explorerPath(item.parentId, storeState, rootLabel),
      displayName
    })
    if (results.length >= limit) return results
  }
  for (const folder of storeState._foldersArray) {
    if (!folder.parentId || isPersonalRootFolder(folder) || !inScope(folder)) continue
    if (
      !folder.name.toLowerCase().includes(lowerQuery) ||
      !isAccessibleFolder(folder.id, storeState.folders)
    )
      continue
    results.push({
      kind: 'folder',
      folder,
      folderPath: explorerPath(folder.parentId, storeState, rootLabel)
    })
    if (results.length >= limit) break
  }
  return results
}
