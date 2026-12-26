import type { AnyItemRecord, FileItemRecord } from '@shared/types/folder'
import {
  resolveFolderDisplay,
  useFileExplorerStore,
  useFileExplorerSettings,
  useFileExplorerCustomOrder
} from '@renderer/stores/file-explorer'
import { useSettingsStore } from '@renderer/stores/settings'
import { linePhotoDisplayName } from './file-naming'
import { compareByField, type SortableItem } from './file-explorer-sort'
import { groupItemsByDate } from './file-explorer-grouping'
import { getProjectionPlaylist, getPresentableItems } from './presentability'

export function getExplorerProjectionPlaylist(
  items: AnyItemRecord[],
  requestedItem?: FileItemRecord,
  folderId = requestedItem?.parentId ?? items[0]?.parentId
): FileItemRecord[] {
  if (!folderId) return []
  const settings = useFileExplorerSettings.getState()
  const folders = useFileExplorerStore.getState().folders
  const display = resolveFolderDisplay(
    folderId,
    folders,
    settings,
    settings.folderDisplay[folderId]
  )
  const provider = folders[folderId]?.syncLink?.providerType
  const sortPhotoNames =
    display.sortField === 'name' && display.sortDir !== 'none' && provider === 'hhc-line'
  if (display.groupMode !== 'date' && !sortPhotoNames)
    return getProjectionPlaylist(items, requestedItem)
  const timezone = useSettingsStore.getState().timezone
  const customOrder = useFileExplorerCustomOrder.getState().orders[folderId] ?? []
  const positions = new Map(customOrder.map((id, index) => [id, index]))
  const files = getPresentableItems(items)
  const names = new Map<string, string>()
  if (sortPhotoNames) {
    for (const item of files) names.set(item.id, linePhotoDisplayName(item, provider) ?? item.name)
  }
  const sortable = (item: FileItemRecord): SortableItem =>
    names.size ? { name: names.get(item.id)! } : item
  files.sort((a, b) =>
    display.sortDir !== 'none'
      ? compareByField(sortable(a), sortable(b), display.sortField, display.sortDir)
      : (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity) ||
        a.sortIndex - b.sortIndex
  )
  if (display.groupMode !== 'date') return getProjectionPlaylist(files, requestedItem)
  const ordered = groupItemsByDate(files, timezone, display.groupSortDir)
  return getProjectionPlaylist(ordered, requestedItem, undefined, timezone)
}
