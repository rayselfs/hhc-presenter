import {
  useMidiState,
  useMusicRuntime,
  useMusicStore,
  allPads,
  setMixerGain,
  type Binding
} from '../../stores/music'
import type { MusicEngine } from './engine'
import { parseInput, Pickup, apcMiniBindings, trackTargets } from './midi'

const update = useMidiState.setState
export class MidiInput {
  private access?: MIDIAccess
  private input?: MIDIInput
  private pickup = new Map<string, Pickup>()
  private version = 0
  private unsubscribe?: () => void
  constructor(private engine: MusicEngine) {}
  async connect(): Promise<void> {
    if (!navigator.requestMIDIAccess) {
      update({ status: 'noMidi' })
      return
    }
    this.dispose()
    const version = this.version
    update({ status: 'loading' })
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false })
      if (version !== this.version) return
      const unsubscribeMode = useMidiState.subscribe((s) => {
        if (s.learning || s.editing || s.conflict) this.pickup.clear()
      })
      const unsubscribeAudio = useMusicRuntime.subscribe((state) => {
        if (!state.enabled) this.pickup.clear()
      })
      this.unsubscribe = () => {
        unsubscribeMode()
        unsubscribeAudio()
      }
      this.access = access
      access.onstatechange = this.refresh
      this.refresh()
    } catch {
      if (version === this.version) update({ status: 'noMidi' })
    }
  }
  private refresh = (): void => {
    const inputs = Array.from(this.access?.inputs.values() ?? []).filter(
      (i) => i.state === 'connected'
    )
    if (this.input && !inputs.includes(this.input)) this.select('')
    update({
      inputs: inputs.map((i) => ({ id: i.id, name: i.name || i.id })),
      status: inputs.length ? '' : 'noDevice'
    })
  }
  select(id: string): void {
    if (this.input) {
      this.input.onmidimessage = null
      void this.input.close().catch(() => undefined)
    }
    this.engine.releaseAll('midi:')
    this.pickup.clear()
    this.input = this.access?.inputs.get(id)
    update({ device: this.input?.id ?? '', learning: undefined, conflict: undefined })
    if (this.input) this.input.onmidimessage = this.receive
  }
  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.version++
    if (this.access) this.access.onstatechange = null
    this.select('')
    this.access = undefined
    update({ inputs: [], status: '' })
  }
  applyApcMini(device: string): void {
    if (!useMidiState.getState().editing || this.input?.id !== device) return
    const bindings = apcMiniBindings(device)
    const keys = new Set(bindings.map((b) => b.key))
    this.pickup.clear()
    useMusicStore.getState().edit((c) => {
      c.bindings = [...c.bindings.filter((b) => !keys.has(b.key)), ...bindings]
    })
    update({ learning: undefined, conflict: undefined })
  }
  bind(binding: Binding): void {
    this.unbind(binding.key, binding)
  }
  unbind(key: string, replacement?: Binding): void {
    if (!useMidiState.getState().editing) return
    this.engine.release('midi:' + key)
    this.pickup.delete(key)
    useMusicStore.getState().edit((c) => {
      c.bindings = c.bindings.filter((x) => x.key !== key)
      if (replacement) c.bindings.push(replacement)
    })
    update({ learning: undefined, conflict: undefined })
  }
  private receive = (e: MIDIMessageEvent): void => {
    if (!this.input || e.target !== this.input || !e.data) return
    const input = parseInput(this.input.id, e.data)
    if (!input) return
    const { key, device, channel, type, number, value, release } = input
    const token = 'midi:' + key
    if (release) {
      this.engine.release(token)
      return
    }
    const { learning, conflict, editing } = useMidiState.getState()
    const { config, edit } = useMusicStore.getState()
    const mapping = config.bindings.find((x) => x.key === key)
    if (editing && learning) {
      if (type !== learning.type) return
      const next = { key, device, channel, type, number, target: learning.target }
      if (mapping && mapping.target !== next.target) update({ learning: undefined, conflict: next })
      else this.bind(next)
      return
    }
    if (!mapping || conflict || editing) return
    if (!this.engine.snapshot().enabled) {
      this.pickup.clear()
      return
    }
    const { target } = mapping
    const index = trackTargets.indexOf(target)
    const mixerGain =
      target === 'master' || target === 'backing' ? config[target] : config.channels[index]
    const pad = mixerGain === undefined ? allPads(config).find((p) => p.id === target) : undefined
    if (type === 'note') {
      if (pad) this.engine.press(pad, token)
      return
    }
    const current = pad?.gain ?? mixerGain
    if (current === undefined) return
    const pickup = this.pickup.get(key) ?? new Pickup()
    this.pickup.set(key, pickup)
    if (!pickup.accept(value, current) || value === current) return
    if (!pad) {
      setMixerGain(target, value)
      return
    }
    this.engine.level(pad.id, value)
    edit((c) => {
      const currentPad = allPads(c).find((p) => p.id === target)
      if (currentPad) currentPad.gain = value
    })
  }
}
