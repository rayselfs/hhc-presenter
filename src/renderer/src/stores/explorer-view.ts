import { create } from 'zustand'
import type { ClipboardState } from '@renderer/lib/createFolderContextMenu'
import { usePersonalSyncStore } from './personal-sync'
import type { FileItemRecord } from '@shared/types/folder'

interface ExplorerView {
  folderId: string
  query: string
  visibleIds: string[]
  selectedIds: string[]
  playlist: FileItemRecord[]
  startIndex: number
}

interface ExplorerPosition {
  folderId: string
  query: string
  scrollTop: number
  focusId?: string
  limit: number
}

interface ExplorerRuntime {
  view: ExplorerView | null
  position?: ExplorerPosition
  clipboard: ClipboardState | null
  setClipboard: (action: React.SetStateAction<ClipboardState | null>) => void
}

export const useExplorerView = create<ExplorerRuntime>((set) => ({
  view: null,
  clipboard: null,
  setClipboard: (action) =>
    set((state) => ({
      clipboard: typeof action === 'function' ? action(state.clipboard) : action
    }))
}))

usePersonalSyncStore.subscribe((state, previous) => {
  if (state.activeOwnerId !== previous.activeOwnerId || state.lastOwnerId !== previous.lastOwnerId)
    useExplorerView.setState({ view: null, position: undefined, clipboard: null })
})
