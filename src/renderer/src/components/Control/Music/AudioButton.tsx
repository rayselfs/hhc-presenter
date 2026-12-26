import { Settings } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { EVENTS } from '@renderer/config/events'
import { useAudioDevices, useAudioPreferences } from '@renderer/stores/audio-devices'
import { useMusicRuntime } from '@renderer/stores/music'

export default function AudioButton(): React.JSX.Element {
  const { t } = useTranslation()
  const output = useAudioPreferences((s) => s.output)
  const name = useAudioDevices(
    (s) => s.list.find((d) => d.kind === 'audiooutput' && d.deviceId === output)?.label
  )
  const problem = useMusicRuntime(
    (s) => s.error === 'outputLost' || s.error === 'outputFailed' || s.error === 'outputUnsupported'
  )
  const label = problem
    ? t('music.checkOutput')
    : output
      ? name || t('music.selectedOutput')
      : t('music.systemOutput')
  return (
    <button
      type="button"
      data-testid="music-audio"
      aria-haspopup="dialog"
      className={problem ? 'mp-danger' : ''}
      title={label}
      onClick={() => window.dispatchEvent(new Event(EVENTS.OPEN_AUDIO_PREFERENCES))}
    >
      <Settings size={14} />
      {t('preferences.categories.audio')}{' '}
      <span className="mp-truncate max-w-32 max-lg:hidden">· {label}</span>
      {problem ? ' !' : ''}
    </button>
  )
}
