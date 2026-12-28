export type BulletinLayout = 'page' | 'width' | 'reading'
export interface BulletinBox {
  x: number
  y: number
  width: number
  height: number
}
export interface BulletinTypography {
  fontSize: number
  lineHeight: number
  letterSpacing: number
  align: 'left' | 'right' | 'center' | 'justify'
  indent: number
  firstLineIndent: number
  spaceBefore: number
  spaceAfter: number
  sourceLine: boolean
}
export interface BulletinFragment {
  readingScripture?: boolean
  role?: 'body' | 'scripture' | 'emphasis' | 'reference' | 'foreignText' | 'symbol'
  fontSize?: number
  sentenceId: string
  /** Unicode code-point offset of the fragment in the published sentence. */
  start: number
  text: string
}

export interface BulletinBlock {
  sourceBlockId?: string
  readingRole?: 'framed' | 'plain' | 'stanza'
  box?: BulletinBox
  typography?: BulletinTypography
  /** The original paragraph style, before paper slot and continuation overrides. */
  readingTypography?: BulletinTypography
  decoration?: 'rule' | 'frame'
  id: string
  kind?: 'heading' | 'paragraph' | 'lyrics'
  fragments: BulletinFragment[]
  image?: { src: string; alt: string }
}

export interface BulletinPage {
  locale?: 'zh-Hant' | 'zh-Hans' | 'en'
  paper?: { width: number; height: number; locale: string; version: string }
  id: string
  label: string
  blocks: BulletinBlock[]
}

export interface BulletinHighlight {
  sentenceId: string
  start: number
  end: number
}

export type BulletinPosition =
  | { scrollRatio: number; horizontalRatio?: number }
  | {
      sentenceId: string
      offset: number
      /** Position of the anchored character relative to the viewport height. */
      within: number
    }

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}
export function isPaperBox(value: unknown): value is BulletinBox {
  if (!value || typeof value !== 'object') return false
  const box = value as Partial<BulletinBox>
  return (
    finite(box.x, 0, 1) &&
    finite(box.y, 0, 1) &&
    finite(box.width, 0.000001, 1) &&
    finite(box.height, 0.000001, 1) &&
    box.x + box.width <= 1.00001 &&
    box.y + box.height <= 1.00001
  )
}
export function isPaperType(value: unknown): value is BulletinTypography {
  if (!value || typeof value !== 'object') return false
  const style = value as Partial<BulletinTypography>
  return (
    finite(style.fontSize, 1, 300) &&
    finite(style.lineHeight, 1, 400) &&
    finite(style.letterSpacing, -2, 5) &&
    finite(style.indent, 0, 100) &&
    finite(style.firstLineIndent, -100, 100) &&
    finite(style.spaceBefore, -100, 100) &&
    finite(style.spaceAfter, -100, 100) &&
    typeof style.align === 'string' &&
    ['left', 'right', 'center', 'justify'].includes(style.align) &&
    typeof style.sourceLine === 'boolean'
  )
}
export function isPaperSize(value: unknown): value is NonNullable<BulletinPage['paper']> {
  if (!value || typeof value !== 'object') return false
  const page = value as Partial<NonNullable<BulletinPage['paper']>>
  return (
    finite(page.width, 50, 5000) &&
    finite(page.height, 50, 5000) &&
    typeof page.version === 'string' &&
    /^v(?:[1-9]|1[0-3])$/.test(page.version) &&
    typeof page.locale === 'string' &&
    ['zh-Hant', 'zh-Hans', 'en'].includes(page.locale)
  )
}
export function isFontRole(role: unknown): role is NonNullable<BulletinFragment['role']> {
  return (
    typeof role === 'string' &&
    ['body', 'scripture', 'emphasis', 'reference', 'foreignText', 'symbol'].includes(role)
  )
}
