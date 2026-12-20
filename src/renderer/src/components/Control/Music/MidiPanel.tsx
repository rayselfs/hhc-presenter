import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfirm } from '@renderer/contexts/ConfirmDialogContext'
import { apcMiniBindings, trackTargets } from '@renderer/lib/music/midi'
import { useApcGrid } from '@renderer/lib/music/midi-input'
import { useMidiInput } from '@renderer/contexts/MusicEngineContext'
import { useMidiState, useMusicStore, type MusicPad } from '@renderer/stores/music'

const reset = (): void => useMidiState.setState({ learning: undefined, conflict: undefined })
export default function MidiPanel({
  pad,
  editing
}: {
  pad: MusicPad | null
  editing: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const midi = useMidiInput()
  const confirm = useConfirm()
  const [open, show] = useState(false)
  const state = useMidiState()
  const grid = useApcGrid()
  const { config } = useMusicStore()
  const { device, conflict, learning } = state
  const mappings = config.bindings.filter((b) => b.device === device)
  const label = (id?: string): string => {
    if (id === 'master') return t('music.main')
    if (id === 'backing') return t('music.backing')
    const track = trackTargets.indexOf(id ?? '')
    if (track >= 0)
      return (
        t('music.track') +
        ' ' +
        (track + 1) +
        (config.tracks[track] ? ' · ' + config.tracks[track] : '')
      )
    for (const [i, b] of config.boards.entries())
      for (const [j, s] of b.songs.entries())
        for (const [k, p] of s.pages.entries()) {
          const slot = p.pads.findIndex((pad) => pad?.id === id)
          if (slot >= 0)
            return [
              b.name || i + 1,
              s.name || j + 1,
              p.name || k + 1,
              '#' + (slot + 1) + ' ' + p.pads[slot]?.label
            ].join(' / ')
        }
    return 'Pad'
  }
  useEffect(() => () => reset(), [editing, pad?.id])
  if (!midi) return null
  const preset = async (): Promise<void> => {
    const changes = apcMiniBindings(device).flatMap((b) => {
      const previous = mappings.find((m) => m.key === b.key)
      return previous && previous.target !== b.target
        ? ['CC ' + b.number + ' · ' + label(previous.target) + ' → ' + label(b.target)]
        : []
    })
    const accepted = await confirm({
      title: 'AKAI APC mini',
      description: changes.length
        ? [t('music.apcMap'), t('music.overwrite'), ...changes].join('  ')
        : t('music.apcMap'),
      status: changes.length ? 'warning' : 'info'
    })
    if (accepted) midi.applyApcMini(device)
  }
  const learn = (type: 'cc' | 'note', target: string): void =>
    useMidiState.setState({ learning: { type, target }, conflict: undefined })
  return (
    <>
      <button
        aria-expanded={open}
        className={device ? 'mp-on' : ''}
        onClick={() => {
          reset()
          show(!open)
        }}
      >
        MIDI
      </button>
      {open && (
        <section className="mp-midi" aria-label="MIDI">
          <div className="mp-line">
            <button onClick={() => void midi.connect()} disabled={state.status === 'loading'}>
              {t('music.connect')}
            </button>
            <select aria-label="MIDI" value={device} onChange={(e) => midi.select(e.target.value)}>
              <option value="">{t('music.none')}</option>
              {state.inputs.map((i) => (
                <option value={i.id} key={i.id}>
                  {i.name} · {i.id}
                </option>
              ))}
            </select>
            <button
              aria-label={t('common.cancel')}
              onClick={() => {
                reset()
                show(false)
              }}
            >
              ×
            </button>
          </div>
          {state.status && (
            <div role="status">{t('music.' + state.status, { defaultValue: state.status })}</div>
          )}
          {device && (
            <>
              <small>{t('music.midiHelp')}</small>
              {(editing || grid.enabled) && (
                <label>
                  <input
                    type="checkbox"
                    checked={grid.enabled}
                    disabled={!editing}
                    onChange={(e) => midi.setGrid(e.target.checked)}
                  />
                  {t('music.apcGrid')}
                </label>
              )}
              {grid.enabled && (
                <>
                  <div className="mp-line">
                    <small>{t('music.apcLeds')}</small>
                    <select
                      aria-label={t('music.apcLeds')}
                      value={grid.output}
                      disabled={!editing}
                      onChange={(e) => midi.selectOutput(e.target.value)}
                    >
                      <option value="">{t('music.none')}</option>
                      {grid.outputs.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name} · {o.id}
                        </option>
                      ))}
                    </select>
                  </div>
                  <small>{t('music.apcGuide')}</small>
                  {grid.lost && <div role="status">{t('music.apcLost')}</div>}
                </>
              )}
              {editing &&
                (conflict ? (
                  <div className="mp-line">
                    {t('music.overwrite')}{' '}
                    {label(mappings.find((x) => x.key === conflict.key)?.target)} →{' '}
                    {label(conflict.target)}
                    <button onClick={() => midi.bind(conflict)}>{t('common.confirm')}</button>
                    <button onClick={reset}>{t('common.cancel')}</button>
                  </div>
                ) : learning ? (
                  <div className="mp-line">
                    {t('music.learn')} {learning.type.toUpperCase()} · {label(learning.target)}
                    <button onClick={reset}>{t('common.cancel')}</button>
                  </div>
                ) : (
                  <>
                    <div className="mp-line">
                      <button disabled={!pad} onClick={() => pad && learn('note', pad.id)}>
                        Note · Pad
                      </button>
                      <button disabled={!pad} onClick={() => pad && learn('cc', pad.id)}>
                        CC · Pad
                      </button>
                      <button onClick={() => learn('cc', 'backing')}>
                        CC · {t('music.backing')}
                      </button>
                      <button onClick={() => learn('cc', 'master')}>CC · {t('music.main')}</button>
                    </div>
                    <div className="mp-midi-tracks">
                      {trackTargets.map((target, i) => (
                        <button
                          key={target}
                          aria-label={'CC · ' + label(target)}
                          title={label(target)}
                          onClick={() => learn('cc', target)}
                        >
                          {i + 1}
                        </button>
                      ))}
                    </div>
                    <div className="mp-line">
                      <small>{t('music.trackLearn')}</small>
                      <button onClick={() => void preset()}>AKAI APC mini</button>
                    </div>
                  </>
                ))}
              {mappings.map((b) => (
                <div className="mp-line" key={b.key}>
                  Ch {b.channel} · {b.type.toUpperCase()} {b.number} → {label(b.target)}
                  {editing && (
                    <button onClick={() => midi.unbind(b.key)}>{t('music.remove')}</button>
                  )}
                </div>
              ))}
            </>
          )}
        </section>
      )}
    </>
  )
}
