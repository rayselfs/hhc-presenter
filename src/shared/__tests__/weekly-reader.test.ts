import { isBulletinView } from '../bulletin-projection'
import webFixture from './fixtures/weekly-reader-hhc-web.json'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWeeklyClient, parseWeeklyDocument, type WeeklyIssue } from '../weekly-reader'

const issue: WeeklyIssue = {
  series: 'general',
  locale: 'zh-Hant',
  issueId: '00000000-0000-4000-8000-000000000001',
  documentId: '00000000-0000-4000-8000-000000000002',
  revision: 2,
  issueNumber: 1740,
  issueDate: '2026-09-27',
  title: '週報'
}
const receiptId = '00000000-0000-4000-8000-000000000003'
const requestId = '00000000-0000-4000-8000-000000000004'
const auth = { getAccessToken: async () => 'old', refreshAfterUnauthorized: async () => 'new' }
function fixture(rendererVersion = 'v11'): {
  document: Record<string, unknown>
  access: Record<string, unknown>
} {
  const validated = Date.now()
  const identity = {
    documentId: issue.documentId,
    series: issue.series,
    contentLocale: issue.locale,
    revision: issue.revision
  }
  const slots = (start: number, end: number): Record<string, unknown>[] => [
    {
      id: 'p' + start,
      box: { x: 0, y: 0.5 },
      blockId: 'b',
      fragments: [{ sentenceId: 'sentence', start, end }]
    }
  ]
  return {
    document: {
      ...identity,
      issueId: issue.issueId,
      canonicalMetadata: { title: '標題' },
      content: {
        schemaVersion: '1',
        pages: [{ id: 'cover' }, { id: 'p2' }],
        layoutManifest: {
          rendererVersion,
          pages: [
            {
              pageId: 'cover',
              fixedSlots: [{ id: 'f', element: 'title', box: { x: 0, y: 0 } }],
              slots: slots(0, 2)
            },
            { pageId: 'p2', slots: slots(2, 3) }
          ]
        },
        components: [
          {
            type: 'hymnLyrics',
            hymnLyrics: {
              hymns: [
                {
                  sections: [
                    {
                      lines: [
                        {
                          id: 'b',
                          sentences: [{ id: 'sentence', spans: [{ text: '𩸽光' }, { text: '照' }] }]
                        }
                      ]
                    }
                  ]
                }
              ]
            }
          }
        ]
      }
    },
    access: {
      ...identity,
      accountId: 'subject',
      currentRevision: 2,
      receiptId,
      traceCode: 'HHC-123',
      validatedAt: new Date(validated).toISOString(),
      offlineValidUntil: new Date(validated + 604800000).toISOString()
    }
  }
}
describe('weekly reader contract', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('reads lyrics down each column and keeps a final announcement before prayers', () => {
    const data = fixture('v13')
    const slots = ['a', 'b', 'c', 'd', 'notice', 'prayer'].map((id, i) => ({
      id,
      componentId: i < 4 ? 'songs' : id,
      blockId: id,
      box: { x: i < 2 ? 0 : 0.6, y: i < 4 ? (i % 2) / 4 : i / 6 },
      fragments: [{ sentenceId: id, start: 0, end: 1 }]
    }))
    data.document.content = {
      schemaVersion: '1',
      pages: [{ id: 'p' }],
      layoutManifest: {
        rendererVersion: 'v13',
        pages: [
          {
            pageId: 'p',
            slots,
            fixedSlots: [{ id: 'heading', element: 'prayersLabel', box: { x: 0, y: 0.5 } }]
          }
        ]
      },
      components: [
        {
          id: 'songs',
          type: 'hymnLyrics',
          lines: slots.map(({ id }) => ({
            id,
            sentences: [{ id, spans: [{ text: id }] }]
          }))
        },
        { id: 'prayer', type: 'victoriesAndPrayers' }
      ]
    }
    expect(parseWeeklyDocument(data, issue, 'subject').pages[0].blocks.map((b) => b.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'notice',
      'heading',
      'prayer'
    ])
  })

  it('preserves reading indents and scripture emphasis independently of paper lines', () => {
    const data = fixture('v13')
    const style = { fontSize: 16, lineHeight: 24, firstLineIndent: -1, indent: 2 }
    const spans = [
      { text: 'A', fontRole: 'emphasis' },
      { text: 'B', fontRole: 'reference' }
    ]
    const slot = {
      id: 'line',
      sourceLine: true,
      box: { x: 0, y: 0 },
      fragments: [{ sentenceId: 's', start: 0, end: 2 }]
    }
    data.document.content = {
      schemaVersion: '1',
      pages: [{ id: 'p' }],
      layoutManifest: { rendererVersion: 'v13', pages: [{ pageId: 'p', slots: [slot] }] },
      components: [{ type: 'verses', weeklyVerses: [{ style, sentences: [{ id: 's', spans }] }] }]
    }
    const page = parseWeeklyDocument(data, issue, 'subject').pages[0]
    const block = page.blocks[0]
    expect(block.typography).toMatchObject({ indent: 0, firstLineIndent: 0 })
    expect(block.readingTypography).toMatchObject(style)
    expect(block.fragments).toMatchObject([
      { role: 'emphasis', readingScripture: true },
      { role: 'reference', readingScripture: true }
    ])
    const view = { page, traceCode: 'test', fontScale: 1, position: null, highlights: [] }
    expect(isBulletinView(view)).toBe(true)
    expect(
      isBulletinView({ ...view, page: { ...page, blocks: [{ ...block, readingTypography: {} }] } })
    ).toBe(false)
    expect(
      isBulletinView({
        ...view,
        page: {
          ...page,
          blocks: [{ ...block, fragments: [{ ...block.fragments[0], readingScripture: 'true' }] }]
        }
      })
    ).toBe(false)
  })

  it('keeps the edition locale when paper styles are missing', () => {
    const data = fixture()
    data.document.contentLocale = data.access.contentLocale = 'zh-Hans'
    const doc = parseWeeklyDocument(data, { ...issue, locale: 'zh-Hans' }, 'subject')
    expect(doc.pages[1].paper).toBeUndefined()
    expect(doc.pages[1].locale).toBe('zh-Hans')
  })

  // hhc-web 07b9cb3c, src/features/weekly-reader/test-fixture.ts, readerFixture().
  it('reads the four published pages from the website golden fixture', () => {
    const document = webFixture.document
    const issued = new Date().toISOString()
    const data = {
      document,
      access: {
        ...webFixture.access,
        receiptId,
        validatedAt: issued,
        offlineValidUntil: new Date(Date.parse(issued) + 604800000).toISOString()
      }
    }
    const result = parseWeeklyDocument(
      data,
      {
        ...issue,
        documentId: document.documentId,
        issueId: document.issueId,
        revision: document.revision
      },
      webFixture.access.accountId
    )
    expect(result.pages.map((page) => [page.label, page.blocks[0].fragments[0].text])).toEqual([
      ['封面', '內容0。'],
      ['第 1 頁', '內容1。'],
      ['第 2 頁', '內容2。'],
      ['封底', '內容3。']
    ])
  })
  it.each(['v1', 'v11', 'v12', 'v13'])('reads printed fragments from %s', (version) => {
    const data = fixture(version)
    const result = parseWeeklyDocument(data, issue, 'subject')
    expect(result.pages.map((page) => page.blocks.at(-1)?.fragments[0].text)).toEqual([
      '𩸽光',
      '照'
    ])
    expect(() => parseWeeklyDocument(data, issue, 'other')).toThrow()
    const expired = Date.now() - 1000
    data.access.validatedAt = new Date(expired - 604800000).toISOString()
    data.access.offlineValidUntil = new Date(expired).toISOString()
    expect(() => parseWeeklyDocument(data, issue, 'subject')).toThrow()
  })
  it.each(['v0', 'v14', 'v013', 'v13-beta'])('rejects unknown renderer %s', (version) => {
    expect(() => parseWeeklyDocument(fixture(version), issue, 'subject')).toThrow()
  })
  it('uses exact edition entitlements', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        entitlements: [
          { entitlementCode: 'bulletin.children.en.access' },
          { entitlementCode: 'bulletin.children.zh-Hans.access' },
          { entitlementCode: 'cms:bulletins:read' }
        ]
      })
    )
    await expect(
      createWeeklyClient('https://example.test', auth, fetcher).editions()
    ).resolves.toEqual([{ series: 'children', locale: 'en' }])
  })
  it('keeps canonical issue numbers and counts PDF-only results in server pagination', async () => {
    const row = {
      ...issue,
      contentLocale: issue.locale,
      issueNumber: null,
      onlineRevision: 2,
      canonicalMetadata: { title: issue.title, issueNumber: 1740 }
    }
    const fetcher = async (): Promise<Response> =>
      Response.json({
        data: { items: [row, { ...row, onlineRevision: null }], total: 27, offset: 0, limit: 100 }
      })
    const client = createWeeklyClient('https://example.test', auth, fetcher)
    await expect(client.list(issue, 0)).resolves.toEqual({
      total: 27,
      offset: 0,
      limit: 100,
      items: [issue]
    })
  })
  it('preserves a receipt request on refresh and slices fragments at Unicode code points', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const raw = JSON.stringify({ data: fixture(), error: null, meta: {} })
    const hash = createHash('sha256').update(raw).digest('hex')
    const fetcher = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        new Response(raw, {
          headers: { 'Content-Type': 'application/json', 'X-HHC-Content-SHA256': hash }
        })
      )
    const doc = await createWeeklyClient('https://example.test', auth, fetcher).open(
      issue,
      'subject',
      requestId
    )
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body)
    expect(doc.pages[0].blocks.map((block) => block.fragments[0].text)).toEqual(['標題', '𩸽光'])
    expect(doc.pages[1].blocks[0].fragments[0]).toEqual({
      sentenceId: 'sentence',
      start: 2,
      text: '照'
    })
    expect(doc.traceCode).toBe('HHC-123')
  })
  it('rejects unreadable or incorrect digest, receipt or selected edition', async () => {
    for (const hash of ['', '0'.repeat(64)]) {
      const fetcher = async (): Promise<Response> =>
        Response.json(
          { data: fixture(), error: null, meta: {} },
          { headers: { 'Content-Type': 'application/json', 'X-HHC-Content-SHA256': hash } }
        )
      await expect(
        createWeeklyClient('https://example.test', auth, fetcher).open(issue, 'subject', requestId)
      ).rejects.toThrow()
    }
    expect(() => parseWeeklyDocument(fixture(), issue, 'other')).toThrow()
    expect(() => parseWeeklyDocument(fixture(), { ...issue, revision: 3 }, 'subject')).toThrow()
    const invalid = fixture()
    invalid.access.receiptId = ''
    expect(() => parseWeeklyDocument(invalid, issue, 'subject')).toThrow()
  })
})

it('carries topic, announcement and stanza roles across the projection boundary', () => {
  const data = fixture('v13')
  const block = (
    id: string
  ): { id: string; sentences: { id: string; spans: { text: string }[] }[] } => ({
    id,
    sentences: [{ id, spans: [{ text: 'AB' }] }]
  })
  const slots = ['topic', 'source', 'notice', 'first', 'second', 'second'].map((id, index) => ({
    id: 'line-' + index,
    componentId: index < 2 ? 'body' : index === 2 ? 'back' : 'songs',
    blockId: id,
    box: { x: 0, y: index / 10 },
    fragments: [{ sentenceId: id, start: index === 5 ? 1 : 0, end: index === 5 ? 2 : 1 }]
  }))
  data.document.content = {
    schemaVersion: '1',
    pages: [{ id: 'p' }],
    layoutManifest: { rendererVersion: 'v13', pages: [{ pageId: 'p', slots }] },
    topicBlockIds: ['topic'],
    components: [
      {
        type: 'bodySection',
        id: 'body',
        blocks: [
          block('topic'),
          {
            id: 'source',
            sentences: [
              {
                ...block('source').sentences[0],
                source: { framedTopic: true }
              }
            ]
          }
        ]
      },
      { type: 'announcements', id: 'back', blocks: [block('notice')] },
      {
        type: 'hymnLyrics',
        id: 'songs',
        sections: [{ lines: [block('first')] }, { lines: [block('second')] }]
      }
    ]
  }
  const page = parseWeeklyDocument(data, issue, 'subject').pages[0]
  expect(page.blocks.map((b) => b.readingRole)).toEqual([
    'framed',
    'framed',
    'plain',
    undefined,
    'stanza',
    undefined
  ])
  const view = { page, traceCode: 'test', fontScale: 1, position: null, highlights: [] }
  expect(isBulletinView(view)).toBe(true)
  expect(
    isBulletinView({
      ...view,
      page: { ...page, blocks: [{ ...page.blocks[0], readingRole: 'unknown' }] }
    })
  ).toBe(false)
})
