import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createJSONStorage } from 'zustand/middleware'

const lazyLocalStorage = vi.hoisted(() => ({
  getItem: (name: string) => localStorage.getItem(name),
  setItem: (name: string, value: string) => localStorage.setItem(name, value),
  removeItem: (name: string) => localStorage.removeItem(name)
}))

vi.mock('@renderer/lib/persist-storage', () => ({
  hhcPersistStorage: createJSONStorage(() => lazyLocalStorage),
  createKey: (name: string) => `hhc-${name}`
}))

const mockFetchVersions = vi.fn()
const mockFetchContent = vi.fn()

vi.mock('@renderer/lib/bible-api', () => ({
  createBibleApiAdapter: () => ({
    fetchVersions: mockFetchVersions,
    fetchContent: mockFetchContent
  })
}))

const mockLoadBibleContent = vi.fn()
const mockSaveBibleContent = vi.fn()
const mockLoadBibleVersionMeta = vi.fn()

vi.mock('@renderer/lib/bible-db', () => ({
  loadBibleContent: (...args: unknown[]) => mockLoadBibleContent(...args),
  saveBibleContent: (...args: unknown[]) => mockSaveBibleContent(...args),
  loadBibleVersionMeta: (...args: unknown[]) => mockLoadBibleVersionMeta(...args),
  saveFolderTree: vi.fn(),
  loadFolderTree: vi.fn()
}))

import { useBibleStore } from '@renderer/stores/bible'
import { useBibleSettingsStore } from '@renderer/stores/bible-settings'
import type { BibleBook, BibleVersion } from '@shared/types/bible'

const VERSION_1: BibleVersion = {
  id: 1,
  code: 'KJV',
  name: 'King James',
  updatedAt: 1765861998,
  locale: 'en'
}

const makeBook = (number: number, chapterCount = 2, verseCount = 3): BibleBook => ({
  number,
  code: `B${number}`,
  name: `Book ${number}`,
  abbreviation: `B${number}`,
  chapters: Array.from({ length: chapterCount }, (_, ci) => ({
    number: ci + 1,
    verses: Array.from({ length: verseCount }, (_, vi_) => ({
      id: number * 1000 + (ci + 1) * 100 + (vi_ + 1),
      number: vi_ + 1,
      text: `Verse text ${vi_ + 1}`
    }))
  }))
})

const INITIAL_STATE = {
  versions: [],
  content: new Map(),
  currentPassage: { bookNumber: 1, chapter: 1, verse: 1 },
  isLoading: false,
  loadingProgress: null,
  error: null,
  isInitialized: false
}

beforeEach(() => {
  useBibleStore.setState(INITIAL_STATE)
  useBibleSettingsStore.setState({ fontSize: 90, selectedVersionId: 0 })
  mockFetchVersions.mockReset()
  mockFetchContent.mockReset()
  mockLoadBibleContent.mockReset()
  mockSaveBibleContent.mockReset()
  mockLoadBibleVersionMeta.mockReset()
  mockLoadBibleContent.mockResolvedValue(undefined)
  mockLoadBibleVersionMeta.mockResolvedValue(undefined)
  mockSaveBibleContent.mockResolvedValue(undefined)
})

describe('initial state', () => {
  it('starts with correct defaults', () => {
    const s = useBibleStore.getState()
    expect(s.versions).toEqual([])
    expect(s.content.size).toBe(0)
    expect(s.currentPassage).toEqual({ bookNumber: 1, chapter: 1, verse: 1 })
    expect(s.isLoading).toBe(false)
    expect(s.error).toBeNull()
    expect(s.isInitialized).toBe(false)
  })
})

describe('initialize()', () => {
  it('sets isInitialized to true on success', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockResolvedValue([makeBook(1)])

    await useBibleStore.getState().initialize()

    expect(useBibleStore.getState().isInitialized).toBe(true)
    expect(useBibleStore.getState().isLoading).toBe(false)
  })

  it('uses cached versions when available', async () => {
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockLoadBibleVersionMeta.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue([makeBook(1)])

    await useBibleStore.getState().initialize()

    expect(mockFetchVersions).toHaveBeenCalledTimes(1)
    expect(useBibleStore.getState().versions).toEqual([VERSION_1])
  })

  it('fetches versions from API when cache is empty', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockResolvedValue([makeBook(1)])

    await useBibleStore.getState().initialize()

    expect(mockFetchVersions).toHaveBeenCalledTimes(1)
    expect(mockSaveBibleContent).toHaveBeenCalledWith(VERSION_1, [makeBook(1)])
  })

  it('sets error state when API throws', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockRejectedValue(new Error('Network failure'))

    await useBibleStore.getState().initialize()

    const s = useBibleStore.getState()
    expect(s.error).toBe('offline-no-cache')
    expect(s.isOffline).toBe(true)
    expect(s.isLoading).toBe(false)
    expect(s.isInitialized).toBe(false)
  })

  it('is a no-op when already loading', async () => {
    useBibleStore.setState({ isLoading: true })
    await useBibleStore.getState().initialize()
    expect(mockFetchVersions).not.toHaveBeenCalled()
    expect(mockLoadBibleVersionMeta).not.toHaveBeenCalled()
  })

  it('handles empty versions list gracefully', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([])

    await useBibleStore.getState().initialize()

    const s = useBibleStore.getState()
    expect(s.isInitialized).toBe(true)
    expect(s.isLoading).toBe(false)
  })

  it('sets selectedVersionId in settings store when empty (bug fix #6)', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockResolvedValue([makeBook(1)])
    useBibleSettingsStore.setState({ fontSize: 90, selectedVersionId: 0 })

    await useBibleStore.getState().initialize()

    expect(useBibleSettingsStore.getState().selectedVersionId).toBe(1)
  })

  it.each([
    [2, 2],
    [99, 1]
  ])('selects an available translation for saved preference %i', async (saved, expected) => {
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([VERSION_1, { ...VERSION_1, id: 2 }])
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockResolvedValue([makeBook(1)])
    useBibleSettingsStore.setState({ fontSize: 90, selectedVersionId: saved })

    await useBibleStore.getState().initialize()

    expect(useBibleSettingsStore.getState().selectedVersionId).toBe(expected)
  })
})

describe('fetchVersionContent() — cache strategy', () => {
  it('uses cached DB content when available (cache hit)', async () => {
    const book = makeBook(1)
    mockLoadBibleContent.mockResolvedValue([book])

    await useBibleStore.getState().fetchVersionContent(1)

    expect(mockFetchContent).not.toHaveBeenCalled()
    expect(useBibleStore.getState().content.get(1)).toEqual([book])
  })

  it('fetches from API when DB cache is empty (cache miss)', async () => {
    useBibleStore.setState({ versions: [VERSION_1] })
    const book = makeBook(1)
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockResolvedValue([book])

    await useBibleStore.getState().fetchVersionContent(1)

    expect(mockFetchContent).toHaveBeenCalledWith(1)
    expect(mockSaveBibleContent).toHaveBeenCalledWith(VERSION_1, [book])
    expect(useBibleStore.getState().content.get(1)).toEqual([book])
  })

  it('skips fetch when content already in memory', async () => {
    const book = makeBook(1)
    const existingContent = new Map([[1, [book]]])
    useBibleStore.setState({ content: existingContent })

    await useBibleStore.getState().fetchVersionContent(1)

    expect(mockLoadBibleContent).not.toHaveBeenCalled()
    expect(mockFetchContent).not.toHaveBeenCalled()
  })

  it('sets error when fetch fails', async () => {
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockRejectedValue(new Error('API down'))

    await useBibleStore.getState().fetchVersionContent(1)

    const s = useBibleStore.getState()
    expect(s.error).toBe('API down')
    expect(s.isLoading).toBe(false)
  })
})

describe('request deduplication', () => {
  it('does not start a second fetch when one is in-flight', async () => {
    let resolveFirst!: (v: BibleBook[]) => void
    const firstFetch = new Promise<BibleBook[]>((resolve) => {
      resolveFirst = resolve
    })
    mockLoadBibleContent.mockResolvedValue(undefined)
    mockFetchContent.mockReturnValueOnce(firstFetch)

    const p1 = useBibleStore.getState().fetchVersionContent(1)
    const p2 = useBibleStore.getState().fetchVersionContent(1)

    resolveFirst([makeBook(1)])
    await Promise.all([p1, p2])

    expect(mockFetchContent).toHaveBeenCalledTimes(1)
  })
})

describe('navigateTo()', () => {
  it('updates currentPassage', () => {
    useBibleStore.getState().navigateTo({ bookNumber: 3, chapter: 2, verse: 5 })
    expect(useBibleStore.getState().currentPassage).toEqual({ bookNumber: 3, chapter: 2, verse: 5 })
  })
})

describe('nextChapter()', () => {
  it('advances to next chapter within same book', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 1, chapter: 1, verse: 1 } })
    useBibleStore.getState().nextChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({ bookNumber: 1, chapter: 2, verse: 1 })
  })

  it('advances to first chapter of next book at book boundary', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 1, chapter: 50, verse: 1 } })
    useBibleStore.getState().nextChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({ bookNumber: 2, chapter: 1, verse: 1 })
  })

  it('does nothing at the last chapter of last book', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 66, chapter: 22, verse: 1 } })
    useBibleStore.getState().nextChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({
      bookNumber: 66,
      chapter: 22,
      verse: 1
    })
  })
})

describe('prevChapter()', () => {
  it('goes back one chapter within same book', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 1, chapter: 3, verse: 1 } })
    useBibleStore.getState().prevChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({ bookNumber: 1, chapter: 2, verse: 1 })
  })

  it('goes to last chapter of previous book at chapter 1', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 2, chapter: 1, verse: 1 } })
    useBibleStore.getState().prevChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({
      bookNumber: 1,
      chapter: 50,
      verse: 1
    })
  })

  it('does nothing at book 1 chapter 1', () => {
    useBibleStore.setState({ currentPassage: { bookNumber: 1, chapter: 1, verse: 1 } })
    useBibleStore.getState().prevChapter()
    expect(useBibleStore.getState().currentPassage).toEqual({ bookNumber: 1, chapter: 1, verse: 1 })
  })
})

describe('retry()', () => {
  it('resets error and re-initializes', async () => {
    useBibleStore.setState({ error: 'old error', isInitialized: true })
    mockLoadBibleVersionMeta.mockResolvedValue(undefined)
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockFetchContent.mockResolvedValue([makeBook(1)])

    await useBibleStore.getState().retry()

    const s = useBibleStore.getState()
    expect(s.error).toBeNull()
    expect(s.isInitialized).toBe(true)
  })
})

describe('getCurrentBook() / getCurrentChapter() / getCurrentVerses()', () => {
  it('returns undefined when no content is loaded', () => {
    expect(useBibleStore.getState().getCurrentBook()).toBeUndefined()
    expect(useBibleStore.getState().getCurrentChapter()).toBeUndefined()
    expect(useBibleStore.getState().getCurrentVerses()).toEqual([])
  })

  it('returns correct book/chapter/verses when content is loaded', () => {
    const book = makeBook(1, 3, 5)
    useBibleSettingsStore.setState({ selectedVersionId: 1 })
    useBibleStore.setState({
      versions: [VERSION_1],
      content: new Map([[1, [book]]]),
      currentPassage: { bookNumber: 1, chapter: 2, verse: 1 }
    })

    expect(useBibleStore.getState().getCurrentBook()).toEqual(book)
    expect(useBibleStore.getState().getCurrentChapter()).toEqual(book.chapters[1])
    expect(useBibleStore.getState().getCurrentVerses()).toEqual(book.chapters[1].verses)
  })
})

describe('local-first startup', () => {
  const second = { ...VERSION_1, id: 2, code: 'second' }
  const old = [makeBook(1)]
  const updated = { ...VERSION_1, updatedAt: VERSION_1.updatedAt + 1 }

  it('publishes the selected local translation before the catalogue or another local read finishes', async () => {
    const remote = Promise.withResolvers<BibleVersion[]>()
    const slower = Promise.withResolvers<BibleBook[]>()
    useBibleSettingsStore.setState({ selectedVersionId: 2 })
    mockLoadBibleVersionMeta.mockResolvedValue([VERSION_1, second])
    mockLoadBibleContent.mockImplementation((id) => (id === 2 ? old : slower.promise))
    mockFetchVersions.mockReturnValue(remote.promise)
    const request = useBibleStore.getState().initialize()
    try {
      await vi.waitFor(() => expect(useBibleStore.getState().isInitialized).toBe(true))
      expect(useBibleStore.getState().isLoading).toBe(false)
      expect(useBibleStore.getState().getCurrentBook()).toEqual(old[0])
      expect(useBibleSettingsStore.getState().selectedVersionId).toBe(2)
    } finally {
      slower.resolve([makeBook(2)])
      remote.resolve([VERSION_1, second])
      await request
    }
    expect(mockFetchContent).not.toHaveBeenCalled()
    expect(useBibleStore.getState().content.size).toBe(2)
  })

  it('refreshes legacy text once even with equal catalogue timestamps', async () => {
    const fresh = [makeBook(2)]
    mockLoadBibleVersionMeta.mockResolvedValue([{ ...VERSION_1, needsRefresh: true }])
    mockLoadBibleContent.mockResolvedValue(old)
    mockFetchVersions.mockResolvedValue([VERSION_1])
    mockFetchContent.mockResolvedValue(fresh)
    await useBibleStore.getState().initialize()
    expect(mockFetchContent).toHaveBeenCalledExactlyOnceWith(VERSION_1.id)
    expect(mockSaveBibleContent).toHaveBeenCalledWith(VERSION_1, fresh)
    expect(useBibleStore.getState().versions[0].updatedAt).toBe(0)
    expect(useBibleStore.getState().content.get(1)).toBe(old)
  })

  it('does not mark old content as updated when a refresh fails', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue(old)
    mockFetchVersions.mockResolvedValue([updated])
    mockFetchContent.mockRejectedValue(new Error('interrupted'))
    await useBibleStore.getState().initialize()
    expect(useBibleStore.getState().versions).toEqual([VERSION_1])
    expect(useBibleStore.getState().content.get(1)).toEqual(old)
    expect(mockSaveBibleContent).not.toHaveBeenCalled()
  })

  it('stages a newer edition without changing an active reading or its search revision', async () => {
    const next = [makeBook(2)]
    mockLoadBibleVersionMeta.mockResolvedValue([VERSION_1])
    mockLoadBibleContent.mockResolvedValue(old)
    mockFetchVersions.mockResolvedValue([updated])
    mockFetchContent.mockResolvedValue(next)
    await useBibleStore.getState().initialize()
    expect(mockSaveBibleContent).toHaveBeenCalledWith(updated, next)
    expect(useBibleStore.getState().versions).toEqual([VERSION_1])
    expect(useBibleStore.getState().content.get(1)).toEqual(old)
    expect(useBibleStore.getState().currentPassage?.bookNumber).toBe(1)
  })

  it('does not contact the content endpoint offline for a metadata-only cache entry', async () => {
    mockLoadBibleVersionMeta.mockResolvedValue([VERSION_1, second])
    mockLoadBibleContent.mockImplementation((id) => (id === 2 ? old : undefined))
    mockFetchVersions.mockRejectedValue(new Error('offline'))
    await useBibleStore.getState().initialize()
    expect(useBibleStore.getState().versions).toEqual([second])
    expect(useBibleStore.getState().isOffline).toBe(true)
    expect(useBibleSettingsStore.getState().selectedVersionId).toBe(2)
    expect(mockFetchContent).not.toHaveBeenCalled()
  })
})
