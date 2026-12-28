import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Play,
  Pause,
  Square,
  AudioLines,
  OctagonX,
  Search,
  Upload,
  Plus,
  ChevronDown,
  Music2,
  Trash2,
  Copy,
  FolderOpen,
  Volume2,
  Power,
  Headphones
} from 'lucide-react'
import { useConfirm } from '../contexts/ConfirmDialogContext'
import { useMusicEngine } from '../contexts/MusicEngineContext'
import {
  findPadPosition,
  useMusicRuntime,
  useMusicWarning,
  useMusicSelection,
  useMidiState,
  useMusicStore,
  newBank,
  newSong,
  newBoard,
  type MusicPageData,
  type MusicPad
} from '../stores/music'
import { useFileExplorerStore, addFileItemToStore } from '../stores/file-explorer'
import { openFileExplorerDB } from '../lib/file-explorer-db'
import { localAudio, type AssetStamp } from '../lib/music/assets'
import { classifyFile } from '../lib/media-capabilities'
import type { FileItemRecord } from '@shared/types/folder'
import TransportControls from '../components/Control/Music/TransportControls'
import InputMonitor from '../components/Control/Music/InputMonitor'
import AudioButton from '../components/Control/Music/AudioButton'
import { useAudioPreferences } from '../stores/audio-devices'
import MidiPanel from '../components/Control/Music/MidiPanel'
import SessionGrid from '../components/Control/Music/SessionGrid'
import { colors } from '../components/Control/Music/colors'
import { ClipGain } from '../components/Control/Music/ClipGain'
import { Wave, MixSwitches } from '../components/Control/Music/Mixer'
import '../components/Control/Music/music.css'

const clock = (s: number): string =>
  Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0')

function useLibrary(): FileItemRecord[] {
  const [files, set] = useState<FileItemRecord[]>([])
  const folders = useFileExplorerStore((s) => s.folders)
  const items = useFileExplorerStore((s) => s.items)
  useEffect(() => {
    let current = true
    void openFileExplorerDB()
      .then((db) => db.getAll('folder-items'))
      .then((rows) => {
        if (current)
          set(
            rows
              .filter((f): f is FileItemRecord => f.type === 'file' && localAudio(f, folders))
              .sort((a, b) => a.name.localeCompare(b.name))
          )
      })
      .catch(() => {
        if (current) set([])
      })
    return () => {
      current = false
    }
  }, [folders, items])
  return files
}

export default function MusicPage(): React.JSX.Element | null {
  const { t } = useTranslation()
  const tr = (key: string): string => t('music.' + key, { defaultValue: key })
  const confirm = useConfirm()
  const navigate = useNavigate()
  const { state } = useLocation()
  const goBack = (): void => {
    if (state?.fromPresenter) void navigate(-1)
    else void navigate('/timer', { replace: true })
  }
  const engine = useMusicEngine()
  const live = useMusicRuntime()
  const warning = useMusicWarning()
  const { config, edit } = useMusicStore()
  const editing = useMidiState((s) => s.editing)
  const lostInput = useMidiState((s) => s.lostInput)
  const assignments = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const pending = assignments.current
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
      engine?.stopPreview()
    }
  }, [engine, editing])
  const changeMode = (editing: boolean): void => {
    if (!editing) engine?.stopPreview()
    useMidiState.setState({ editing, learning: undefined, conflict: undefined })
  }
  const { boardIndex, songIndex, pageIndex, slot } = useMusicSelection()
  const [query, search] = useState('')
  const [message, say] = useState('')
  const [copied, copy] = useState<MusicPad | null>(null)
  const files = useLibrary()
  const board = config.boards[boardIndex],
    song = board.songs[songIndex],
    page = song.pages[pageIndex],
    pad = page.pads[slot]
  const padKey = page.id + ':' + slot
  const padId = pad?.id
  useEffect(() => {
    if (!padId) return
    const pending = assignments.current
    return () => pending.get(padKey)?.abort()
  }, [padKey, padId])
  const names = new Map(files.map((f) => [f.id, f.name]))
  const songName = (i: number): string => board.songs[i].name || tr('song') + ' ' + (i + 1)
  const current = live.song && names.get(live.song)
  const selected = slot % 8
  const row = Math.floor(slot / 8)
  const action = page.follow?.[row]
  const setAction = (next?: NonNullable<MusicPageData['follow']>[number]): void =>
    edit((c) => {
      const target = c.boards[boardIndex].songs[songIndex].pages[pageIndex]
      if (next) (target.follow ??= {})[row] = next
      else if (target.follow) delete target.follow[row]
    })
  if (!engine) return null
  const muted = (channel: number, gain = 1): boolean =>
    !config.master ||
    !gain ||
    !engine.isAudible(channel) ||
    !(channel === 8 ? config.backing : config.channels[channel])
  const backingPlaying = !!live.song && !live.paused
  const activity = live.active.length
    ? 'playingPads'
    : backingPlaying
      ? 'playingNow'
      : live.scheduled
        ? 'queued'
        : 'idle'
  const ready = live.ready.includes('song:' + song.backing)
  const playing =
    !!live.song && live.owner === song.id && live.song === song.backing && !live.paused
  const busy = live.pending.length > 0
  const previewBusy = !!(
    live.song ||
    live.starting ||
    live.active.length ||
    live.scheduled ||
    live.fading
  )
  const beginAssignment = (key: string): AbortSignal => {
    assignments.current.get(key)?.abort()
    const next = new AbortController()
    assignments.current.set(key, next)
    return next.signal
  }
  const editPad = (changes: Partial<MusicPad>): void => {
    assignments.current.get(padKey)?.abort()
    if (!pad) return
    edit((c) => {
      c.boards[boardIndex].songs[songIndex].pages[pageIndex].pads[slot] = { ...pad, ...changes }
    })
    if (changes.clipGainDb !== undefined) engine.padClipGain(pad.id, changes.clipGainDb)
    if (changes.gain !== undefined) engine.level(pad.id, changes.gain)
  }
  const setPad = async (
    value: MusicPad | null,
    signal = beginAssignment(padKey),
    fileName?: string
  ): Promise<void> => {
    const current = (): boolean => {
      const selection = useMusicSelection.getState()
      if (
        pad &&
        (selection.slot !== slot ||
          selection.pageIndex !== pageIndex ||
          selection.songIndex !== songIndex ||
          selection.boardIndex !== boardIndex)
      )
        return false
      const bank =
        useMusicStore.getState().config.boards[boardIndex]?.songs[songIndex]?.pages[pageIndex]
      return !signal.aborted && bank?.id === page.id && bank.pads[slot]?.id === pad?.id
    }
    if (!current()) return
    let stamp: AssetStamp | undefined
    if (pad && value) {
      try {
        stamp = await engine.validatePad(value.itemId, signal)
      } catch (error) {
        if (current())
          say(
            error instanceof Error && ['size', 'missing'].includes(error.message)
              ? error.message
              : 'decode'
          )
        return
      }
      if (!current()) return
    }
    if (
      pad &&
      (value ||
        [...engine.snapshot().active, ...engine.snapshot().queued].some((v) => v.id === pad.id))
    ) {
      if (
        !(await confirm({
          description: value
            ? t('music.replacePad', {
                slot: slot + 1,
                current: pad.label || names.get(pad.itemId) || tr('missing'),
                file: fileName || names.get(value.itemId) || value.label
              })
            : tr('stopConfirm'),
          status: 'danger'
        })) ||
        !current()
      )
        return
      if (value && stamp) {
        const valid = await engine.isSourceCurrent(value.itemId, stamp)
        if (!current()) return
        if (!valid) {
          say('missing')
          return
        }
      }
      engine.stop(pad.id)
    }
    say('')
    edit((c) => {
      c.boards[boardIndex].songs[songIndex].pages[pageIndex].pads[slot] = value
    })
  }
  const assign = (id: string, name: string, signal = beginAssignment(padKey)): void => {
    say('')
    if (pad?.itemId === id) return
    setPad(
      {
        id: crypto.randomUUID(),
        itemId: id,
        channel: selected,
        label: name.replace(/\.[^.]+$/, '').slice(0, 100),
        mode: 'trigger',
        color: selected,
        loop: false,
        group: '',
        clipGainDb: 0,
        gain: 0.8
      },
      signal,
      name
    )
  }
  const backing = (id: string): void => {
    assignments.current.get(song.id)?.abort()
    edit((c) => {
      const target = c.boards[boardIndex]?.songs[songIndex]
      if (target?.id === song.id && target.backing !== id) {
        target.backing = id
        target.clipGainDb = 0
      }
    })
  }
  const upload = async (file: File | undefined, isBacking: boolean): Promise<void> => {
    if (!file) return
    const signal = beginAssignment(isBacking ? song.id : padKey)
    const capability = classifyFile(file)
    if (capability.kind !== 'audio') {
      say('decode')
      return
    }
    if (file.size > (isBacking ? 128 : 16) * 1024 ** 2) {
      say('size')
      return
    }
    try {
      const state = useFileExplorerStore.getState()
      let folder = Object.values(state.folders).find(
        (f) =>
          f.name === 'Music Pads' &&
          f.parentId === 'file-root' &&
          !f.deletedAt &&
          !f.expiresAt &&
          !f.syncLink &&
          !f.personalOwnerId &&
          !f.sharedRecipientId
      )
      if (!folder) {
        const id = state.addFolder('Music Pads', 'file-root', null)
        await state.flushPersistence()
        folder = useFileExplorerStore.getState().folders[id]
      }
      if (!folder) throw new Error('missing')
      const id = await addFileItemToStore(file, folder.id, capability.mimeType)
      if (signal.aborted) return
      say('')
      if (isBacking) backing(id)
      else assign(id, file.name, signal)
    } catch {
      if (!signal.aborted) say('missing')
    }
  }
  const input = (isBacking: boolean): React.JSX.Element => (
    <label className="mp-upload">
      <Upload size={13} />
      {tr('upload')}
      <input
        hidden
        type="file"
        accept="audio/*"
        data-testid={isBacking ? 'backing-upload' : 'pad-upload'}
        onChange={(e) => {
          void upload(e.target.files?.[0], isBacking)
          e.target.value = ''
        }}
      />
    </label>
  )
  const prepare = (): void => {
    say('')
    const ids = new Set(page.pads.flatMap((p) => (p ? [p.itemId] : [])))
    engine.trim(ids)
    if (song.backing && !live.transport.sections) void engine.prepare(song.backing, 'song')
    for (const id of ids) void engine.prepare(id, 'pad')
  }
  const selectPage = (b: number, s: number, p: number): void => {
    useMusicSelection.setState({ boardIndex: b, songIndex: s, pageIndex: p, slot: 0 })
    say('')
  }
  const removeButton = (
    kind: 'board' | 'song' | 'page',
    count: number
  ): React.JSX.Element | null => {
    if (!editing || count < 2) return null
    const remove = async (): Promise<void> => {
      if (
        !(await confirm({
          title: tr('remove') + ' ' + tr(kind),
          description: tr('removeConfirm'),
          status: 'danger'
        }))
      )
        return
      const songs = kind === 'board' ? board.songs : [song]
      const pages = kind === 'page' ? [page] : songs.flatMap((s) => s.pages)
      if (kind !== 'page') for (const removed of songs) engine.removeSong(removed.id)
      for (const bank of pages) for (const p of bank.pads) if (p) engine.stop(p.id)
      selectPage(kind === 'board' ? 0 : boardIndex, kind === 'page' ? songIndex : 0, 0)
      edit((c) => {
        if (kind === 'board') c.boards.splice(boardIndex, 1)
        else if (kind === 'song') c.boards[boardIndex].songs.splice(songIndex, 1)
        else c.boards[boardIndex].songs[songIndex].pages.splice(pageIndex, 1)
      })
    }
    return (
      <button aria-label={tr('remove') + ' ' + tr(kind)} onClick={() => void remove()}>
        <Trash2 size={13} />
      </button>
    )
  }
  const elements = [
    song.backing && !live.transport.sections ? 'song:' + song.backing : '',
    ...page.pads.flatMap((p) => (p ? ['pad:' + p.itemId] : []))
  ].filter(Boolean)
  const selectedError = pad && live.errors['pad:' + pad.itemId]
  const issue = message || live.error
  const fileError = selectedError || (!issue && elements.map((k) => live.errors[k]).find(Boolean))
  const voiceLocation = (id: string): string => {
    const position = findPadPosition(config, id)
    if (!position) return ''
    const { boardIndex, songIndex, pageIndex, slot } = position
    return [
      config.boards.length > 1 && tr('board') + ' ' + (boardIndex + 1),
      tr('song') + ' ' + (songIndex + 1),
      tr('page') + ' ' + (pageIndex + 1),
      '#' + (slot + 1)
    ]
      .filter(Boolean)
      .join(' / ')
  }
  const stripName = (i: number): string => config.tracks[i] || tr('track') + ' ' + (i + 1)
  const modeButtons = (
    <div className="mp-tabs">
      {[false, true].map((flag) => (
        <button
          key={String(flag)}
          data-testid={flag ? 'music-edit' : 'music-live'}
          disabled={live.scheduled}
          aria-pressed={flag === editing}
          onClick={() => changeMode(flag)}
        >
          {tr(flag ? 'edit' : 'live')}
        </button>
      ))}
    </div>
  )
  return (
    <div className="music-workbench" data-editing={editing}>
      <div className="mp-top">
        <button type="button" data-testid="music-back" onClick={goBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {tr('back')}
        </button>
        <strong>
          <AudioLines size={18} />
          {tr('title')}
        </strong>
        {modeButtons}
        <TransportControls />
        <AudioButton />
        <InputMonitor />
        <MidiPanel pad={pad} editing={editing} />
        <span className="mp-spacer" />
        <div className="mp-time">
          {clock(live.elapsed)} <span>/ {clock(live.duration)}</span>
        </div>
        <button
          data-testid={playing ? 'backing-pause' : 'backing-play'}
          aria-label={tr(playing ? 'pause' : 'play')}
          className={playing ? 'mp-on' : ''}
          disabled={
            live.transport.sections || live.fading || (!playing && (!ready || !!live.starting))
          }
          onClick={() =>
            playing
              ? engine.pauseSong()
              : void engine.playSong(song.backing, song.id, song.clipGainDb)
          }
        >
          {playing ? (
            <Pause size={15} fill="currentColor" />
          ) : (
            <Play size={15} fill="currentColor" />
          )}
        </button>
        <button
          aria-label={tr('stop')}
          disabled={!live.song && !busy}
          onClick={() => engine.stopSong()}
        >
          <Square size={13} fill="currentColor" />
        </button>
        <span className="mp-spacer" />
        <button onClick={() => engine.fade(config.fade)} disabled={!live.enabled || live.fading}>
          {tr('fade')} {live.remaining ?? config.fade}s
        </button>
        <button
          className="mp-danger"
          data-testid="music-stop"
          title="Ctrl/⌘ + Shift + ."
          onClick={() => engine.panic()}
        >
          <OctagonX size={14} />
          {tr('panic')}
        </button>
        {lostInput && (
          <div role="alert" className="mp-warning w-full wrap-anywhere">
            {t('music.lostInput', { device: lostInput })}
          </div>
        )}
      </div>
      <div className="mp-body">
        <aside className="mp-browser">
          <div className="mp-caption">
            <FolderOpen size={14} />
            {tr('board')}
            {removeButton('board', config.boards.length)}
          </div>
          <div className="mp-line">
            <select
              aria-label={tr('board')}
              value={boardIndex}
              onChange={(e) => selectPage(+e.target.value, 0, 0)}
            >
              {config.boards.map((b, i) => (
                <option key={b.id} value={i}>
                  {b.name || tr('board') + ' ' + (i + 1)}
                </option>
              ))}
            </select>
            {editing && (
              <button
                aria-label={tr('add')}
                onClick={() => {
                  edit((c) => c.boards.push(newBoard()))
                  selectPage(config.boards.length, 0, 0)
                }}
              >
                <Plus size={14} />
              </button>
            )}
          </div>
          {editing && (
            <input
              aria-label={tr('board')}
              maxLength={100}
              placeholder={tr('board')}
              value={board.name}
              onChange={(e) =>
                edit((c) => {
                  c.boards[boardIndex].name = e.target.value
                })
              }
            />
          )}
          <div className="mp-caption">
            <ChevronDown size={14} />
            {tr('song')}
            {removeButton('song', board.songs.length)}
            {editing && (
              <button
                aria-label={tr('add')}
                data-testid="music-add-song"
                onClick={() => {
                  edit((c) => c.boards[boardIndex].songs.push(newSong()))
                  selectPage(boardIndex, board.songs.length, 0)
                }}
              >
                <Plus size={13} />
              </button>
            )}
          </div>
          <div className="mp-songs">
            {board.songs.map((s, i) => (
              <button
                key={s.id}
                aria-pressed={songIndex === i}
                onClick={() => selectPage(boardIndex, i, 0)}
              >
                <span>{String(i + 1).padStart(2, '0')}</span>
                <b>{songName(i)}</b>
                {s.id === live.owner && <AudioLines size={14} />}
              </button>
            ))}
          </div>
          {editing && (
            <input
              maxLength={100}
              aria-label={tr('song')}
              value={song.name}
              placeholder={tr('song')}
              onChange={(e) =>
                edit((c) => {
                  c.boards[boardIndex].songs[songIndex].name = e.target.value
                })
              }
            />
          )}
          <div className="mp-caption">
            <Music2 size={14} />
            {tr('backing')}
            {editing && input(true)}
          </div>
          {editing ? (
            <select
              data-testid="backing-select"
              aria-label={tr('backing')}
              value={song.backing}
              onChange={(e) => backing(e.target.value)}
            >
              <option value="">{tr('none')}</option>
              {files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="mp-truncate">
              {names.get(song.backing) || (song.backing ? tr('missing') : tr('none'))}
            </div>
          )}
          {editing && song.backing && (
            <ClipGain
              kind="backing"
              key={song.id + song.backing}
              db={song.clipGainDb}
              onChange={(db) => {
                assignments.current.get(song.id)?.abort()
                engine.songClipGain(song.id, song.backing, db)
                edit((c) => {
                  const target = c.boards[boardIndex]?.songs[songIndex]
                  if (target?.id === song.id) target.clipGainDb = db
                })
              }}
            />
          )}
          <div className="mp-line">
            <Volume2 size={15} />
            <MixSwitches index={8} label={tr('backing')} />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              aria-label={tr('backing')}
              value={config.backing}
              onChange={(e) =>
                edit((c) => {
                  c.backing = +e.target.value
                })
              }
            />
          </div>
          <div className="mp-caption">
            <Search size={14} />
            {tr('library')}
            {editing && input(false)}
          </div>
          <input
            aria-label={tr('search')}
            placeholder={tr('search')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="mp-library">
            {files
              .filter((f) => f.name.toLowerCase().includes(query.trim().toLowerCase()))
              .map((f) => (
                <button
                  title={f.name}
                  key={f.id}
                  disabled={!editing}
                  aria-pressed={pad?.itemId === f.id}
                  onClick={() => assign(f.id, f.name)}
                >
                  <AudioLines size={13} />
                  <b>{f.name}</b>
                </button>
              ))}
          </div>
          <small>{tr(editing ? 'assignHelp' : 'liveHelp')}</small>
        </aside>
        <div className="mp-workspace">
          <div className="mp-sub">
            <b title={songName(songIndex)}>{songName(songIndex)}</b>
            <select
              value={pageIndex}
              aria-label={tr('page')}
              onChange={(e) => selectPage(boardIndex, songIndex, +e.target.value)}
            >
              {song.pages.map((p, i) => (
                <option key={p.id} value={i}>
                  {p.name || tr('page') + ' ' + (i + 1)}
                </option>
              ))}
            </select>
            {editing && (
              <>
                <button
                  aria-label={tr('add')}
                  onClick={() => {
                    edit((c) => c.boards[boardIndex].songs[songIndex].pages.push(newBank()))
                    selectPage(boardIndex, songIndex, song.pages.length)
                  }}
                >
                  <Plus size={13} />
                </button>
                {removeButton('page', song.pages.length)}
                <input
                  aria-label={tr('page')}
                  maxLength={100}
                  placeholder={tr('page')}
                  value={page.name}
                  onChange={(e) =>
                    edit((c) => {
                      c.boards[boardIndex].songs[songIndex].pages[pageIndex].name = e.target.value
                    })
                  }
                />
              </>
            )}
            <span className="mp-spacer" />
            {live.enabled ? (
              <>
                <small>
                  {elements.filter((k) => live.ready.includes(k)).length} / {elements.length}{' '}
                  {tr('ready')}
                </small>
                <button
                  data-testid="music-prepare"
                  disabled={busy || live.fading}
                  className="mp-primary"
                  onClick={prepare}
                >
                  {tr(busy ? 'loading' : 'prepare')}
                </button>
              </>
            ) : (
              <button
                data-testid="music-enable"
                className="mp-primary mp-enable"
                onClick={() => void engine.enable(useAudioPreferences.getState().output)}
              >
                <Power size={14} />
                {tr('enable')}
              </button>
            )}
          </div>
          {live.transport.sections && editing && (
            <div className="mp-scene-info mp-line">
              <b>
                {tr('sceneName')} {row + 1} {page.rows[row]}
              </b>
              <label>
                {tr('followAction')}
                <select
                  data-testid="scene-follow"
                  value={action?.action ?? ''}
                  onChange={(e) => {
                    const value = e.target.value
                    if (!value) return setAction()
                    setAction({
                      action:
                        value === 'again' || value === 'next' || value === 'stop'
                          ? value
                          : Number(value),
                      bars: action?.bars ?? 4
                    })
                  }}
                >
                  <option value="">{tr('none')}</option>
                  <option value="next">{tr('nextRow')}</option>
                  <option value="again">{tr('again')}</option>
                  <option value="stop">{tr('stop')}</option>
                  {page.rows.map((label, i) => (
                    <option key={i} value={i}>
                      → {i + 1} {label}
                    </option>
                  ))}
                </select>
              </label>
              {action && (
                <label>
                  <input
                    type="number"
                    min={1}
                    max={128}
                    data-testid="scene-bars"
                    key={page.id + ':' + row}
                    defaultValue={action.bars}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    onBlur={(e) => {
                      const bars = Math.max(1, Math.min(128, Math.round(+e.target.value || 1)))
                      setAction({ ...action, bars })
                      e.target.value = String(bars)
                    }}
                  />
                  {tr('bars')}
                </label>
              )}
            </div>
          )}
          {(live.scene || live.scheduled) && (
            <div className="mp-scene-info" role="status">
              {live.scene && <b>▶ {live.scene}</b>}
              {live.scheduled && (
                <span>
                  ◷ {tr('next')} {live.nextScene || live.queued[0]?.label} · {live.boundary}
                </span>
              )}
              {!!live.stopping?.length && (
                <span>
                  {tr('stopping')} {live.stopping.map((i) => i + 1).join(', ')}
                </span>
              )}
            </div>
          )}
          {(issue || warning || fileError) && (
            <div role="alert" className="mp-warning">
              {warning && tr(warning)} {fileError && fileError !== issue && tr(fileError)}{' '}
              {issue && tr(issue)}
            </div>
          )}
          <SessionGrid page={page} editing={editing} files={names} stripName={stripName} />
        </div>
      </div>
      <section className="mp-bottom">
        <div className="mp-detail">
          <strong>
            <span style={{ background: colors[pad?.color ?? selected] }} />{' '}
            {pad?.label || 'Pad ' + (slot + 1)}
          </strong>
          {editing ? (
            <>
              <input
                aria-label={tr('track')}
                maxLength={100}
                placeholder={stripName(selected)}
                value={config.tracks[selected]}
                onChange={(e) =>
                  edit((c) => {
                    c.tracks[selected] = e.target.value
                  })
                }
              />
              <div className="mp-line">
                <button disabled={!pad} onClick={() => copy(pad)}>
                  <Copy size={13} />
                  {tr('copy')}
                </button>
                <button
                  disabled={!copied}
                  onClick={() =>
                    copied && setPad({ ...copied, id: crypto.randomUUID(), channel: selected })
                  }
                >
                  {tr('paste')}
                </button>
                <button disabled={!pad} aria-label={tr('remove')} onClick={() => setPad(null)}>
                  <Trash2 size={14} />
                </button>
              </div>
            </>
          ) : (
            <>
              <small>
                {tr('playing')}
                {live.song && live.paused && ' · ' + tr('paused')}
                {backingPlaying && muted(8) && ' · ' + tr('muted')}
              </small>
              <b>{current || (live.song ? tr('backing') : tr('none'))}</b>
              <small>{live.active.length} / 8 Pad</small>
            </>
          )}
        </div>
        <div className="mp-options">
          {editing && !pad && live.transport.sections ? (
            <>
              <label>{tr('emptyCell')}</label>
              <select
                aria-label={tr('emptyCell')}
                value={page.empty[slot]}
                onChange={(e) =>
                  edit((c) => {
                    c.boards[boardIndex].songs[songIndex].pages[pageIndex].empty[slot] = e.target
                      .value as (typeof page.empty)[number]
                  })
                }
              >
                <option value="default">{tr('follow')}</option>
                <option value="keep">{tr('keep')}</option>
                <option value="stop">{tr('silence')}</option>
              </select>
            </>
          ) : editing && pad ? (
            <>
              <input
                maxLength={100}
                aria-label={tr('name')}
                value={pad.label}
                onChange={(e) => editPad({ label: e.target.value })}
              />
              <div className="mp-line">
                <select
                  data-testid="pad-mode"
                  aria-label={tr('mode')}
                  value={pad.mode}
                  onChange={(e) => {
                    const mode = e.target.value as MusicPad['mode']
                    editPad(
                      mode === 'repeat'
                        ? { mode, loop: false, legato: false, quantum: pad.quantum || 1 }
                        : { mode }
                    )
                  }}
                >
                  {['trigger', 'toggle', 'gate', 'repeat'].map((m) => (
                    <option key={m} value={m}>
                      {tr(m)}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    data-testid="pad-loop"
                    disabled={pad.mode === 'repeat'}
                    checked={pad.loop}
                    onChange={(e) => editPad({ loop: e.target.checked })}
                  />
                  {tr('loop')}
                </label>
              </div>
              <div className="mp-line mp-launch-settings">
                <select
                  data-testid="pad-quantum"
                  aria-label={tr('grid')}
                  title={tr('grid')}
                  value={pad.quantum ?? ''}
                  onChange={(e) =>
                    editPad({
                      quantum:
                        e.target.value === '' ? undefined : (Number(e.target.value) as 0 | 1 | 4)
                    })
                  }
                >
                  {pad.mode !== 'repeat' && (
                    <>
                      <option value="">{tr('follow')}</option>
                      <option value="0">{tr('now')}</option>
                    </>
                  )}
                  <option value="1">{tr('beat')}</option>
                  <option value="4">{tr('bar')}</option>
                </select>
                {pad.mode !== 'repeat' && (
                  <label title={tr('legato')}>
                    <input
                      type="checkbox"
                      data-testid="pad-legato"
                      checked={!!pad.legato}
                      onChange={(e) => editPad({ legato: e.target.checked })}
                    />
                    Legato
                  </label>
                )}
              </div>
              <input
                maxLength={100}
                aria-label={tr('group')}
                placeholder={tr('group')}
                value={pad.group}
                onChange={(e) => editPad({ group: e.target.value })}
              />
              <div className="mp-colors">
                {colors.map((color, i) => (
                  <button
                    key={color}
                    aria-label={color}
                    aria-pressed={pad.color === i}
                    style={{ background: color }}
                    onClick={() => editPad({ color: i })}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              <small role="status">{tr(activity)}</small>
              <div className="mp-voices">
                {live.active.map((v) => (
                  <button key={v.id} onClick={() => engine.stop(v.id)}>
                    <Square size={8} fill="currentColor" />
                    {muted(v.channel ?? 0, v.gain) && <span>{tr('muted')}</span>}
                    {voiceLocation(v.id)} <b>{v.label}</b>
                  </button>
                ))}
                {!live.active.length && backingPlaying && <b>{current || tr('backing')}</b>}
                {live.scheduled && (
                  <b>
                    {activity !== 'queued' && tr('queued') + ' · '}
                    {live.nextScene || live.queued.map((v) => v.label).join(', ') || tr('stop')}
                  </b>
                )}
              </div>
            </>
          )}
        </div>
        <div className="mp-clip">
          <div className="mp-line">
            {pad ? (
              <>
                <b>{names.get(pad.itemId) || tr('missing')}</b>
                <span>
                  {tr(pad.mode)} {pad.loop ? ' ∞' : ''}
                </span>
                <Volume2 size={14} />
                <input
                  aria-label={tr('gain')}
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={pad.gain}
                  onChange={(e) => editPad({ gain: +e.target.value })}
                />
                {editing && (
                  <button
                    disabled={previewBusy || !live.ready.includes('pad:' + pad.itemId)}
                    onClick={() =>
                      engine.press(
                        {
                          ...pad,
                          start: pad.loop ? (pad.loopStart ?? pad.start) : pad.start,
                          end: pad.loop ? (pad.loopEnd ?? pad.end) : pad.end,
                          loop: false,
                          mode: 'trigger',
                          legato: false,
                          quantum: 0
                        },
                        'preview'
                      )
                    }
                    title={tr(previewBusy ? 'previewBusy' : 'preview')}
                  >
                    <Headphones size={13} />
                    {tr('preview')}
                  </button>
                )}
              </>
            ) : (
              <b>{tr('empty')}</b>
            )}
            <span className="mp-spacer" />
            <label>
              {tr('fade')}{' '}
              <input
                type="number"
                aria-label={tr('fade')}
                min={0.1}
                max={15}
                step={0.1}
                value={config.fade}
                onChange={(e) =>
                  edit((c) => {
                    c.fade = Math.min(15, Math.max(0.1, +e.target.value))
                  })
                }
              />{' '}
              s
            </label>
          </div>
          {editing && pad && (
            <ClipGain
              kind="pad"
              key={pad.id}
              db={pad.clipGainDb}
              onChange={(clipGainDb) => editPad({ clipGainDb })}
            />
          )}
          {pad && live.ready.includes('pad:' + pad.itemId) ? (
            <Wave pad={pad} edit={editing ? editPad : undefined} color={colors[pad.color]} />
          ) : (
            <div className="mp-empty">
              {tr(!editing && !elements.length ? 'start' : pad ? 'prepareHelp' : 'assignHelp')}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
