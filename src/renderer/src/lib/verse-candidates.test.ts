import { expect, it } from 'vitest'
import { VerseCandidates } from './verse-candidates'
const books = ['哥林多前書', '哥林多後書'].map((name, i) => ({
  name,
  number: 46 + i,
  code: '',
  abbreviation: '',
  chapters: [{ number: 4, verses: [{ number: 7, id: 7, text: 'verse seven' }] }]
}))
it.each([
  ['我們來看哥林多前書，抱歉，是後書，四章七節'],
  ['請大家翻到哥林多前書', '對不起，是後書', '第四章', '第七節'],
  ['哥林多後書', '第四章', '第七節']
])('resolves the complete citation after %s', (...parts: string[]) => {
  const resolver = new VerseCandidates()
  for (const part of parts.slice(0, -1)) {
    const candidate = resolver.accept(part, books, 0)
    if (part.endsWith('章')) expect(candidate).toMatchObject({ wholeChapter: true, chapter: 4 })
    else expect(candidate).toBeNull()
  }
  expect(resolver.accept(parts.at(-1)!, books, 1000)).toMatchObject({
    bookNumber: 47,
    chapter: 4,
    verse: 7
  })
})
it('rejects an unqualified correction, expired context and negation', () => {
  const resolver = new VerseCandidates()
  expect(resolver.accept('哥林多前書', books, 0)).toBeNull()
  expect(resolver.accept('抱歉，是後書四章七節', books, 6000)).toBeNull()
  expect(resolver.accept('不要翻到哥林多前書，抱歉，是後書四章七節', books)).toBeNull()
})

it('accepts a spoken Genesis citation ending with transcription punctuation', () => {
  const genesis = {
    name: '創世記',
    number: 1,
    code: 'gen',
    abbreviation: '創',
    chapters: [{ number: 1, verses: [{ number: 1, id: 1, text: '起初' }] }]
  }
  expect(new VerseCandidates().accept('创世纪第一章第一节：', [genesis])).toMatchObject({
    bookNumber: 1,
    chapter: 1,
    verse: 1,
    text: '起初'
  })
})

it('finds a single explicit citation embedded in sermon prose', () => {
  const resolver = new VerseCandidates()
  expect(resolver.accept('今天的信息出自哥林多後書四章七節，大家一起讀。', books)).toMatchObject({
    bookNumber: 47,
    chapter: 4,
    verse: 7
  })
  expect(resolver.accept('今天讀的不是哥林多後書四章七節。', books)).toBeNull()
  expect(resolver.accept('哥林多後書四章七節，抱歉，哥林多前書四章七節。', books)).toBeNull()
})

const psalms = [
  {
    number: 19,
    name: '詩篇',
    code: 'psa',
    abbreviation: '詩',
    chapters: [
      {
        number: 27,
        verses: [
          { number: 1, id: 1, text: 'Opening verse' },
          { number: 4, id: 4, text: 'Fourth verse' }
        ]
      }
    ]
  }
]

it.each(['詩篇二十七篇', '今天我們要讀詩篇第二十七篇，請翻開。', '诗篇27篇。'])(
  'offers the beginning of a named psalm in %s',
  (text) => {
    const resolver = new VerseCandidates()
    expect(resolver.accept(text, psalms, 0)).toMatchObject({
      wholeChapter: true,
      chapter: 27,
      verse: 1,
      text: 'Opening verse'
    })
    expect(resolver.accept('第四節', psalms, 1000)).toMatchObject({
      verse: 4,
      text: 'Fourth verse'
    })
  }
)

it('preserves explicit verses and rejects ambiguous or unavailable psalms', () => {
  const resolver = new VerseCandidates()
  expect(resolver.accept('詩篇', psalms, 0)).toBeNull()
  expect(resolver.accept('第二十七篇', psalms, 100)).toMatchObject({ wholeChapter: true, verse: 1 })
  expect(resolver.accept('詩篇二十七篇第四節', psalms)?.verse).toBe(4)
  expect(resolver.accept('詩篇二十七篇第九十九節', psalms)).toBeNull()
  expect(resolver.accept('今天讀的不是詩篇二十七篇。', psalms)).toBeNull()
  expect(resolver.accept('詩篇二十七篇到三十篇', psalms)).toBeNull()
  expect(resolver.accept('詩篇二十七篇和詩篇第二十八篇', psalms)).toBeNull()
  expect(resolver.accept('詩篇一百五十一篇', psalms)).toBeNull()
})

it('uses an explicit corrected verse and suppresses unresolved corrections in one turn', () => {
  const resolver = new VerseCandidates()
  expect(resolver.accept('詩篇二十七篇第一節，抱歉，是第四節', psalms)).toMatchObject({
    chapter: 27,
    verse: 4
  })
  expect(resolver.accept('詩篇二十七篇第一節，更正，是第九十九節', psalms)).toBeNull()
  expect(resolver.accept('請讀詩篇二十七篇，不是這篇，是第二十八篇', psalms)).toBeNull()
})

const chapterBooks = [
  [43, '約翰福音'],
  [66, '啟示錄']
].map(([number, name]) => ({
  name: String(name),
  number: Number(number),
  code: '',
  abbreviation: '',
  chapters: [
    {
      number: 3,
      verses: [
        { id: 1, number: 1, text: 'Chapter opening' },
        { id: 16, number: 16, text: 'Verse 16' }
      ]
    }
  ]
}))
it.each(['約翰福音三章', '今天我們讀啟示錄第三章，請翻開。', '启示录 3 章', '啓示錄三章'])(
  'offers an entire chapter for %s',
  (text) => {
    const resolver = new VerseCandidates()
    expect(resolver.acceptTurn(text, chapterBooks, 0)).toMatchObject([
      { bookNumber: text.startsWith('約') ? 43 : 66, chapter: 3, verse: 1, wholeChapter: true }
    ])
    expect(resolver.acceptTurn('第十六節', chapterBooks, 500)).toMatchObject([{ verse: 16 }])
  }
)
it('lists explicitly enumerated chapters and suppresses negated, ambiguous and invalid chapters', () => {
  const resolver = new VerseCandidates()
  expect(resolver.acceptTurn('約翰福音三章、啟示錄三章。', chapterBooks)).toMatchObject([
    { bookNumber: 43 },
    { bookNumber: 66 }
  ])
  for (const text of [
    '不要翻到約翰福音三章、啟示錄三章',
    '約翰福音三章，抱歉，啟示錄三章',
    '啟示錄一百章',
    '約翰福音三章第九十九節'
  ])
    expect(resolver.acceptTurn(text, chapterBooks)).toEqual([])
})
