import type { BulletinBlock, BulletinPage } from '@shared/bulletin-reader'

const coverOrder = [
  'masthead',
  'title',
  'subtitle',
  'issueNumber',
  'date',
  'visionMission',
  'visionFellowship',
  'visionCommitment'
]
function fixed(block: BulletinBlock): string {
  const id = block.fragments[0]?.sentenceId
  return id?.startsWith('canonical-') ? id.slice('canonical-'.length) : ''
}

function label(id: string, text: string, kind: BulletinBlock['kind']): BulletinBlock {
  return { id, kind, fragments: [{ sentenceId: id, start: 0, text }] }
}

function contact(simplified: boolean): string {
  return [
    simplified ? '教会地址：台北市仁爱路三段 29 号 B1' : '教會地址：臺北市仁愛路三段 29 號 B1',
    'Address:No.29,B1,Sec3,Ren-Ai.Rd,Taipei,Taiwan',
    (simplified ? '电子邮件' : '電子郵件') + ' (E-mail)：home.church@msa.hinet.net',
    (simplified ? '教会网址' : '教會網址') + ' (Website)：www.alive.org.tw',
    (simplified ? '电话' : '電話') + ' (Phone)：(02) 2776-1157 / 8773-1972',
    (simplified ? '传真' : '傳真') + ' (Fax)：(02) 2781-4980'
  ].join('\n')
}

export interface ReadingBlock extends BulletinBlock {
  songParts?: BulletinBlock[]
}

export function readingBlocks(page: BulletinPage): ReadingBlock[] {
  const cover = page.blocks.some((block) => fixed(block) === 'masthead')
  const back =
    page.label === '封底' && page.blocks.some((block) => fixed(block) === 'announcementsLabel')
  const result: ReadingBlock[] = []
  const hasByline = page.blocks.some((b) => fixed(b) === 'speakerSeparator')
  if (cover) {
    for (const key of coverOrder) {
      const block = page.blocks.find((b) => fixed(b) === key)
      if (!block) continue
      if (key === 'visionMission') {
        // The online reader uses today's masthead even when the paper snapshot predates it.
        const text = block.fragments[0].text
          .replace(/^異象使命：遍地華人興起/, '異象使命：華人遍地興起')
          .replace(/^异象使命：遍地华人兴起/, '异象使命：华人遍地兴起')
        result.push(label(block.fragments[0].sentenceId, text, 'heading'))
      } else result.push(block)
    }
  }
  if (back && !page.blocks.some((block) => fixed(block) === 'summaryLabel'))
    result.push(label('canonical-summaryLabel', '信息摘要', 'heading'))
  for (let block of page.blocks) {
    const key = fixed(block)
    if (block.decoration || key === 'titleLabel' || (cover && coverOrder.includes(key))) continue
    if (!cover && (key === 'title' || key === 'subtitle') && hasByline) continue
    const previous = result.at(-1)
    if (block.readingRole === 'plain') {
      block = {
        ...block,
        kind: 'paragraph',
        fragments: block.fragments.map((f) =>
          f.role === 'symbol' ? f : { ...f, role: 'body', readingScripture: false }
        )
      }
    }
    // A paper line can split a paragraph and even a highlighted sentence.
    const continuedPart =
      block.sourceBlockId && block.kind !== 'lyrics'
        ? (previous?.songParts ?? (previous ? [previous] : [])).find(
            (part) => part.sourceBlockId === block.sourceBlockId
          )
        : undefined
    const byline =
      previous?.kind === 'heading' &&
      (key === 'speakerSeparator' ||
        previous.fragments.at(-1)?.sentenceId === 'canonical-speakerSeparator')
    const songTitle =
      previous?.box &&
      previous.box.y === block.box?.y &&
      ((block.kind === 'heading' && previous.kind === 'lyrics') ||
        (previous.kind === 'heading' && block.kind === 'lyrics'))
    if (previous && (continuedPart || byline || songTitle)) {
      let songParts = previous.songParts
      if (songParts && continuedPart) {
        songParts = songParts.map((part) =>
          part === continuedPart
            ? { ...part, fragments: [...part.fragments, ...block.fragments] }
            : part
        )
      } else if (songTitle || songParts) {
        songParts = [...(songParts ?? [previous]), block]
      }
      result[result.length - 1] = {
        ...previous,
        kind: songTitle ? 'heading' : previous.kind,
        songParts,
        fragments: [...previous.fragments, ...block.fragments]
      }
    } else result.push(block)
  }
  if (back)
    result.push(
      label(
        'canonical-contact',
        contact((page.paper?.locale ?? page.locale) === 'zh-Hans'),
        'paragraph'
      )
    )
  return result
}

// Classify the merged block, not the paper line, to preserve the original selection anchors.
export function readingKind(block: ReadingBlock, next?: BulletinBlock): string {
  if (block.readingRole === 'framed') return 'framed'
  if (block.songParts) return 'song'
  const key = fixed(block)
  if (coverOrder.includes(key) || key === 'contact') return key
  if (block.kind === 'heading' && !key) {
    return next?.kind === 'lyrics' ? 'song' : 'topic'
  }
  return block.kind ?? 'paragraph'
}

export function readingStyle(block: BulletinBlock): React.CSSProperties | undefined {
  const lyrics = block.kind === 'lyrics'
  if ((!lyrics && block.kind !== 'paragraph') || fixed(block) || block.readingRole === 'framed')
    return
  const style = block.readingTypography ?? block.typography
  if (!style) return lyrics ? undefined : { textAlign: 'justify' }
  // Hanging indents must never escape the start of the reading column.
  const indent = Math.min(2, style.indent)
  const firstLine = lyrics && block.fragments[0]?.start !== 0 ? 0 : style.firstLineIndent
  return {
    textAlign: style.align,
    paddingInlineStart: indent + 'em',
    textIndent: Math.max(-indent, Math.min(2, firstLine)) + 'em',
    marginBlockStart: lyrics ? undefined : Math.max(0, Math.min(2, style.spaceBefore)) + 'em',
    marginBlockEnd: lyrics ? undefined : Math.max(0.6, Math.min(2, style.spaceAfter)) + 'em'
  }
}

export function verseGap(
  previous: BulletinBlock | undefined,
  block: BulletinBlock
): 'line' | 'stanza' | undefined {
  if (previous?.kind !== 'lyrics' || block.kind !== 'lyrics') return
  if (block.readingRole === 'stanza') return 'stanza'
  if (!previous.box || !block.box) return
  const distance = block.box.y - previous.box.y
  if (distance <= 2 * Math.max(block.box.height, previous.box.height)) return
  return block.sourceBlockId && block.sourceBlockId === previous.sourceBlockId ? 'line' : 'stanza'
}
