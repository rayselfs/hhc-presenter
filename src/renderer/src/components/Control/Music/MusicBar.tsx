import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'
import { AudioLines, OctagonX } from 'lucide-react'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useMusicRuntime, useMusicStore } from '@renderer/stores/music'
import { usePresentationSafeAction } from '../PresentationNavigationGuard'

export default function MusicBar(): React.JSX.Element | null {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const { config, edit } = useMusicStore()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const safe = usePresentationSafeAction()
  if (
    pathname === '/music' ||
    !engine ||
    (!live.queued.length &&
      !live.pending.length &&
      !live.song &&
      !live.active.length &&
      !live.fading)
  )
    return null
  const name = config.boards.flatMap((b) => b.songs).find((s) => s.id === live.owner)?.name
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 bg-surface px-3 py-1.5 text-sm">
      <button
        className="flex items-center gap-2"
        onClick={() => void safe(() => navigate('/music'))}
      >
        <AudioLines size={16} />
        {name || t('music.title')} · {live.active.length} Pad
      </button>
      <input
        aria-label={t('music.main')}
        type="range"
        min="0"
        max="1"
        step="0.01"
        value={config.master}
        onChange={(e) =>
          edit((c) => {
            c.master = Number(e.target.value)
          })
        }
      />
      {!!live.queued.length && (
        <button onClick={() => engine.cancelRow()}>{t('music.cancelRow')}</button>
      )}
      <button className="ml-auto" disabled={live.fading} onClick={() => engine.fade(config.fade)}>
        {t('music.fade')}
      </button>
      <button
        data-testid="music-panic"
        className="flex items-center gap-1 rounded-md bg-danger px-3 py-1 text-danger-foreground"
        onClick={() => engine.panic()}
      >
        <OctagonX size={15} />
        {t('music.panic')}
      </button>
    </div>
  )
}
