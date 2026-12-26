import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'
import { AudioLines, OctagonX } from 'lucide-react'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import {
  useMidiState,
  findPadPosition,
  useMusicRuntime,
  useMusicStore,
  useMusicSelection,
  useMusicWarning
} from '@renderer/stores/music'
import { usePresentationSafeAction } from '../PresentationNavigationGuard'

export default function MusicBar(): React.JSX.Element | null {
  const { t } = useTranslation()
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const { config, edit } = useMusicStore()
  const warning = useMusicWarning()
  const selected = useMusicSelection()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const safe = usePresentationSafeAction()
  const lostInput = useMidiState((s) => s.lostInput)
  const issue = live.error || warning
  const busy =
    live.inputMode === 'monitor' ||
    live.inputPending ||
    live.scheduled ||
    live.pending.length ||
    live.song ||
    live.active.length ||
    live.fading
  if (pathname === '/music' || !engine || (!busy && !issue && !lostInput)) return null
  const failed = live.errorPadId ? findPadPosition(config, live.errorPadId) : undefined
  const failedPad =
    failed &&
    config.boards[failed.boardIndex].songs[failed.songIndex].pages[failed.pageIndex].pads[
      failed.slot
    ]
  const showMusic = (): void | Promise<void> => {
    const musicOverlay = pathname === '/bulletins/present' || pathname === '/media'
    return navigate(musicOverlay ? pathname : '/music', {
      state: { fromPresenter: true, musicOverlay },
      replace: false
    })
  }
  const openMusic = (): void => {
    void safe(() => {
      if (failed) useMusicSelection.setState(failed)
      return showMusic()
    })
  }
  const boardIndex = config.boards.findIndex((b) => b.songs.some((song) => song.id === live.owner))
  const board = config.boards[boardIndex]
  const songIndex = board?.songs.findIndex((song) => song.id === live.owner) ?? -1
  const songName = (b: number, i: number): string => {
    const prefix = config.boards.length > 1 ? t('music.board') + ' ' + (b + 1) + ' / ' : ''
    const song = config.boards[b].songs[i]
    return prefix + (song.name ? i + 1 + ' ' + song.name : t('music.song') + ' ' + (i + 1))
  }
  const current = board && t('music.playing') + ' · ' + songName(boardIndex, songIndex)
  const selection = t('music.selected') + ' · ' + songName(selected.boardIndex, selected.songIndex)
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 bg-surface px-3 py-1.5 text-sm">
      {lostInput && (
        <div role="alert" className="min-w-0 w-full">
          <button
            className="block max-w-full truncate text-danger underline"
            onClick={() => void safe(showMusic)}
          >
            {t('music.lostInput', { device: lostInput })}
          </button>
        </div>
      )}
      {issue && (
        <div role="alert" className="min-w-0 w-full">
          <button className="block max-w-full truncate text-danger underline" onClick={openMusic}>
            {t('music.title')} · {t('music.' + issue, { defaultValue: issue })}
            {failedPad && ' · ' + failedPad.label}
          </button>
        </div>
      )}
      {busy && (
        <>
          <button
            className="flex min-w-0 max-w-[40%] items-center gap-2 text-left"
            onClick={openMusic}
          >
            <AudioLines size={16} />
            <span className="min-w-0">
              {current && (
                <span className="block truncate" title={current}>
                  {current}
                </span>
              )}
              <span className="block truncate" title={selection}>
                {selection}
              </span>
            </span>
            <span className="shrink-0">{live.active.length} Pad</span>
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
          {(live.inputMode === 'monitor' || live.inputPending) && (
            <button data-testid="music-monitor-off" onClick={() => engine.stopInput()}>
              {t('music.monitorOff')}
            </button>
          )}
          {live.scheduled && (
            <button onClick={() => engine.cancelRow()}>{t('music.cancelRow')}</button>
          )}
          <button
            className="ml-auto"
            disabled={live.fading}
            onClick={() => engine.fade(config.fade)}
          >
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
        </>
      )}
    </div>
  )
}
