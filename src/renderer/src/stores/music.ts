import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { z } from 'zod'
import { hhcPersistStorage, createPersistName } from '../lib/persist-storage'
import type { MusicSnapshot } from '../lib/music/engine'

const id = z.string().min(1)
const name = z.string().max(100)
const gain = z.number().min(0).max(1)
const pad = z.object({
  id,
  label: name,
  itemId: id,
  mode: z.enum(['toggle', 'gate', 'trigger']),
  gain,
  group: name,
  loop: z.boolean(),
  channel: z.number().int().min(0).max(7),
  color: z.number().int().min(0).max(7)
})
const bank = z.object({ id, name, pads: z.array(pad.nullable()).length(64) })
const song = z.object({ id, name, backing: z.string(), pages: z.array(bank).min(1) })
const board = z.object({ id, name, songs: z.array(song).min(1) })
const config = z.object({
  boards: z.array(board).min(1),
  master: gain,
  backing: gain,
  fade: z.number().min(0.1).max(15),
  channels: z.array(gain).length(8),
  tracks: z.array(name).length(8)
})
export type MusicConfig = z.infer<typeof config>
export type MusicPageData = z.infer<typeof bank>
export type MusicPad = z.infer<typeof pad>
export type MusicSong = z.infer<typeof song>
export type MusicBoard = z.infer<typeof board>
export const newBank = (): MusicPageData => ({
  id: crypto.randomUUID(),
  name: '',
  pads: Array(64).fill(null)
})
export const newSong = (): MusicSong => ({
  id: crypto.randomUUID(),
  name: '',
  backing: '',
  pages: [newBank()]
})
export const newBoard = (): MusicBoard => ({
  id: crypto.randomUUID(),
  name: '',
  songs: [newSong()]
})
export const initialMusic = (): MusicConfig => ({
  boards: [newBoard()],
  master: 0.7,
  backing: 0.8,
  fade: 2,
  channels: Array(8).fill(0.8),
  tracks: Array(8).fill('')
})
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
          return { config: draft }
        })
    }),
    {
      name: createPersistName('music'),
      storage: hhcPersistStorage,
      version: 0,
      partialize: ({ config }) => ({ config }),
      merge: (saved, current) => {
        const result = z.object({ config }).safeParse(saved)
        return result.success ? { ...current, ...result.data } : current
      }
    }
  )
)

export const useMusicRuntime = create<MusicSnapshot>(() => ({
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
