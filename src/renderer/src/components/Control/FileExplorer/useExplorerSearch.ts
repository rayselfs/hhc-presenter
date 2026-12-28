import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useExplorerView } from '@renderer/stores/explorer-view'
import { openFileExplorerDB } from '@renderer/lib/file-explorer-db'
import {
  searchAllItems,
  SEARCH_PAGE_SIZE,
  type SearchResult
} from '@renderer/lib/file-explorer-search'
import { compareByField, type SortableItem } from '@renderer/lib/file-explorer-sort'
import { useFileExplorerStore, type SortDir, type SortField } from '@renderer/stores/file-explorer'

export function useExplorerSearch(
  query: string,
  folderId: string,
  field: SortField,
  direction: SortDir
): {
  results: SearchResult[]
  total: number
  loadMore: () => void
  status: 'loading' | 'ready' | 'error'
  retry: () => void
} {
  const { t } = useTranslation()
  const folders = useFileExplorerStore((state) => (query ? state.folders : null))
  const items = useFileExplorerStore((state) => (query ? state._itemsArray : null))
  const folder = folders?.[folderId]
  const ownerId = folder?.personalOwnerId ?? folder?.sharedRecipientId ?? null
  const shared = Boolean(folder?.sharedRecipientId)
  const label = t(
    shared ? 'nav.sharedFiles' : ownerId ? 'nav.cloudFiles' : 'fileExplorer.breadcrumb.root'
  )
  const [limit, setLimit] = useState(SEARCH_PAGE_SIZE)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('ready')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const position = useExplorerView.getState().position
    setLimit(
      position?.folderId === folderId && position.query === query
        ? Math.max(SEARCH_PAGE_SIZE, position.limit)
        : SEARCH_PAGE_SIZE
    )
  }, [query, folderId])

  useEffect(() => {
    if (!query) return
    const state = useFileExplorerStore.getState()
    if (!state._foldersArray.some((entry) => !state.isItemsLoaded(entry.id))) {
      setStatus('ready')
      return
    }
    let active = true
    setStatus('loading')
    async function loadMatches(): Promise<void> {
      const db = await openFileExplorerDB()
      const records = await db.getAll('folder-items')
      if (!active) return
      const catalog = useFileExplorerStore.getState()
      const cold = records.filter((item) => !catalog.isItemsLoaded(item.parentId))
      const matches = searchAllItems(
        query,
        { ...catalog, _itemsArray: cold },
        label,
        ownerId,
        shared,
        Infinity
      )
      const parents = new Set(
        matches.flatMap((match) => (match.kind === 'file' ? [match.item.parentId] : []))
      )
      await Promise.all([...parents].map(catalog.ensureItemsLoaded))
    }
    void loadMatches().then(
      () => {
        if (active) setStatus('ready')
      },
      () => {
        if (active) setStatus('error')
      }
    )
    return () => {
      active = false
    }
  }, [query, folderId, folders, label, ownerId, shared, attempt])

  const matches = useMemo(() => {
    if (!items || !folders) return []
    const found = searchAllItems(
      query,
      useFileExplorerStore.getState(),
      label,
      ownerId,
      shared,
      Infinity
    )
    const sortable = (result: SearchResult): SortableItem =>
      result.kind === 'file'
        ? result.displayName
          ? { ...result.item, name: result.displayName }
          : result.item
        : { ...result.folder, isFolder: true }
    return found.sort(
      (a, b) =>
        compareByField(
          sortable(a),
          sortable(b),
          direction === 'none' ? 'name' : field,
          direction === 'none' ? 'asc' : direction
        ) || a.folderPath.localeCompare(b.folderPath)
    )
  }, [items, query, folders, label, ownerId, shared, field, direction])
  return {
    results: useMemo(() => matches.slice(0, limit), [matches, limit]),
    total: matches.length,
    loadMore: () => setLimit((value) => value + SEARCH_PAGE_SIZE),
    status,
    retry: () => setAttempt((value) => value + 1)
  }
}
