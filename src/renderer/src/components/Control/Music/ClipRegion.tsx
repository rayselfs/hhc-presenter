import { Fragment, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw } from 'lucide-react'
import { snapEnd } from '@renderer/lib/music/transport'
import { useMusicRuntime } from '@renderer/stores/music'
import type { MusicPad } from '@renderer/stores/music'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import './region.css'

type Props = {
  pad: MusicPad
  color: string
  edit?: (changes: Partial<MusicPad>) => void
}

const edges = ['start', 'end', 'loopStart', 'loopEnd'] as const
type Edge = (typeof edges)[number]
type Region = Record<Edge, number>

function region(pad: MusicPad, duration: number): Region {
  const start = pad.start ?? 0
  const end = pad.end ?? duration
  const loopStart = Math.max(start, pad.loopStart ?? start)
  const loopEnd = Math.min(end, pad.loopEnd ?? end)
  if (loopEnd - loopStart < 0.001 - 1e-9) return { start, end, loopStart: start, loopEnd: end }
  return { start, end, loopStart, loopEnd }
}

export function Wave(props: Props): React.JSX.Element {
  return <ClipRegion key={props.pad.id} {...props} />
}

function ClipRegion({ pad, color, edit }: Props): React.JSX.Element {
  const { t } = useTranslation()
  const service = useMusicEngine()
  const bpm = useMusicRuntime((state) => state.transport.bpm)
  const samples = service?.samples(pad.itemId)
  const duration = service?.duration(pad.itemId) ?? 0
  const [drag, setDrag] = useState<Region>()
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 1000, 110)
    if (!samples) return
    ctx.fillStyle = color
    for (let x = 0; x < 1000; x++) {
      const start = Math.floor((x * samples.length) / 1000)
      const end = Math.floor(((x + 1) * samples.length) / 1000)
      let high = 0,
        low = 0
      for (let i = start; i < end; i++) {
        high = Math.max(high, samples[i])
        low = Math.min(low, samples[i])
      }
      ctx.fillRect(x, 55 - high * 54, 1, Math.max(1, (high - low) * 54))
    }
  }, [samples, color])
  if (duration < 0.001) return <canvas className="mp-wave" width={1000} height={110} ref={canvas} />
  const current = region(pad, duration)
  const view = drag ?? current
  const snapped = snapEnd(current.loopStart, current.loopEnd, current.end, bpm)
  const bounds: Record<Edge, [number, number]> = {
    start: [0, current.end - 0.001],
    end: [current.start + 0.001, duration],
    loopStart: [current.start, current.loopEnd - 0.001],
    loopEnd: [current.loopStart + 0.001, current.end]
  }
  // Preserve implicit loop edges when the outer trim moves.
  const move = (edge: Edge, seconds: number): Region => {
    const [min, max] = bounds[edge]
    const value = Math.min(max, Math.max(min, Math.round(seconds * 1000) / 1000))
    return region({ ...pad, [edge]: value }, duration)
  }
  const commit = ({ start, end, loopStart, loopEnd }: Region): void => {
    edit?.({
      start: start || undefined,
      end: end === duration ? undefined : end,
      loopStart: loopStart === start ? undefined : loopStart,
      loopEnd: loopEnd === end ? undefined : loopEnd
    })
  }
  const percent = (seconds: number): string => (100 * seconds) / duration + '%'
  const pairs = pad.loop ? [0, 2] : [0]
  return (
    <div className="mp-region">
      <div className="mp-timeline">
        <canvas className="mp-wave" width={1000} height={110} ref={canvas} />
        {pairs.map((i) => {
          const a = edges[i],
            b = edges[i + 1]
          return (
            <div
              key={i}
              className={i ? 'mp-cycle' : 'mp-cut'}
              style={{ left: percent(view[a]), right: percent(duration - view[b]) }}
            >
              {edit &&
                [a, b].map((edge, n) => (
                  <div
                    key={edge}
                    className={n ? 'mp-edge right' : 'mp-edge left'}
                    aria-hidden="true"
                    data-testid={'handle-' + edge}
                    onPointerDown={(e) => {
                      if (!e.isPrimary || e.button !== 0) return
                      e.currentTarget.setPointerCapture(e.pointerId)
                      setDrag(current)
                    }}
                    onPointerMove={(e) => {
                      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                      const box = canvas.current?.getBoundingClientRect()
                      if (box?.width)
                        setDrag(move(edge, (duration * (e.clientX - box.left)) / box.width))
                    }}
                    onPointerUp={(e) => {
                      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                      if (drag) commit(drag)
                      setDrag(undefined)
                    }}
                    onLostPointerCapture={() => setDrag(undefined)}
                  />
                ))}
            </div>
          )
        })}
      </div>
      {edit && (
        <div className="mp-region-fields">
          {pairs.map((i) => {
            const name = t(i ? 'music.loop' : 'music.region')
            return (
              <span key={i}>
                {name}
                {edges.slice(i, i + 2).map((edge, n) => {
                  const label = name + ' ' + t(n ? 'music.regionEnd' : 'music.regionStart') + ' (s)'
                  const [min, max] = bounds[edge]
                  const value = view[edge].toFixed(3)
                  return (
                    <Fragment key={edge + value}>
                      {n === 1 && '–'}
                      <input
                        type="number"
                        step={0.001}
                        min={min}
                        max={max}
                        data-testid={'region-' + edge}
                        aria-label={label}
                        title={label}
                        defaultValue={value}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape' || e.key === 'Enter') {
                            e.stopPropagation()
                            e.preventDefault()
                            if (e.key === 'Escape') e.currentTarget.value = value
                            e.currentTarget.blur()
                          }
                        }}
                        onBlur={(e) => {
                          const v = e.currentTarget.valueAsNumber
                          e.currentTarget.value = value
                          if (
                            Number.isFinite(v) &&
                            v !== Number(value) &&
                            v >= min - 1e-9 &&
                            v <= max + 1e-9
                          )
                            commit(move(edge, v))
                        }}
                      />
                    </Fragment>
                  )
                })}
                s
              </span>
            )
          })}
          {pad.loop && (
            <button
              disabled={snapped === undefined}
              data-testid="snap-loop"
              title={t('music.snapLoop')}
              aria-label={t('music.snapLoop')}
              onClick={() => snapped !== undefined && commit({ ...current, loopEnd: snapped })}
            >
              ♩
            </button>
          )}
          <button
            aria-label={t('timer.reset') + ' ' + t('music.region')}
            title={t('timer.reset')}
            onClick={() => commit({ start: 0, end: duration, loopStart: 0, loopEnd: duration })}
          >
            <RotateCcw size={13} />
          </button>
        </div>
      )}
    </div>
  )
}
