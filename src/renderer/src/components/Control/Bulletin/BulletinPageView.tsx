import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  BulletinBlock,
  BulletinLayout,
  BulletinPage,
  BulletinHighlight,
  BulletinPosition
} from '@shared/bulletin-reader'
import './reading.css'
import {
  type ReadingBlock,
  readingBlocks,
  readingKind,
  readingStyle,
  verseGap
} from './reading-blocks'
import { followPosition, highlightRuns, readPosition, selectedHighlights } from './bulletin-text'

interface Props {
  page: BulletinPage
  audience?: boolean
  layout?: BulletinLayout
  fontScale: number
  highlights: BulletinHighlight[]
  noteMode?: boolean
  position?: BulletinPosition | null
  onPositionChange?: (position: BulletinPosition) => void
  onHighlight?: (ranges: BulletinHighlight[]) => void
}

function paperStyle(block: BulletinBlock, pageWidth: number): React.CSSProperties {
  const { box, typography: style } = block
  if (!box) return {}
  const pt = (value: number): string => (100 * value) / pageWidth + 'cqw'
  return {
    position: 'absolute',
    left: box.x * 100 + '%',
    top: box.y * 100 + '%',
    width: box.width * 100 + '%',
    ...(block.image || block.decoration ? { height: box.height * 100 + '%' } : {}),
    ...(block.decoration === 'frame' ? { border: '1px solid currentColor' } : {}),
    ...(block.decoration === 'rule' ? { borderTop: '1px solid currentColor' } : {}),
    ...(style
      ? {
          fontSize: pt(style.fontSize),
          lineHeight: pt(style.lineHeight),
          textAlign: style.align,
          letterSpacing: style.letterSpacing + 'em',
          paddingInlineStart: style.indent + 'em',
          textIndent: style.firstLineIndent + 'em',
          marginBlockStart: style.spaceBefore + 'em',
          marginBlockEnd: style.spaceAfter + 'em',
          whiteSpace: style.sourceLine ? ('pre' as const) : ('pre-wrap' as const)
        }
      : {})
  }
}

export default function BulletinPageView({
  page,
  layout = 'page',
  audience = false,
  fontScale,
  highlights,
  noteMode = false,
  position,
  onPositionChange,
  onHighlight
}: Props): React.JSX.Element {
  const paper = layout === 'reading' ? undefined : page.paper
  const blocks = useMemo<ReadingBlock[]>(
    () => (paper ? page.blocks : readingBlocks(page)),
    [page, paper]
  )
  const scroller = useRef<HTMLDivElement>(null)
  const anchor = useRef<BulletinPosition | null>(null)
  const frame = useRef<number | null>(null)
  useLayoutEffect(() => {
    const root = scroller.current
    if (root) {
      root.scrollTop = 0
      root.scrollLeft = 0
    }
    anchor.current = null
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
    }
  }, [page.id])

  useLayoutEffect(() => {
    const root = scroller.current
    if (!root) return
    if (position !== undefined) anchor.current = position
    if (anchor.current) followPosition(root, anchor.current)
  }, [page.id, position, fontScale, layout])

  useEffect(() => {
    const root = scroller.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (anchor.current) followPosition(root, anchor.current)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  function publishPosition(): void {
    if (!onPositionChange || frame.current !== null) return
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      const root = scroller.current
      const next = root && readPosition(root)
      if (next) {
        anchor.current = next
        onPositionChange!(next)
      }
    })
  }

  function commitSelection(): void {
    const root = scroller.current
    const selection = root?.ownerDocument.getSelection()
    if (!noteMode || !onHighlight || !root || !selection) return
    const ranges = selectedHighlights(root, selection)
    if (!ranges.length) return
    onHighlight(ranges)
    selection.removeAllRanges()
  }

  return (
    <div
      ref={scroller}
      role="region"
      aria-label={page.label}
      tabIndex={onPositionChange ? 0 : undefined}
      className={`h-full min-h-0 w-full overflow-y-auto overscroll-contain text-[#25231e] [container-type:size] ${paper ? 'bg-neutral-200' : 'bg-[#fffdf7]'} ${noteMode ? 'select-text' : 'select-none'}`}
      onScroll={publishPosition}
      onLoadCapture={() => {
        if (scroller.current && anchor.current) followPosition(scroller.current, anchor.current)
      }}
      onPointerUp={(event) => {
        if (event.button === 0) commitSelection()
      }}
      onKeyUp={(event) => {
        if (event.key === 'Shift') commitSelection()
      }}
    >
      <article
        data-bulletin-layout={paper ? layout : 'reading'}
        data-audience={audience || undefined}
        data-bulletin-renderer={paper?.version}
        lang={page.paper?.locale ?? page.locale}
        className={
          paper
            ? 'relative mx-auto overflow-hidden bg-white text-black shadow-sm [container-type:inline-size]'
            : 'bulletin-reading'
        }
        style={
          paper
            ? {
                width:
                  layout === 'width'
                    ? `${fontScale * 100}%`
                    : `min(${fontScale * 100}cqw, ${(fontScale * 100 * paper.width) / paper.height}cqh)`,
                aspectRatio: paper.width / paper.height,
                fontFamily: '"Songti TC","Songti SC","PMingLiU","SimSun",serif'
              }
            : {
                fontSize: audience
                  ? `calc(var(--audience-size, clamp(18px, 2.45cqw, 56px)) * ${fontScale})`
                  : 18 * fontScale
              }
        }
      >
        {blocks.map((block, index) => {
          const kind = paper ? undefined : readingKind(block, blocks[index + 1])
          const fixedId = block.fragments[0]?.sentenceId
          const divider =
            !paper &&
            ([
              'canonical-welcomeLabel',
              'canonical-verseLabel',
              'canonical-announcementsLabel',
              'canonical-prayersLabel'
            ].includes(fixedId) ||
              kind === 'visionMission' ||
              (kind === 'song' && blocks[index - 1]?.kind === 'lyrics'))
          const Tag = kind === 'framed' ? 'h3' : block.kind === 'heading' ? 'h2' : 'p'
          const byline =
            kind === 'topic'
              ? block.fragments.findIndex((f) => f.sentenceId === 'canonical-speakerSeparator')
              : -1
          const renderFragments = (fragments: BulletinBlock['fragments']): React.JSX.Element[] =>
            fragments.map((fragment) => (
              <span
                key={JSON.stringify([fragment.sentenceId, fragment.start])}
                data-bulletin-sentence={fragment.sentenceId}
                data-start={fragment.start}
                data-emphasis={(!paper && fragment.role === 'emphasis') || undefined}
                data-font-role={!paper && fragment.readingScripture ? 'scripture' : fragment.role}
                style={{
                  fontWeight: fragment.role === 'emphasis' ? 700 : undefined,
                  fontFamily:
                    paper && fragment.role === 'scripture'
                      ? '"Kaiti TC","KaiTi","DFKai-SB",serif'
                      : undefined,
                  fontSize:
                    paper && fragment.fontSize && block.typography
                      ? fragment.fontSize / block.typography.fontSize + 'em'
                      : undefined
                }}
              >
                {highlightRuns(fragment, highlights).map((run) =>
                  run.marked ? (
                    <mark key={run.start} className="bg-[#ffeb58] text-[#221e10]">
                      {run.text}
                    </mark>
                  ) : (
                    <span key={run.start}>{run.text}</span>
                  )
                )}
              </span>
            ))
          return (
            <div
              key={block.id}
              data-slot-id={block.id}
              data-reading-kind={kind}
              data-fixed={
                !paper && fixedId?.startsWith('canonical-') ? fixedId.slice(10) : undefined
              }
              data-divider={divider || undefined}
              data-verse-gap={paper ? undefined : verseGap(blocks[index - 1], block)}
              style={paper ? paperStyle(block, paper.width) : readingStyle(block)}
            >
              {block.image && block.image.src.startsWith('data:image/png;base64,') && (
                <img
                  src={block.image.src}
                  alt={block.image.alt}
                  className={paper ? 'size-full object-contain' : 'mx-auto h-auto max-w-full'}
                />
              )}
              <Tag
                className={
                  paper
                    ? `[white-space:inherit] ${block.kind === 'heading' ? 'font-bold' : ''}`
                    : undefined
                }
              >
                {kind === 'topic' ? (
                  <>
                    <span className="bulletin-topic-title">
                      {renderFragments(
                        byline < 0 ? block.fragments : block.fragments.slice(0, byline)
                      )}
                    </span>
                    {byline >= 0 && (
                      <span>
                        {renderFragments(block.fragments.slice(byline, byline + 1))}{' '}
                        {renderFragments(block.fragments.slice(byline + 1))}
                      </span>
                    )}
                  </>
                ) : kind === 'song' && block.songParts ? (
                  block.songParts.map((part) => (
                    <span
                      key={part.id}
                      className={part.kind === 'heading' ? 'bulletin-song-title' : undefined}
                    >
                      {renderFragments(part.fragments)}
                    </span>
                  ))
                ) : (
                  renderFragments(block.fragments)
                )}
              </Tag>
            </div>
          )
        })}
      </article>
    </div>
  )
}
