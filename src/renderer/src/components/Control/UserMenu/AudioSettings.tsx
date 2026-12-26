import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { InputMeter } from '../Music/InputMonitor'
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
  const [input, setInput] = useState(saved.input)
  const { list, failed } = useAudioDevices()
  const [access, setAccess] = useState<'idle' | 'pending' | 'failed'>('idle')
  const cancel = useRef<HTMLButtonElement>(null)
  const active = useRef(false)
  const switching = useRef(false)
  const supported = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype
  const outputs = list.filter((d) => d.kind === 'audiooutput')
  const missing = !!output && !outputs.some((d) => d.deviceId === output)
  const inputs = list.filter((d) => d.kind === 'audioinput')
  const inputMissing = !!input && input !== 'default' && !inputs.some((d) => d.deviceId === input)
  const checking = live.inputMode === 'test'
  const busy = !!(
    live.inputMode === 'monitor' ||
    live.song ||
    live.active.length ||
    live.pending.length ||
    live.starting ||
    live.fading ||
    live.scheduled
  )
  const locked =
    busy ||
    checking ||
    live.inputPending ||
    !engine ||
    live.switchingOutput ||
    live.testing ||
    access === 'pending'
  useEffect(() => {
    active.current = true
    void refreshAudioDevices()
    return () => {
      active.current = false
      if (switching.current && engine?.snapshot().switchingOutput) engine.shutdown()
      engine?.stopTest()
      const state = engine?.snapshot()
      if (state?.inputMode === 'test' || state?.inputPending) engine?.stopInput()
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
    // Keep Escape inside the dialog when the Apply button becomes disabled.
    cancel.current?.focus()
    switching.current = true
    const applied = await engine.setOutput(output)
    switching.current = false
    if (applied && active.current) {
      useAudioPreferences.setState({ output, input })
      close()
    }
  }
  async function test(): Promise<void> {
    if (!engine || locked || output !== saved.output) return
    if (!live.enabled) await engine.enable(output)
    if (active.current && engine.snapshot().enabled) await engine.testOutput()
  }
  async function checkInput(): Promise<void> {
    if (!engine) return
    if (checking || live.inputPending) {
      engine.stopInput()
      return
    }
    if (locked || !input || inputMissing) return
    if (!live.enabled) await engine.enable(saved.output)
    if (active.current && !document.hidden && engine.snapshot().enabled) {
      if (await engine.startInput(input, 'test')) {
        setAccess('idle')
        void refreshAudioDevices()
      }
    }
  }
  const sampleRate = engine?.sampleRate()
  return (
    <div className="space-y-2 px-4 py-2 text-sm" data-testid="audio-settings">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-surface py-1">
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
      <label className="grid gap-1">
        {t('music.inputDevice')}
        <select
          className={field}
          data-testid="audio-input"
          value={input}
          disabled={locked}
          onChange={(e) => setInput(e.target.value)}
        >
          <option value="">{t('music.none')}</option>
          <option value="default">{t('music.systemInput')}</option>
          {inputMissing && (
            <option value={input} disabled>
              {t('music.deviceMissing')}
            </option>
          )}
          {inputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || t('music.inputDevice') + ' ' + (i + 1)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          data-testid="audio-test-input"
          className={button}
          disabled={!checking && !live.inputPending && (locked || !input || inputMissing)}
          onClick={() => void checkInput()}
        >
          {t(checking || live.inputPending ? 'music.stop' : 'music.testInput')}
        </button>
        {live.inputMode && <InputMeter />}
        {live.inputMode === 'monitor' && (
          <button className={button} onClick={() => engine?.stopInput()}>
            {t('music.monitorOff')}
          </button>
        )}
      </div>
      <p className="text-xs text-muted">{t('music.inputScope')}</p>
      <button
        className={button}
        data-testid="audio-discover"
        disabled={locked}
        onClick={() => void discover()}
      >
        {t('music.audioAccess')}
      </button>
      {(access === 'failed' || failed) && <p role="alert">{t('music.audioDenied')}</p>}
      {busy && <p role="status">{t('music.outputBusy')}</p>}
      {live.error && <p role="alert">{t('music.' + live.error, { defaultValue: live.error })}</p>}
      <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 bg-surface py-2">
        <button ref={cancel} className={button} onClick={close}>
          {t('common.cancel')}
        </button>
        <button
          className="rounded-lg bg-accent px-4 py-1.5 text-accent-foreground disabled:opacity-50"
          data-testid="audio-apply"
          disabled={locked || missing || inputMissing || (!!output && !supported)}
          onClick={() => void apply()}
        >
          {t('music.applyAudio')}
        </button>
      </div>
    </div>
  )
}
