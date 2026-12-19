import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RotateCcw } from 'lucide-react'
import { minClipDb, maxClipDb } from '@renderer/lib/music/clip-gain'

export function ClipGain({
  kind,
  db,
  onChange
}: {
  kind: 'backing' | 'pad'
  db: number
  onChange: (db: number) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<string>()
  const label = (kind === 'pad' ? 'Pad' : t('music.backing')) + ' · ' + t('music.clipGain')
  const reset = label + ' · ' + t('music.clipReset')
  const bounds = { min: minClipDb, max: maxClipDb, step: 0.1 }
  return (
    <div className="mp-trim" role="group" aria-label={label}>
      <span>{t('music.clipGain')}</span>
      <input
        type="number"
        {...bounds}
        aria-label={label + ' (dB)'}
        data-testid={kind + '-clip-db'}
        value={draft ?? db.toFixed(1)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            e.currentTarget.value = db.toFixed(1)
            e.currentTarget.blur()
          } else if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
        onBlur={(e) => {
          const value = e.currentTarget.valueAsNumber
          setDraft(undefined)
          if (Number.isFinite(value) && value >= minClipDb && value <= maxClipDb)
            onChange(Math.round(value * 10) / 10)
        }}
      />
      <span>dB</span>
      <button aria-label={reset} title={t('music.clipReset')} onClick={() => onChange(0)}>
        <RotateCcw size={13} />
      </button>
      <input
        type="range"
        {...bounds}
        aria-label={label}
        aria-valuetext={db.toFixed(1) + ' dB'}
        value={db}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
    </div>
  )
}
