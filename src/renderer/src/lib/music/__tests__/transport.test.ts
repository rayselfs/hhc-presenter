import { it, expect, vi } from 'vitest'
import { gridTime, aligned, SectionSwitch, type Clip } from '../transport'
it('uses an absolute 4/4 grid with preparation margin', () => {
  expect(gridTime(3.2, 0, 120, 4)).toBe(4)
  expect(gridTime(3.98, 0, 120, 4)).toBe(6)
  expect(gridTime(3.2, 0, 120, 1)).toBe(3.5)
  for (const rate of [44100, 48000]) {
    expect(aligned({ sampleRate: rate, length: rate * 2 }, 120)).toBe(true)
    expect(aligned({ sampleRate: rate, length: rate * 2 + 10 }, 120)).toBe(false)
  }
})
function clip(id: string): Clip {
  return {
    pad: { id, gain: 1, clipGainDb: 0 },
    trim: { disconnect: vi.fn() },
    node: { start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() },
    gain: { disconnect: vi.fn(), gain: { setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() } }
  } as unknown as Clip
}
it('cancels the new row without issuing an irreversible stop on the old row', () => {
  let now = 0
  const old = clip('a'),
    next = clip('b')
  const activate = vi.fn()
  const schedule = new SectionSwitch(() => now, activate)
  schedule.queue(1, [old], [next])
  expect(old.node.stop).not.toHaveBeenCalled()
  schedule.cancel()
  expect(next.node.stop).toHaveBeenCalled()
  expect(old.gain.gain.cancelScheduledValues).toHaveBeenCalledWith(1)
  now = 2
  schedule.settle()
  expect(activate).not.toHaveBeenCalled()
})
it('commits a complete row once, even when the main thread is late', () => {
  let now = 0
  const activate = vi.fn()
  const schedule = new SectionSwitch(() => now, activate)
  const a = clip('a'),
    b = clip('b')
  schedule.queue(1, [], [a, b])
  expect(a.node.start).toHaveBeenCalledWith(1)
  expect(b.node.start).toHaveBeenCalledWith(1)
  now = 1.01
  schedule.cancel()
  schedule.settle()
  expect(activate).toHaveBeenCalledOnce()
  expect(activate).toHaveBeenCalledWith([], [a, b])
})

it('abandons muted staging when the deadline passes before commit', () => {
  const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(1.1)
  const change = new SectionSwitch(now, vi.fn())
  const old = clip('old'),
    next = clip('new')
  expect(() => change.queue(1, [old], [next])).toThrow('late')
  expect(old.gain.gain.setValueAtTime).not.toHaveBeenCalled()
  expect(next.gain.gain.value).toBe(0)
  expect(next.node.stop).toHaveBeenCalledOnce()
})
