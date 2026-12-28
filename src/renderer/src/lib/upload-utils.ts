import { usePersonalSyncStore } from '@renderer/stores/personal-sync'
import { prepareFilePreview } from './file-previews'
import { PPTX_MIME_TYPE } from './presentation-media'
import { formatPptxCompatibilityError } from './pptx-compatibility-message'
import { assertEditablePptxPackage, canKeepOriginalPptx } from './pptx-compatibility'
import { useMediaImportStore } from '@renderer/stores/media-import'
import { openFileExplorerDB } from './file-explorer-db'
import { assertPersonalUploadPolicy, PersonalUploadPolicyError } from './personal-upload-policy'
import { toast } from '@heroui/react/toast'
import {
  addFileItemToStore,
  createExplorerFolder,
  useFileExplorerStore
} from '@renderer/stores/file-explorer'
import { yieldToMain } from '@renderer/lib/thumbnail-generator'
import { isWeb } from '@renderer/lib/env'
import {
  canGenerateMediaThumbnail,
  resolveMediaCapability,
  type MediaPlatform
} from '@renderer/lib/media-capabilities'
import { classifyMediaImport, type MediaImportDecision } from '@renderer/lib/media-import-policy'
import { resolveUniqueName } from '@renderer/lib/file-naming'
import { MAX_FILE_SIZE_WEB } from '@renderer/lib/media-limits'
import { isIgnoredSystemFile } from '@shared/file-ignore-policy'
import i18n from '@renderer/i18n'

export { MAX_FILE_SIZE_WEB }

export function reportUploadError(name: string, error: unknown): void {
  const reason =
    error instanceof PersonalUploadPolicyError
      ? i18n.t(`personalCloud.uploadErrors.${error.code}`)
      : formatPptxCompatibilityError(error)
  toast.danger(i18n.t('fileExplorer.uploadFailed', { name, reason }))
}

export async function importFromFileInput(
  input: HTMLInputElement,
  readOnly: boolean,
  upload: (files: File[]) => Promise<number>
): Promise<void> {
  const session = activeImportBatches
  const files = Array.from(input.files ?? [])
  try {
    if (!readOnly && files.length) await upload(files)
  } catch (error) {
    if (session === activeImportBatches)
      reportUploadError(files.map((file) => file.name).join(', '), error)
  } finally {
    input.value = ''
  }
}

type AcceptedMediaImportDecision = Extract<MediaImportDecision, { action: 'accept' }>

export interface UploadCandidate {
  file: File
  classification: AcceptedMediaImportDecision
}

interface UploadDestination extends UploadCandidate {
  parentId: string
  keepOriginal?: boolean
}

interface FailedUploadDestination extends UploadDestination {
  canKeepOriginal?: true
}

function createSemaphore(limit: number): { acquire(): Promise<() => void> } {
  let active = 0
  const queue: Array<() => void> = []
  return {
    acquire(): Promise<() => void> {
      return new Promise((resolve) => {
        const tryAcquire = (): void => {
          if (active < limit) {
            active++
            resolve(() => {
              active--
              queue.shift()?.()
            })
          } else {
            queue.push(tryAcquire)
          }
        }
        tryAcquire()
      })
    }
  }
}

const UPLOAD_CONCURRENCY = 3
const uploadSemaphore = createSemaphore(UPLOAD_CONCURRENCY)
// One expanded presentation at a time, including across concurrent folder imports.
const pptxSemaphore = createSemaphore(1)

function createRendererBudget(maxWorkMs = 8): { yieldIfNeeded(): Promise<void> } {
  let startedAt = performance.now()
  return {
    async yieldIfNeeded(): Promise<void> {
      if (performance.now() - startedAt < maxWorkMs) return
      await yieldToMain()
      startedAt = performance.now()
    }
  }
}

export function getUploadMediaPlatform(): MediaPlatform {
  return isWeb() ? 'web' : 'electron'
}

async function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = []
  const readBatch = (): Promise<void> =>
    new Promise((resolve, reject) => {
      reader.readEntries((entries) => {
        if (entries.length === 0) {
          resolve()
        } else {
          all.push(...entries)
          readBatch().then(resolve, reject)
        }
      }, reject)
    })
  await readBatch()
  return all
}

async function collectFromEntry(
  entry: FileSystemEntry,
  prefix = '',
  budget = createRendererBudget()
): Promise<{ file: File; relativePath: string }[]> {
  await budget.yieldIfNeeded()
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      ;(entry as FileSystemFileEntry).file(resolve, reject)
    })
    return [{ file, relativePath: prefix ? `${prefix}/${entry.name}` : entry.name }]
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    const children = await readAllEntries(reader)
    const newPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
    const nested: { file: File; relativePath: string }[] = []
    for (const child of children) {
      nested.push(...(await collectFromEntry(child, newPrefix, budget)))
    }
    return nested
  }
  return []
}

export function canGenerateThumbnail(mimeType: string, fileName?: string): boolean {
  return canGenerateMediaThumbnail(resolveMediaCapability({ mimeType, fileName }))
}

async function hasWebStorageCapacity(files: File[]): Promise<boolean> {
  if (!isWeb() || !navigator.storage?.estimate) return true

  try {
    const { quota, usage } = await navigator.storage.estimate()
    if (quota === undefined) return true
    const available = Math.max(0, quota - (usage ?? 0))
    return files.reduce((total, file) => total + file.size, 0) <= available
  } catch {
    return true
  }
}

async function prepareUploadCandidates(
  files: File[],
  parentId?: string
): Promise<UploadCandidate[]> {
  const session = activeImportBatches
  const personal = parentId
    ? (await (await openFileExplorerDB()).get('folder-records', parentId))?.personalOwnerId
    : undefined
  const candidates: UploadCandidate[] = []
  const platform = getUploadMediaPlatform()
  const budget = createRendererBudget()
  let unsupportedCount = 0
  for (const file of files) {
    await budget.yieldIfNeeded()
    if (session !== activeImportBatches) return []
    if (isIgnoredSystemFile(file)) continue
    const classification = classifyMediaImport(file, platform)
    if (classification.action === 'skip') {
      if (classification.reason === 'app-unsupported') {
        if (file.name.toLowerCase().endsWith('.ppt'))
          toast.warning(i18n.t('fileExplorer.importProgress.legacyPpt', { name: file.name }))
        else unsupportedCount++
      }
      continue
    }
    if (classification.action === 'platform-unsupported') {
      if (file.name.toLowerCase().endsWith('.ppt'))
        toast.warning(i18n.t('fileExplorer.importProgress.legacyPpt', { name: file.name }))
      else unsupportedCount++
      continue
    }
    if (personal) {
      try {
        assertPersonalUploadPolicy(file.size, classification.mimeType)
      } catch (error) {
        reportUploadError(file.name, error)
        continue
      }
    }
    if (isWeb() && file.size > MAX_FILE_SIZE_WEB) {
      toast.danger(i18n.t('fileExplorer.uploadFileTooLarge', { name: file.name }))
      continue
    }
    candidates.push({ file, classification })
  }

  if (unsupportedCount > 0) {
    toast.warning(i18n.t('fileExplorer.uploadSkippedUnsupported', { count: unsupportedCount }))
  }

  if (!(await hasWebStorageCapacity(candidates.map((candidate) => candidate.file)))) {
    toast.danger(i18n.t('fileExplorer.uploadInsufficientBrowserStorage'))
    return []
  }
  return candidates
}

let failedImports: FailedUploadDestination[] = []
let activeImportBatches = new Set<string>()

// Keep pending callbacks and retryable File handles within the same account session.
usePersonalSyncStore.subscribe((state, previous) => {
  if (
    state.activeOwnerId === previous.activeOwnerId &&
    state.sessionUserId === previous.sessionUserId
  )
    return
  activeImportBatches = new Set()
  failedImports = []
  useMediaImportStore.setState(useMediaImportStore.getInitialState())
})

export function dismissImportResults(): void {
  if (useMediaImportStore.getState().running) return
  failedImports = []
  useMediaImportStore.getState().dismiss()
}

export async function retryFailedImports(keepOriginalPptx = false): Promise<number> {
  if (useMediaImportStore.getState().running) return 0
  const destinations = failedImports.map((destination) => ({
    ...destination,
    keepOriginal: destination.keepOriginal || (keepOriginalPptx && destination.canKeepOriginal)
  }))
  return uploadPreparedFiles(destinations)
}

async function uploadPreparedFiles(destinations: UploadDestination[]): Promise<number> {
  if (!destinations.length) return 0
  const session = activeImportBatches
  const fingerprint = JSON.stringify(
    destinations
      .map(({ file, parentId }) => [parentId, file.name, file.size, file.lastModified, file.type])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  )
  if (activeImportBatches.has(fingerprint)) {
    toast.warning(i18n.t('fileExplorer.importProgress.busy'))
    return 0
  }
  const folders = useFileExplorerStore.getState().folders
  const destinationNames = [
    ...new Set(
      destinations.map(({ parentId }) => {
        const parts: string[] = []
        const seen = new Set<string>()
        let id: string | null = parentId
        while (id && folders?.[id] && !seen.has(id)) {
          seen.add(id)
          parts.unshift(folders[id].name)
          id = folders[id].parentId
        }
        return parts.join(' / ') || i18n.t('nav.files')
      })
    )
  ]
  const firstBatch = activeImportBatches.size === 0
  activeImportBatches.add(fingerprint)
  if (firstBatch) {
    failedImports = []
    useMediaImportStore.setState({
      running: true,
      cancelRequested: false,
      total: destinations.length,
      completed: 0,
      succeeded: 0,
      originalsKept: 0,
      currentNames: [],
      destinationNames,
      failures: []
    })
  } else {
    useMediaImportStore.setState((state) => ({
      total: state.total + destinations.length,
      destinationNames: [...new Set([...state.destinationNames, ...destinationNames])]
    }))
  }
  let uploadedCount = 0
  let nextIndex = 0
  const uploadNext = async (): Promise<void> => {
    while (nextIndex < destinations.length && !useMediaImportStore.getState().cancelRequested) {
      const { file, classification, parentId, keepOriginal } = destinations[nextIndex++]
      const release = await uploadSemaphore.acquire()
      const releasePptx =
        classification.mimeType === PPTX_MIME_TYPE ? await pptxSemaphore.acquire() : undefined
      if (session !== activeImportBatches || useMediaImportStore.getState().cancelRequested) {
        releasePptx?.()
        release()
        break
      }
      useMediaImportStore.setState((state) => ({
        currentNames: [...state.currentNames, file.name]
      }))
      let id: string | undefined
      try {
        if (classification.mimeType === PPTX_MIME_TYPE && keepOriginal) {
          // Recheck before committing bytes, even when the editable conversion has failed.
          await assertEditablePptxPackage(await file.arrayBuffer())
          if (session !== activeImportBatches) return
          id = await addFileItemToStore(file, parentId, classification.mimeType)
        } else if (classification.mimeType === PPTX_MIME_TYPE) {
          const { importEditablePptx } = await import('./pptx-import')
          if (session !== activeImportBatches) return
          id = (await importEditablePptx(file, parentId)).id
        } else id = await addFileItemToStore(file, parentId, classification.mimeType)
        if (session !== activeImportBatches) return
        uploadedCount++
        useMediaImportStore.setState((state) => ({
          succeeded: state.succeeded + 1,
          originalsKept: state.originalsKept + (keepOriginal ? 1 : 0)
        }))
      } catch (error) {
        if (session !== activeImportBatches) return
        const canKeepOriginal =
          classification.mimeType === PPTX_MIME_TYPE && !keepOriginal && canKeepOriginalPptx(error)
        failedImports.push({
          file,
          classification,
          parentId,
          keepOriginal,
          ...(canKeepOriginal ? { canKeepOriginal: true } : {})
        })
        const reason = formatPptxCompatibilityError(error)
        useMediaImportStore.setState((state) => ({
          failures: [
            ...state.failures,
            { name: file.name, reason, ...(canKeepOriginal ? { canKeepOriginal: true } : {}) }
          ]
        }))
      } finally {
        if (session === activeImportBatches)
          useMediaImportStore.setState((state) => {
            const names = [...state.currentNames]
            names.splice(names.indexOf(file.name), 1)
            return { completed: state.completed + 1, currentNames: names }
          })
        releasePptx?.()
        release()
      }
      await yieldToMain()
      if (id && (classification.mimeType !== PPTX_MIME_TYPE || keepOriginal)) {
        try {
          const item = await (await openFileExplorerDB()).get('folder-items', id)
          if (item?.type === 'file')
            void prepareFilePreview(
              { ...item, name: file.name, mimeType: classification.mimeType },
              file
            )
        } catch (error) {
          console.warn('[media-enrichment] Failed to read persisted upload', { itemId: id, error })
        }
      }
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, destinations.length) }, uploadNext)
    )
  } finally {
    session.delete(fingerprint)
    if (session === activeImportBatches && session.size === 0)
      useMediaImportStore.setState({ running: false, currentNames: [] })
  }
  return uploadedCount
}

export async function uploadFiles(files: File[], parentId: string): Promise<number> {
  const session = activeImportBatches
  const candidates = await prepareUploadCandidates(files, parentId)
  const destinations: UploadDestination[] = []
  const budget = createRendererBudget()
  for (const candidate of candidates) {
    destinations.push({ ...candidate, parentId })
    await budget.yieldIfNeeded()
  }
  return session === activeImportBatches ? uploadPreparedFiles(destinations) : 0
}

export async function uploadFolderFiles(
  allFiles: File[],
  currentFolderId: string,
  addFolder: (name: string, parentId: string) => string | Promise<string>
): Promise<number> {
  const session = activeImportBatches
  const candidates = await prepareUploadCandidates(allFiles, currentFolderId)
  if (candidates.length === 0) return 0

  const pathToFolderId = new Map<string, string>()
  const usedNamesByParent = new Map<string, Set<string>>()
  const store = useFileExplorerStore.getState()

  function reserveFolderName(parentId: string, requestedName: string): string {
    const usedNames =
      usedNamesByParent.get(parentId) ??
      new Set(store.getChildFolders(parentId).map((folder) => folder.name))
    const uniqueName = resolveUniqueName(requestedName, usedNames)
    usedNames.add(uniqueName)
    usedNamesByParent.set(parentId, usedNames)
    return uniqueName
  }

  for (const { file } of candidates) {
    const parts = file.webkitRelativePath.split('/')
    for (let depth = 1; depth < parts.length; depth++) {
      const folderPath = parts.slice(0, depth).join('/')
      if (!pathToFolderId.has(folderPath)) {
        const parentPath = parts.slice(0, depth - 1).join('/')
        const parentId =
          depth === 1 ? currentFolderId : (pathToFolderId.get(parentPath) ?? currentFolderId)
        if (session !== activeImportBatches) return 0
        const id = await addFolder(reserveFolderName(parentId, parts[depth - 1]), parentId)
        if (!id) throw new Error('Folder creation failed')
        await yieldToMain()
        pathToFolderId.set(folderPath, id)
      }
    }
  }

  const destinations: UploadDestination[] = []
  const budget = createRendererBudget()
  for (const candidate of candidates) {
    const parts = candidate.file.webkitRelativePath.split('/')
    const folderPath = parts.slice(0, parts.length - 1).join('/')
    destinations.push({
      ...candidate,
      parentId: pathToFolderId.get(folderPath) ?? currentFolderId
    })
    await budget.yieldIfNeeded()
  }
  return session === activeImportBatches ? uploadPreparedFiles(destinations) : 0
}

export async function uploadFromDataTransfer(
  items: DataTransferItemList,
  targetFolderId: string
): Promise<number> {
  const session = activeImportBatches
  const entries: FileSystemEntry[] = []
  for (let index = 0; index < items.length; index++) {
    const entry = items[index].webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }

  const filesWithPaths = (await Promise.all(entries.map((entry) => collectFromEntry(entry)))).flat()
  if (session !== activeImportBatches) return 0
  const candidates = await prepareUploadCandidates(
    filesWithPaths.map(({ file }) => file),
    targetFolderId
  )
  if (candidates.length === 0) return 0

  const relativePaths = new Map(
    filesWithPaths.map(({ file, relativePath }) => [file, relativePath])
  )
  const addFolder = createExplorerFolder
  const store = useFileExplorerStore.getState()
  const usedNamesByParent = new Map<string, Set<string>>()

  function reserveFolderName(parentId: string, requestedName: string): string {
    const usedNames =
      usedNamesByParent.get(parentId) ??
      new Set(store.getChildFolders(parentId).map((folder) => folder.name))
    const uniqueName = resolveUniqueName(requestedName, usedNames)
    usedNames.add(uniqueName)
    usedNamesByParent.set(parentId, usedNames)
    return uniqueName
  }

  const pathToFolderId = new Map<string, string>()

  for (const { file } of candidates) {
    const parts = (relativePaths.get(file) ?? file.name).split('/')
    for (let depth = 1; depth < parts.length; depth++) {
      const folderPath = parts.slice(0, depth).join('/')
      if (!pathToFolderId.has(folderPath)) {
        const parentPath = parts.slice(0, depth - 1).join('/')
        const parentId =
          depth === 1 ? targetFolderId : (pathToFolderId.get(parentPath) ?? targetFolderId)
        if (session !== activeImportBatches) return 0
        const id = await addFolder(reserveFolderName(parentId, parts[depth - 1]), parentId)
        if (!id) throw new Error('Folder creation failed')
        await yieldToMain()
        pathToFolderId.set(folderPath, id)
      }
    }
  }

  const destinations: UploadDestination[] = []
  const budget = createRendererBudget()
  for (const candidate of candidates) {
    const parts = (relativePaths.get(candidate.file) ?? candidate.file.name).split('/')
    const folderPath = parts.slice(0, parts.length - 1).join('/')
    destinations.push({
      ...candidate,
      parentId: folderPath ? (pathToFolderId.get(folderPath) ?? targetFolderId) : targetFolderId
    })
    await budget.yieldIfNeeded()
  }
  return session === activeImportBatches ? uploadPreparedFiles(destinations) : 0
}
