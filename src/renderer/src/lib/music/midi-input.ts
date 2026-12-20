import { create } from 'zustand'
import {
  useMusicSelection,
  useMidiState,
  useMusicRuntime,
  useMusicStore,
  allPads,
  setMixerGain,
  type MusicPad,
  type Binding
} from '../../stores/music'
import type { MusicEngine } from './engine'
import { parseInput, Pickup, apcMiniBindings, trackTargets } from './midi'

export const useApcGrid = create(() => ({
  enabled: false,
  outputs: [] as { id: string; name: string }[],
  output: '',
  lost: false
}))

function gridPads(): (MusicPad | null)[] {
  const { boardIndex, songIndex, pageIndex } = useMusicSelection.getState()
  return (
    useMusicStore.getState().config.boards[boardIndex]?.songs[songIndex]?.pages[pageIndex]?.pads ??
    []
  )
}

// The original APC mini counts up from the bottom row, left to right.
const slot = (note: number): number => (7 - Math.floor(note / 8)) * 8 + (note % 8)

const update = useMidiState.setState
export class MidiInput {
  private access?: MIDIAccess
  private input?: MIDIInput
  private output?: MIDIOutput
  private colors: number[] = []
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
        this.paint()
      })
      const unselect = useMusicSelection.subscribe(this.paint)
      const unedit = useMusicStore.subscribe((state, previous) => {
        if (
          state.config.boards !== previous.config.boards ||
          state.config.bindings !== previous.config.bindings
        )
          this.paint()
      })
      this.unsubscribe = () => {
        unsubscribeMode()
        unsubscribeAudio()
        unselect()
        unedit()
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
    if (this.input && !inputs.includes(this.input)) {
      const lostInput = this.input.name || this.input.id
      this.select('')
      update({ lostInput })
    }
    const outputs = Array.from(this.access?.outputs?.values() ?? []).filter(
      (o) =>
        o.state === 'connected' &&
        /apc[ _-]*mini/i.test(o.name ?? '') &&
        !/mk[ _-]*(2|ii)/i.test(o.name ?? '')
    )
    if (this.output && !outputs.includes(this.output)) this.closeOutput(true)
    useApcGrid.setState({ outputs: outputs.map((o) => ({ id: o.id, name: o.name || o.id })) })
    update({
      inputs: inputs.map((i) => ({ id: i.id, name: i.name || i.id })),
      status: inputs.length ? '' : 'noDevice'
    })
  }
  setGrid(enabled: boolean): void {
    if (!this.input || !useMidiState.getState().editing) return
    if (!enabled) {
      this.closeOutput()
      this.engine.releaseAll('midi:')
    }
    useApcGrid.setState({ enabled })
  }
  selectOutput(id: string): void {
    const { enabled, outputs } = useApcGrid.getState()
    if (!this.input || !enabled || !useMidiState.getState().editing) return
    if (id && !outputs.some((o) => o.id === id)) return
    this.closeOutput()
    if (!id) return
    const output = this.access?.outputs?.get(id)
    if (output?.state !== 'connected') return
    this.output = output
    useApcGrid.setState({ output: id })
    this.paint()
  }
  private closeOutput(lost = false): void {
    const output = this.output
    this.output = undefined
    if (output) {
      if (!lost && output.state === 'connected') {
        try {
          this.colors.forEach((color, note) => {
            if (color) output.send([144, note, 0])
          })
        } catch {
          /* Device removed during shutdown. */
        }
      }
      void output.close().catch(() => undefined)
    }
    this.colors = []
    useApcGrid.setState({ output: '', lost })
  }
  private paint = (): void => {
    if (!this.output || !this.input) return
    const { config } = useMusicStore.getState()
    const { active, queued, ready, enabled } = useMusicRuntime.getState()
    const pads = gridPads()
    const overrides = config.bindings.filter(
      (b) => b.device === this.input?.id && b.channel === 1 && b.type === 'note'
    )
    const mapped = overrides.length ? allPads(config) : []
    try {
      for (let note = 0; note < 64; note++) {
        const binding = overrides.find((b) => b.number === note)
        const pad = binding ? mapped.find((p) => p.id === binding.target) : pads[slot(note)]
        let color = 0
        if (pad) {
          if (queued.some((p) => p.id === pad.id)) color = 2
          else if (active.some((p) => p.id === pad.id)) color = 1
          else color = enabled && ready.includes('pad:' + pad.itemId) ? 5 : 3
        }
        if (this.colors[note] === color) continue
        this.output.send([144, note, color])
        this.colors[note] = color
      }
    } catch {
      this.closeOutput(true)
    }
  }
  select(id: string): void {
    this.closeOutput()
    useApcGrid.setState({ enabled: false })
    if (this.input) {
      this.input.onmidimessage = null
      void this.input.close().catch(() => undefined)
    }
    this.engine.releaseAll('midi:')
    this.pickup.clear()
    const input = this.access?.inputs.get(id)
    this.input = input?.state === 'connected' ? input : undefined
    update({
      device: this.input?.id ?? '',
      lostInput: this.input ? '' : useMidiState.getState().lostInput,
      learning: undefined,
      conflict: undefined
    })
    if (this.input) this.input.onmidimessage = this.receive
  }
  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.version++
    if (this.access) this.access.onstatechange = null
    this.select('')
    this.access = undefined
    useApcGrid.setState({ outputs: [] })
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
    if (conflict || editing) return
    if (!mapping) {
      if (type === 'note' && channel === 1 && number < 64 && useApcGrid.getState().enabled) {
        const pad = gridPads()[slot(number)]
        if (pad && this.engine.snapshot().enabled) this.engine.press(pad, token)
      }
      return
    }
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
