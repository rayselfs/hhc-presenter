import { validatePptxSource } from './pptx-source'
import { notifyThumbnailReady } from './thumbnail-events'
import {
  validatePortablePresentation,
  serializePortablePresentation
} from './portable-presentation'
import {
  persistDraftRevision,
  getPresentationDraft,
  assertWritablePresentationFolder
} from './presentation-drafts'
import type { IDBPDatabase } from 'idb'
import type { EditablePresentationDocument } from './editable-presentation'
import { generateEditablePresentationThumbnail } from './editable-presentation'
import { openFileExplorerDB, type FileExplorerDBSchema } from './file-explorer-db'
import { EDITABLE_PRESENTATION_MIME_TYPE } from './presentation-media'
import { saveThumbnail } from './thumbnail-db'
import { createResourceCleanupRecord, retryResourceCleanup } from './resource-cleanup-journal'
import { isFileItem, type FileItemRecord } from '@shared/types/folder'
import { getBlobId } from './blob-identity'
import { commitPersonalFileMutation } from './personal-sync-db'
import { usePersonalSyncStore } from '@renderer/stores/personal-sync'
import { publishPersistedFileItem } from '@renderer/stores/file-explorer'

export interface EditablePresentationRevisionWrite {
  itemId: string
  sourceBlobId: string
  revision: number
  document: EditablePresentationDocument
  catalogName?: string
}

export interface EditablePresentationRevisionResult {
  detached?: FileItemRecord
  revision: number
  mirrorWarnings: Array<'derived-document'>
}

interface EditablePresentationPersistenceDependencies {
  openFileExplorerDB: () => Promise<IDBPDatabase<FileExplorerDBSchema>>
}

const defaultDependencies: EditablePresentationPersistenceDependencies = {
  openFileExplorerDB
}

export async function persistEditablePresentationRevision(
  write: EditablePresentationRevisionWrite,
  overrides: Partial<EditablePresentationPersistenceDependencies> = {}
): Promise<EditablePresentationRevisionResult> {
  const body = serializePortablePresentation(write.document)
  if (await persistDraftRevision(write.itemId, write.document, write.revision, write.catalogName))
    return { revision: write.revision, mirrorWarnings: [], detached: catalog }
  await validatePptxSource(write.document)
  validatePortablePresentation(write.document)
  const dependencies = { ...defaultDependencies, ...overrides }
  const blob = new Blob([body], { type: EDITABLE_PRESENTATION_MIME_TYPE })
  const db = await dependencies.openFileExplorerDB()
  const personalNode = await db.get('personal-sync-nodes', write.itemId)
  if (personalNode) {
    const item = await db.get('folder-items', write.itemId)
    if (!item || !isFileItem(item)) throw new Error('Personal presentation catalog item is missing')
    if (
      item.personalOwnerId !== personalNode.ownerId ||
      usePersonalSyncStore.getState().activeOwnerId !== personalNode.ownerId ||
      getBlobId(item) !== write.sourceBlobId
    )
      throw new Error('The personal presentation changed. Reopen the document.')
    const source = await db.get('file-blobs', write.sourceBlobId)
    if (!source || write.revision <= (source.revision ?? 0)) {
      throw new Error('Personal presentation source is missing or revision is stale')
    }
    const snapshotId = crypto.randomUUID()
    const catalog = {
      ...item,
      personalOwnerId: personalNode.ownerId,
      name: write.catalogName ?? item.name,
      url: `blob:${snapshotId}`,
      size: blob.size
    }
    await commitPersonalFileMutation(
      {
        ownerId: personalNode.ownerId,
        nodeId: item.id,
        remoteId: personalNode.remoteId,
        operationId: crypto.randomUUID(),
        localRevision: personalNode.localRevision + 1,
        contentRevision: write.revision,
        mutation: { type: 'replace-content' },
        catalog
      },
      new File([body], catalog.name, { type: EDITABLE_PRESENTATION_MIME_TYPE })
    )
    if (usePersonalSyncStore.getState().activeOwnerId === personalNode.ownerId) {
      publishPersistedFileItem(catalog)
      usePersonalSyncStore.setState({ syncStatus: 'pending', errorCode: null })
      window.dispatchEvent(new CustomEvent('hhc:personal-sync', { detail: personalNode.ownerId }))
    }
    return { revision: write.revision, mirrorWarnings: [], detached: catalog }
  }
  const tx = db.transaction(
    ['file-blobs', 'folder-items', 'folder-records', 'resource-cleanup-journal'],
    'readwrite'
  )
  const sourceStore = tx.objectStore('file-blobs')
  const catalogStore = tx.objectStore('folder-items')
  const [source, item] = await Promise.all([
    sourceStore.get(write.sourceBlobId),
    catalogStore.get(write.itemId)
  ])
  if (!source) {
    tx.abort()
    await tx.done.catch(() => undefined)
    throw new Error(`Editable presentation source is missing: ${write.sourceBlobId}`)
  }
  if (!item || !isFileItem(item)) {
    tx.abort()
    await tx.done.catch(() => undefined)
    throw new Error(`Editable presentation catalog item is missing: ${write.itemId}`)
  }
  try {
    if (
      item.deletedAt ||
      item.sharedRecipientId ||
      item.personalOwnerId ||
      getBlobId(item) !== source.id
    )
      throw new Error('The presentation source changed. Reopen the document.')
    assertWritablePresentationFolder(item.parentId, await tx.objectStore('folder-records').getAll())
  } catch (error) {
    tx.abort()
    await tx.done.catch(() => undefined)
    throw error
  }
  const storedRevision = source.revision ?? 0
  if (write.revision <= storedRevision) {
    tx.abort()
    await tx.done.catch(() => undefined)
    throw new Error(
      `Presentation revision ${write.revision} is not newer than persisted revision ${storedRevision}`
    )
  }

  // Old copies may share bytes. Never overwrite another document or leave native bytes authoritative.
  const shared = (source.refCount ?? 1) > 1
  const detach = shared || source.storage === 'native-fs'
  const id = detach ? crypto.randomUUID() : source.id
  const updated = {
    ...item,
    url: 'blob:' + id,
    name: write.catalogName ?? item.name,
    size: blob.size
  }
  const cleanup =
    detach && !shared
      ? createResourceCleanupRecord({
          blobId: source.id,
          storage: source.storage,
          deleteNativeFile: true,
          deleteDerivedAssets: true,
          deletePdfPageThumbs: true,
          deleteBlobRecord: true,
          itemThumbnailIds: []
        })
      : null
  const revision = {
    ...source,
    id,
    storage: 'indexed-db' as const,
    refCount: 1,
    blob,
    size: blob.size,
    revision: write.revision
  }
  await Promise.all([
    detach ? sourceStore.add(revision) : sourceStore.put(revision),
    ...(detach ? [sourceStore.put({ ...source, refCount: (source.refCount ?? 1) - 1 })] : []),
    ...(cleanup ? [tx.objectStore('resource-cleanup-journal').put(cleanup)] : []),
    catalogStore.put(updated)
  ])
  await tx.done
  if (detach) publishPersistedFileItem(updated)
  if (cleanup) void retryResourceCleanup(cleanup.id).catch(() => undefined)
  return { revision: write.revision, mirrorWarnings: [], ...(detach ? { detached: updated } : {}) }
}

export async function refreshEditablePresentationThumbnail(
  document: EditablePresentationDocument
): Promise<void> {
  if (await getPresentationDraft(document.id)) return
  const thumbnail = generateEditablePresentationThumbnail(document)
  const item = await (await openFileExplorerDB()).get('folder-items', document.id)
  const sourceBlobId = item && isFileItem(item) ? getBlobId(item) : document.id
  await saveThumbnail(sourceBlobId, thumbnail)
  notifyThumbnailReady(document.id, sourceBlobId)
}
