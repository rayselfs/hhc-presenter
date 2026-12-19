import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import { classifyFile } from '../media-capabilities'
import { getBlobId } from '../blob-identity'
import { getFileSource, openFileExplorerDB } from '../file-explorer-db'

export type SourceKind = 'pad' | 'song'
const MiB = 1024 * 1024
const valid = (row: FolderRecord | FileItemRecord): boolean =>
  row.deletedAt === undefined &&
  row.personalOwnerId === undefined &&
  row.sharedRecipientId === undefined &&
  (row.expiresAt === null || row.expiresAt > Date.now())

export function localAudio(file: FileItemRecord, folders: Record<string, FolderRecord>): boolean {
  if (
    !valid(file) ||
    file.sourceExpiresAt !== undefined ||
    !file.url.startsWith('blob:') ||
    classifyFile({ name: file.name, type: file.mimeType }).kind !== 'audio'
  )
    return false
  const seen = new Set<string>()
  let id: string | null = file.parentId
  while (id && id !== 'file-root') {
    const parent: FolderRecord | undefined = folders[id]
    if (!parent || seen.has(id) || !valid(parent) || parent.syncLink) return false
    seen.add(id)
    id = parent.parentId
  }
  return id === 'file-root'
}

export async function readLimited(response: Response, limit: number): Promise<Blob> {
  if (!response.ok || !response.body) throw new Error('missing')
  const reader = response.body.getReader()
  const chunks: ArrayBuffer[] = []
  let bytes = 0
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new Error('size')
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) throw new Error('size')
      chunks.push(new Uint8Array(value).buffer)
    }
    return new Blob(chunks, { type: response.headers.get('content-type') ?? '' })
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export interface AssetStamp {
  key: string
  expires: number
}
export async function inspectAudio(id: string): Promise<AssetStamp> {
  const { file, folders, record, blobId } = await lookup(id)
  let expires = file.expiresAt ?? Infinity
  let parent = file.parentId
  while (parent !== 'file-root') {
    const folder = folders[parent]
    expires = Math.min(expires, folder.expiresAt ?? Infinity)
    parent = folder.parentId!
  }
  return {
    key: JSON.stringify([
      blobId,
      record.revision,
      file.size,
      file.createdAt,
      file.mimeType,
      expires
    ]),
    expires
  }
}
async function lookup(id: string): Promise<{
  db: Awaited<ReturnType<typeof openFileExplorerDB>>
  file: FileItemRecord
  folders: Record<string, FolderRecord>
  record: import('../file-explorer-db').FileBlobRecord
  blobId: string
}> {
  const db = await openFileExplorerDB()
  const file = await db.get('folder-items', id)
  if (!file || file.type !== 'file') throw new Error('missing')
  const folders = Object.fromEntries((await db.getAll('folder-records')).map((f) => [f.id, f]))
  if (!localAudio(file, folders)) throw new Error('missing')
  const blobId = getBlobId(file)
  const record = await db.get('file-blobs', blobId)
  if (!record || record.sourceExpiresAt !== undefined) throw new Error('missing')
  return { db, file, folders, record, blobId }
}
export async function loadAudio(id: string, kind: SourceKind, signal: AbortSignal): Promise<Blob> {
  const { db, file, record, blobId } = await lookup(id)
  const limit = (kind === 'pad' ? 16 : 128) * MiB
  if (Math.max(record.size ?? 0, file.size, record.blob?.size ?? 0) > limit) throw new Error('size')
  signal.throwIfAborted()
  const source = await getFileSource(db, blobId, file.mimeType)
  if (!source) throw new Error('missing')
  try {
    // Native media URLs are silent through MediaElementAudioSourceNode in Electron.
    if (record.blob) return record.blob
    return await readLimited(await fetch(source.url, { signal }), limit)
  } finally {
    source.revoke()
  }
}
