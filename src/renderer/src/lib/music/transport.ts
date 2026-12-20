import type { Pad } from './engine'

export const crossfadeSeconds = 0.25

export type Clip = {
  fadeEnd?: number
  pad: Pad
  node: AudioBufferSourceNode
  fader: GainNode
  attack: GainNode
  gain: GainNode
  trim: GainNode
  held: Set<string>
  base: number
  started: number
  offset: number
  length: number
}
export function fadeIn(clip: Clip, at: number): void {
  clip.attack.gain.setValueAtTime(0, at)
  clip.attack.gain.linearRampToValueAtTime(1, at + crossfadeSeconds)
}

// Region positions are stored in seconds, independently of the decoded sample rate.
export function region(pad: Pad, buffer: AudioBuffer): { start: number; length: number } {
  const duration = buffer.length / buffer.sampleRate
  const start = pad.start ?? 0,
    end = pad.end ?? duration
  const from = pad.loop ? (pad.loopStart ?? start) : start
  const to = pad.loop ? (pad.loopEnd ?? end) : end
  if (start < 0 || from < start || to > end || end > duration + 1e-6 || from >= to)
    return { start: 0, length: 0 }
  return { start: from, length: to - from }
}
export function begin(clip: Clip, at: number): void {
  clip.started = at
  const offset = clip.base + clip.offset
  if (clip.node.loop) clip.node.start(at, offset)
  else clip.node.start(at, offset, clip.length - clip.offset)
}
export interface Transport {
  sections: boolean
  bpm: number
  quantum: 0 | 1 | 4
  keep: boolean
}
export const defaultTransport: Transport = { sections: false, bpm: 120, quantum: 4, keep: true }

// Compute from the original downbeat so late UI updates never accumulate drift.
export function gridTime(
  now: number,
  origin: number | undefined,
  bpm: number,
  quantum: 0 | 1 | 4
): number {
  const earliest = now + 0.05
  if (origin === undefined || !quantum) return earliest
  const step = (60 * quantum) / bpm
  return origin + Math.ceil((earliest - origin) / step) * step
}
export function snapEnd(from: number, to: number, limit: number, bpm: number): number | undefined {
  const bar = 240 / bpm
  const bars = Math.min(
    Math.max(1, Math.round((to - from) / bar)),
    Math.floor((limit - from) / bar + 1e-9)
  )
  return bars > 0 ? Math.min(limit, from + bars * bar) : undefined
}
export function aligned(buffer: Pick<AudioBuffer, 'length' | 'sampleRate'>, bpm: number): boolean {
  const bar = (buffer.sampleRate * 240) / bpm
  const count = Math.round(buffer.length / bar)
  return count > 0 && Math.abs(buffer.length - count * bar) <= 0.5
}
interface Change {
  at: number
  name?: string
  follow?: (at: number) => void
  protectedIds?: ReadonlySet<string>
  columns: ReadonlySet<number>
  old: Clip[]
  next: Clip[]
}
export class SectionSwitch {
  private change?: Change
  private timer?: ReturnType<typeof setTimeout>
  constructor(
    private clock: () => number,
    private activate: (old: Clip[], next: Clip[], name?: string) => void
  ) {}
  get target(): Readonly<Change> | undefined {
    return this.change
  }
  get scheduled(): boolean {
    return !!this.change
  }
  get pending(): Clip[] {
    return this.change?.next ?? []
  }
  reserves(channel: number): boolean {
    return this.change?.columns.has(channel) ?? false
  }
  queue(
    at: number,
    old: Clip[],
    next: Clip[],
    columns: ReadonlySet<number> = new Set(),
    name?: string,
    follow?: (at: number) => void,
    protectedIds?: ReadonlySet<string>
  ): void {
    const pending = { at, old, next, columns, name, follow, protectedIds }
    // Keep the previous switch armed until every new source has started muted.
    const deadline = Math.min(at, this.change?.at ?? Infinity)
    try {
      if (this.clock() + 0.01 >= deadline) throw new Error('late')
      for (const clip of next) {
        clip.gain.gain.value = 0
        begin(clip, at)
      }
      if (this.clock() + 0.01 >= deadline) throw new Error('late')
    } catch (error) {
      this.discard(next)
      throw error
    }
    this.rollback()
    this.change = pending
    for (const clip of next) clip.gain.gain.setValueAtTime(1, at)
    for (const clip of old) {
      // A short hit can end before its onended callback reaches the main thread.
      const overlaps = clip.pad.loop || clip.started + clip.length - clip.offset > at
      const incoming =
        overlaps && clip.pad.group && next.find((v) => v.pad.group === clip.pad.group)
      if (incoming) {
        fadeIn(incoming, at)
        clip.fadeEnd = at + crossfadeSeconds
        clip.gain.gain.setValueAtTime(1, at)
        clip.gain.gain.linearRampToValueAtTime(0, clip.fadeEnd)
      } else clip.gain.gain.setValueAtTime(0, at)
    }
    this.settle()
    if (this.change === pending) this.schedule()
  }
  dropOutgoing(clip: Clip): void {
    const pending = this.change
    if (!pending || !clip.fadeEnd || !pending.old.includes(clip)) return
    // Manual stops before the boundary leave no matching voice to crossfade.
    const incoming = pending.next.find((v) => v.pad.group === clip.pad.group)
    incoming?.attack.gain.cancelScheduledValues(pending.at)
  }
  private schedule(): void {
    const pending = this.change
    if (!pending) return
    this.timer = setTimeout(
      () => {
        this.settle()
        if (this.change === pending) this.schedule()
      },
      Math.max(5, (pending.at - this.clock()) * 1000)
    )
  }
  settle(): void {
    if (!this.change || this.clock() < this.change.at) return
    const { old, next, name, follow, at } = this.change
    clearTimeout(this.timer)
    this.change = undefined
    if (name) this.activate(old, next, name)
    else this.activate(old, next)
    follow?.(at)
  }
  cancel(): void {
    this.settle()
    this.rollback()
  }
  private rollback(): void {
    if (!this.change) return
    const { old, next, at } = this.change
    this.change = undefined
    clearTimeout(this.timer)
    for (const clip of old) {
      clip.fadeEnd = undefined
      clip.gain.gain.cancelScheduledValues(at)
    }
    this.discard(next)
  }
  private discard(next: Clip[]): void {
    for (const clip of next) {
      clip.node.onended = null
      clip.node.disconnect()
      clip.trim.disconnect()
      clip.fader.disconnect()
      clip.attack.disconnect()
      clip.gain.disconnect()
      try {
        clip.node.stop()
      } catch {
        /* A source may have failed before start. */
      }
    }
  }
}
