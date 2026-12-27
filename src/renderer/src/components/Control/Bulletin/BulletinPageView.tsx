import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  BulletinBlock,
  BulletinLayout,
  BulletinPage,
  BulletinHighlight,
  BulletinPosition
} from '@shared/bulletin-reader'
import { readingBlocks } from './reading-blocks'
import { followPosition, highlightRuns, readPosition, selectedHighlights } from './bulletin-text'

interface Props {
  page: BulletinPage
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
  fontScale,
  highlights,
  noteMode = false,
  position,
  onPositionChange,
  onHighlight
}: Props): React.JSX.Element {
  const paper = layout === 'reading' ? undefined : page.paper
  const blocks = useMemo(() => (paper ? page.blocks : readingBlocks(page)), [page, paper])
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
        data-bulletin-renderer={paper?.version}
        lang={page.paper?.locale ?? page.locale}
        className={
          paper
            ? 'relative mx-auto overflow-hidden bg-white text-black shadow-sm [container-type:inline-size]'
            : 'mx-auto w-full max-w-[43em] px-[5%] py-[1.2em] leading-[1.8] [overflow-wrap:anywhere]'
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
                fontSize: `calc(clamp(1.125rem, 2.45cqw, 3.5rem) * ${fontScale})`,
                fontFamily: '"Songti TC","Songti SC","PMingLiU","SimSun",serif'
              }
        }
      >
        {blocks.map((block) => {
          const fixedId = block.fragments[0]?.sentenceId
          const masthead = fixedId === 'canonical-masthead'
          const footer = fixedId === 'canonical-contact'
          const Tag = block.kind === 'heading' ? 'h2' : 'p'
          return (
            <div
              key={block.id}
              data-slot-id={block.id}
              style={
                paper
                  ? paperStyle(block, paper.width)
                  : {
                      textAlign:
                        block.kind === 'heading' && page.label === '封面'
                          ? 'center'
                          : block.kind === 'paragraph' && !footer
                            ? 'justify'
                            : 'start',
                      fontSize: masthead
                        ? '1.45em'
                        : footer
                          ? '0.9em'
                          : block.kind === 'heading'
                            ? '1.167em'
                            : undefined,
                      letterSpacing: masthead ? '0.08em' : undefined,
                      lineHeight: block.kind === 'heading' ? 1.5 : 1.8,
                      marginBottom: block.kind === 'lyrics' ? 0 : '0.6em',
                      textIndent:
                        block.kind === 'paragraph' && block.typography?.firstLineIndent
                          ? block.typography.firstLineIndent + 'em'
                          : undefined
                    }
              }
              className={paper ? '' : 'mb-[0.75em] last:mb-0'}
            >
              {block.image && block.image.src.startsWith('data:image/png;base64,') && (
                <img
                  src={block.image.src}
                  alt={block.image.alt}
                  className={paper ? 'size-full object-contain' : 'mx-auto h-auto max-w-full'}
                />
              )}
              <Tag
                className={`${paper ? '[white-space:inherit]' : 'whitespace-pre-wrap'} ${block.kind === 'heading' ? (paper ? 'font-bold' : 'font-bold leading-snug') : ''}`}
              >
                {block.fragments.map((fragment) => (
                  <span
                    key={JSON.stringify([fragment.sentenceId, fragment.start])}
                    data-bulletin-sentence={fragment.sentenceId}
                    data-start={fragment.start}
                    data-font-role={fragment.role}
                    style={{
                      fontWeight: fragment.role === 'emphasis' ? 700 : undefined,
                      fontFamily:
                        fragment.role === 'scripture'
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
                ))}
              </Tag>
            </div>
          )
        })}
      </article>
    </div>
  )
}
