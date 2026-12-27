import { notifyThumbnailReady } from './thumbnail-events'
import { getBlobId } from './blob-identity'
import { saveThumbnail } from '@renderer/lib/thumbnail-db'
import { enqueueVideoPosterJob } from '@renderer/lib/video-poster-jobs'
import { enqueueCoverThumbnailJob } from '@renderer/lib/cover-thumbnail-jobs'
import { ensurePdfPageJob } from '@renderer/lib/pdf-page-jobs'
import { isWeb } from './env'
import type { FileItemRecord } from '@shared/types/folder'
import { resolveMediaCapability } from './media-capabilities'
import { generateThumbnail } from './thumbnail-generator'
import { openFileExplorerDB } from './file-explorer-db'
import { isPersonalRecordVisible } from '../stores/personal-sync'

export async function prepareFilePreview(item: FileItemRecord, file?: File): Promise<void> {
  const { id, mimeType, name } = item
  const capability = resolveMediaCapability({ mimeType, fileName: name })
  if (
    !capability ||
    (capability.thumbnail === 'none' && capability.kind !== 'video') ||
    item.deletedAt ||
    !item.url.startsWith('blob:')
  )
    return
  const sourceBlobId = getBlobId(item)
  try {
    if (capability.kind === 'video' && !isWeb()) {
      await enqueueVideoPosterJob({ sourceBlobId, itemId: id })
    } else if (capability.kind === 'video' && file) {
      const dataUrl = await generateThumbnail(file, mimeType)
      if (typeof dataUrl === 'string') await saveThumbnail(sourceBlobId, dataUrl)
      notifyThumbnailReady(id, sourceBlobId)
    } else {
      await enqueueCoverThumbnailJob({ sourceBlobId, itemId: id, mimeType })
    }
    if (capability.kind === 'pdf')
      await ensurePdfPageJob({ sourceBlobId, itemId: id, priority: -1 })
  } catch (error) {
    console.warn('[media-enrichment] Failed to enqueue preview', { itemId: id, error })
  }
}

export async function repairMissingPreview(itemId: string, sourceBlobId: string): Promise<void> {
  const db = await openFileExplorerDB()
  const item = await db.get('folder-items', itemId)
  if (
    item?.type !== 'file' ||
    getBlobId(item) !== sourceBlobId ||
    item.deletedAt ||
    !isPersonalRecordVisible(item) ||
    (item.sourceExpiresAt !== undefined && item.sourceExpiresAt <= Date.now()) ||
    !(await db.getKey('file-blobs', sourceBlobId))
  )
    return
  await prepareFilePreview(item)
}
