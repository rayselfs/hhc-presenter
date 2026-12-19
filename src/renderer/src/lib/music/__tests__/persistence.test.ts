import { afterEach, expect, it } from 'vitest'
import { createPersistName } from '../../persist-storage'
import {
  initialMusic,
  newSong,
  setMixerGain,
  useMusicStore,
  useMusicWarning
} from '../../../stores/music'

const key = createPersistName('music')
const save = (config: ReturnType<typeof initialMusic>): string => {
  const raw = JSON.stringify({ version: 2, state: { config } })
  localStorage.setItem(key, raw)
  return raw
}

afterEach(async () => {
  localStorage.removeItem(key)
  await useMusicStore.persist.rehydrate()
})

it('blocks both stale fader and editor writes, allowing edits after reload', async () => {
  const config = initialMusic()
  save(config)
  await useMusicStore.persist.rehydrate()
  config.boards[0].songs.push(newSong())
  const raw = save(config)
  setMixerGain('master', 0.33)
  useMusicStore.getState().edit((c) => {
    c.fade = 4
  })
  expect(localStorage.getItem(key)).toBe(raw)
  expect(useMusicWarning.getState()).toBe('staleMusic')
  await useMusicStore.persist.rehydrate()
  setMixerGain('master', 0.45)
  expect(JSON.parse(localStorage.getItem(key)!).state.config).toEqual({ ...config, master: 0.45 })
})

it('recovers valid songs and pad settings without replacing the damaged original', async () => {
  const config = initialMusic()
  const song = newSong()
  config.boards[0].songs.push(song)
  song.pages[0].pads[1] = {
    id: 'pad',
    itemId: 'a',
    label: 'A',
    mode: 'toggle',
    channel: 0,
    color: 0,
    loopEnd: 91,
    loop: true,
    group: '',
    gain: 0.8,
    clipGainDb: -6
  }
  const raw = save(config)
  await useMusicStore.persist.rehydrate()
  delete song.pages[0].pads[1].loopEnd
  expect(useMusicStore.getState().config).toEqual(config)
  expect(useMusicWarning.getState()).toBe('damagedMusic')
  setMixerGain('master', 0.33)
  expect(localStorage.getItem(key)).toBe(raw)
})

it.each(['{', '{"version":2,"state":{}}', '{"version":3,"state":{}}'])(
  'protects unreadable configuration %s',
  async (raw) => {
    localStorage.setItem(key, raw)
    await useMusicStore.persist.rehydrate()
    setMixerGain('master', 0.33)
    expect(localStorage.getItem(key)).toBe(raw)
    expect(useMusicWarning.getState()).toBe('damagedMusic')
  }
)

it.each([-71, '-6'])('protects explicitly invalid clip gain %s after fader edits', async (gain) => {
  const config = initialMusic()
  config.boards[0].songs.push(newSong())
  const raw = JSON.stringify({ version: 2, state: { config } }, (key, value) =>
    key === 'clipGainDb' ? gain : value
  )
  localStorage.setItem(key, raw)
  await useMusicStore.persist.rehydrate()
  expect(useMusicStore.getState().config).toEqual(config)
  expect(useMusicWarning.getState()).toBe('damagedMusic')
  setMixerGain('master', 0.33)
  expect(localStorage.getItem(key)).toBe(raw)
})
