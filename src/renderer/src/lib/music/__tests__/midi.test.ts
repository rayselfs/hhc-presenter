import { expect, it } from 'vitest'
import { parseInput, Pickup } from '../midi'
it('separates devices, channels and message families and accepts both releases', () => {
  const event = (status: number, value = 20): ReturnType<typeof parseInput> =>
    parseInput('a', new Uint8Array([status, 66, value]))
  const on = event(0x91)!
  expect(on.release).toBe(false)
  expect(event(0x81)).toMatchObject({ key: on.key, release: true })
  expect(event(0x91, 0)).toMatchObject({ key: on.key, release: true })
  expect(event(0xb1, 0)).toMatchObject({ type: 'cc', release: false })
  expect(event(0x92)?.key).not.toBe(on.key)
  expect(parseInput('b', new Uint8Array([0x91, 66, 20]))?.key).not.toBe(on.key)
  expect(event(0xe1)).toBeUndefined()
})
it('waits for crossover and requires pickup again after a manual edit', () => {
  const fader = new Pickup()
  expect(fader.accept(0.1, 0.6)).toBe(false)
  expect(fader.accept(0.65, 0.6)).toBe(true)
  expect(fader.accept(0.4, 0.65)).toBe(true)
  expect(fader.accept(0.41, 0.9)).toBe(false)
})
