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

export function readingBlocks(page: BulletinPage): BulletinBlock[] {
  const cover = page.blocks.some((block) => fixed(block) === 'masthead')
  const back =
    page.label === '封底' && page.blocks.some((block) => fixed(block) === 'announcementsLabel')
  const result: BulletinBlock[] = []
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
  for (const block of page.blocks) {
    const key = fixed(block)
    if (block.decoration || key === 'titleLabel' || (cover && coverOrder.includes(key))) continue
    if (!cover && (key === 'title' || key === 'subtitle') && hasByline) continue
    const previous = result.at(-1)
    // A paper line can split a paragraph and even a highlighted sentence.
    const continuation =
      block.sourceBlockId &&
      previous?.sourceBlockId === block.sourceBlockId &&
      block.kind !== 'lyrics'
    const byline =
      previous?.kind === 'heading' &&
      (key === 'speakerSeparator' ||
        previous.fragments.at(-1)?.sentenceId === 'canonical-speakerSeparator')
    const songTitle =
      previous?.box &&
      previous.box.y === block.box?.y &&
      ((block.kind === 'heading' && previous.kind === 'lyrics') ||
        (previous.kind === 'heading' && block.kind === 'lyrics'))
    if (previous && (continuation || byline || songTitle)) {
      result[result.length - 1] = {
        ...previous,
        kind: songTitle ? 'heading' : previous.kind,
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
