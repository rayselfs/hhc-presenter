import type { AnyItemRecord, FolderRecord } from '@shared/types/folder'

type Entry = FolderRecord | AnyItemRecord
export type TrashTarget = ReadonlyArray<{
  id: string
  kind: 'file' | 'folder'
  name: string
  parentId: string | null
  createdAt: number
  personalOwnerId?: string
  url?: string
}>

export class TrashTargetChanged extends Error {
  constructor() {
    super('Trash selection changed. Refresh and confirm again.')
  }
}

function identity(record: Entry | undefined): TrashTarget[number] {
  if (
    !record ||
    record.deletedAt ||
    record.sharedRecipientId ||
    ('syncLink' in record && record.syncLink)
  )
    throw new TrashTargetChanged()
  const { id, parentId, createdAt, personalOwnerId } = record
  if ('type' in record && record.type !== 'file') throw new TrashTargetChanged()
  return {
    id,
    parentId,
    createdAt,
    personalOwnerId,
    name: record.name,
    kind: 'type' in record ? 'file' : 'folder',
    url: 'type' in record ? record.url : undefined
  }
}

// Snapshot the complete displayed lineage before any asynchronous confirmation work.
export function captureTrashTarget(
  record: Entry,
  folders: Record<string, FolderRecord>
): TrashTarget {
  const path = [identity(record)]
  const seen = new Set([record.id])
  let id = record.parentId
  while (id) {
    if (seen.has(id)) throw new TrashTargetChanged()
    seen.add(id)
    const folder = identity(folders[id])
    if (
      folder.id !== id ||
      folder.personalOwnerId !== (id === 'file-root' ? undefined : record.personalOwnerId)
    )
      throw new TrashTargetChanged()
    path.push(folder)
    id = folder.parentId
  }
  if (path.length < 2 || path.at(-1)?.id !== 'file-root') throw new TrashTargetChanged()
  return path
}

// The lookup must use the same read-write transaction as the tombstone.
export async function assertTrashTarget(
  expected: TrashTarget,
  record: Entry | undefined,
  getFolder: (id: string) => FolderRecord | undefined | Promise<FolderRecord | undefined>
): Promise<void> {
  let current = record
  for (const entry of expected) {
    const actual = identity(current)
    if (
      actual.id !== entry.id ||
      actual.kind !== entry.kind ||
      actual.name !== entry.name ||
      actual.parentId !== entry.parentId ||
      actual.createdAt !== entry.createdAt ||
      actual.personalOwnerId !== entry.personalOwnerId ||
      actual.url !== entry.url
    )
      throw new TrashTargetChanged()
    current = actual.parentId ? await getFolder(actual.parentId) : undefined
  }
  if (expected.at(-1)?.id !== 'file-root' || current) throw new TrashTargetChanged()
}
