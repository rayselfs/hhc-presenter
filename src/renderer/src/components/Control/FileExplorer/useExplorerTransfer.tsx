import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@heroui/react/button'
import { toast } from '@heroui/react/toast'
import { isFileItem } from '@shared/types/folder'
import {
  copyExplorerFile,
  copyExplorerFolder,
  moveExplorerEntry,
  useFileExplorerStore
} from '@renderer/stores/file-explorer'
import { isPersonalRecordVisible, usePersonalSyncStore } from '@renderer/stores/personal-sync'
import { isAccessibleFolder } from '@renderer/lib/file-explorer-search'
import {
  hasNameConflict,
  resolveUniqueFileName,
  resolveUniqueName
} from '@renderer/lib/file-naming'
import { isFolderReadOnlyBySyncLink, isPersonalRootFolder } from '@renderer/lib/sync-readonly'
import type { ClipboardState } from '@renderer/lib/createFolderContextMenu'

interface Transfer {
  source: ClipboardState
  destination: string
  folder: string
  done: number
  active: string | null
  retrySource?: ClipboardState
  failures: { id: string; name: string; reason: string }[]
}

export function useExplorerTransfer(
  clearSelection: () => void,
  setClipboard: React.Dispatch<React.SetStateAction<ClipboardState | null>>
): {
  transfer: (source: ClipboardState, destination: string) => Promise<void>
  progress: React.JSX.Element | null
} {
  const { t } = useTranslation()
  const [batch, setBatch] = useState<Transfer | null>(null)
  const running = useRef<AbortController | null>(null)
  const progressByFolder = useRef<{
    source: ClipboardState
    destination: string
    completed: Map<string, string>
  } | null>(null)
  useEffect(() => {
    const unsubscribe = usePersonalSyncStore.subscribe((state, previous) => {
      if (
        state.activeOwnerId === previous.activeOwnerId &&
        state.lastOwnerId === previous.lastOwnerId
      )
        return
      running.current?.abort()
      progressByFolder.current = null
      setBatch(null)
    })
    return () => {
      unsubscribe()
      running.current?.abort()
    }
  }, [])

  const transfer = useCallback(
    async (
      source: ClipboardState,
      destination: string,
      retryIds = source.itemIds
    ): Promise<void> => {
      if (running.current || !source.itemIds.size) return
      const initial = useFileExplorerStore.getState()
      const parent = initial.folders[destination]
      if (
        !isAccessibleFolder(destination, initial.folders) ||
        parent.sharedRecipientId ||
        !isPersonalRecordVisible(parent) ||
        isFolderReadOnlyBySyncLink(destination, initial.folders)
      ) {
        toast.danger(t('fileExplorer.unavailable'))
        return
      }
      if (initial.getFolderPath(destination).some((entry) => source.itemIds.has(entry.id))) {
        toast.danger(t('fileExplorer.copyIntoSelf'))
        return
      }

      const previous = progressByFolder.current
      const completed =
        previous?.source === source && previous.destination === destination
          ? previous.completed
          : new Map<string, string>()
      const owner = usePersonalSyncStore.getState().activeOwnerId
      const controller = new AbortController()
      running.current = controller
      const result: Transfer = {
        source: { ...source, itemIds: retryIds },
        destination,
        folder: parent.name,
        active: '',
        done: 0,
        failures: []
      }
      const remaining = new Set(source.itemIds)
      setBatch({ ...result })
      try {
        await initial.ensureItemsLoaded(destination)
        for (const id of retryIds) {
          if (controller.signal.aborted) break
          const state = useFileExplorerStore.getState()
          const folder = state.folders[id]
          const item = state.items[id]
          const entry = folder ?? (item && isFileItem(item) ? item : undefined)
          const name = entry?.name ?? t('fileExplorer.unavailable')
          setBatch({ ...result, active: name })
          try {
            const target = state.folders[destination]
            const sourceFolder = folder ? id : item?.parentId
            if (
              !entry ||
              entry.deletedAt ||
              !sourceFolder ||
              entry.sharedRecipientId ||
              !isPersonalRecordVisible(entry) ||
              (folder && isPersonalRootFolder(folder)) ||
              !isAccessibleFolder(sourceFolder, state.folders) ||
              !isAccessibleFolder(destination, state.folders) ||
              target.sharedRecipientId ||
              !isPersonalRecordVisible(target) ||
              state.folders[sourceFolder]?.personalOwnerId !== entry.personalOwnerId ||
              state.folders[sourceFolder]?.sharedRecipientId ||
              (entry.personalOwnerId !== target.personalOwnerId &&
                (source.mode !== 'copy' ||
                  isFolderReadOnlyBySyncLink(sourceFolder, state.folders))) ||
              isFolderReadOnlyBySyncLink(destination, state.folders) ||
              (source.mode === 'cut' && isFolderReadOnlyBySyncLink(sourceFolder, state.folders))
            )
              throw new Error(t('fileExplorer.unavailable'))

            const siblings = folder
              ? state.getChildFolders(destination)
              : state.getItems(destination).filter(isFileItem)
            const names = siblings
              .filter((other) => source.mode === 'copy' || other.id !== id)
              .map((other) => other.name)
            if (source.mode === 'cut') {
              if (hasNameConflict(name, names))
                throw new Error(
                  t(folder ? 'fileExplorer.folderAlreadyExists' : 'fileExplorer.fileAlreadyExists')
                )
              await moveExplorerEntry(folder ? 'folder' : 'file', id, destination)
            } else if (folder) {
              await copyExplorerFolder(id, destination, {
                name: resolveUniqueName(name, names),
                progress: completed,
                signal: controller.signal
              })
            } else if (
              !(await copyExplorerFile(id, destination, {
                name: resolveUniqueFileName(name, names)
              }))
            ) {
              throw new Error(t('fileExplorer.unavailable'))
            }
            result.done++
            remaining.delete(id)
          } catch (error) {
            if (controller.signal.aborted) break
            result.failures = [
              ...result.failures,
              { id, name, reason: error instanceof Error ? error.message : String(error) }
            ]
          }
        }
      } catch {
        toast.danger(t('fileExplorer.catalogError'))
      } finally {
        running.current = null
        const retrySource = { ...source, itemIds: remaining }
        const sameAccount = owner === usePersonalSyncStore.getState().activeOwnerId
        progressByFolder.current =
          sameAccount && remaining.size ? { source: retrySource, destination, completed } : null
        setBatch(sameAccount && remaining.size ? { ...result, retrySource, active: null } : null)
        setClipboard((current) =>
          current !== source
            ? current
            : remaining.size
              ? retrySource
              : source.mode === 'cut'
                ? null
                : current
        )
        if (
          !remaining.size &&
          useFileExplorerStore.getState().currentFolderId === initial.currentFolderId
        )
          clearSelection()
      }
    },
    [clearSelection, setClipboard, t]
  )

  const progress = batch && (
    <section aria-live="polite" className="m-2 rounded-lg border border-border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all">
          {t('fileExplorer.transferSummary', {
            folder: batch.folder,
            total: batch.source.itemIds.size,
            done: batch.done,
            failed: batch.failures.length,
            skipped:
              batch.active === null
                ? batch.source.itemIds.size - batch.done - batch.failures.length
                : 0
          })}
        </span>
        {batch.active !== null ? (
          <>
            <span className="max-w-60 truncate">{batch.active}</span>
            <Button size="sm" variant="secondary" onPress={() => running.current?.abort()}>
              {t('fileExplorer.importProgress.cancel')}
            </Button>
          </>
        ) : (
          <>
            {batch.failures.length > 0 && batch.retrySource && (
              <Button
                size="sm"
                onPress={() =>
                  void transfer(
                    batch.retrySource!,
                    batch.destination,
                    new Set(batch.failures.map((failure) => failure.id))
                  )
                }
              >
                {t('fileExplorer.transferRetry')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onPress={() => setBatch(null)}>
              {t('common.close')}
            </Button>
          </>
        )}
      </div>
      {batch.failures.length > 0 && (
        <ul className="max-h-24 overflow-auto break-all">
          {batch.failures.map(({ id, name, reason }) => (
            <li key={id}>
              {name} · {reason}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
  return { transfer, progress }
}
