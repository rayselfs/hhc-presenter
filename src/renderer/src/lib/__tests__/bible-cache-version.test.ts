import { describe, expect, it } from 'vitest'
import { loadFlexSearchCache, openBibleDB, saveFlexSearchCache } from '../bible-db'

describe('Bible index cache format', () => {
  it('ignores legacy indexes while preserving Bible content and rebuilding a reusable cache', async () => {
    const db = await openBibleDB()
    const books = [{ number: 1, code: '1', name: 'Genesis', abbreviation: 'Gen', chapters: [] }]
    await db.put('content', books, 901)
    await db.put(
      'flexsearch',
      { chunks: [{ key: 'old', data: 'old raw encoder' }], updatedAt: 7, formatVersion: 1 },
      901
    )
    expect(await loadFlexSearchCache(901, 7)).toBeUndefined()
    expect(await db.get('content', 901)).toEqual(books)
    const chunks = [{ key: 'new', data: 'rebuilt' }]
    await saveFlexSearchCache(901, 7, chunks)
    expect(await loadFlexSearchCache(901, 7)).toEqual(chunks)
    expect(await loadFlexSearchCache(901, 8)).toBeUndefined()
  })
})

it('keeps the installed edition and revision paired across delayed writes', async () => {
  const { saveBibleContent, loadBibleContent } = await import('../bible-db')
  const db = await openBibleDB()
  const version = { id: 902, code: 'fixture', name: 'fixture', updatedAt: 10 }
  const books = [{ number: 1, code: '1', name: 'New', abbreviation: 'Gen', chapters: [] }]
  await saveBibleContent(version, books)
  await saveBibleContent({ ...version, updatedAt: 9 }, [{ ...books[0], name: 'Old' }])
  await saveBibleContent({ ...version, updatedAt: 11 }, [])
  expect(await db.get('versions', 902)).toMatchObject({ ...version, contentUpdatedAt: 10 })
  expect(await loadBibleContent(902, 10)).toEqual(books)
  expect(await loadBibleContent(902, 9)).toBeUndefined()
})

it('repairs an unpaired legacy revision without reusing the stale search index', async () => {
  const { saveBibleContent, loadBibleVersionMeta } = await import('../bible-db')
  const db = await openBibleDB()
  const version = { id: 903, code: 'fixture', name: 'fixture', updatedAt: 7 }
  await db.put('versions', version, 903)
  await saveFlexSearchCache(903, 7, [{ key: 'stale', data: 'old' }])
  const pending = async (): Promise<boolean | undefined> =>
    (await loadBibleVersionMeta())?.find((v) => v.id === 903)?.needsRefresh
  expect(await pending()).toBe(true)
  await saveBibleContent(version, [
    { number: 1, code: '1', name: 'New', abbreviation: 'Gen', chapters: [] }
  ])
  expect(await pending()).toBe(false)
  expect(await loadFlexSearchCache(903, 7)).toBeUndefined()
})
