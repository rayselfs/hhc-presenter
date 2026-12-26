import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useMusicRuntime } from '@renderer/stores/music'
import { useAudioPreferences, useAudioDevices } from '@renderer/stores/audio-devices'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useConfirm } from '@renderer/contexts/ConfirmDialogContext'

export function InputMeter(): React.JSX.Element {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const meter = useRef<HTMLMeterElement>(null)
  useEffect(() => {
    if (!engine) return
    const timer = setInterval(() => {
      if (meter.current) meter.current.value = 20 * Math.log10(Math.max(0.001, engine.inputLevel()))
    }, 80)
    return () => clearInterval(timer)
  }, [engine])
  return (
    <meter
      ref={meter}
      aria-label={t('music.inputLevel')}
      min={-60}
      max={0}
      high={-3}
      optimum={-20}
      value={-60}
      className="w-24"
    />
  )
}

export default function InputMonitor(): React.JSX.Element | null {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const confirm = useConfirm()
  const live = useMusicRuntime()
  const input = useAudioPreferences((s) => s.input)
  const name = useAudioDevices(
    (s) => s.list.find((d) => d.kind === 'audioinput' && d.deviceId === input)?.label
  )
  const monitoring = live.inputMode === 'monitor'
  if (!engine || !input) return null
  const label = input === 'default' ? t('music.systemInput') : name || t('music.inputDevice')
  async function toggle(): Promise<void> {
    if (!engine) return
    if (monitoring || live.inputPending) {
      engine.stopInput()
      return
    }
    if (
      await confirm({
        status: 'warning',
        title: t('music.monitorOn'),
        description: t('music.feedback', { device: label })
      })
    ) {
      if (
        !document.hidden &&
        engine.snapshot().enabled &&
        useAudioPreferences.getState().input === input
      )
        await engine.startInput(input, 'monitor')
    }
  }
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        data-testid="audio-monitor"
        aria-pressed={monitoring}
        className={monitoring ? 'mp-on' : ''}
        disabled={!live.enabled || live.testing || live.inputMode === 'test'}
        onClick={() => void toggle()}
        title={label}
      >
        {live.inputPending
          ? t('common.cancel')
          : t(monitoring ? 'music.monitorOff' : 'music.monitorOn')}
      </button>
      {monitoring && <InputMeter />}
    </div>
  )
}
