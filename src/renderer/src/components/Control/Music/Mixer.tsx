import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useMusicRuntime, useMusicStore } from '@renderer/stores/music'

import { colors } from './colors'
function Meter({ index }: { index: number }): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null)
  const engine = useMusicEngine()
  const { t } = useTranslation()
  const enabled = useMusicRuntime((s) => s.enabled)
  useEffect(() => {
    const el = ref.current
    if (!el || !engine || !enabled) return
    const timer = setInterval(() => {
      const meter = engine.meter(index)
      el.title = t(!meter && index === 8 ? 'music.meterOff' : 'music.clearPeak')
      el.classList.toggle('missing', index === 8 && !meter)
      for (let i = 0; i < 2; i++) {
        const lane = el.children[i] as HTMLElement
        lane.classList.toggle('over', meter?.clipped[i] ?? false)
        const peak = meter?.level[i] ?? 0
        lane.style.setProperty(
          '--peak',
          Math.min(100, Math.max(0, 100 + 40 * Math.log10(peak))) + '%'
        )
      }
    }, 65)
    return () => clearInterval(timer)
  }, [index, engine, enabled, t])
  return (
    <button
      className="mp-meter"
      aria-label={t('music.clearPeak') + ' ' + (index + 1)}
      ref={ref}
      onClick={() => engine?.meter(index)?.clipped.fill(false)}
    >
      <i />
      <i />
    </button>
  )
}
export function MixSwitches({ index, label }: { index: number; label: string }): React.JSX.Element {
  const engine = useMusicEngine()
  const { t } = useTranslation()
  const { mute, solo } = useMusicRuntime()
  return (
    <span className="mp-switches">
      {(['mute', 'solo'] as const).map((mode) => (
        <button
          key={mode}
          aria-label={t(mode === 'mute' ? 'music.mute' : 'music.solo') + ' ' + label}
          title={t(mode === 'mute' ? 'music.mute' : 'music.solo') + ' · Enter / Space'}
          aria-pressed={(mode === 'mute' ? mute : solo)?.includes(index) ?? false}
          onClick={() => engine?.toggleMix(mode, index)}
        >
          {mode === 'mute' ? 'M' : 'S'}
        </button>
      ))}
    </span>
  )
}
export function TrackProgress({ index }: { index: number }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)
  const engine = useMusicEngine()
  useEffect(() => {
    const el = ref.current
    if (!el || !engine) return
    const timer = setInterval(() => {
      const v = engine.trackStatus(index)
      el.style.setProperty('--played', v ? (100 * v.position) / v.length + '%' : '0%')
      el.textContent = v
        ? (v.loop
            ? '↻ ' + Math.floor((v.position / v.length) * 100) + '%'
            : Math.ceil(v.length - v.position) + 's') + (v.count > 1 ? ' +' + (v.count - 1) : '')
        : ''
    }, 100)
    return () => clearInterval(timer)
  }, [engine, index])
  return <span ref={ref} className="mp-progress" />
}
export function Mixer({ index }: { index: number }): React.JSX.Element {
  const { t } = useTranslation()
  const { config, edit } = useMusicStore()
  const main = index === 8
  const value = main ? config.master : config.channels[index]
  const label = main
    ? t('music.main')
    : config.tracks[index] || t('music.track') + ' ' + (index + 1)
  return (
    <div className="mp-strip">
      <div className="mp-db">{value === 0 ? '−∞' : (20 * Math.log10(value)).toFixed(1)} dB</div>
      <div className="mp-fader">
        <div className="mp-ticks" />
        <input
          type="range"
          aria-label={label}
          min="0"
          max="1"
          step="0.01"
          value={value}
          onChange={(e) =>
            edit((c) => {
              if (main) c.master = Number(e.target.value)
              else c.channels[index] = Number(e.target.value)
            })
          }
        />
        <Meter index={index} />
      </div>
      {!main && <MixSwitches index={index} label={label} />}
      <strong style={{ background: main ? '#ffc95a' : colors[index] }}>
        {main ? t('music.main') : index + 1}
      </strong>
    </div>
  )
}
export { Wave } from './ClipRegion'
