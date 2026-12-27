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

export interface Transfer {
  source: ClipboardState
  destination: string
  folder: string
  done: number
  active: string | null
  retrySource?: ClipboardState
  completed: Map<string, string>
  hidden?: boolean
  failures: { id: string; name: string; reason: string }[]
}

interface ExplorerRuntime {
  transfer: Transfer | null
  view: ExplorerView | null
  position?: ExplorerPosition
  clipboard: ClipboardState | null
  setClipboard: (action: React.SetStateAction<ClipboardState | null>) => void
}

export const useExplorerView = create<ExplorerRuntime>((set) => ({
  view: null,
  transfer: null,
  clipboard: null,
  setClipboard: (action) =>
    set((state) => {
      const clipboard = typeof action === 'function' ? action(state.clipboard) : action
      return clipboard === state.clipboard ? state : { clipboard, transfer: null }
    })
}))

usePersonalSyncStore.subscribe((state, previous) => {
  if (state.activeOwnerId !== previous.activeOwnerId || state.lastOwnerId !== previous.lastOwnerId)
    useExplorerView.setState({ view: null, position: undefined, clipboard: null, transfer: null })
})
