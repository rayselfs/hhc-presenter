import type { Binding } from '../../stores/music'

export function parseInput(
  device: string,
  data: Uint8Array
): (Omit<Binding, 'target'> & { release: boolean; value: number }) | undefined {
  const [status, number, value] = data
  const family = status >> 4
  if (data.length !== 3 || number > 127 || value > 127 || ![8, 9, 11].includes(family)) return
  const channel = (status & 15) + 1
  const type = family === 11 ? 'cc' : 'note'
  const key = JSON.stringify([device, channel, type, number])
  return {
    key,
    device,
    channel,
    type,
    number,
    value: value / 127,
    release: family === 8 || (family === 9 && value === 0)
  }
}

export class Pickup {
  private previous?: number
  private applied?: number
  accept(value: number, current: number): boolean {
    const crossed =
      this.previous !== undefined && (this.previous - current) * (value - current) <= 0
    this.previous = value
    if (this.applied !== current && Math.abs(value - current) > 0.5 / 127 && !crossed) {
      this.applied = undefined
      return false
    }
    this.applied = value
    return true
  }
}
