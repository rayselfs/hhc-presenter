import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useMusicRuntime, useMusicStore } from '@renderer/stores/music'

import { colors } from './colors'
function Meter({ index }: { index: number }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const service = useMusicEngine()
  const enabled = useMusicRuntime((s) => s.enabled)
  useEffect(() => {
    const el = ref.current
    if (!el || !service || !enabled) return
    let samples = new Float32Array(0)
    let overUntil = 0
    const timer = setInterval(() => {
      const meter = service.meter(index)
      if (!meter) {
        el.parentElement?.classList.remove('over')
        el.style.height = '0'
        return
      }
      if (samples.length !== meter.fftSize) samples = new Float32Array(meter.fftSize)
      meter.getFloatTimeDomainData(samples)
      let peak = 0
      for (const s of samples) peak = Math.max(peak, Math.abs(s))
      el.style.height = Math.min(100, Math.max(0, 100 + 40 * Math.log10(peak))) + '%'
      const now = performance.now()
      if (peak >= 1) overUntil = now + 1200
      el.parentElement?.classList.toggle('over', now < overUntil)
    }, 80)
    return () => {
      clearInterval(timer)
      el.parentElement?.classList.remove('over')
      el.style.height = '0'
    }
  }, [index, service, enabled])
  return (
    <div className="mp-meter">
      <div ref={ref} />
    </div>
  )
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
