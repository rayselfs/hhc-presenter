import { describe, expect, it, vi } from 'vitest'
import { selectSavedBibleVersion } from '../bible-saved-version'
import { switchVersionIndex } from '../bible-search'

const select = vi.fn()
const second = { id: 2, name: 'B', updatedAt: 10 }
const books = [{ number: 1, chapters: [] }]

vi.mock('../bible-search', () => ({ switchVersionIndex: vi.fn() }))
vi.mock('@renderer/stores/bible', () => ({
  useBibleStore: {
    getState: () => ({
      versions: [{ id: 1 }, second],
      content: new Map([[2, books]])
    })
  }
}))
vi.mock('@renderer/stores/bible-settings', () => ({
  useBibleSettingsStore: {
    getState: () => ({ selectedVersionId: 1, setSelectedVersionId: select })
  }
}))

describe('saved Bible passages', () => {
  it('leaves the operator selection in place for unversioned and unavailable entries', () => {
    expect(selectSavedBibleVersion(0)).toBe(1)
    expect(selectSavedBibleVersion(3)).toBeUndefined()
    expect(select).not.toHaveBeenCalled()
    expect(switchVersionIndex).not.toHaveBeenCalled()
  })

  it('switches search to the same edition as the saved passage', () => {
    expect(selectSavedBibleVersion(2)).toBe(2)
    expect(select).toHaveBeenCalledWith(2)
    expect(switchVersionIndex).toHaveBeenCalledWith(2, second, books)
  })
})
