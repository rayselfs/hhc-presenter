import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '@renderer/i18n'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '@renderer/lib/file-explorer-db'
import { useExplorerView } from '@renderer/stores/explorer-view'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { usePersonalSyncStore } from '@renderer/stores/personal-sync'
import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import { useExplorerTransfer } from '../useExplorerTransfer'

const root: FolderRecord = {
  id: 'file-root',
  name: 'Files',
  parentId: null,
  sortIndex: 0,
  createdAt: 1,
  expiresAt: null
}
const source = { ...root, id: 'source', name: 'Photos', parentId: root.id }
const files: FileItemRecord[] = ['first', 'second'].map((id, sortIndex) => ({
  ...source,
  id,
  parentId: source.id,
  name: id + '.png',
  type: 'file',
  size: 1,
  url: 'blob:' + id,
  mimeType: 'image/png',
  sortIndex
}))
const blob = { blob: new Blob(['a']), size: 1, refCount: 1 }
const copy = (): { mode: 'copy'; itemIds: Set<string> } => ({
  mode: 'copy',
  itemIds: new Set([source.id])
})
const clearSelection = vi.fn()

function Explorer(): React.JSX.Element {
  const { transfer, progress } = useExplorerTransfer(clearSelection)
  const clipboard = useExplorerView((state) => state.clipboard)
  return (
    <>
      <button onClick={() => clipboard && void transfer(clipboard, root.id)}>Paste</button>
      {progress}
    </>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  await useFileExplorerStore.getState().flushPersistence()
  await resetFileExplorerDBForTests()
  usePersonalSyncStore.setState({ activeOwnerId: null })
  const db = await openFileExplorerDB()
  for (const folder of [root, source]) await db.put('folder-records', folder)
  for (const file of files) await db.put('folder-items', file)
  await db.put('file-blobs', { ...blob, id: 'first' })
  useFileExplorerStore.setState({
    folders: { [root.id]: root, [source.id]: source },
    items: Object.fromEntries(files.map((file) => [file.id, file])),
    _foldersArray: [root, source],
    _itemsArray: files,
    _childFoldersByParent: { [root.id]: [source] },
    _itemsByParent: { [source.id]: files },
    currentFolderId: root.id,
    loadedParents: new Set([root.id, source.id])
  })
  clearSelection.mockClear()
  useExplorerView.getState().setClipboard(copy())
})

afterEach(() => {
  act(() => {
    useExplorerView.getState().setClipboard(null)
    usePersonalSyncStore.setState({ activeOwnerId: null })
  })
})

it.each(['Paste', 'Retry failed items'])(
  'continues the same partial folder using %s after leaving Files',
  async (action) => {
    const db = await openFileExplorerDB()
    const view = render(<Explorer />)
    await userEvent.click(screen.getByText('Paste'))
    await screen.findByText('Retry failed items')
    const folders = await db.getAll('folder-records')
    expect(folders).toHaveLength(3)
    expect(await db.getAll('folder-items')).toHaveLength(3)
    view.unmount()
    if (action === 'Paste') {
      // A refresh may have evicted the destination's lazy-loaded children.
      useFileExplorerStore.setState({
        items: Object.fromEntries(files.map((file) => [file.id, file])),
        _itemsArray: files,
        _itemsByParent: { [source.id]: files }
      })
    }
    await db.put('file-blobs', { ...blob, id: 'second' })
    render(<Explorer />)
    await userEvent.click(screen.getByText(action))
    await waitFor(() => expect(clearSelection).toHaveBeenCalledTimes(1))
    expect(await db.getAll('folder-records')).toEqual(folders)
    const copies = (await db.getAll('folder-items')).filter((file) => file.parentId !== source.id)
    const destination = folders.find((folder) => ![root.id, source.id].includes(folder.id))
    expect(copies.map((file) => file.parentId)).toEqual([destination?.id, destination?.id])
    expect(copies.map((item) => item.type === 'file' && item.name).sort()).toEqual([
      'first.png',
      'second.png'
    ])
    for (const file of files) expect((await db.get('file-blobs', file.id))?.refCount).toBe(2)
  }
)

it.each(['cancel', 'account', 'clipboard', 'complete'] as const)(
  'handles %s while the copy is pending across navigation',
  async (action) => {
    const db = await openFileExplorerDB()
    await db.put('file-blobs', { ...blob, id: 'second' })
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const load = vi
      .spyOn(useFileExplorerStore.getState(), 'ensureItemsLoaded')
      .mockReturnValueOnce(blocked)
    const view = render(<Explorer />)
    await userEvent.click(screen.getByText('Paste'))
    view.unmount()
    const next = copy()
    if (action === 'account') usePersonalSyncStore.setState({ activeOwnerId: 'bob' })
    if (action === 'clipboard') useExplorerView.getState().setClipboard(next)
    render(<Explorer />)
    if (action === 'cancel') await userEvent.click(screen.getByText('Stop remaining files'))
    await act(async () => {
      release()
      await blocked
    })
    load.mockRestore()
    if (action === 'clipboard') {
      await waitFor(() => expect(useExplorerView.getState().transfer).toBeNull())
      expect(await db.getAll('folder-items')).toHaveLength(4)
      expect(useExplorerView.getState().clipboard).toBe(next)
      expect(clearSelection).not.toHaveBeenCalled()
      return
    }
    if (action === 'complete') {
      await waitFor(() => expect(clearSelection).toHaveBeenCalledTimes(1))
      expect(await db.getAll('folder-records')).toHaveLength(3)
      expect(await db.getAll('folder-items')).toHaveLength(4)
      return
    }
    expect(await db.getAll('folder-records')).toHaveLength(2)
    expect(clearSelection).not.toHaveBeenCalled()
    if (action === 'cancel') {
      await userEvent.click(await screen.findByText('Resume unfinished items'))
      await waitFor(() => expect(clearSelection).toHaveBeenCalledTimes(1))
      expect(await db.getAll('folder-items')).toHaveLength(4)
    } else {
      expect(useExplorerView.getState().transfer).toBeNull()
      expect(useExplorerView.getState().clipboard).toBe(action === 'account' ? null : next)
    }
  }
)

it('finishes the original batch after the clipboard changes following the first commit', async () => {
  const db = await openFileExplorerDB()
  await db.put('file-blobs', { ...blob, id: 'second' })
  const next = copy()
  useExplorerView.getState().setClipboard({ mode: 'copy', itemIds: new Set(['first', 'second']) })
  const stop = useFileExplorerStore.subscribe((state) => {
    if (state._itemsArray.length === 3) {
      stop()
      useExplorerView.getState().setClipboard(next)
    }
  })
  try {
    render(<Explorer />)
    await userEvent.click(screen.getByText('Paste'))
    await waitFor(() => expect(useExplorerView.getState().transfer).toBeNull())
    expect(useExplorerView.getState().clipboard).toBe(next)
    expect(await db.getAll('folder-items')).toHaveLength(4)
    expect(clearSelection).not.toHaveBeenCalled()
  } finally {
    stop()
  }
})
