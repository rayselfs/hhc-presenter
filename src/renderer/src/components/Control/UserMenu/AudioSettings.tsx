import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useMusicRuntime } from '@renderer/stores/music'
import {
  refreshAudioDevices,
  useAudioDevices,
  useAudioPreferences
} from '@renderer/stores/audio-devices'

const field =
  'w-full min-w-0 rounded-lg border border-border bg-surface-secondary px-2 py-1.5 text-foreground'
const button = 'rounded-lg bg-surface-secondary px-3 py-1.5 disabled:opacity-50'

export default function AudioSettings({ close }: { close: () => void }): React.JSX.Element {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const saved = useAudioPreferences()
  const [output, setOutput] = useState(saved.output)
  const { list, failed } = useAudioDevices()
  const [access, setAccess] = useState<'idle' | 'pending' | 'failed'>('idle')
  const active = useRef(false)
  const supported = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
  const outputs = list.filter((d) => d.kind === 'audiooutput')
  const missing = !!output && !outputs.some((d) => d.deviceId === output)
  const busy = !!(
    live.song ||
    live.active.length ||
    live.pending.length ||
    live.starting ||
    live.fading ||
    live.scheduled
  )
  const locked = busy || !engine || live.switchingOutput || live.testing || access === 'pending'
  useEffect(() => {
    active.current = true
    void refreshAudioDevices()
    return () => {
      active.current = false
      engine?.stopTest()
    }
  }, [engine])
  async function discover(): Promise<void> {
    setAccess('pending')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      await refreshAudioDevices()
      setAccess('idle')
    } catch {
      setAccess('failed')
    }
  }
  async function apply(): Promise<void> {
    if (!engine || locked) return
    if (await engine.setOutput(output)) {
      useAudioPreferences.setState({ output })
      if (active.current) close()
    }
  }
  async function test(): Promise<void> {
    if (!engine || locked || output !== saved.output) return
    if (!live.enabled) await engine.enable(output)
    if (active.current && engine.snapshot().enabled) await engine.testOutput()
  }
  const sampleRate = engine?.sampleRate()
  return (
    <div className="space-y-3 p-4 text-sm" data-testid="audio-settings">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {t('preferences.categories.audio')} · {t('music.title')}
        </h2>
        <button
          className="rounded-lg bg-danger px-3 py-1 text-danger-foreground"
          onClick={() => engine?.panic()}
        >
          {t('music.panic')}
        </button>
      </div>
      <label className="grid gap-1">
        {t('music.outputDevice')}
        <select
          className={field}
          data-testid="audio-output"
          value={output}
          disabled={locked}
          onChange={(e) => setOutput(e.target.value)}
        >
          <option value="">{t('music.systemOutput')}</option>
          {missing && (
            <option value={output} disabled>
              {t('music.deviceMissing')}
            </option>
          )}
          {outputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId} disabled={!supported}>
              {d.label || t('music.outputDevice') + ' ' + (i + 1)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={button}
          data-testid="audio-tone"
          disabled={locked || missing || output !== saved.output}
          onClick={() => void test()}
        >
          {t('music.testTone')}
        </button>
        {sampleRate && <span>{sampleRate} Hz</span>}
      </div>
      <p className="text-xs text-muted">{t('music.audioScope')}</p>
      {!supported && <p>{t('music.outputUnsupported')}</p>}
      <button className={button} disabled={locked} onClick={() => void discover()}>
        {t('music.audioAccess')}
      </button>
      {(access === 'failed' || failed) && <p role="alert">{t('music.audioDenied')}</p>}
      {busy && <p role="status">{t('music.outputBusy')}</p>}
      {live.error && <p role="alert">{t('music.' + live.error, { defaultValue: live.error })}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button className={button} onClick={close}>
          {t('common.cancel')}
        </button>
        <button
          className="rounded-lg bg-accent px-4 py-1.5 text-accent-foreground disabled:opacity-50"
          data-testid="audio-apply"
          disabled={locked || missing || (!!output && !supported)}
          onClick={() => void apply()}
        >
          {t('music.applyAudio')}
        </button>
      </div>
    </div>
  )
}
