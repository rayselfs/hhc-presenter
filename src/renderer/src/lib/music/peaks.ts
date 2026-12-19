// Observe the signal on a separate branch so metering cannot interrupt playback.
const processor = `
class Peaks extends AudioWorkletProcessor {
  left = 0
  right = 0
  count = 0
  process([input]) {
    const [l, r = l] = input
    if (l) {
      for (let i = 0; i < l.length; i++) {
        this.left = Math.max(this.left, Math.abs(l[i]))
        this.right = Math.max(this.right, Math.abs(r[i]))
      }
    }
    this.count += l ? l.length : 128
    if (this.count >= sampleRate / 16) {
      this.port.postMessage([this.left, this.right])
      this.count = this.left = this.right = 0
    }
    return true
  }
}
registerProcessor('music-stereo-peaks', Peaks)
`
export type Peaks = { level: number[]; clipped: boolean[] }
export class StereoMeters {
  private loaded = false
  readonly ready: Promise<void>
  private meters = new Map<number, Peaks>()
  private nodes: AudioWorkletNode[] = []
  private closed = false
  constructor(private ctx: AudioContext) {
    this.ready = this.load().then((ok) => {
      this.loaded = ok
    })
  }
  private async load(): Promise<boolean> {
    if (!this.ctx.audioWorklet) return false
    // Local file documents have opaque origins in Chromium.
    const file = location.protocol === 'file:'
    const url = file
      ? 'data:text/javascript;charset=utf-8,' + encodeURIComponent(processor)
      : URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }))
    try {
      await this.ctx.audioWorklet.addModule(url)
      return true
    } catch {
      return false
    } finally {
      if (!file) URL.revokeObjectURL(url)
    }
  }
  attach(index: number, source: GainNode): void {
    if (!this.loaded || this.closed) return
    const meter = { level: [0, 0], clipped: [false, false] }
    const node = new AudioWorkletNode(this.ctx, 'music-stereo-peaks', { numberOfOutputs: 0 })
    node.port.onmessage = ({ data }: MessageEvent<number[]>) => {
      meter.level = data
      for (let i = 0; i < 2; i++) if (data[i] >= 1) meter.clipped[i] = true
    }
    source.connect(node)
    this.meters.set(index, meter)
    this.nodes.push(node)
  }
  read(index: number): Peaks | undefined {
    return this.meters.get(index)
  }
  close(): void {
    this.closed = true
    for (const node of this.nodes) node.port.close()
    this.meters.clear()
  }
}
