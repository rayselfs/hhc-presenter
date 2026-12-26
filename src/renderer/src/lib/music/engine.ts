import type { MusicPageData } from '../../stores/music'
import {
  begin,
  crossfadeSeconds,
  fadeIn,
  region,
  type Clip as Voice,
  type Transport,
  defaultTransport,
  gridTime,
  aligned,
  SectionSwitch
} from './transport'
import { StereoMeters, type Peaks } from './peaks'
import { clipAmplitude } from './clip-gain'
import { loadAudio, inspectAudio, type AssetStamp, type SourceKind } from './assets'
export type Pad = {
  channel?: number
  id: string
  label: string
  itemId: string
  mode: 'trigger' | 'gate' | 'toggle' | 'repeat'
  start?: number
  end?: number
  loopStart?: number
  loopEnd?: number
  quantum?: 0 | 1 | 4
  legato?: boolean
  loop: boolean
  group: string
  gain: number
  clipGainDb: number
}
type Song = {
  id: string
  audio: HTMLAudioElement
  node: MediaElementAudioSourceNode
  gain: GainNode
  trim: GainNode
  release: () => void
}
type OutputContext = AudioContext & {
  sinkId?: string
  setSinkId?(id: string): Promise<void>
  onsinkchange?: (() => void) | null
}
type LiveInput = {
  id: string
  mode: 'test' | 'monitor'
  active?: {
    stream: MediaStream
    source: MediaStreamAudioSourceNode
    analyser: AnalyserNode
    samples: Float32Array<ArrayBuffer>
  }
}
type Mix = {
  ctx: OutputContext
  master: GainNode
  strips: Map<number, GainNode>
  meters: StereoMeters
}
export type MusicSnapshot = {
  transport: Transport
  mute?: number[]
  solo?: number[]
  scene?: string
  nextScene?: string
  boundary?: string
  stopping?: number[]
  scheduled: boolean
  queued: Pad[]
  enabled: boolean
  testing?: boolean
  switchingOutput?: boolean
  inputPending?: boolean
  inputMode?: LiveInput['mode']
  inputId?: string
  ready: string[]
  pending: string[]
  errors: Record<string, string>
  active: Pad[]
  song?: string
  owner?: string
  starting?: string
  paused: boolean
  elapsed: number
  duration: number
  fading: boolean
  remaining?: number
  error?: string
  errorPadId?: string
}
const keyFor = (id: string, kind: SourceKind): string => kind + ':' + id
const bytes = (b: AudioBuffer): number => b.length * b.numberOfChannels * 4
const maxBytes = 128 * 1024 * 1024

// A devicechange can be the only removal signal while setSinkId is pending.
async function outputAvailable(id: string): Promise<boolean> {
  return (
    !id ||
    (await navigator.mediaDevices.enumerateDevices()).some(
      (d) => d.kind === 'audiooutput' && d.deviceId === id
    )
  )
}

function metadata(audio: HTMLAudioElement, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error): void => {
      clearTimeout(timer)
      audio.onloadedmetadata = audio.onerror = null
      signal.removeEventListener('abort', fail)
      if (error) reject(error)
      else resolve()
    }
    const fail = (): void => done(new Error('decode'))
    const timer = setTimeout(fail, 15000)
    signal.addEventListener('abort', fail, { once: true })
    audio.onloadedmetadata = () => done()
    audio.onerror = fail
    audio.preload = 'metadata'
    audio.load()
  })
}

export class MusicEngine {
  private transport = { ...defaultTransport }
  private origin?: number
  private scene?: string
  private mute = new Set<number>()
  private solo = new Set<number>()
  private switcher = new SectionSwitch(
    () => this.mix?.ctx.currentTime ?? 0,
    (old, next, name) => {
      for (const v of old) {
        if (this.active.get(v.pad.id) !== v) continue
        if (v.fadeEnd && v.fadeEnd > (this.mix?.ctx.currentTime ?? 0)) this.retire(v, v.fadeEnd)
        else this.finish(v, 0)
      }
      for (const v of next) this.active.set(v.pad.id, v)
      if (name) this.scene = this.active.size ? name : undefined
      if (this.error === 'scenePending') this.error = undefined
      this.publish()
    }
  )
  private mix?: Mix
  private releaseLock?: () => void
  private enabling = false
  private outputId = ''
  private input?: LiveInput
  private testTone?: { node: OscillatorNode; gain: GainNode }
  private generation = 0
  private buffers = new Map<string, AudioBuffer>()
  private songs = new Map<string, Song>()
  private pending = new Map<string, AbortController>()
  private active = new Map<string, Voice>()
  private tails = new Set<Voice>()
  private song?: Song
  private owner?: string
  private nextOwner?: string
  private errors: Record<string, string> = {}
  private error?: string
  private errorPadId?: string
  private fadeEnd = 0
  private fadeTimer?: ReturnType<typeof setTimeout>
  private volume = 0.7
  private backingVolume = 0.8
  private queue = Promise.resolve()
  private playVersion = 0
  private starting?: Song
  private stamps = new Map<string, AssetStamp>()
  async isSourceCurrent(id: string, stamp: AssetStamp): Promise<boolean> {
    try {
      const fresh = await this.inspect(id)
      return fresh.key === stamp.key && fresh.expires > Date.now()
    } catch {
      return false
    }
  }
  private async check(id: string, stamp: AssetStamp): Promise<void> {
    if (!(await this.isSourceCurrent(id, stamp)) && this.stamps.get(id) === stamp) this.forget(id)
  }
  refresh(): void {
    for (const [id, stamp] of this.stamps) void this.check(id, stamp)
  }
  private expired(id: string): boolean {
    if ((this.stamps.get(id)?.expires ?? Infinity) > Date.now()) return false
    this.forget(id)
    return true
  }
  tick(): void {
    if (this.fadeTimer) this.publish()
    for (const id of this.stamps.keys()) this.expired(id)
  }

  private disposed = false
  constructor(
    private notify: (s: MusicSnapshot) => void,
    private makeContext = () => new AudioContext({ latencyHint: 'interactive' }),
    private load = loadAudio,
    private inspect = inspectAudio
  ) {}

  snapshot(): MusicSnapshot {
    const audio = this.song?.audio
    return {
      transport: this.transport,
      mute: [...this.mute],
      solo: [...this.solo],
      scene: this.active.size ? this.scene : undefined,
      nextScene: this.switcher.target?.name,
      boundary: this.switcher.target && this.beatAt(this.switcher.target.at),
      stopping: this.switcher.target?.old
        .filter((old) => !this.switcher.pending.some((v) => v.pad.channel === old.pad.channel))
        .map((v) => v.pad.channel ?? 0),
      scheduled: this.switcher.scheduled,
      queued: this.switcher.pending.map((v) => v.pad),
      enabled: this.enabled(),
      testing: !!this.testTone,
      switchingOutput: this.enabling,
      inputPending: !!this.input && !this.input.active,
      inputMode: this.input?.active ? this.input.mode : undefined,
      inputId: this.input?.id,
      ready: [
        ...[...this.buffers.keys()].map((id) => keyFor(id, 'pad')),
        ...[...this.songs.keys()].map((id) => keyFor(id, 'song'))
      ],
      pending: [...this.pending.keys(), ...(this.starting ? ['play:' + this.starting.id] : [])],
      errors: { ...this.errors },
      error: this.error,
      errorPadId: this.error ? this.errorPadId : undefined,
      active: [...this.active.values()].map((v) => v.pad),
      song: this.song?.id,
      owner: this.owner,
      starting: this.starting?.id,
      paused: audio?.paused ?? true,
      elapsed: audio?.currentTime ?? 0,
      duration: audio?.duration || 0,
      remaining: this.fadeTimer
        ? Math.max(0, Math.ceil(this.fadeEnd - (this.mix?.ctx.currentTime ?? 0)))
        : undefined,
      fading: !!this.fadeTimer
    }
  }
  private beatAt(time: number): string {
    const beat = Math.floor(((time - (this.origin ?? time)) * this.transport.bpm) / 60 + 1e-6)
    return 1 + Math.floor(beat / 4) + '.' + (1 + (beat % 4))
  }
  trackStatus(
    channel: number
  ): { position: number; length: number; loop: boolean; count: number } | undefined {
    this.switcher.settle()
    const voices = [...this.active.values()].filter((v) => (v.pad.channel ?? 0) === channel)
    const voice = voices.at(-1)
    if (!voice || !this.mix) return
    const { length, started, offset, pad } = voice
    const elapsed = Math.max(0, this.mix.ctx.currentTime - started + offset)
    return {
      position: pad.loop ? elapsed % length : Math.min(length, elapsed),
      length,
      loop: pad.loop,
      count: voices.length
    }
  }
  private publish = (): void => {
    if (!this.disposed) this.notify(this.snapshot())
  }
  private fail(error: string, pad?: Pad): void {
    this.errorPadId = pad?.id
    this.error = error
    this.publish()
  }

  private enabled(): boolean {
    const ctx = this.mix?.ctx
    return (
      !this.enabling &&
      ctx?.state === 'running' &&
      (ctx.sinkId === undefined || ctx.sinkId === this.outputId)
    )
  }
  sampleRate(): number | undefined {
    return this.mix?.ctx.sampleRate
  }
  private outputBusy(): boolean {
    return !!(
      this.song ||
      this.starting ||
      this.fadeTimer ||
      this.switcher.scheduled ||
      this.active.size ||
      this.tails.size ||
      this.testTone
    )
  }
  outputLost(): void {
    this.shutdown()
    this.fail('outputLost')
  }
  async enable(outputId = this.outputId): Promise<void> {
    if (!this.mix && !this.enabling) this.outputId = outputId
    await this.setOutput(outputId)
  }
  async resetDevices(): Promise<boolean> {
    if (this.disposed || this.enabling || this.pending.size) return false
    if (this.mix) return this.setOutput('')
    // Forget the last sink without acquiring audio or opening an idle context.
    this.outputId = ''
    if (this.error?.startsWith('output') || this.error?.startsWith('input')) {
      this.error = undefined
      this.publish()
    }
    return true
  }
  async setOutput(outputId: string): Promise<boolean> {
    if (this.enabling || this.disposed) return false
    if (this.input || this.outputBusy()) {
      this.fail('outputBusy')
      return false
    }
    this.enabling = true
    this.error = undefined
    const generation = this.generation
    const opening = !this.mix
    this.publish()
    try {
      if (!this.mix) {
        if (navigator.locks) {
          const acquired = await new Promise<boolean>((resolve, reject) => {
            void navigator.locks
              .request('hhc-music', { ifAvailable: true }, (lock) => {
                if (!lock || generation !== this.generation) {
                  resolve(false)
                  return
                }
                return new Promise<void>((release) => {
                  this.releaseLock = release
                  resolve(true)
                })
              })
              .catch(reject)
          })
          if (generation !== this.generation) return false
          if (!acquired) {
            this.fail('busy')
            return false
          }
        } else if (!window.api) {
          this.fail('unsupported')
          return false
        }
        const ctx: OutputContext = this.makeContext()
        const master = ctx.createGain()
        master.gain.value = this.volume
        const meters = new StereoMeters(ctx)
        this.mix = { ctx, master, strips: new Map(), meters }
      }
      const { ctx, master, meters } = this.mix
      if (opening ? outputId !== '' : outputId !== this.outputId) {
        try {
          if (!ctx.setSinkId) throw new Error('outputUnsupported')
          await ctx.setSinkId(outputId)
        } catch {
          if (generation !== this.generation) return false
          if (opening) this.shutdown()
          else {
            const previousAvailable = await outputAvailable(this.outputId)
            if (generation !== this.generation) return false
            if (!previousAvailable || (ctx.sinkId !== undefined && ctx.sinkId !== this.outputId)) {
              this.outputLost()
              return false
            }
          }
          this.fail(ctx.setSinkId ? 'outputFailed' : 'outputUnsupported')
          return false
        }
        if (generation !== this.generation) return false
      }
      if (opening) {
        await meters.ready
        if (generation !== this.generation) return false
        meters.attach(8, master)
        ctx.onstatechange = () => {
          if (ctx.state !== 'running') this.panic()
          else this.publish()
        }
        ctx.onsinkchange = () => {
          if (!this.enabling && this.mix?.ctx === ctx && ctx.sinkId !== this.outputId)
            this.outputLost()
        }
      }
      if (ctx.state !== 'running') await ctx.resume()
      if (generation !== this.generation) return false
      const available = await outputAvailable(outputId)
      if (generation !== this.generation) return false
      if (!available || (ctx.sinkId !== undefined && ctx.sinkId !== outputId)) {
        this.outputLost()
        return false
      }
      if (opening) master.connect(ctx.destination)
      this.outputId = outputId
      return ctx.state === 'running'
    } catch {
      if (generation !== this.generation) return false
      this.shutdown()
      this.fail('unsupported')
      return false
    } finally {
      if (generation === this.generation) {
        this.enabling = false
        this.publish()
      }
    }
  }
  async testOutput(): Promise<boolean> {
    if (!this.mix || !this.enabled()) return false
    if (this.input || this.outputBusy()) {
      this.fail('outputBusy')
      return false
    }
    const { ctx, master } = this.mix
    try {
      const node = ctx.createOscillator()
      const gain = ctx.createGain()
      this.testTone = { node, gain }
      const now = ctx.currentTime
      gain.gain.setValueAtTime(0, now)
      gain.gain.linearRampToValueAtTime(0.04, now + 0.01)
      gain.gain.linearRampToValueAtTime(0, now + 0.4)
      node.connect(gain)
      gain.connect(master)
      node.onended = () => {
        if (this.testTone?.node === node) this.stopTest()
      }
      node.start()
      node.stop(now + 0.4)
      this.error = undefined
      this.publish()
      return true
    } catch {
      this.stopTest()
      this.fail('outputFailed')
      return false
    }
  }
  stopTest(): void {
    if (!this.testTone) return
    const { node, gain } = this.testTone
    this.testTone = undefined
    node.onended = null
    node.disconnect()
    gain.disconnect()
    this.publish()
  }
  async startInput(id: string, mode: LiveInput['mode']): Promise<boolean> {
    if (!id) {
      this.stopInput()
      return false
    }
    const mix = this.mix
    if (
      !mix ||
      !this.enabled() ||
      this.fadeTimer ||
      this.testTone ||
      (mode === 'test' && this.outputBusy())
    ) {
      this.fail('inputBusy')
      return false
    }
    this.stopInput()
    const input: LiveInput = { id, mode }
    this.input = input
    this.error = undefined
    this.publish()
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: id === 'default' ? true : { deviceId: { exact: id } }
      })
      if (this.input !== input || !this.enabled()) throw new Error('cancelled')
      const [track] = stream.getAudioTracks()
      if (!track || track.readyState === 'ended') throw new Error('inputLost')
      const actual = track.getSettings?.().deviceId
      if (id !== 'default' && actual && actual !== id) throw new Error('wrongDevice')
      const analyser = mix.ctx.createAnalyser()
      const source = mix.ctx.createMediaStreamSource(stream)
      input.active = { stream, source, analyser, samples: new Float32Array(analyser.fftSize) }
      track.onended = () => {
        if (this.input === input) this.inputLost()
      }
      source.connect(analyser)
      if (mode === 'monitor') source.connect(mix.master)
      this.publish()
      return true
    } catch {
      if (!input.active) stream?.getTracks().forEach((track) => track.stop())
      if (this.input === input) {
        this.stopInput()
        this.fail('inputFailed')
      }
      return false
    }
  }
  inputLevel(): number {
    const active = this.input?.active
    if (!active) return 0
    const { analyser, samples } = active
    analyser.getFloatTimeDomainData(samples)
    let peak = 0
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
    return Math.min(peak, 1)
  }
  inputLost(): void {
    if (!this.input) return
    this.stopInput()
    this.fail('inputLost')
  }
  stopInput(): void {
    if (!this.input) return
    const { active } = this.input
    this.input = undefined
    if (active) {
      active.source.disconnect()
      for (const track of active.stream.getTracks()) {
        track.onended = null
        track.stop()
      }
    }
    this.publish()
  }
  private stopTests(): void {
    this.stopTest()
    if (this.input?.mode === 'test') this.stopInput()
  }
  private unlock(): void {
    this.releaseLock?.()
    this.releaseLock = undefined
  }
  shutdown(): void {
    this.enabling = false
    this.transport = { ...defaultTransport }
    this.silence()
    this.mute.clear()
    this.solo.clear()
    for (const song of this.songs.values()) song.release()
    this.songs.clear()
    this.buffers.clear()
    this.stamps.clear()
    if (this.mix) {
      this.mix.meters.close()
      this.mix.ctx.onstatechange = null
      this.mix.ctx.onsinkchange = null
      void this.mix.ctx.close().catch(() => undefined)
      this.mix = undefined
    }
    this.unlock()
    this.publish()
  }
  dispose(): void {
    this.disposed = true
    this.shutdown()
  }
  private async openAudio(
    id: string,
    kind: SourceKind,
    signal: AbortSignal
  ): Promise<{
    stamp: AssetStamp
    audio: HTMLAudioElement
    blob: Blob
    cleanup: () => void
  }> {
    signal.throwIfAborted()
    const stamp = await this.inspect(id)
    signal.throwIfAborted()
    const blob = await this.load(id, kind, signal)
    signal.throwIfAborted()
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    const cleanup = (): void => {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      URL.revokeObjectURL(url)
    }
    try {
      await metadata(audio, signal)
      signal.throwIfAborted()
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) throw new Error('decode')
      if (stamp.key !== (await this.inspect(id)).key) throw new Error('missing')
      signal.throwIfAborted()
      return { stamp, audio, blob, cleanup }
    } catch (error) {
      cleanup()
      throw error
    }
  }
  private async decodePad(
    id: string,
    { stamp, audio, blob }: Awaited<ReturnType<MusicEngine['openAudio']>>,
    ctx: BaseAudioContext,
    signal: AbortSignal
  ): Promise<AudioBuffer> {
    const used = [...this.buffers.values()].reduce((sum, b) => sum + bytes(b), 0)
    if (audio.duration > 90 || used + audio.duration * ctx.sampleRate * 8 > maxBytes)
      throw new Error('size')
    const data = await blob.arrayBuffer()
    signal.throwIfAborted()
    const buffer = await ctx.decodeAudioData(data)
    signal.throwIfAborted()
    if (buffer.length / buffer.sampleRate > 90 || used + bytes(buffer) > maxBytes)
      throw new Error('size')
    if (stamp.key !== (await this.inspect(id)).key) throw new Error('missing')
    signal.throwIfAborted()
    return buffer
  }
  // Use the same bounded decode queue without activating the output or evicting live pads.
  validatePad(id: string, signal: AbortSignal): Promise<AssetStamp> {
    const check = this.queue.then(async () => {
      signal.throwIfAborted()
      if (this.buffers.has(id)) {
        const stamp = this.stamps.get(id)
        if (!stamp || !(await this.isSourceCurrent(id, stamp))) throw new Error('missing')
        return stamp
      }
      const source = await this.openAudio(id, 'pad', signal)
      try {
        await this.decodePad(
          id,
          source,
          this.mix?.ctx ?? new OfflineAudioContext(2, 1, 48000),
          signal
        )
        return source.stamp
      } finally {
        source.cleanup()
      }
    })
    this.queue = check.then(
      () => undefined,
      () => undefined
    )
    return check
  }
  prepare(id: string, kind: SourceKind): Promise<void> {
    const key = keyFor(id, kind)
    const mix = this.mix
    if (
      !mix ||
      this.fadeTimer ||
      !id ||
      this.pending.has(key) ||
      (kind === 'pad' ? this.buffers.has(id) : this.songs.has(id))
    )
      return Promise.resolve()
    const controller = new AbortController()
    const signal = controller.signal
    this.pending.set(key, controller)
    delete this.errors[key]
    this.error = undefined
    this.publish()
    this.queue = this.queue.then(async () => {
      let cleanup: (() => void) | undefined
      try {
        const source = await this.openAudio(id, kind, signal)
        const { stamp, audio } = source
        cleanup = source.cleanup
        signal.throwIfAborted()
        const previous = this.stamps.get(id)
        if (previous && previous.key !== stamp.key) {
          this.forget(id)
          this.fail('prepare')
          return
        }
        this.stamps.set(id, stamp)
        if (kind === 'song') {
          for (const [other, song] of this.songs)
            if (song !== this.song && song !== this.starting) {
              song.release()
              this.songs.delete(other)
              if (!this.buffers.has(other)) this.stamps.delete(other)
            }
          const gain = mix.ctx.createGain()
          const node = mix.ctx.createMediaElementSource(audio)
          const trim = mix.ctx.createGain()
          node.connect(trim)
          trim.connect(gain)
          gain.connect(mix.master)
          gain.gain.value = 0
          const free = cleanup
          const song: Song = {
            id,
            audio,
            node,
            gain,
            trim,
            release: () => {
              audio.onended = audio.onerror = audio.ontimeupdate = null
              node.disconnect()
              trim.disconnect()
              gain.disconnect()
              free()
            }
          }
          audio.onended = () => {
            if (this.song !== song) return
            this.resetSong()
            this.publish()
          }
          audio.ontimeupdate = () => {
            if (this.song === song) this.publish()
          }
          audio.onerror = () => {
            this.forget(id)
            this.fail('decode')
          }
          this.songs.set(id, song)
          cleanup = undefined
        } else {
          const buffer = await this.decodePad(id, source, mix.ctx, signal)
          signal.throwIfAborted()
          this.buffers.set(id, buffer)
        }
      } catch (e) {
        if (!this.songs.has(id) && !this.buffers.has(id) && this.pending.get(key) === controller)
          this.stamps.delete(id)
        if (!signal.aborted)
          this.errors[key] =
            e instanceof Error && ['size', 'missing'].includes(e.message) ? e.message : 'decode'
      } finally {
        cleanup?.()
        if (this.pending.get(key) === controller) this.pending.delete(key)
        this.publish()
      }
    })
    return this.queue
  }
  forget(id: string): void {
    if (this.switcher.pending.some((x) => x.pad.itemId === id)) this.cancelRow()
    for (const kind of ['song', 'pad'] as const) {
      const key = keyFor(id, kind)
      this.pending.get(key)?.abort()
      this.pending.delete(key)
      delete this.errors[key]
    }
    this.stamps.delete(id)
    if (this.starting?.id === id) this.cancelStart()
    if (this.song?.id === id) this.resetSong()
    this.songs.get(id)?.release()
    this.songs.delete(id)
    this.buffers.delete(id)
    for (const v of [...this.active.values(), ...this.tails])
      if (v.pad.itemId === id) this.finish(v, 0)
    this.publish()
  }
  trim(ids: Set<string>): void {
    this.switcher.settle()
    for (const id of this.buffers.keys())
      if (
        !ids.has(id) &&
        !this.switcher.target?.protectedIds?.has(id) &&
        ![...this.active.values(), ...this.switcher.pending].some((v) => v.pad.itemId === id)
      ) {
        this.buffers.delete(id)
        if (!this.songs.has(id)) this.stamps.delete(id)
      }
    this.publish()
  }
  private levels: number[] = Array(8).fill(1)
  isAudible(index: number): boolean {
    return !this.mute.has(index) && (!this.solo.size || this.solo.has(index))
  }
  toggleMix(mode: 'mute' | 'solo', index: number): void {
    const set = this[mode]
    if (!set.delete(index)) set.add(index)
    this.channels(this.levels)
    this.backing(this.backingVolume)
    this.publish()
  }
  channels(values: number[]): void {
    this.levels = values
    for (const [index, node] of this.mix?.strips ?? [])
      node.gain.value = this.isAudible(index) ? values[index] : 0
  }
  private strip(mix: Mix, channel: number): GainNode {
    const existing = mix.strips.get(channel)
    if (existing) return existing
    const gain = mix.ctx.createGain()
    gain.gain.value = this.isAudible(channel) ? this.levels[channel] : 0
    mix.meters.attach(channel, gain)
    gain.connect(mix.master)
    mix.strips.set(channel, gain)
    return gain
  }
  meter(index: number): Peaks | undefined {
    return this.mix?.meters.read(index)
  }
  duration(id: string): number {
    const b = this.buffers.get(id)
    return b ? b.length / b.sampleRate : 0
  }
  samples(itemId: string): Float32Array | undefined {
    return this.buffers.get(itemId)?.getChannelData(0)
  }
  master(value: number): void {
    this.volume = value
    if (this.mix && !this.fadeTimer) this.mix.master.gain.value = value
  }
  backing(value: number): void {
    this.backingVolume = value
    if (this.song && !this.song.audio.paused && this.starting !== this.song)
      this.song.gain.gain.value = this.isAudible(8) ? value : 0
  }
  songClipGain(owner: string, itemId: string, db: number): void {
    const target = this.starting?.id === itemId ? this.starting : this.song
    const targetOwner = target === this.starting ? this.nextOwner : this.owner
    if (target?.id !== itemId || targetOwner !== owner) return
    this.adjustTrim(target.trim, db)
  }
  padClipGain(id: string, db: number): void {
    this.switcher.settle()
    for (const voice of [...this.active.values(), ...this.switcher.pending]) {
      if (voice.pad.id !== id) continue
      this.adjustTrim(voice.trim, db)
      voice.pad = { ...voice.pad, clipGainDb: db }
    }
    this.publish()
  }
  private adjustTrim(trim: GainNode, db: number): void {
    if (this.mix) trim.gain.setTargetAtTime(clipAmplitude(db), this.mix.ctx.currentTime, 0.005)
  }
  level(id: string, value: number): void {
    this.switcher.settle()
    const now = this.mix?.ctx.currentTime ?? 0
    for (const v of [...this.active.values(), ...this.switcher.pending, ...this.tails]) {
      if (v.pad.id !== id) continue
      v.fader.gain.setValueAtTime(value, now)
      v.pad = { ...v.pad, gain: value }
    }
    this.publish()
  }
  removeSong(owner: string): void {
    if (this.nextOwner === owner) this.cancelStart()
    if (this.owner === owner) this.resetSong()
    this.publish()
  }
  private cancelStart(): void {
    this.nextOwner = undefined
    this.playVersion++
    if (this.starting) {
      this.starting.gain.gain.value = 0
      this.starting.audio.pause()
      this.starting = undefined
    }
  }
  async playSong(id: string, owner = id, clipGainDb = 0): Promise<void> {
    if (this.transport.sections) return
    const next = this.songs.get(id)
    if (this.fadeTimer || !next || this.expired(id) || !this.enabled()) {
      this.fail('prepare')
      return
    }
    this.stopTests()
    this.stopPreview()
    this.cancelStart()
    if (next === this.song && !next.audio.paused) {
      this.owner = owner
      this.adjustTrim(next.trim, clipGainDb)
      this.publish()
      return
    }
    const version = this.playVersion
    this.error = undefined
    this.nextOwner = owner
    this.starting = next
    next.trim.gain.cancelScheduledValues(0)
    next.trim.gain.value = clipAmplitude(clipGainDb)
    next.gain.gain.value = 0
    this.publish()
    try {
      await next.audio.play()
      if (version !== this.playVersion) {
        if (this.starting !== next && this.song !== next) next.audio.pause()
        return
      }
      if (this.expired(id)) return
      this.starting = undefined
      if (this.song && this.song !== next) this.resetSong()
      this.owner = owner
      this.nextOwner = undefined
      this.song = next
      next.gain.gain.value = this.isAudible(8) ? this.backingVolume : 0
    } catch {
      if (version === this.playVersion) {
        this.cancelStart()
        this.fail('decode')
      }
    }
    this.publish()
  }
  pauseSong(): void {
    this.cancelStart()
    if (this.song) {
      this.song.gain.gain.value = 0
      this.song.audio.pause()
    }
    this.publish()
  }
  private resetSong(): void {
    if (this.song) {
      this.song.gain.gain.value = 0
      this.song.audio.pause()
      this.song.audio.currentTime = 0
      this.owner = undefined
      this.song = undefined
    }
  }
  stopSong(): void {
    this.cancelStart()
    this.resetSong()
    this.publish()
  }
  configure(settings: Partial<Transport>): void {
    if (this.song || this.starting || this.fadeTimer || this.switcher.scheduled || this.active.size)
      return
    const next = { ...this.transport, ...settings }
    if (!Number.isFinite(next.bpm) || next.bpm < 40 || next.bpm > 240) return
    this.transport = next
    this.scene = undefined
    this.origin = undefined
    this.error = undefined
    this.publish()
  }
  cancelRow(): void {
    if (this.error === 'scenePending') this.error = undefined
    this.switcher.cancel()
    if (!this.active.size) this.origin = undefined
    this.publish()
  }
  launchScene(read: () => MusicPageData | undefined, row: number, at?: number): void {
    const page = read()
    if (!page) return
    const first = row * 8
    const pads = page.pads.slice(first, first + 8).flatMap((p) => (p ? [p] : []))
    const action = page.follow?.[row]
    const nextRow = (index: number): number | undefined => {
      const target = page.follow?.[index]?.action
      if (target === 'stop') return
      return target === 'next' ? (index + 1) % 8 : target === 'again' ? index : target
    }
    const target = nextRow(row)
    const protectedIds = new Set<string>()
    const seen = new Set<number>([row])
    for (let i = target; i !== undefined && !seen.has(i); i = nextRow(i)) {
      seen.add(i)
      for (const pad of page.pads.slice(i * 8, i * 8 + 8)) if (pad) protectedIds.add(pad.itemId)
    }
    const follow = action
      ? (started: number): void => {
          const next = started + (action.bars * 240) / this.transport.bpm
          if (target === undefined) this.launch([], false, Array(8).fill('stop'), '■', next)
          else this.launchScene(read, target, next)
        }
      : undefined
    this.launch(
      pads,
      false,
      page.empty.slice(first, first + 8),
      page.rows[row] || String(row + 1),
      at,
      follow,
      undefined,
      protectedIds
    )
  }
  launch(
    pads: Pad[],
    single = false,
    empty: ('default' | 'keep' | 'stop')[] = [],
    name?: string,
    deadline?: number,
    follow?: (at: number) => void,
    token?: string,
    protectedIds?: ReadonlySet<string>
  ): void {
    this.switcher.settle()
    const mix = this.mix
    const { sections, bpm, quantum, keep } = this.transport
    if ((!sections && !single) || !mix || !this.enabled() || this.fadeTimer) return
    this.stopTests()
    this.stopPreview()
    const columns = new Set<number>()
    const groups = new Set<string>()
    for (const p of pads) {
      const buffer = this.buffers.get(p.itemId)
      if (!buffer || this.expired(p.itemId)) {
        this.fail('prepare', p)
        return
      }
      const span = region(p, buffer)
      if (!span.length) {
        this.fail('badRegion', p)
        return
      }
      if (
        p.channel === undefined ||
        columns.has(p.channel) ||
        (!single && (p.mode === 'gate' || p.mode === 'repeat')) ||
        (p.group && groups.has(p.group)) ||
        (sections &&
          p.loop &&
          p.mode !== 'repeat' &&
          (!aligned(
            { length: span.length * buffer.sampleRate, sampleRate: buffer.sampleRate },
            bpm
          ) ||
            p.mode !== 'toggle'))
      ) {
        this.fail('unaligned')
        return
      }
      columns.add(p.channel)
      if (p.group) groups.add(p.group)
    }
    if (!this.active.size && !this.switcher.scheduled && deadline === undefined)
      this.origin = undefined
    const q = single ? (pads[0].quantum ?? quantum) : quantum
    const at = deadline ?? gridTime(mix.ctx.currentTime, this.origin, bpm, q)
    // Reserve stop slots even when the track is silent at scheduling time.
    if (!single) {
      for (let i = 0; i < 8; i++) {
        const action = empty[i] ?? 'default'
        if (action === 'stop' || (action === 'default' && !keep)) columns.add(i)
      }
    }
    const old = [...this.active.values()].filter(
      (v) =>
        ((sections || pads[0]?.legato) && columns.has(v.pad.channel ?? 0)) ||
        groups.has(v.pad.group) ||
        pads.some((p) => p.id === v.pad.id)
    )
    if (!old.length && !pads.length && !name && !follow) {
      this.publish()
      return
    }
    if (this.active.size - old.length + pads.length > 8) {
      this.fail('limit')
      return
    }
    const next = pads.map((p) =>
      this.makeVoice(mix, p, this.buffers.get(p.itemId)!, token ?? 'scene', at)
    )
    try {
      this.switcher.queue(at, old, next, columns, name, follow, protectedIds)
      this.origin ??= at
      this.error = undefined
      this.publish()
    } catch {
      this.fail('late')
    }
  }
  private makeVoice(
    mix: Mix,
    pad: Pad,
    buffer: AudioBuffer,
    token: string,
    at = mix.ctx.currentTime
  ): Voice {
    let { start: base, length } = region(pad, buffer)
    if (pad.mode === 'repeat') {
      const frames = Math.round((buffer.sampleRate * 60 * (pad.quantum || 1)) / this.transport.bpm)
      // Pad a short hit with silence once so repetition runs entirely on the audio clock.
      if (length * buffer.sampleRate < frames) {
        const repeat = mix.ctx.createBuffer(
          Math.min(2, buffer.numberOfChannels),
          frames,
          buffer.sampleRate
        )
        for (let i = 0; i < repeat.numberOfChannels; i++)
          repeat.copyToChannel(
            buffer
              .getChannelData(i)
              .subarray(
                Math.round(base * buffer.sampleRate),
                Math.round((base + length) * buffer.sampleRate)
              ),
            i
          )
        buffer = repeat
        base = 0
      }
      length = frames / buffer.sampleRate
      pad = { ...pad, loop: true }
    }
    const previous = pad.legato
      ? [...this.active.values()].reverse().find((v) => v.pad.channel === pad.channel)
      : undefined
    const offset =
      previous && (previous.pad.loop || at - previous.started + previous.offset < previous.length)
        ? ((at - previous.started + previous.offset) % previous.length) % length
        : 0
    const node = mix.ctx.createBufferSource()
    const gain = mix.ctx.createGain()
    node.buffer = buffer
    node.loop = pad.loop
    node.loopStart = base
    node.loopEnd = base + length
    const trim = mix.ctx.createGain()
    trim.gain.value = clipAmplitude(pad.clipGainDb)
    node.connect(trim)
    const fader = mix.ctx.createGain()
    const attack = mix.ctx.createGain()
    fader.gain.value = pad.gain
    trim.connect(fader)
    fader.connect(attack)
    attack.connect(gain)
    gain.connect(this.strip(mix, pad.channel ?? 0))
    gain.gain.value = 1
    const v = {
      pad,
      attack,
      fader,
      gain,
      trim,
      node,
      started: mix.ctx.currentTime,
      base,
      offset,
      length,
      held: new Set([token])
    }
    node.onended = () => {
      this.switcher.settle()
      this.drop(v)
    }
    return v
  }
  stopPreview(): void {
    for (const voice of this.active.values()) if (voice.held.has('preview')) this.finish(voice, 0)
  }
  press(pad: Pad, token: string): void {
    this.switcher.settle()
    const mix = this.mix
    const buffer = this.buffers.get(pad.itemId)
    if (!mix || !this.enabled() || !buffer || this.expired(pad.itemId) || this.fadeTimer) {
      this.fail('prepare', pad)
      return
    }
    if (
      token === 'preview' &&
      (this.song || this.starting || this.active.size || this.switcher.scheduled)
    ) {
      this.fail('previewBusy', pad)
      return
    }
    if (!region(pad, buffer).length) {
      this.fail('badRegion', pad)
      return
    }
    this.stopTests()
    if (token !== 'preview') this.stopPreview()
    const old = this.active.get(pad.id)
    this.error = undefined
    const conflict =
      this.switcher.reserves(pad.channel ?? 0) ||
      this.switcher.pending.some((v) => !!pad.group && pad.group === v.pad.group)
    const quantized =
      pad.quantum === undefined ? this.transport.sections && pad.loop : pad.quantum > 0
    const queued = this.switcher.pending.find((v) => v.pad.id === pad.id)
    const cancelConflict = (): void => {
      if (!conflict) return
      this.errorPadId = pad.id
      this.error = 'sceneConflict'
      this.cancelRow()
    }
    if (pad.mode === 'gate' || pad.mode === 'repeat') {
      if (queued?.pad.mode === pad.mode) {
        queued.held.add(token)
        return
      }
      if (old?.pad.mode === pad.mode) {
        cancelConflict()
        old.held.add(token)
        return
      }
    }
    if (pad.mode === 'toggle' && (queued ?? old)?.pad.mode === 'toggle') {
      if (queued && !this.switcher.target?.name) this.cancelRow()
      else {
        cancelConflict()
        if (!queued) this.stop(pad.id)
      }
      return
    }
    if ((quantized || pad.mode === 'repeat') && token !== 'preview') {
      if (queued?.pad.mode === 'trigger' && pad.mode === 'trigger') return
      if (this.switcher.scheduled && !conflict) this.fail('scenePending', pad)
      else {
        this.launch([pad], true, [], undefined, undefined, undefined, token)
        if (conflict && !this.error) this.fail('sceneConflict', pad)
      }
      return
    }
    const group = pad.group
      ? [...this.active.values()].filter((v) => v.pad.group === pad.group)
      : []
    const replaced =
      this.transport.sections || pad.legato
        ? [...this.active.values()].filter((v) => v !== old && v.pad.channel === pad.channel)
        : []
    const kept = [...this.active.values()].filter(
      (v) => v !== old && !group.includes(v) && !replaced.includes(v)
    )
    const after =
      kept.filter((v) => !this.switcher.target?.old.includes(v)).length +
      this.switcher.pending.length
    if (kept.length >= 8 || (!conflict && after >= 8)) {
      this.fail('limit', pad)
      return
    }
    const v = this.makeVoice(mix, pad, buffer, token)
    cancelConflict()
    if (token !== 'preview' && !this.active.size && !this.switcher.scheduled)
      this.origin = v.started
    if (old && !group.includes(old)) this.finish(old, 0)
    for (const other of replaced) if (!group.includes(other)) this.finish(other, 0)
    for (const voice of group) this.finish(voice, crossfadeSeconds)
    if (group.length) fadeIn(v, v.started)
    this.active.set(pad.id, v)
    begin(v, v.started)
    this.publish()
  }
  release(token: string): void {
    this.switcher.settle()
    for (const v of [...this.active.values(), ...this.switcher.pending]) {
      if (
        (v.pad.mode === 'gate' || v.pad.mode === 'repeat') &&
        v.held.delete(token) &&
        !v.held.size
      ) {
        if (this.switcher.pending.includes(v)) {
          // Releasing a pending hold also ends the latched voice it was replacing.
          this.cancelRow()
          const previous = this.active.get(v.pad.id)
          if (previous && previous.pad.mode !== 'gate' && previous.pad.mode !== 'repeat')
            this.finish(previous, 0)
        }
        // Cancellation can settle the boundary and promote this very voice.
        if (this.active.get(v.pad.id) === v) this.finish(v, 0)
      }
    }
  }
  releaseAll(prefix: string): void {
    for (const v of [...this.active.values(), ...this.switcher.pending])
      for (const t of v.held) if (t.startsWith(prefix)) this.release(t)
  }
  private drop(v: Voice): void {
    this.switcher.dropOutgoing(v)
    if (this.active.get(v.pad.id) === v) this.active.delete(v.pad.id)
    if (!this.active.size) this.scene = undefined
    this.tails.delete(v)
    v.node.onended = null
    v.node.disconnect()
    v.trim.disconnect()
    v.fader.disconnect()
    v.attack.disconnect()
    v.gain.disconnect()
    this.publish()
  }
  private finish(v: Voice, seconds: number): void {
    if (seconds) {
      const now = this.mix?.ctx.currentTime ?? 0
      v.gain.gain.cancelAndHoldAtTime(now)
      v.gain.gain.linearRampToValueAtTime(0, now + seconds)
      this.retire(v, now + seconds)
    } else {
      v.node.stop()
      this.drop(v)
    }
  }
  private retire(v: Voice, stopAt: number): void {
    if (this.active.get(v.pad.id) === v) this.active.delete(v.pad.id)
    this.tails.add(v)
    v.node.stop(stopAt)
    if (this.tails.size > 8) this.finish(this.tails.values().next().value!, 0)
  }
  stopChannel(channel?: number): void {
    this.switcher.settle()
    if (channel === undefined || this.switcher.pending.some((v) => v.pad.channel === channel))
      this.cancelRow()
    for (const v of [...this.active.values(), ...this.tails])
      if (channel === undefined || v.pad.channel === channel) this.finish(v, 0)
  }
  stop(id: string): void {
    this.switcher.settle()
    if (this.switcher.pending.some((v) => v.pad.id === id)) this.cancelRow()
    const v = this.active.get(id)
    if (v) this.finish(v, 0)
  }
  private cancel(): void {
    this.cancelRow()
    this.origin = undefined
    this.generation++
    for (const c of this.pending.values()) c.abort()
    this.pending.clear()
    this.queue = Promise.resolve()
  }
  fade(seconds: number): void {
    if (!this.mix || this.enabling || this.fadeTimer) return
    this.stopTests()
    if (this.input && !this.input.active) this.stopInput()
    this.cancelStart()
    this.cancel()
    const { ctx, master } = this.mix
    master.gain.setValueAtTime(this.volume, ctx.currentTime)
    master.gain.linearRampToValueAtTime(0, ctx.currentTime + seconds)
    this.fadeEnd = ctx.currentTime + seconds
    this.fadeTimer = setTimeout(() => this.panic(), seconds * 1000)
    this.publish()
  }
  panic(): void {
    if (this.enabling) this.shutdown()
    else this.silence()
  }
  private silence(): void {
    this.stopInput()
    this.stopTest()
    this.cancel()
    this.scene = undefined
    clearTimeout(this.fadeTimer)
    this.fadeTimer = undefined
    this.stopSong()
    for (const v of [...this.active.values(), ...this.tails]) this.finish(v, 0)
    if (this.mix) {
      this.mix.master.gain.cancelScheduledValues(0)
      this.mix.master.gain.value = this.volume
    }
    this.error = undefined
    this.publish()
  }
}
