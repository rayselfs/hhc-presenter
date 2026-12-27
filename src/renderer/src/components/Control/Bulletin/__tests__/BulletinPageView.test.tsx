import { fireEvent, render, screen } from '@testing-library/react'
import type { BulletinPage } from '@shared/bulletin-reader'
import BulletinPageView from '../BulletinPageView'
import { highlightRuns, selectedHighlights } from '../bulletin-text'
import {
  bulletinHighlightKey,
  useBulletinHighlightsStore
} from '@renderer/stores/bulletin-highlights'

const page: BulletinPage = {
  id: 'page-2',
  label: '第 1 頁',
  blocks: [
    { id: 'a', fragments: [{ sentenceId: 's1', start: 2, text: '甲😀乙' }] },
    { id: 'b', fragments: [{ sentenceId: 's2', start: 0, text: '丙丁' }] }
  ]
}

it('reflows printed lines without moving Unicode highlights or changing paper slots', () => {
  const split = {
    ...page,
    blocks: [
      { id: 'a', sourceBlockId: 'p', fragments: [{ sentenceId: 's', start: 0, text: '😀甲' }] },
      { id: 'b', sourceBlockId: 'p', fragments: [{ sentenceId: 's', start: 2, text: '乙丙' }] }
    ]
  }
  const { container } = render(
    <BulletinPageView
      page={split}
      layout="reading"
      fontScale={1}
      highlights={[{ sentenceId: 's', start: 1, end: 3 }]}
    />
  )
  expect(container.querySelectorAll('p')).toHaveLength(1)
  expect(container.querySelector('p')?.textContent).toBe('😀甲乙丙')
  expect(Array.from(container.querySelectorAll('mark'), (m) => m.textContent).join('')).toBe('甲乙')
  expect(split.blocks[0].fragments).toHaveLength(1)
})

it('keeps simplified back-cover text and marks when paper styles are unavailable', () => {
  const back: BulletinPage = {
    id: 'back',
    label: '封底',
    locale: 'zh-Hans',
    blocks: [
      {
        id: 'h',
        kind: 'heading',
        fragments: [{ sentenceId: 'canonical-announcementsLabel', start: 0, text: '家教会公布栏' }]
      }
    ]
  }
  const { container } = render(
    <BulletinPageView
      page={back}
      fontScale={1}
      highlights={[{ sentenceId: 'canonical-contact', start: 0, end: 4 }]}
    />
  )
  expect(container.querySelector('article')?.lang).toBe('zh-Hans')
  expect(container.querySelector('mark')?.textContent).toBe('教会地址')
})

it('marks only the overlapping Unicode range of a split sentence', () => {
  expect(
    highlightRuns(page.blocks[0].fragments[0], [
      { sentenceId: 's1', start: 0, end: 3 },
      { sentenceId: 's1', start: 2, end: 4 }
    ])
      .filter((run) => run.marked)
      .map((run) => run.text)
      .join('')
  ).toBe('甲😀')
})

it('commits one cross-paragraph gesture in note mode, excluding text outside the page', () => {
  const onHighlight = vi.fn()
  const { rerender } = render(
    <BulletinPageView page={page} fontScale={1} highlights={[]} onHighlight={onHighlight} />
  )
  const region = screen.getByRole('region')
  const range = document.createRange()
  range.setStart(screen.getByText('甲😀乙').firstChild!, 1)
  range.setEnd(screen.getByText('丙丁').firstChild!, 1)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent.keyUp(region, { key: 'Shift' })
  expect(onHighlight).not.toHaveBeenCalled()
  rerender(
    <BulletinPageView
      page={page}
      fontScale={1}
      highlights={[]}
      onHighlight={onHighlight}
      noteMode
    />
  )
  fireEvent.keyUp(region, { key: 'Shift' })
  expect(onHighlight).toHaveBeenCalledExactlyOnceWith([
    { sentenceId: 's1', start: 3, end: 5 },
    { sentenceId: 's2', start: 0, end: 1 }
  ])
  expect(selection.rangeCount).toBe(0)
  range.selectNodeContents(document.body)
  selection.addRange(range)
  expect(selectedHighlights(region, selection)).toEqual([])
  selection.removeAllRanges()
})

it('rehydrates anchors by account and published edition without storing the text', async () => {
  const store = useBulletinHighlightsStore
  store.setState({ byEdition: {} })
  const key = bulletinHighlightKey('user', 'doc', 'general', 'zh-Hant', 3)
  const anchors = [{ sentenceId: 's1', start: 2, end: 4 }]
  store.getState().add(key, anchors)
  await store.persist.rehydrate()
  expect(store.getState().byEdition[key]).toEqual([anchors])
  expect(
    store.getState().byEdition[bulletinHighlightKey('other', 'doc', 'general', 'zh-Hant', 3)]
  ).toBeUndefined()
  expect(
    store.getState().byEdition[bulletinHighlightKey('user', 'doc', 'general', 'zh-Hant', 4)]
  ).toBeUndefined()
  store.getState().undo(key)
  expect(store.getState().byEdition[key]).toBeUndefined()
})

it('anchors scroll to a Unicode character across differently wrapped viewports', async () => {
  const { readPosition, followPosition } = await import('../bulletin-text')
  const rect = (top: number, height: number): DOMRect => new DOMRect(0, top, 100, height)
  const root = document.createElement('div')
  const fragment = document.createElement('span')
  fragment.dataset.bulletinSentence = 'long'
  fragment.dataset.start = '12'
  fragment.textContent = '甲乙丙丁戊己庚辛'
  root.append(fragment)
  let perLine = 2
  Object.defineProperty(root, 'clientHeight', { value: 100 })
  root.getBoundingClientRect = () => rect(0, 100)
  fragment.getBoundingClientRect = () => rect(-root.scrollTop, 80)
  const original = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: Range) {
      return rect(20 * Math.floor(this.startOffset / perLine) - root.scrollTop, 20)
    }
  })
  try {
    root.scrollTop = 23
    const position = readPosition(root)
    expect(position).toEqual({ sentenceId: 'long', offset: 14, within: -0.03 })
    perLine = 1
    followPosition(root, position!)
    expect(root.scrollTop).toBe(43)
  } finally {
    if (original) Object.defineProperty(Range.prototype, 'getBoundingClientRect', original)
    else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  }
})

it('groups the masthead and byline without changing highlights or the paper layout', () => {
  const fixed = (name: string, text: string): BulletinPage['blocks'][number] => ({
    id: name,
    kind: 'heading' as const,
    fragments: [{ sentenceId: 'canonical-' + name, start: 0, text }]
  })
  const article: BulletinPage = {
    id: 'cover',
    label: '封面',
    blocks: [
      fixed('date', 'Date'),
      fixed('issueNumber', 'Issue'),
      fixed('title', 'Title'),
      fixed('masthead', 'Weekly'),
      {
        id: 'topic',
        kind: 'heading',
        fragments: [{ sentenceId: 'title', start: 0, text: 'Topic' }]
      },
      fixed('speakerSeparator', '~'),
      {
        id: 'person',
        kind: 'paragraph',
        fragments: [{ sentenceId: 'author', start: 0, text: 'Author' }]
      }
    ]
  }
  const { container } = render(
    <BulletinPageView
      page={article}
      layout="reading"
      fontScale={1}
      highlights={[{ sentenceId: 'author', start: 0, end: 3 }]}
    />
  )
  expect(
    Array.from(container.querySelectorAll('[data-reading-kind]'), (x) =>
      x.getAttribute('data-reading-kind')
    )
  ).toEqual(['masthead', 'title', 'issueNumber', 'date', 'topic'])
  expect(container.querySelector('.bulletin-topic-title')?.textContent).toBe('Topic')
  expect(container.querySelector('mark')?.textContent).toBe('Aut')
  expect(article.blocks[0].id).toBe('date')
})

it('uses paragraph indents and stanza spacing independently of the printed line geometry', () => {
  const style = {
    fontSize: 10,
    lineHeight: 14,
    letterSpacing: 0,
    align: 'justify' as const,
    indent: 1,
    firstLineIndent: -1,
    spaceBefore: 0,
    spaceAfter: 0,
    sourceLine: false
  }
  const reading: BulletinPage = {
    ...page,
    blocks: [
      { ...page.blocks[0], kind: 'paragraph', readingTypography: style },
      { ...page.blocks[1], kind: 'lyrics', box: { x: 0, y: 0.4, width: 1, height: 0.02 } },
      {
        id: 'c',
        kind: 'lyrics',
        box: { x: 0, y: 0.5, width: 1, height: 0.02 },
        fragments: [{ sentenceId: 's3', start: 0, text: 'Line' }]
      }
    ]
  }
  const { container } = render(
    <BulletinPageView page={reading} layout="reading" fontScale={1} highlights={[]} />
  )
  expect(container.querySelector('[data-slot-id="a"]')).toHaveStyle({
    paddingInlineStart: '1em',
    textIndent: '-1em'
  })
  expect(container.querySelector('[data-slot-id="c"]')).toHaveAttribute('data-verse-gap')
})

it('keeps frames, plain announcements and song sections separate from the original paper styles', () => {
  const paragraph = { ...page.blocks[0], kind: 'paragraph' as const }
  const strong = { sentenceId: 'strong', start: 0, text: 'ABC', role: 'emphasis' as const }
  const song = { kind: 'lyrics' as const, box: { x: 0, y: 0.3, width: 0.1, height: 0.02 } }
  const edition: BulletinPage = {
    ...page,
    blocks: [
      { ...paragraph, readingRole: 'framed' },
      { ...paragraph, id: 'plain', readingRole: 'plain', fragments: [strong] },
      { ...song, id: 'number', fragments: [{ sentenceId: 'no', start: 0, text: '1' }] },
      {
        ...song,
        id: 'name',
        kind: 'heading',
        fragments: [{ sentenceId: 'title', start: 0, text: 'Test' }]
      },
      { ...song, id: 'label', fragments: [{ sentenceId: 'source', start: 0, text: 'Ref' }] },
      {
        ...song,
        id: 'line',
        box: { ...song.box, y: 0.35 },
        sourceBlockId: 'a',
        fragments: [{ sentenceId: 'line', start: 0, text: 'A' }]
      },
      {
        ...song,
        id: 'gap',
        sourceBlockId: 'a',
        box: { ...song.box, y: 0.5 },
        fragments: [{ sentenceId: 'line', start: 1, text: 'B' }]
      },
      {
        ...song,
        id: 'next',
        sourceBlockId: 'b',
        readingRole: 'stanza',
        box: { ...song.box, y: 0.52 },
        fragments: [{ sentenceId: 'second', start: 0, text: 'C' }]
      }
    ]
  }
  const { container } = render(
    <BulletinPageView
      page={edition}
      layout="reading"
      fontScale={1}
      highlights={[{ sentenceId: 'strong', start: 1, end: 2 }]}
    />
  )
  expect(container.querySelector('[data-reading-kind="framed"] h3')).toHaveTextContent('甲😀乙')
  expect(container.querySelector('[data-bulletin-sentence="strong"]')).toHaveAttribute(
    'data-font-role',
    'body'
  )
  expect(container.querySelector('mark')).toHaveTextContent('B')
  expect(edition.blocks[1].fragments[0].role).toBe('emphasis')
  expect(container.querySelector('.bulletin-song-title')).toHaveTextContent('Test')
  expect(container.querySelector('[data-slot-id="gap"]')).toHaveAttribute('data-verse-gap', 'line')
  expect(container.querySelector('[data-slot-id="next"]')).toHaveAttribute(
    'data-verse-gap',
    'stanza'
  )
})

it('preserves a wrapped song title and its marks after merging the number', () => {
  const box = { x: 0, y: 0.2, width: 0.1, height: 0.02 }
  const heading = { kind: 'heading' as const, sourceBlockId: 'title' }
  const song: BulletinPage = {
    ...page,
    blocks: [
      { id: 'n', box, kind: 'lyrics', fragments: [{ sentenceId: 'no', start: 0, text: '1' }] },
      { id: 'a', box, ...heading, fragments: [{ sentenceId: 's', start: 0, text: 'AB' }] },
      {
        id: 'b',
        box: { ...box, y: 0.22 },
        ...heading,
        fragments: [{ sentenceId: 's', start: 2, text: 'CD' }]
      }
    ]
  }
  const { container } = render(
    <BulletinPageView
      page={song}
      layout="reading"
      fontScale={1}
      highlights={[{ sentenceId: 's', start: 1, end: 3 }]}
    />
  )
  const title = container.querySelector('.bulletin-song-title')
  expect(title).toHaveTextContent('ABCD')
  expect(Array.from(title!.querySelectorAll('mark'), (m) => m.textContent).join('')).toBe('BC')
})
