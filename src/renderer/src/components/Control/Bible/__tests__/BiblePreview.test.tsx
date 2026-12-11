import { render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useRef } from 'react'
import type { BibleStore } from '@renderer/stores/bible'
import { useBibleProjectionStore } from '@renderer/stores/bible-projection'
import { BiblePreview } from '../BiblePreview'

const mockProject = vi.fn()
const mockStartProjection = vi.fn(() => Promise.resolve())
const mockNavigateTo = vi.fn()
const mockNextChapter = vi.fn()
const mockPrevChapter = vi.fn()
const mockRetry = vi.fn()
const mockSelectPassage = vi.fn()

const storeSingleton: BibleStore = {
  versions: [],
  content: new Map(),
  currentPassage: { bookNumber: 1, chapter: 1, verse: 1 },
  isLoading: false,
  loadingProgress: null,
  error: null,
  isInitialized: true,
  isOffline: false,
  initialize: vi.fn(),
  fetchVersionContent: vi.fn(),
  navigateTo: mockNavigateTo,
  nextChapter: mockNextChapter,
  prevChapter: mockPrevChapter,
  nextVerse: vi.fn(),
  prevVerse: vi.fn(),
  retry: mockRetry,
  getCurrentBook: () => ({
    number: 1,
    code: 'GEN',
    name: '創世記',
    abbreviation: '創',
    chapters: []
  }),
  getCurrentChapter: () => ({ number: 1, verses: [] }),
  getCurrentVerses: () => [
    { id: 1, number: 1, text: 'In the beginning God created the heavens and the earth.' },
    { id: 2, number: 2, text: 'Now the earth was formless and empty.' }
  ]
}

vi.mock('@renderer/contexts/ProjectionContext', () => ({
  useProjection: () => ({
    isProjectionOpen: false,
    projectionReadyCount: 0,
    activeOwner: 'bible',
    claimProjection: vi.fn(),
    startProjection: mockStartProjection,
    stopProjection: vi.fn(),
    closeProjection: vi.fn(),
    project: mockProject,
    send: vi.fn(),
    on: vi.fn()
  })
}))

vi.mock('@renderer/lib/projection-actions', async () => {
  const { useBibleProjectionStore } = await vi.importActual<
    typeof import('@renderer/stores/bible-projection')
  >('@renderer/stores/bible-projection')
  return {
    startBibleProjection: vi.fn((payloads, deps) => {
      useBibleProjectionStore.getState().setLastPayloads(payloads)
      return deps.startProjection('bible', payloads)
    })
  }
})

vi.mock('@renderer/stores/bible-settings', () => ({
  useBibleSettingsStore: Object.assign(
    (selector?: (state: { fontSize: number; selectedVersionId: number }) => unknown) =>
      selector ? selector({ fontSize: 90, selectedVersionId: 1 }) : { fontSize: 90 },
    {
      getState: () => ({
        fontSize: 90,
        selectedVersionId: 1,
        scriptureTemplateId: 'dark-stage'
      })
    }
  )
}))

vi.mock('@renderer/stores/bible', () => ({
  useBibleStore: Object.assign(
    (selector?: (state: BibleStore) => unknown) =>
      selector ? selector(storeSingleton) : storeSingleton,
    {
      getState: () => storeSingleton
    }
  )
}))

vi.mock('@renderer/stores/bible-search', () => ({
  useBibleSearchStore: (selector?: (state: unknown) => unknown) => {
    const state = {
      isSearchMode: false,
      isSearching: false,
      isIndexReady: true,
      results: [],
      query: '',
      clearSearch: vi.fn()
    }
    return selector ? selector(state) : state
  }
}))

vi.mock('@renderer/stores/bible-history', () => ({
  useBibleHistoryStore: Object.assign(
    (selector?: (state: unknown) => unknown) => {
      const state = {
        items: [],
        addToHistory: vi.fn(),
        removeFromHistory: vi.fn(),
        clearHistory: vi.fn()
      }
      return selector ? selector(state) : state
    },
    {
      getState: () => ({
        items: [],
        addToHistory: vi.fn(),
        removeFromHistory: vi.fn(),
        clearHistory: vi.fn()
      })
    }
  )
}))

vi.mock('@renderer/lib/bible-utils', () => ({
  formatVerseReferenceShort: vi.fn(
    (_t: unknown, _bookNum: number, chapter: number, verse: number) =>
      `MockBook ${chapter}:${verse}`
  ),
  formatVerseReference: vi.fn(
    (_t: unknown, _bookNum: number, chapter: number, verse: number) =>
      `MockBook ${chapter}:${verse}`
  ),
  getBookConfig: (bookNumber: number) => ({
    number: bookNumber,
    code: bookNumber === 1 ? 'Gen' : 'Exo',
    chapterCount: bookNumber === 1 ? 50 : 40
  }),
  shouldShowChapterNumber: () => true,
  toChineseChapterNumber: (chapter: number) => String(chapter),
  buildVerseHistoryItem: vi.fn(() => ({
    id: 'mock-verse-item',
    type: 'verse',
    parentId: '',
    sortIndex: 0,
    versionId: 1,
    bookNumber: 1,
    chapter: 1,
    verse: 1,
    text: '',
    createdAt: Date.now(),
    expiresAt: null
  }))
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        'bible.books.gen.name': '創世記',
        'bible.chapterUnit.default': '章',
        'bible.chapterUnit.psa': '篇',
        'bible.preview.noContent': '尚未載入經文內容',
        'bible.contextMenu.addToService': '加入流程',
        'bible.contextMenu.addToFolder': '加入資料夾'
      }
      return map[key] ?? key
    },
    i18n: { language: 'zh-TW' }
  })
}))

function applyOverrides(overrides: Partial<BibleStore>): void {
  Object.assign(storeSingleton, overrides)
}

function renderBiblePreview(): ReturnType<typeof render> {
  function Wrapper(): React.JSX.Element {
    const scrollBehaviorRef = useRef<ScrollBehavior>('instant')
    return (
      <BiblePreview
        onSelectPassage={mockSelectPassage}
        onContextMenu={vi.fn()}
        selectedVerseIndex={0}
        onSelectedVerseIndexChange={vi.fn()}
        scrollBehaviorRef={scrollBehaviorRef}
        projectedPassage={null}
        onProjected={vi.fn()}
      />
    )
  }
  return render(<Wrapper />)
}

describe('BiblePreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    Object.assign(storeSingleton, {
      content: new Map(),
      isInitialized: true,
      isLoading: false,
      error: null,
      currentPassage: { bookNumber: 1, chapter: 1, verse: 1 },
      navigateTo: mockNavigateTo,
      nextChapter: mockNextChapter,
      prevChapter: mockPrevChapter,
      retry: mockRetry,
      getCurrentBook: () => ({
        number: 1,
        code: 'GEN',
        name: '創世記',
        abbreviation: '創',
        chapters: []
      }),
      getCurrentChapter: () => ({ number: 1, verses: [] }),
      getCurrentVerses: () => [
        { id: 1, number: 1, text: 'In the beginning God created the heavens and the earth.' },
        { id: 2, number: 2, text: 'Now the earth was formless and empty.' }
      ]
    })
    useBibleProjectionStore.getState().clearLastPayloads()
  })

  it('renders verse list when content is loaded', () => {
    renderBiblePreview()
    expect(
      screen.getByText('In the beginning God created the heavens and the earth.')
    ).toBeInTheDocument()
    expect(screen.getByText('Now the earth was formless and empty.')).toBeInTheDocument()
  })

  it('shows book and chapter heading', () => {
    renderBiblePreview()
    expect(screen.getByText(/創世記/)).toBeInTheDocument()
  })

  it('clicking a verse starts bible projection with the chapter payload', () => {
    renderBiblePreview()
    const verseBtn = screen
      .getByText('In the beginning God created the heavens and the earth.')
      .closest('button')!
    fireEvent.click(verseBtn)
    expect(mockStartProjection).toHaveBeenCalledWith('bible', [
      [
        'bible:settings',
        expect.objectContaining({
          fontSize: 90
        })
      ],
      [
        'bible:chapter',
        expect.objectContaining({
          bookNumber: 1,
          chapter: 1,
          currentVerse: 1
        })
      ]
    ])
    expect(mockProject).not.toHaveBeenCalled()
    expect(useBibleProjectionStore.getState().lastPayloads).toEqual([
      [
        'bible:settings',
        expect.objectContaining({
          fontSize: 90
        })
      ],
      [
        'bible:chapter',
        expect.objectContaining({
          bookNumber: 1,
          chapter: 1,
          currentVerse: 1
        })
      ]
    ])
  })

  it('clicking a verse calls navigateTo with correct passage', () => {
    renderBiblePreview()
    const verseBtn = screen
      .getByText('In the beginning God created the heavens and the earth.')
      .closest('button')!
    fireEvent.click(verseBtn)
    expect(mockNavigateTo).toHaveBeenCalledWith({ bookNumber: 1, chapter: 1, verse: 1 })
  })

  it('only shows the custom-folder quick action for each verse', () => {
    renderBiblePreview()
    expect(screen.queryAllByLabelText('加入流程')).toHaveLength(0)
    expect(screen.getAllByLabelText('加入資料夾')).toHaveLength(2)
    const verseRow = screen
      .getByText('In the beginning God created the heavens and the earth.')
      .closest('.group') as HTMLElement
    expect(within(verseRow).getAllByRole('button')).toHaveLength(2)
  })

  it('calls nextChapter when next chapter button pressed', () => {
    applyOverrides({
      currentPassage: { bookNumber: 2, chapter: 2, verse: 1 },
      getCurrentBook: () => ({
        number: 2,
        code: 'EXO',
        name: '出埃及記',
        abbreviation: '出',
        chapters: []
      }),
      getCurrentChapter: () => ({ number: 2, verses: [] })
    })
    renderBiblePreview()
    const buttons = screen.getAllByRole('button')
    const iconButtons = buttons.filter((b) => b.querySelector('svg'))
    fireEvent.click(iconButtons[1])
    expect(mockNextChapter).toHaveBeenCalled()
  })

  it('calls prevChapter when prev chapter button pressed', () => {
    applyOverrides({
      currentPassage: { bookNumber: 2, chapter: 2, verse: 1 },
      getCurrentBook: () => ({
        number: 2,
        code: 'EXO',
        name: '出埃及記',
        abbreviation: '出',
        chapters: []
      }),
      getCurrentChapter: () => ({ number: 2, verses: [] })
    })
    renderBiblePreview()
    const buttons = screen.getAllByRole('button')
    const iconButtons = buttons.filter((b) => b.querySelector('svg'))
    fireEvent.click(iconButtons[0])
    expect(mockPrevChapter).toHaveBeenCalled()
  })

  it('shows loading while the first translation is pending', () => {
    applyOverrides({ isInitialized: false, isLoading: true, getCurrentVerses: () => [] })
    renderBiblePreview()
    expect(screen.getByRole('status')).toHaveTextContent('localSpeech.loadingBible')
    expect(mockStartProjection).not.toHaveBeenCalled()
  })

  it('opens selection when the translation is ready and no passage is selected', () => {
    applyOverrides({
      isInitialized: false,
      currentPassage: null,
      content: new Map([[1, [storeSingleton.getCurrentBook()!]]])
    })
    renderBiblePreview()
    fireEvent.click(screen.getByRole('button', { name: 'bible.preview.selectBook' }))
    expect(mockSelectPassage).toHaveBeenCalledOnce()
    expect(mockStartProjection).not.toHaveBeenCalled()
  })

  it('allows retrying a failed translation load', () => {
    applyOverrides({ isInitialized: false, error: 'offline-no-cache', getCurrentVerses: () => [] })
    renderBiblePreview()
    expect(screen.getByRole('status')).toHaveTextContent('bible.errors.loadFailed')
    fireEvent.click(screen.getByRole('button', { name: 'bible.errors.retry' }))
    expect(mockRetry).toHaveBeenCalledOnce()
    expect(mockStartProjection).not.toHaveBeenCalled()
  })
})
