import { Play, Square, Repeat2, Hand, AlertTriangle } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import type { MusicPad } from '@renderer/stores/music'
import { useMusicRuntime } from '@renderer/stores/music'
import { colors } from './colors'
export default function PadButton({
  pad,
  slot,
  selected,
  edit,
  select,
  keep,
  missing
}: {
  pad: MusicPad | null
  slot: number
  selected: boolean
  edit: boolean
  select: () => void
  keep: boolean
  missing: boolean
}): React.JSX.Element {
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const held = useRef(new Set<string>())
  const active = !!pad && live.active.some((v) => v.id === pad.id)
  const queued = !!pad && live.queued.some((v) => v.id === pad.id)
  const ready = !!pad && live.ready.includes('pad:' + pad.itemId)
  const error = missing || !!(pad && live.errors['pad:' + pad.itemId])
  const token = (key: string): string => 'ui:' + slot + ':' + key
  const down = (key: string): void => {
    if (edit || !pad || held.current.has(key)) return
    held.current.add(key)
    select()
    engine?.press(pad, key)
  }
  const up = (key: string): void => {
    held.current.delete(key)
    engine?.release(key)
  }
  useEffect(() => {
    const keys = held.current
    const release = (): void => {
      keys.forEach((k) => engine?.release(k))
      keys.clear()
    }
    window.addEventListener('blur', release)
    return () => {
      release()
      window.removeEventListener('blur', release)
    }
  }, [engine, pad?.id, edit])
  return (
    <button
      data-testid={'pad-' + slot}
      className={
        'mp-pad' +
        (pad ? ' assigned' : '') +
        (selected ? ' selected' : '') +
        (queued ? ' queued' : '') +
        (active ? ' active' : '')
      }
      aria-label={slot + 1 + ' ' + (pad?.label ?? '')}
      aria-pressed={active}
      style={pad ? { backgroundColor: colors[pad.color] } : undefined}
      disabled={!edit && (!ready || live.fading)}
      onPointerDown={(e) => {
        if (e.button === 0 && !edit) {
          e.currentTarget.setPointerCapture(e.pointerId)
          down(token(String(e.pointerId)))
        }
      }}
      onLostPointerCapture={(e) => up(token(String(e.pointerId)))}
      onPointerUp={(e) => up(token(String(e.pointerId)))}
      onPointerCancel={(e) => up(token(String(e.pointerId)))}
      onKeyDown={(e) => {
        if (!edit && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault()
          if (!e.repeat) down(token(e.code))
        }
      }}
      onKeyUp={(e) => {
        if (!edit && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault()
          up(token(e.code))
        }
      }}
      onBlur={() => {
        for (const key of held.current) if (!/\d$/.test(key)) up(key)
      }}
      onClick={(e) => {
        if (edit) select()
        else if (!e.detail && pad?.mode !== 'gate' && pad?.mode !== 'repeat') {
          down(token('click'))
          up(token('click'))
        }
      }}
    >
      <span className="mp-launch">
        {queued ? (
          '◷'
        ) : error ? (
          <AlertTriangle size={13} />
        ) : pad ? (
          <Play size={12} fill="currentColor" />
        ) : keep ? (
          '→'
        ) : (
          <Square size={7} fill="currentColor" />
        )}
      </span>
      <span>{pad?.label}</span>
      {pad?.mode === 'gate' ? (
        <Hand size={12} />
      ) : pad?.loop || pad?.mode === 'repeat' ? (
        <Repeat2 size={13} />
      ) : null}
    </button>
  )
}
