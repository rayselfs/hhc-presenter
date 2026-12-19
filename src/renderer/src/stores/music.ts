import { create } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'
import { z } from 'zod/mini'
import { hhcPersistStorage, createPersistName } from '../lib/persist-storage'
import { minClipDb, maxClipDb } from '../lib/music/clip-gain'
import { mixerTargets, trackTargets } from '../lib/music/midi'
import { defaultTransport } from '../lib/music/transport'
import type { MusicSnapshot } from '../lib/music/engine'

const id = z.string().check(z.minLength(1))
const name = z.string().check(z.maxLength(100))
const gain = z.number().check(z.gte(0), z.lte(1))
export const useMusicWarning = create(() => '' as string)
const damaged = (): void => useMusicWarning.setState('damagedMusic')
const clipGainDb = z.catch(z.number().check(z.gte(minClipDb), z.lte(maxClipDb)), ({ value }) => {
  if (value !== undefined) damaged()
  return 0
})
const point = z.catch(z.optional(z.number().check(z.gte(0), z.lte(90))), () => {
  damaged()
  return undefined
})
const pad = z.object({
  start: point,
  end: point,
  loopStart: point,
  loopEnd: point,
  legato: z.optional(z.boolean()),
  quantum: z.optional(z.literal([0, 1, 4])),
  id,
  label: name,
  itemId: id,
  mode: z.enum(['toggle', 'gate', 'trigger', 'repeat']),
  gain,
  clipGainDb,
  group: name,
  loop: z.boolean(),
  channel: z.int().check(z.gte(0), z.lte(7)),
  color: z.int().check(z.gte(0), z.lte(7))
})
const bank = z.object({
  follow: z.optional(
    z.record(
      z.string(),
      z.object({
        bars: z.int().check(z.gte(1), z.lte(128)),
        action: z.union([z.enum(['next', 'again', 'stop']), z.int().check(z.gte(0), z.lte(7))])
      })
    )
  ),
  id,
  name,
  rows: z.array(name).check(z.length(8)),
  empty: z.array(z.enum(['default', 'keep', 'stop'])).check(z.length(64)),
  pads: z.array(z.nullable(pad)).check(z.length(64))
})
const song = z.object({
  id,
  name,
  backing: z.string(),
  clipGainDb,
  pages: z.array(bank).check(z.minLength(1))
})
const board = z.object({ id, name, songs: z.array(song).check(z.minLength(1)) })
const binding = z.object({
  key: id,
  target: id,
  type: z.enum(['cc', 'note']),
  device: id,
  number: z.int().check(z.gte(0), z.lte(127)),
  channel: z.int().check(z.gte(1), z.lte(16))
})
export type Binding = z.infer<typeof binding>
const config = z.object({
  bindings: z.array(binding),
  boards: z.array(board).check(z.minLength(1)),
  master: gain,
  backing: gain,
  fade: z.number().check(z.gte(0.1), z.lte(15)),
  channels: z.array(gain).check(z.length(8)),
  tracks: z.array(name).check(z.length(8))
})
const persistedMusic = z.object({ config })
export type MusicConfig = z.infer<typeof config>
export type MusicPageData = z.infer<typeof bank>
export type MusicPad = z.infer<typeof pad>
export type MusicSong = z.infer<typeof song>
export type MusicBoard = z.infer<typeof board>
export const newBank = (): MusicPageData => ({
  id: crypto.randomUUID(),
  name: '',
  rows: Array(8).fill(''),
  empty: Array(64).fill('default'),
  pads: Array(64).fill(null)
})
export const newSong = (): MusicSong => ({
  id: crypto.randomUUID(),
  name: '',
  backing: '',
  clipGainDb: 0,
  pages: [newBank()]
})
export const newBoard = (): MusicBoard => ({
  id: crypto.randomUUID(),
  name: '',
  songs: [newSong()]
})
export const initialMusic = (): MusicConfig => ({
  bindings: [],
  boards: [newBoard()],
  master: 0.7,
  backing: 0.8,
  fade: 2,
  channels: Array(8).fill(0.8),
  tracks: Array(8).fill('')
})
// Guard every persist path, including MIDI faders and migration writes.
// A damaged library remains intact on disk while recovered tracks can still play.
let baseline: string
const musicStorage: PersistStorage<unknown> = {
  getItem(name) {
    useMusicWarning.setState('')
    const saved = hhcPersistStorage.getItem(name)
    baseline = JSON.stringify(saved)
    return saved
  },
  setItem(name, value) {
    if (useMusicWarning.getState()) return
    try {
      if (JSON.stringify(hhcPersistStorage.getItem(name)) !== baseline) {
        useMusicWarning.setState('staleMusic')
        return
      }
      hhcPersistStorage.setItem(name, value)
      baseline = JSON.stringify(value)
    } catch {
      damaged()
    }
  },
  removeItem: hhcPersistStorage.removeItem
}
interface MusicStore {
  config: MusicConfig
  edit: (update: (draft: MusicConfig) => void) => void
}
export const useMusicStore = create<MusicStore>()(
  persist(
    (set) => ({
      config: initialMusic(),
      edit: (update) =>
        set((state) => {
          const draft = structuredClone(state.config)
          update(draft)
          if (draft.bindings.length) {
            const ids = new Set(allPads(draft).map((p) => p.id))
            draft.bindings = draft.bindings.filter(
              (b) => (b.type === 'cc' && mixerTargets.includes(b.target)) || ids.has(b.target)
            )
          }
          return { config: draft }
        })
    }),
    {
      name: createPersistName('music'),
      storage: musicStorage,
      onRehydrateStorage: () => (_, error) => {
        if (error) damaged()
      },
      version: 2,
      // Parsing inserts unity trim for pre-v1 songs and pads, retaining all faders.
      migrate: (saved, version) => {
        if (version !== 0 && version !== 1) throw new Error('Unsupported music configuration')
        return persistedMusic.parse(saved)
      },
      partialize: ({ config }) => ({ config }),
      merge: (saved, current) => {
        if (saved === undefined && baseline === 'null') return current
        const result = persistedMusic.safeParse(saved)
        if (!result.success) damaged()
        return result.success ? { ...current, ...result.data } : current
      }
    }
  )
)

export const useMusicRuntime = create<MusicSnapshot>(() => ({
  transport: defaultTransport,
  scheduled: false,
  queued: [],
  enabled: false,
  ready: [],
  pending: [],
  errors: {},
  active: [],
  paused: true,
  elapsed: 0,
  duration: 0,
  fading: false
}))

export const allPads = (config: MusicConfig): MusicPad[] =>
  config.boards.flatMap((b) =>
    b.songs.flatMap((s) => s.pages.flatMap((p) => p.pads.filter((pad): pad is MusicPad => !!pad)))
  )
interface MidiState {
  inputs: { id: string; name: string }[]
  device: string
  lostInput: string
  status: string
  learning?: Pick<Binding, 'type' | 'target'>
  conflict?: Binding
  editing: boolean
}
export const useMidiState = create<MidiState>(() => ({
  inputs: [],
  device: '',
  lostInput: '',
  status: '',
  editing: false
}))

export const useMusicSelection = create(() => ({
  boardIndex: 0,
  songIndex: 0,
  pageIndex: 0,
  slot: 0
}))

export function findPadPosition(
  config: MusicConfig,
  id: string
): ReturnType<typeof useMusicSelection.getState> | undefined {
  for (const [boardIndex, board] of config.boards.entries())
    for (const [songIndex, song] of board.songs.entries())
      for (const [pageIndex, page] of song.pages.entries()) {
        const slot = page.pads.findIndex((pad) => pad?.id === id)
        if (slot >= 0) return { boardIndex, songIndex, pageIndex, slot }
      }
  return undefined
}

// A moving fader should not clone the entire board library for each CC message.
export function setMixerGain(target: string, value: number): void {
  useMusicStore.setState(({ config }) => {
    if (target === 'master' || target === 'backing')
      return { config: { ...config, [target]: value } }
    const index = trackTargets.indexOf(target)
    if (index < 0) return { config }
    const channels = config.channels.slice()
    channels[index] = value
    return { config: { ...config, channels } }
  })
}
