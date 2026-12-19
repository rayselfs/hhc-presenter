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
    (!live.scheduled && !live.pending.length && !live.song && !live.active.length && !live.fading)
  )
    return null
  const board = config.boards.find((b) => b.songs.some((song) => song.id === live.owner))
  const songIndex = board?.songs.findIndex((song) => song.id === live.owner) ?? -1
  const name = board
    ? board.songs[songIndex].name || t('music.song') + ' ' + (songIndex + 1)
    : t('music.title')
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 bg-surface px-3 py-1.5 text-sm">
      <button
        className="flex max-w-[35%] items-center gap-2 truncate"
        onClick={() => void safe(() => navigate('/music'))}
      >
        <AudioLines size={16} />
        <span className="truncate">
          {name} · {live.active.length} Pad
        </span>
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
      {live.scheduled && <button onClick={() => engine.cancelRow()}>{t('music.cancelRow')}</button>}
      <button className="ml-auto" disabled={live.fading} onClick={() => engine.fade(config.fade)}>
        {t('music.fade')} {live.fading ? live.remaining + 's' : ''}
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
