import { Square, Play } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import {
  useMusicRuntime,
  useMusicSelection,
  useMusicStore,
  type MusicPageData
} from '@renderer/stores/music'
import { colors } from './colors'
import { Mixer, TrackProgress } from './Mixer'
import PadButton from './PadButton'

const tracks = Array.from({ length: 8 }, (_, i) => i)
interface Props {
  page: MusicPageData
  editing: boolean
  files: Map<string, string>
  stripName: (index: number) => string
}
export default function SessionGrid({
  page,
  editing,
  files,
  stripName
}: Props): React.JSX.Element | null {
  const { t } = useTranslation()
  const tr = (key: string): string => t('music.' + key, { defaultValue: key })
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const edit = useMusicStore((s) => s.edit)
  const { boardIndex, songIndex, pageIndex, slot } = useMusicSelection()
  const select = (slot: number): void => useMusicSelection.setState({ slot })
  const selected = slot % 8
  if (!engine) return null
  return (
    <div className="mp-matrix">
      {tracks.map((i) => (
        <div key={i} className="mp-track" style={{ background: colors[i] }}>
          {i + 1} {stripName(i)}
        </div>
      ))}
      <div className="mp-track main">{tr('main')}</div>
      {tracks.map((row) => (
        <div key={row} className="mp-row">
          {tracks.map((i) => {
            const n = row * 8 + i,
              p = page.pads[n]
            const error =
              p && (live.errors['pad:' + p.itemId] || (!files.has(p.itemId) && 'missing'))
            return (
              <PadButton
                key={n}
                slot={n}
                pad={p}
                edit={editing}
                select={() => select(n)}
                error={error ? tr(error) : undefined}
                keep={
                  live.transport.sections &&
                  (page.empty[n] === 'keep' || (page.empty[n] === 'default' && live.transport.keep))
                }
                selected={slot === n}
              />
            )
          })}
          {live.transport.sections && editing ? (
            <input
              className="mp-scene-name"
              maxLength={100}
              value={page.rows[row]}
              onFocus={() => select(row * 8 + selected)}
              aria-label={tr('sceneName') + ' ' + (row + 1)}
              placeholder={tr('sceneName') + ' ' + (row + 1)}
              onChange={(e) =>
                edit((c) => {
                  c.boards[boardIndex].songs[songIndex].pages[pageIndex].rows[row] = e.target.value
                })
              }
            />
          ) : (
            <button
              className="mp-scene"
              data-testid={'scene-' + row}
              aria-label={
                tr(live.transport.sections && !editing ? 'launch' : 'row') + ' ' + (row + 1)
              }
              onClick={() => {
                if (live.transport.sections && !editing) {
                  engine.launchScene(() => {
                    const current =
                      useMusicStore.getState().config.boards[boardIndex]?.songs[songIndex]?.pages[
                        pageIndex
                      ]
                    return current?.id === page.id ? current : undefined
                  }, row)
                } else select(row * 8 + selected)
              }}
            >
              {live.transport.sections && !editing && <Play size={12} fill="currentColor" />}
              {live.transport.sections && page.follow?.[row] && <span>↪</span>}
              <span>{String(row + 1).padStart(2, '0')}</span>
              {live.transport.sections && page.rows[row] ? (
                <b>{page.rows[row]}</b>
              ) : (
                <small>{page.pads.slice(row * 8, row * 8 + 8).filter(Boolean).length} / 8</small>
              )}
            </button>
          )}
        </div>
      ))}
      {tracks.map((i) => (
        <button
          className="mp-trackstop"
          aria-label={tr('stop') + ' ' + stripName(i)}
          title={tr('stop') + ' ' + stripName(i) + ' · Enter / Space'}
          key={i}
          onClick={() => engine.stopChannel(i)}
        >
          <Square size={9} fill="currentColor" />
          {live.stopping?.includes(i) ? (
            <span className="mp-pending-stop">◷ ■</span>
          ) : (
            <TrackProgress index={i} />
          )}
        </button>
      ))}
      <button
        className="mp-trackstop"
        aria-label={tr('stop') + ' Pad'}
        title={tr('stop') + ' Pad · Enter / Space'}
        onClick={() => engine.stopChannel()}
      >
        <Square size={9} fill="currentColor" />
        Pad
      </button>
      {[...tracks, 8].map((i) => (
        <Mixer key={i} index={i} />
      ))}
    </div>
  )
}
