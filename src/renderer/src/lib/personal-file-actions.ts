import type { TrashTarget } from './explorer-trash-target'
import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import type { PersonalSpace } from '@shared/personal-cloud'
import type { HhcAuthAdapter } from '@shared/hhc-auth'
import { assertPersonalUploadPolicy } from './personal-upload-policy'
import { openFileExplorerDB } from './file-explorer-db'
import {
  commitPersonalFileMutation,
  commitPersonalLocalMutation,
  completePersonalPurge,
  preparePersonalPurge
} from './personal-sync-db'
import { resolveUniqueName } from './file-naming'
import { usePersonalSyncStore } from '@renderer/stores/personal-sync'
import i18n from '@renderer/i18n'
import {
  FILE_EXPLORER_ROOT_ID,
  publishPersistedFileItem,
  refreshPersonalCatalog
} from '@renderer/stores/file-explorer'
import { createPersonalCloudProvider } from './personal-cloud-provider'

function activeOwner(): string {
  const ownerId = usePersonalSyncStore.getState().activeOwnerId
  if (!ownerId) throw new Error('Personal account is unavailable')
  return ownerId
}

export async function ensurePersonalLocalSpace(
  ownerId: string,
  space: PersonalSpace,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  if (activeOwner() !== ownerId) throw new Error('Personal account changed')
  const db = await openFileExplorerDB()
  const tx = db.transaction(['personal-sync-state', 'folder-records'], 'readwrite')
  try {
    const state = await tx.objectStore('personal-sync-state').get(ownerId)
    if (state && state.collectionId !== space.id)
      throw new Error('Personal collection identity changed')
    if (!state) {
      const rootId = `personal:${space.id}`
      await tx.objectStore('personal-sync-state').add({
        ownerId,
        collectionId: space.id,
        rootId,
        collectionRevision: 0,
        sequence: 0
      })
      await tx.objectStore('folder-records').add({
        id: rootId,
        personalOwnerId: ownerId,
        name: i18n.t('personalCloud.title'),
        parentId: FILE_EXPLORER_ROOT_ID,
        sortIndex: -1,
        createdAt: Date.now(),
        expiresAt: null
      })
    }
    signal.throwIfAborted()
    if (activeOwner() !== ownerId) throw new Error('Personal account changed')
    await tx.done
    await refreshPersonalCatalog(ownerId)
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* Already aborted. */
    }
    await tx.done.catch(() => undefined)
    throw error
  }
}

async function personalParent(
  parentId: string
): Promise<{ ownerId: string; remoteParentId: string }> {
  const ownerId = activeOwner()
  const db = await openFileExplorerDB()
  const [state, parent] = await Promise.all([
    db.get('personal-sync-state', ownerId),
    db.get('folder-records', parentId)
  ])
  if (!state || !parent || parent.personalOwnerId !== ownerId || parent.deletedAt) {
    throw new Error('Personal destination is unavailable')
  }
  if (parentId === state.rootId) return { ownerId, remoteParentId: '' }
  const node = await db.get('personal-sync-nodes', parentId)
  if (node?.ownerId !== ownerId || node.kind !== 'folder')
    throw new Error('Invalid personal destination')
  return { ownerId, remoteParentId: node.remoteId }
}

async function uniqueName(name: string, parentId: string): Promise<string> {
  const db = await openFileExplorerDB()
  const [folders, items] = await Promise.all([
    db.getAllFromIndex('folder-records', 'by-parent', parentId),
    db.getAllFromIndex('folder-items', 'by-parent', parentId)
  ])
  return resolveUniqueName(
    name.trim().normalize('NFC'),
    [...folders, ...items]
      .filter((entry) => !entry.deletedAt && 'name' in entry)
      .map((entry) => ('name' in entry ? entry.name : ''))
  )
}

async function publish(ownerId: string): Promise<void> {
  if (usePersonalSyncStore.getState().activeOwnerId !== ownerId) return
  await refreshPersonalCatalog(ownerId)
  if (usePersonalSyncStore.getState().activeOwnerId !== ownerId) return
  usePersonalSyncStore.setState({ syncStatus: 'pending', errorCode: null })
  window.dispatchEvent(new CustomEvent('hhc:personal-sync', { detail: ownerId }))
}

export async function createPersonalFolder(name: string, parentId: string): Promise<string> {
  const { ownerId, remoteParentId } = await personalParent(parentId)
  const id = crypto.randomUUID()
  const catalog: FolderRecord = {
    id,
    personalOwnerId: ownerId,
    parentId,
    name: await uniqueName(name, parentId),
    sortIndex: Date.now(),
    createdAt: Date.now(),
    expiresAt: null
  }
  await commitPersonalLocalMutation({
    ownerId,
    nodeId: id,
    remoteId: id,
    localRevision: 1,
    operationId: crypto.randomUUID(),
    catalog,
    mutation: { type: 'create-folder', name: catalog.name, parentId: remoteParentId }
  })
  await publish(ownerId)
  return id
}

export async function createPersonalFile(
  file: File,
  parentId: string,
  mimeType = file.type
): Promise<string> {
  assertPersonalUploadPolicy(file.size, mimeType)
  const { ownerId, remoteParentId } = await personalParent(parentId)
  const id = crypto.randomUUID()
  const catalog: FileItemRecord = {
    id,
    personalOwnerId: ownerId,
    parentId,
    name: await uniqueName(file.name, parentId),
    type: 'file',
    mimeType,
    size: file.size,
    url: `blob:${crypto.randomUUID()}`,
    sortIndex: Date.now(),
    createdAt: Date.now(),
    expiresAt: null
  }
  await commitPersonalFileMutation(
    {
      ownerId,
      nodeId: id,
      remoteId: id,
      localRevision: 1,
      operationId: crypto.randomUUID(),
      catalog,
      mutation: { type: 'create-file', name: catalog.name, parentId: remoteParentId }
    },
    file
  )
  await publish(ownerId)
  return id
}

export async function mutatePersonalNode(
  id: string,
  mutation:
    | { type: 'rename'; name: string }
    | { type: 'move'; parentId: string }
    | { type: 'delete'; expected?: TrashTarget }
    | { type: 'restore'; name?: string },
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  const ownerId = activeOwner()
  const db = await openFileExplorerDB()
  const node = await db.get('personal-sync-nodes', id)
  const state = await db.get('personal-sync-state', ownerId)
  if (!node || !state || node.ownerId !== ownerId) throw new Error('Personal node is unavailable')
  const stored =
    node.kind === 'folder' ? await db.get('folder-records', id) : await db.get('folder-items', id)
  if (!stored || ('type' in stored && stored.type !== 'file'))
    throw new Error('Personal catalog is missing')
  let catalog = stored
  let operation
  switch (mutation.type) {
    case 'rename':
      catalog = { ...stored, name: mutation.name.trim().normalize('NFC') }
      operation = { type: 'rename' as const, name: catalog.name }
      break
    case 'move': {
      const destination = await personalParent(mutation.parentId)
      if (destination.ownerId !== ownerId) throw new Error('Personal account changed')
      catalog = { ...stored, parentId: mutation.parentId }
      operation = { type: 'move' as const, parentId: destination.remoteParentId }
      break
    }
    case 'delete':
      catalog = { ...stored, deletedAt: Date.now(), originalParentId: stored.parentId ?? undefined }
      operation = { type: 'delete' as const }
      break
    case 'restore': {
      const originalParent = stored.parentId
        ? await db.get('folder-records', stored.parentId)
        : undefined
      const parentId =
        originalParent && !originalParent.deletedAt ? originalParent.id : state.rootId
      catalog = {
        ...stored,
        name: mutation.name?.trim().normalize('NFC') ?? stored.name,
        parentId,
        deletedAt: undefined,
        originalParentId: undefined
      }
      operation = { type: 'restore' as const, ...(mutation.name ? { name: catalog.name } : {}) }
      break
    }
  }
  await commitPersonalLocalMutation(
    {
      ownerId,
      nodeId: id,
      remoteId: node.remoteId,
      localRevision: node.localRevision + 1,
      operationId: crypto.randomUUID(),
      catalog,
      mutation: operation,
      trashTarget: mutation.type === 'delete' ? mutation.expected : undefined
    },
    signal
  )
  await publish(ownerId)
}

export class PersonalPurgeIncompleteError extends Error {
  constructor(
    readonly confirmedCount: number,
    readonly unconfirmedIds: string[],
    cause?: unknown
  ) {
    super(cause instanceof Error ? cause.message : 'Personal trash purge was incomplete', { cause })
  }
}

export async function purgePersonalTrash(
  selection: ReadonlyArray<{ id: string; deletedAt?: number }>,
  auth: Pick<HhcAuthAdapter, 'getSession' | 'getAccessToken' | 'refreshAfterUnauthorized'>
): Promise<void> {
  if (!selection.length) return
  const ownerId = activeOwner()
  const api = createPersonalCloudProvider(auth, ownerId)
  const db = await openFileExplorerDB()
  const sorted = [...selection].sort((a, b) => a.id.localeCompare(b.id))
  const keyFor = ({ id, deletedAt }: (typeof sorted)[number]): string => id + '@' + deletedAt
  const state = await db.get('personal-sync-state', ownerId)
  const prior = new Set(state?.confirmedPurgeKeys)
  const pending = sorted.filter((item) => !prior.has(keyFor(item)))
  const confirmed = new Set(sorted.map(keyFor).filter((key) => prior.has(key)))
  const incomplete = (cause?: unknown): PersonalPurgeIncompleteError =>
    new PersonalPurgeIncompleteError(
      confirmed.size,
      sorted.filter((item) => !confirmed.has(keyFor(item))).map((item) => item.id),
      cause
    )
  let requested = false
  try {
    for (let i = 0; i < pending.length; i += 1000) {
      const batch = pending.slice(i, i + 1000)
      const tx = db.transaction(['personal-sync-nodes', 'folder-records', 'folder-items'])
      const itemIds = await Promise.all(
        batch.map(async ({ id, deletedAt }) => {
          const node = await tx.objectStore('personal-sync-nodes').get(id)
          const record =
            node?.kind === 'folder'
              ? await tx.objectStore('folder-records').get(id)
              : await tx.objectStore('folder-items').get(id)
          if (
            !node ||
            node.ownerId !== ownerId ||
            !record ||
            record.personalOwnerId !== ownerId ||
            !deletedAt ||
            record.deletedAt !== deletedAt
          )
            throw new Error('Personal trash selection is unavailable')
          return node.remoteId
        })
      )
      if (new Set(itemIds).size !== itemIds.length)
        throw new Error('Personal trash selection is unavailable')
      const key = batch.map(keyFor).join(',')
      const operationId = await preparePersonalPurge(ownerId, key)
      if ((await auth.getSession())?.userId !== ownerId || activeOwner() !== ownerId)
        throw new Error('Personal trash selection is unavailable')
      requested = true
      const response = await api.purgeTrash({ operationId, itemIds })
      const purged = new Set(response.purgedItemIds)
      batch.forEach((item, index) => {
        if (purged.has(itemIds[index])) confirmed.add(keyFor(item))
      })
      // A definitive response closes this operation. A lost response keeps its ID for replay.
      await completePersonalPurge(
        ownerId,
        key,
        operationId,
        confirmed.size && confirmed.size < sorted.length ? [...confirmed] : undefined
      )
      if (itemIds.some((id) => !purged.has(id))) break
    }
  } catch (error) {
    if (!requested && !confirmed.size) throw error
    if (usePersonalSyncStore.getState().activeOwnerId !== ownerId)
      throw new Error('Personal trash selection is unavailable')
    throw incomplete(error)
  } finally {
    if (requested) window.dispatchEvent(new CustomEvent('hhc:personal-sync', { detail: ownerId }))
  }
  const usage = await api.getUsage().catch(() => undefined)
  if ((await auth.getSession())?.userId !== ownerId || activeOwner() !== ownerId)
    throw new Error('Personal trash selection is unavailable')
  if (usage) usePersonalSyncStore.setState({ usage })
  if (confirmed.size !== sorted.length) throw incomplete()
}

export async function setPersonalFileNotes(id: string, notes: string | undefined): Promise<void> {
  const ownerId = activeOwner()
  const db = await openFileExplorerDB()
  const tx = db.transaction(['personal-sync-nodes', 'folder-items'], 'readwrite')
  try {
    const node = await tx.objectStore('personal-sync-nodes').get(id)
    const item = await tx.objectStore('folder-items').get(id)
    if (node?.ownerId !== ownerId || item?.type !== 'file')
      throw new Error('Personal file is unavailable')
    // File projection notes are local settings; pulls preserve them independently of cloud content.
    const updated = { ...item, notes }
    await tx.objectStore('folder-items').put(updated)
    await tx.done
    if (usePersonalSyncStore.getState().activeOwnerId === ownerId) publishPersistedFileItem(updated)
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* Already completed. */
    }
    await tx.done.catch(() => undefined)
    throw error
  }
}

export async function togglePersonalFolderFavorite(id: string): Promise<void> {
  const ownerId = activeOwner()
  const db = await openFileExplorerDB()
  const tx = db.transaction('folder-records', 'readwrite')
  try {
    const folder = await tx.store.get(id)
    if (!folder || folder.personalOwnerId !== ownerId || folder.deletedAt)
      throw new Error('Personal folder is unavailable')
    await tx.store.put({ ...folder, isFavorited: !folder.isFavorited })
    await tx.done
    await refreshPersonalCatalog(ownerId)
  } catch (error) {
    try {
      tx.abort()
    } catch {
      /* Already completed. */
    }
    await tx.done.catch(() => undefined)
    throw error
  }
}
