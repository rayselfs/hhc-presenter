import type { BibleBook } from '@shared/types/bible'
import { getAllBookNames } from './bible-book-matcher'
import { normalizeCitation, traditionalTranscript } from './scripture-normalize'
import { inhibitedSpeech, locateSpokenReference, suggestSpokenReference } from './spoken-reference'

export interface VerseCandidate {
  bookNumber: number
  chapter: number
  verse: number
  endVerse: number
  wholeChapter?: true
  bookName: string
  text: string
}

const fullBookNames = new Set(
  getAllBookNames().flatMap((book) => [book.zhTW, book.en.toLowerCase()])
)

const chineseBook = `(?:${getAllBookNames()
  .map((book) => book.zhTW)
  .join('|')})`
const chineseChapter = String.raw`${chineseBook}\s*第?\s*\d+\s*[章篇]`
const chapterOnly = new RegExp(`^${chineseChapter}$`, 'u')

// Prefer an explicit verse over its chapter prefix.
const embeddedChineseReference = new RegExp(
  chineseChapter +
    String.raw`(?:\s*第?\s*\d+\s*(?:節?\s*[至到]\s*第?\s*\d+\s*)?節|(?!\s*第?\s*\d))`,
  'gu'
)

export class VerseCandidates {
  private pending: { text: string; time: number } | null = null

  acceptTurn(raw: string, books: BibleBook[], now = performance.now()): VerseCandidate[] {
    const text = traditionalTranscript(raw).replace(/啓/g, '啟')
    const parts = text
      .trim()
      .replace(/[。.!！]+$/u, '')
      .split(/[、，,。；;]/u)
      .map((part) => part.trim())
    if (parts.length > 1 && parts.every((part) => chapterOnly.test(normalizeCitation(part)))) {
      return parts.flatMap((part) => this.accept(part, books, now) ?? [])
    }
    const candidate = this.accept(text, books, now)
    return candidate ? [candidate] : []
  }

  accept(raw: string, books: BibleBook[], now = performance.now()): VerseCandidate | null {
    const previous = this.pending
    this.pending = null
    let text = raw
      .trim()
      .replace(/[，,]/g, ' ')
      .replace(/[。.:：!！\s]+$/, '')
      .trim()
    text = traditionalTranscript(text)
      .replace(/啓/g, '啟')
      .replace(
        /^(?:弟兄姊妹[，, ]*)?(?:我們(?:一起)?(?:來看|來讀|翻到)|請大家(?:翻到|翻開)|請翻到|請翻開|請看)\s*/,
        ''
      )
    if (inhibitedSpeech(text)) return null
    const recent =
      previous && now >= previous.time && now - previous.time <= 5000 ? previous.text : ''
    // Resolve a shortened correction only when the preceding full book establishes the pair.
    const correction = text.match(
      /^(.*?)[。.…\s]*(?:對不起|抱歉|更正)[\s，,]*是?\s*(前書|後書)(.*)$/
    )
    if (correction) {
      const book = (correction[1].trim() || recent).match(/^(.+?)(?:前書|後書)$/)
      if (!book || !fullBookNames.has(book[1] + correction[2])) return null
      text = book[1] + correction[2] + correction[3]
    }
    if (fullBookNames.has(text.toLowerCase())) {
      this.pending = { text, time: now }
      return null
    }
    if (recent && /^(第?[零〇一二兩三四五六七八九十百\d]+|(?:chapter|verses?)\s+)/i.test(text))
      text = recent + ' ' + text
    let normalized = normalizeCitation(text.replace(/(\d)\s*[-–]\s*(\d)/g, '$1到$2')).trim()
    const embedded = [...normalized.matchAll(embeddedChineseReference)]
    if (embedded.length > 1) return null
    if (embedded.length === 1 && embedded[0][0] !== normalized) {
      const match = embedded[0]
      const before = normalized.slice(0, match.index).trimEnd()
      const after = normalized.slice(match.index + match[0].length).trimStart()
      if (/(?:不是|並非|不要|別讀|別看)$/.test(before) || /^(?:到|至|、|和第)/.test(after))
        return null
      const rest = after.replace(/^[。.…！!?？\s]+/u, '')
      if (/^(?:抱歉|更正|對不起|不是|應該是|我是說)/u.test(rest)) {
        const corrected = rest.match(
          /^(?:抱歉|更正|對不起|應該是|我是說)[\s，,:：]*是?\s*第?(\d+)\s*節$/u
        )
        const chapterPrefix = match[0].match(/^(.+?\d+\s*[章篇])/u)
        if (!corrected || !chapterPrefix) return null
        normalized = chapterPrefix[1] + corrected[1] + '節'
      } else {
        normalized = match[0]
      }
    }
    let chapterStart: [number, number, number] | undefined
    if (/(?:[章篇]|chapter\s*\d+)$/i.test(normalized)) {
      const chapter = suggestSpokenReference(normalized, books)
      if (!chapter) return null
      this.pending = { text: normalized, time: now }
      chapterStart = chapter.reference
    }
    const range = normalized.match(/^(.*?)(?:節?\s*(?:到|至|to|through)\s*第?)(\d+)\s*(?:節)?$/i)
    const startText = (range?.[1] ?? normalized).replace(/\bverses\b/i, 'verse')
    const ref = chapterStart ?? locateSpokenReference(startText, books)
    if (!ref) return null
    const [bookNumber, chapter, verse] = ref
    const endVerse = range ? Number(range[2]) : verse
    const book = books.find((b) => b.number === bookNumber)
    const verses = book?.chapters
      .find((c) => c.number === chapter)
      ?.verses.filter((v) => v.number >= verse && v.number <= endVerse)
    if (!book || !verses?.length || verses.length !== endVerse - verse + 1) return null
    return {
      bookNumber,
      chapter,
      verse,
      endVerse,
      ...(chapterStart && { wholeChapter: true as const }),
      bookName: book.name,
      text: verses.map((v) => v.text).join(' ')
    }
  }
}
