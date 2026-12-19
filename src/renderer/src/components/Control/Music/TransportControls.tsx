import { useTranslation } from 'react-i18next'
import { useMusicRuntime } from '@renderer/stores/music'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import type { Transport } from '@renderer/lib/music/transport'

export default function TransportControls(): React.JSX.Element | null {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const { transport, active, song, queued, fading, pending } = useMusicRuntime()
  if (!engine) return null
  const locked = !!(active.length || song || queued.length || fading || pending.length)
  const { sections, bpm, quantum, keep } = transport
  return (
    <>
      <button
        disabled={locked}
        className={sections ? 'mp-on' : ''}
        aria-pressed={sections}
        data-testid="section-mode"
        onClick={() => engine.configure({ sections: !sections })}
      >
        {t(sections ? 'music.sections' : 'music.free')}
      </button>
      {sections && (
        <>
          <label>
            <input
              type="number"
              aria-label="BPM"
              min={40}
              max={240}
              step={1}
              defaultValue={bpm}
              disabled={locked}
              onBlur={(e) => {
                const value = Math.min(240, Math.max(40, Math.round(+e.target.value || bpm)))
                engine.configure({ bpm: value })
                e.target.value = String(engine.snapshot().transport.bpm)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
            BPM · 4/4
          </label>
          <select
            aria-label={t('music.grid')}
            disabled={locked}
            value={quantum}
            onChange={(e) => engine.configure({ quantum: +e.target.value as Transport['quantum'] })}
          >
            <option value="0">{t('music.now')}</option>
            <option value="1">{t('music.beat')}</option>
            <option value="4">{t('music.bar')}</option>
          </select>
          <button disabled={locked} onClick={() => engine.configure({ keep: !keep })}>
            {t(keep ? 'music.keep' : 'music.silence')}
          </button>
          {queued.length > 0 && (
            <button data-testid="cancel-scene" onClick={() => engine.cancelRow()}>
              {t('music.cancelRow')}
            </button>
          )}
        </>
      )}
    </>
  )
}
