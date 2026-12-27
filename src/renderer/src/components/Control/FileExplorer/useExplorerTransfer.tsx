import { useCallback } from 'react'
import { useExplorerView, type Transfer } from '@renderer/stores/explorer-view'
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
import { isPersonalRecordVisible } from '@renderer/stores/personal-sync'
import { isAccessibleFolder } from '@renderer/lib/file-explorer-search'
import {
  hasNameConflict,
  resolveUniqueFileName,
  resolveUniqueName
} from '@renderer/lib/file-naming'
import { isFolderReadOnlyBySyncLink, isPersonalRootFolder } from '@renderer/lib/sync-readonly'
import type { ClipboardState } from '@renderer/lib/createFolderContextMenu'

// A running transfer belongs to the account, even after navigation or copying a new selection.
let running: AbortController | null = null
useExplorerView.subscribe((state, previous) => {
  if (previous.transfer && !state.transfer) {
    running?.abort()
    running = null
  }
})

export function useExplorerTransfer(clearSelection: () => void): {
  transfer: (source: ClipboardState, destination: string) => Promise<void>
  progress: React.JSX.Element | null
} {
  const { t } = useTranslation()
  const batch = useExplorerView((state) => (state.transfer?.hidden ? null : state.transfer))

  const transfer = useCallback(
    async (source: ClipboardState, destination: string): Promise<void> => {
      if (running || !source.itemIds.size) return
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

      const { transfer: previous, clipboard: startingClipboard } = useExplorerView.getState()
      const completed =
        previous?.retrySource === source && previous.destination === destination
          ? previous.completed
          : new Map<string, string>()
      const controller = new AbortController()
      running = controller
      const result: Transfer = {
        source,
        completed,
        destination,
        folder: parent.name,
        active: '',
        done: 0,
        failures: []
      }
      const remaining = new Set(source.itemIds)
      useExplorerView.setState({ transfer: { ...result } })
      try {
        await initial.ensureItemsLoaded(destination)
        for (const id of source.itemIds) {
          if (controller.signal.aborted) break
          const state = useFileExplorerStore.getState()
          const folder = state.folders[id]
          const item = state.items[id]
          const entry = folder ?? (item && isFileItem(item) ? item : undefined)
          const name = entry?.name ?? t('fileExplorer.unavailable')
          useExplorerView.setState({ transfer: { ...result, active: name } })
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
        if (!controller.signal.aborted) toast.danger(t('fileExplorer.catalogError'))
      } finally {
        // An account switch supersedes late completions.
        if (running === controller) {
          running = null
          const sameClipboard = startingClipboard === useExplorerView.getState().clipboard
          const retrySource = { ...source, itemIds: remaining }
          useExplorerView.setState(({ clipboard }) => ({
            transfer: remaining.size ? { ...result, retrySource, active: null } : null,
            clipboard:
              clipboard !== source
                ? clipboard
                : remaining.size
                  ? retrySource
                  : source.mode === 'cut'
                    ? null
                    : clipboard
          }))
          if (
            !remaining.size &&
            sameClipboard &&
            useFileExplorerStore.getState().currentFolderId === initial.currentFolderId
          )
            clearSelection()
        }
      }
    },
    [clearSelection, t]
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
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                if (useExplorerView.getState().transfer === batch) running?.abort()
              }}
            >
              {t('fileExplorer.importProgress.cancel')}
            </Button>
          </>
        ) : (
          <>
            {batch.retrySource && (
              <Button
                size="sm"
                onPress={() => {
                  if (batch.retrySource && useExplorerView.getState().transfer === batch)
                    void transfer(batch.retrySource, batch.destination)
                }}
              >
                {t(
                  batch.failures.length === batch.retrySource.itemIds.size
                    ? 'fileExplorer.transferRetry'
                    : 'fileExplorer.transferResume'
                )}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                if (useExplorerView.getState().transfer === batch)
                  useExplorerView.setState({ transfer: { ...batch, hidden: true } })
              }}
            >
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
