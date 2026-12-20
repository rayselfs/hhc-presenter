import { create } from 'zustand'
import type { BibleVersion, BibleBook, BiblePassage } from '@shared/types/bible'
import { BIBLE_BOOKS } from '@shared/types/bible'
import { createBibleApiAdapter, type BibleApiAdapter } from '@renderer/lib/bible-api'
import { saveBibleContent, loadBibleContent, loadBibleVersionMeta } from '@renderer/lib/bible-db'
import { useBibleSettingsStore } from './bible-settings'
import { useBibleSearchStore } from './bible-search'

let initializing = false
const fetchPromises = new Map<number, Promise<BibleBook[]>>()

function getSelectedVersionId(): number {
  return useBibleSettingsStore.getState().selectedVersionId ?? 0
}

let adapter: BibleApiAdapter | null = null

function getAdapter(): BibleApiAdapter {
  if (!adapter) {
    adapter = createBibleApiAdapter()
  }
  return adapter
}

export interface BibleStore {
  // ── State ──────────────────────────────────────────────────
  versions: BibleVersion[]
  content: Map<number, BibleBook[]>
  currentPassage: BiblePassage | null
  isLoading: boolean
  loadingProgress: { loaded: number; total: number } | null
  error: string | null
  isInitialized: boolean
  isOffline: boolean

  // ── Actions ────────────────────────────────────────────────
  initialize: () => Promise<void>
  fetchVersionContent: (versionId: number, forceRefresh?: boolean) => Promise<void>
  navigateTo: (passage: BiblePassage) => void
  nextChapter: () => void
  prevChapter: () => void
  nextVerse: () => void
  prevVerse: () => void
  retry: () => Promise<void>

  // ── Derived getters ────────────────────────────────────────
  getCurrentBook: () => BibleBook | undefined
  getCurrentChapter: () => BibleBook['chapters'][number] | undefined
  getCurrentVerses: () => BibleBook['chapters'][number]['verses']
}

export const useBibleStore = create<BibleStore>()((set, get) => ({
  versions: [],
  content: new Map(),
  currentPassage: null,
  isLoading: false,
  loadingProgress: null,
  error: null,
  isInitialized: false,
  isOffline: false,

  initialize: async () => {
    if (initializing || get().isLoading) return
    initializing = true
    set({ isLoading: !get().isInitialized, error: null })

    // Publish only usable editions. Keep the active text and its search revision
    // together for this session, even if a newer copy is installed in the background.
    const publish = (version: BibleVersion, books: BibleBook[]): void => {
      const state = get()
      if (state.content.has(version.id)) return
      if (!state.versions.length) {
        useBibleSettingsStore.getState().setSelectedVersionId(version.id)
      }
      set({
        versions: [...state.versions, version],
        content: new Map(state.content).set(version.id, books),
        isInitialized: true,
        isLoading: false,
        loadingProgress: null
      })
    }

    try {
      const catalogue = getAdapter()
        .fetchVersions()
        .catch(() => null)
      const preferred = getSelectedVersionId()
      const cached = (await loadBibleVersionMeta()) ?? []
      const installed = new Map<number, number>()
      const read = async (v: (typeof cached)[number]): Promise<void> => {
        const books = await loadBibleContent(v.id, v.updatedAt)
        if (!books?.length) return
        const { needsRefresh, ...version } = v
        if (!needsRefresh) installed.set(v.id, v.updatedAt)
        // Legacy text remains usable offline. Keep its search index separate from the
        // catalogue revision until the first successful atomic reinstall.
        publish(
          { ...version, updatedAt: needsRefresh ? 0 : v.updatedAt, locale: v.locale ?? '' },
          books
        )
      }
      const selected = cached.find((v) => v.id === preferred) ?? cached[0]
      if (selected) await read(selected)
      for (const version of cached) if (version !== selected) await read(version)

      const versions = await catalogue
      set({ isOffline: !versions })
      if (!versions) {
        if (!get().content.size) set({ error: 'offline-no-cache' })
        return
      }

      const pending = versions.filter((v) => (installed.get(v.id) ?? -Infinity) < v.updatedAt)
      const results = await Promise.allSettled(
        pending.map(async (version) => {
          const books = await getAdapter().fetchContent(version.id)
          if (!books.length) throw new Error('empty-bible-content')
          await saveBibleContent(version, books)
          return { version, books }
        })
      )
      const available = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      const first = available.find((item) => item.version.id === preferred)
      if (first) publish(first.version, first.books)
      for (const item of available) if (item !== first) publish(item.version, item.books)
      if (!get().content.size) {
        const failure = results.find((result) => result.status === 'rejected')
        if (failure) throw failure.reason
        set({ isInitialized: true })
      }
    } catch (error) {
      if (!get().content.size)
        set({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      initializing = false
      set({ isLoading: false, loadingProgress: null })
    }
  },

  fetchVersionContent: async (versionId: number, forceRefresh = false) => {
    const s = get()

    if (!forceRefresh && s.content.has(versionId)) return

    if (!forceRefresh && fetchPromises.has(versionId)) {
      try {
        const books = await fetchPromises.get(versionId)!
        const newContent = new Map(get().content)
        newContent.set(versionId, books)
        set({ content: newContent })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        set({ error: message, isLoading: false, loadingProgress: null })
      }
      return
    }

    if (forceRefresh) fetchPromises.delete(versionId)

    set({ isLoading: true, error: null, loadingProgress: { loaded: 0, total: 66 } })

    const fetchPromise = (async (): Promise<BibleBook[]> => {
      if (!forceRefresh) {
        const cached = await loadBibleContent(versionId)
        if (cached && cached.length > 0) {
          return cached as BibleBook[]
        }
      }

      const books = await getAdapter().fetchContent(versionId)
      const version = get().versions.find((v) => v.id === versionId)
      if (version) await saveBibleContent(version, books)
      return books
    })()

    fetchPromises.set(versionId, fetchPromise)

    try {
      const books = await fetchPromise
      const newContent = new Map(get().content)
      newContent.set(versionId, books)
      set({
        content: newContent,
        isLoading: false,
        loadingProgress: null
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({ error: message, isLoading: false, loadingProgress: null })
    } finally {
      fetchPromises.delete(versionId)
    }
  },

  navigateTo: (passage: BiblePassage) => {
    useBibleSearchStore.getState().clearSearch()
    set({ currentPassage: passage })
  },

  nextChapter: () => {
    const s = get()
    if (!s.currentPassage) return
    const { bookNumber, chapter } = s.currentPassage
    const bookConfig = BIBLE_BOOKS.find((b) => b.number === bookNumber)
    if (!bookConfig) return

    if (chapter < bookConfig.chapterCount) {
      set({ currentPassage: { bookNumber, chapter: chapter + 1, verse: 1 } })
    } else {
      const nextBook = BIBLE_BOOKS.find((b) => b.number === bookNumber + 1)
      if (nextBook) {
        set({ currentPassage: { bookNumber: nextBook.number, chapter: 1, verse: 1 } })
      }
    }
  },

  prevChapter: () => {
    const s = get()
    if (!s.currentPassage) return
    const { bookNumber, chapter } = s.currentPassage

    if (chapter > 1) {
      set({ currentPassage: { bookNumber, chapter: chapter - 1, verse: 1 } })
    } else {
      const prevBook = BIBLE_BOOKS.find((b) => b.number === bookNumber - 1)
      if (prevBook) {
        set({
          currentPassage: {
            bookNumber: prevBook.number,
            chapter: prevBook.chapterCount,
            verse: 1
          }
        })
      }
    }
  },

  nextVerse: () => {
    const s = get()
    if (!s.currentPassage) return
    const { bookNumber, chapter, verse } = s.currentPassage
    const chapter_ = s.getCurrentChapter()

    if (!chapter_) {
      get().nextChapter()
      return
    }

    const verseCount = chapter_.verses.length

    if (verse < verseCount) {
      set({ currentPassage: { bookNumber, chapter, verse: verse + 1 } })
    } else {
      const bookConfig = BIBLE_BOOKS.find((b) => b.number === bookNumber)
      if (!bookConfig) return

      if (chapter < bookConfig.chapterCount) {
        set({ currentPassage: { bookNumber, chapter: chapter + 1, verse: 1 } })
      } else {
        const nextBook = BIBLE_BOOKS.find((b) => b.number === bookNumber + 1)
        if (nextBook) {
          set({ currentPassage: { bookNumber: nextBook.number, chapter: 1, verse: 1 } })
        }
      }
    }
  },

  prevVerse: () => {
    const s = get()
    if (!s.currentPassage) return
    const { bookNumber, chapter, verse } = s.currentPassage

    if (verse > 1) {
      set({ currentPassage: { bookNumber, chapter, verse: verse - 1 } })
    } else {
      if (chapter > 1) {
        const prevChapterBooks = s.content.get(getSelectedVersionId())
        const book = prevChapterBooks?.find((b) => b.number === bookNumber)
        const prevChapter = book?.chapters.find((c) => c.number === chapter - 1)
        const lastVerse = prevChapter ? prevChapter.verses.length : 1
        set({ currentPassage: { bookNumber, chapter: chapter - 1, verse: lastVerse } })
      } else {
        const prevBook = BIBLE_BOOKS.find((b) => b.number === bookNumber - 1)
        if (prevBook) {
          const prevVersionId = getSelectedVersionId()
          const prevBookContent = s.content
            .get(prevVersionId)
            ?.find((b) => b.number === prevBook.number)
          const lastChapter = prevBookContent?.chapters[prevBookContent.chapters.length - 1]
          const lastVerse = lastChapter ? lastChapter.verses.length : 1
          set({
            currentPassage: {
              bookNumber: prevBook.number,
              chapter: prevBook.chapterCount,
              verse: lastVerse
            }
          })
        }
      }
    }
  },

  retry: async () => {
    await get().initialize()
  },

  getCurrentBook: () => {
    const s = get()
    if (!s.currentPassage) return undefined
    const { bookNumber } = s.currentPassage
    const versionId = getSelectedVersionId()
    const books = s.content.get(versionId)
    return books?.find((b) => b.number === bookNumber)
  },

  getCurrentChapter: () => {
    const s = get()
    if (!s.currentPassage) return undefined
    const { chapter } = s.currentPassage
    const book = s.getCurrentBook()
    return book?.chapters.find((c) => c.number === chapter)
  },

  getCurrentVerses: () => {
    const s = get()
    const chapter = s.getCurrentChapter()
    return chapter?.verses ?? []
  }
}))
