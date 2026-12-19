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
      el.title = t('music.' + (!meter && index === 8 ? 'meterOff' : 'clearPeak'))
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
          aria-label={t('music.' + mode) + ' ' + label}
          title={t('music.' + mode)}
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
export function Wave({ id, color }: { id: string; color: string }): React.JSX.Element {
  const service = useMusicEngine()
  const samples = service?.samples(id)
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
  return <canvas className="mp-wave" width={1000} height={110} ref={canvas} />
}
