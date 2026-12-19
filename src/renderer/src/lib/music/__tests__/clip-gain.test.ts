import { afterEach, expect, it } from 'vitest'
import { createPersistName } from '../../persist-storage'
import { initialMusic, useMusicStore } from '../../../stores/music'
import { clipAmplitude } from '../clip-gain'

const key = createPersistName('music')
afterEach(() => {
  useMusicStore.setState({ config: initialMusic() })
  localStorage.removeItem(key)
})

it('keeps existing faders, mappings and media at unity clip gain on v0 migration', async () => {
  const config = initialMusic()
  const song = config.boards[0].songs[0]
  song.backing = 'shared'
  song.pages[0].pads[0] = {
    id: 'pad',
    label: 'A',
    itemId: 'shared',
    gain: 0.31,
    clipGainDb: 0,
    mode: 'toggle',
    group: '',
    loop: true,
    channel: 0,
    color: 0
  }
  config.bindings.push({
    key: 'k',
    target: 'pad',
    channel: 1,
    number: 5,
    type: 'cc',
    device: 'test'
  })
  localStorage.setItem(
    key,
    JSON.stringify({ version: 0, state: { config } }, (k, v) =>
      k === 'clipGainDb' ? undefined : v
    )
  )
  await useMusicStore.persist.rehydrate()
  expect(useMusicStore.getState().config).toEqual(config)
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ version: 2, state: { config } })
  useMusicStore.getState().edit((c) => {
    const s = c.boards[0].songs[0]
    s.clipGainDb = -12.3
    s.pages[0].pads[0]!.clipGainDb = 4.5
  })
  await useMusicStore.persist.rehydrate()
  const restored = useMusicStore.getState().config.boards[0].songs[0]
  expect(restored.clipGainDb).toBe(-12.3)
  expect(restored.pages[0].pads[0]).toMatchObject({ gain: 0.31, clipGainDb: 4.5 })
})

it('converts dB to amplitude with bounded boosts and neutral invalid values', () => {
  expect(clipAmplitude(0)).toBe(1)
  expect(clipAmplitude(-6)).toBeCloseTo(0.501187, 5)
  expect(clipAmplitude(6)).toBeCloseTo(1.99526, 5)
  expect(clipAmplitude(NaN)).toBe(1)
  expect(clipAmplitude(999)).toBe(clipAmplitude(6))
})
