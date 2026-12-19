import { expect, it, vi, afterEach } from 'vitest'
import { MidiInput, useApcGrid } from '../midi-input'
import { MusicEngine } from '../engine'
import {
  findPadPosition,
  initialMusic,
  newSong,
  newBank,
  useMusicSelection,
  useMidiState,
  useMusicStore,
  useMusicRuntime
} from '../../../stores/music'

afterEach(() => {
  vi.unstubAllGlobals()
  useMusicSelection.setState(useMusicSelection.getInitialState(), true)
  useMidiState.setState(useMidiState.getInitialState(), true)
  useMusicRuntime.setState(useMusicRuntime.getInitialState(), true)
  useMusicStore.setState({ config: initialMusic() })
})
it('learns without playing, confirms conflicts, handles releases and detaches on unplug', async () => {
  const engine = new MusicEngine(vi.fn())
  vi.spyOn(engine, 'snapshot').mockReturnValue({ ...engine.snapshot(), enabled: true })
  const press = vi.spyOn(engine, 'press').mockImplementation(() => {})
  const release = vi.spyOn(engine, 'release')
  const stop = vi.spyOn(engine, 'releaseAll')
  const input = {
    id: 'device',
    state: 'connected',
    onmidimessage: null as null | ((e: unknown) => void),
    close: vi.fn(async () => {})
  }
  const access = {
    inputs: new Map([[input.id, input]]),
    onstatechange: null as null | (() => void)
  }
  const requestMIDIAccess = vi.fn(async () => access)
  vi.stubGlobal('navigator', { requestMIDIAccess })
  const midi = new MidiInput(engine)
  expect(requestMIDIAccess).not.toHaveBeenCalled()
  await midi.connect()
  expect(requestMIDIAccess).toHaveBeenCalledWith({ sysex: false })
  useMusicStore.getState().edit((c) => {
    for (const id of ['one', 'two'])
      c.boards[0].songs[0].pages[0].pads[id === 'one' ? 0 : 1] = {
        id,
        itemId: id,
        label: id,
        gain: 1,
        clipGainDb: 0,
        color: 0,
        channel: 0,
        mode: 'gate',
        loop: true,
        group: ''
      }
  })
  midi.select('device')
  const send = (v: number): void =>
    input.onmidimessage?.({ target: input, data: new Uint8Array([144, 60, v]) })
  useMidiState.setState({ editing: true, learning: { target: 'one', type: 'note' } })
  send(90)
  expect(press).not.toHaveBeenCalled()
  useMidiState.setState({ editing: false })
  send(90)
  expect(press).toHaveBeenCalledOnce()
  useMidiState.setState({ editing: true })
  send(90)
  expect(press).toHaveBeenCalledOnce()
  send(0)
  useMidiState.setState({ editing: false })
  expect(release).toHaveBeenLastCalledWith(press.mock.calls[0][1])
  useMidiState.setState({ editing: true, learning: { target: 'two', type: 'note' } })
  send(90)
  expect(useMidiState.getState().conflict?.target).toEqual('two')
  expect(useMusicStore.getState().config.bindings[0].target).toBe('one')
  midi.bind(useMidiState.getState().conflict!)
  expect(useMusicStore.getState().config.bindings[0].target).toBe('two')
  stop.mockClear()
  access.inputs.clear()
  access.onstatechange?.()
  expect(stop).toHaveBeenCalledWith('midi:')
  expect(input.onmidimessage).toBeNull()
  expect(useMidiState.getState().device).toBe('')
  midi.dispose()
})

it('locates an unprepared pad among identical labels and slots in different banks and songs', () => {
  const config = initialMusic()
  const songs = config.boards[0].songs
  songs.push(newSong())
  songs[1].pages.push(newBank())
  const pad = {
    id: 'target',
    itemId: 'same-file',
    label: 'Same',
    gain: 1,
    clipGainDb: 0,
    color: 0,
    channel: 0,
    mode: 'gate' as const,
    loop: true,
    group: ''
  }
  songs[0].pages[0].pads[8] = { ...pad, id: 'first' }
  songs[1].pages[0].pads[8] = { ...pad, id: 'second' }
  songs[1].pages[1].pads[8] = pad
  const engine = new MusicEngine(vi.fn())
  engine.press(pad, 'midi:note')
  const { error, errorPadId } = engine.snapshot()
  expect(error).toBe('prepare')
  expect(errorPadId && findPadPosition(config, errorPadId)).toEqual({
    boardIndex: 0,
    songIndex: 1,
    pageIndex: 1,
    slot: 8
  })
  engine.panic()
  expect(engine.snapshot().errorPadId).toBeUndefined()
})

it('retains the lost input name until a connected port is selected', async () => {
  const engine = new MusicEngine(vi.fn())
  const release = vi.spyOn(engine, 'releaseAll')
  const input = { id: 'in', name: 'APC mini', state: 'connected', close: vi.fn(async () => {}) }
  const other = { ...input, id: 'other', name: 'Synth' }
  const access = {
    inputs: new Map([input, other].map((port) => [port.id, port])),
    onstatechange: null as null | (() => void)
  }
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => access })
  const midi = new MidiInput(engine)
  await midi.connect()
  midi.select(input.id)
  release.mockClear()
  input.state = 'disconnected'
  access.onstatechange?.()
  expect(release).toHaveBeenCalledWith('midi:')
  expect(useMidiState.getState()).toMatchObject({
    device: '',
    lostInput: input.name,
    inputs: [{ id: other.id, name: other.name }]
  })
  midi.select(input.id)
  expect(useMidiState.getState()).toMatchObject({ device: '', lostInput: input.name })
  input.state = 'connected'
  access.onstatechange?.()
  await midi.connect()
  expect(useMidiState.getState()).toMatchObject({ device: '', lostInput: input.name })
  midi.select(other.id)
  expect(useMidiState.getState()).toMatchObject({ device: other.id, lostInput: '' })
  midi.dispose()
})

it('routes nine APC mini CCs independently and preserves note and other port bindings', async () => {
  const engine = new MusicEngine(vi.fn())
  vi.spyOn(engine, 'snapshot').mockReturnValue({ ...engine.snapshot(), enabled: true })
  const input = {
    id: 'APC',
    state: 'connected',
    onmidimessage: null as null | ((e: unknown) => void),
    close: vi.fn(async () => {})
  }
  const access = {
    inputs: new Map([[input.id, input]]),
    onstatechange: null as null | (() => void)
  }
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => access })
  const midi = new MidiInput(engine)
  await midi.connect()
  midi.select(input.id)
  const config = (): ReturnType<typeof initialMusic> => useMusicStore.getState().config
  const send = (cc: number, v: number, ch = 0): void =>
    input.onmidimessage?.({ target: input, data: new Uint8Array([176 + ch, cc, v]) })
  useMusicStore.getState().edit((c) => {
    c.boards[0].songs[0].pages[0].pads[0] = {
      id: 'pad',
      label: 'a',
      itemId: 'x',
      color: 1,
      channel: 1,
      loop: true,
      gain: 1,
      clipGainDb: 0,
      mode: 'toggle',
      group: ''
    }
  })
  useMidiState.setState({ editing: true, learning: { type: 'note', target: 'pad' } })
  input.onmidimessage?.({ target: input, data: new Uint8Array([144, 48, 80]) })
  midi.bind({ device: 'other', number: 48, channel: 1, key: 'other', type: 'cc', target: 'master' })
  useMidiState.setState({ editing: true })
  midi.applyApcMini('wrong')
  expect(config().bindings).toHaveLength(2)
  midi.applyApcMini('APC')
  midi.applyApcMini('APC')
  expect(config().bindings).toHaveLength(11)
  send(48, 102)
  send(48, 0)
  expect(config().channels[0]).toBe(0.8)
  useMidiState.setState({ editing: false })
  for (let cc = 48; cc <= 56; cc++) send(cc, 0)
  expect(config().channels).toEqual(Array(8).fill(0.8))
  expect(config().backing).toBe(0.8)
  for (let cc = 48; cc <= 56; cc++) {
    send(cc, 110)
    send(cc, cc - 47)
  }
  expect(config().channels).toEqual(Array.from({ length: 8 }, (_, i) => (i + 1) / 127))
  expect(config().backing).toBe(9 / 127)
  expect(config().master).toBe(0.7)
  expect(config().bindings.some((b) => b.device === 'other')).toBe(true)
  expect(config().bindings.some((b) => b.type === 'note')).toBe(true)
  useMidiState.setState({ editing: true, learning: { type: 'cc', target: 'backing' } })
  send(14, 0, 2)
  useMidiState.setState({ editing: false })
  send(14, 127, 2)
  expect(config().backing).toBe(9 / 127)
  send(14, 0, 2)
  expect(config().backing).toBe(0)
  useMidiState.setState({ editing: true, learning: { type: 'cc', target: 'track:7' } })
  send(14, 1, 2)
  expect(useMidiState.getState().conflict?.target).toBe('track:7')
  midi.bind(useMidiState.getState().conflict!)
  useMidiState.setState({ editing: false })
  send(14, 127, 2)
  expect(config().channels[7]).toBe(8 / 127)
  send(14, 0, 2)
  expect(config().channels[7]).toBe(0)
  const existing = config().bindings
  midi.unbind(existing[0].key)
  useMidiState.setState({ learning: { type: 'cc', target: 'master' } })
  send(80, 127)
  expect(config().bindings).toEqual(existing)
  useMidiState.setState({ learning: undefined })
  useMusicRuntime.setState({ enabled: true })
  send(55, 0)
  send(55, 50)
  expect(config().channels[7]).toBe(50 / 127)
  useMusicRuntime.setState({ enabled: false })
  useMusicRuntime.setState({ enabled: true })
  send(55, 127)
  expect(config().channels[7]).toBe(50 / 127)
  send(55, 25)
  expect(config().channels[7]).toBe(25 / 127)
  midi.dispose()
})

it('maps APC mini notes on the current page, preserving manual notes and gate releases', async () => {
  const engine = new MusicEngine(vi.fn())
  vi.spyOn(engine, 'snapshot').mockReturnValue({ ...engine.snapshot(), enabled: true })
  const press = vi.spyOn(engine, 'press').mockImplementation(() => {})
  const release = vi.spyOn(engine, 'release')
  const input = {
    id: 'in',
    state: 'connected',
    onmidimessage: null as null | ((e: unknown) => void),
    close: vi.fn(async () => {})
  }
  const [apc, other, mk2] = ['APC MINI MIDI 1', 'Synth', 'APC mini mk2'].map((name) => ({
    id: name,
    name,
    state: 'connected',
    send: vi.fn(),
    close: vi.fn(async () => {})
  }))
  const access = {
    inputs: new Map([[input.id, input]]),
    outputs: new Map([other, apc, mk2].map((o) => [o.id, o])),
    onstatechange: null as null | (() => void)
  }
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => access })
  const midi = new MidiInput(engine)
  await midi.connect()
  midi.select(input.id)
  const send = (note: number, status = 144): void =>
    input.onmidimessage?.({ target: input, data: new Uint8Array([status, note, 127]) })
  const pad = {
    id: 'A',
    itemId: 'A',
    label: 'A',
    gain: 1,
    clipGainDb: 0,
    color: 0,
    channel: 0,
    mode: 'gate' as const,
    loop: false,
    group: ''
  }
  useMusicStore.getState().edit((c) => {
    const pages = c.boards[0].songs[0].pages
    pages[0].pads = pages[0].pads.map((_, i) => ({ ...pad, id: String(i) }))
    pages.push(newBank())
    pages[1].pads[0] = pad
  })
  send(56)
  expect(press).not.toHaveBeenCalled()
  useMidiState.setState({ editing: true })
  midi.setGrid(true)
  send(56)
  expect(press).not.toHaveBeenCalled()
  expect(apc.send).not.toHaveBeenCalled()
  midi.selectOutput(other.id)
  midi.selectOutput(mk2.id)
  expect(useApcGrid.getState().outputs).toEqual([{ id: apc.id, name: apc.name }])
  midi.selectOutput(apc.id)
  expect(apc.send).toHaveBeenCalledTimes(64)
  expect(apc.send).toHaveBeenCalledWith([144, 56, 3])
  useMidiState.setState({ editing: false })
  send(56, 145)
  send(64)
  expect(press).not.toHaveBeenCalled()
  for (let i = 0; i < 64; i++) {
    const note = (7 - Math.floor(i / 8)) * 8 + (i % 8)
    send(note)
    expect(press.mock.lastCall?.[0].id).toBe(String(i))
    if (i !== 0) send(note, 128)
  }
  const token = press.mock.calls[0][1]
  useMusicSelection.setState({ pageIndex: 1 })
  send(56, 128)
  expect(release).toHaveBeenLastCalledWith(token)
  send(56)
  expect(press.mock.lastCall?.[0].id).toBe('A')
  expect(apc.send).toHaveBeenCalledWith([144, 0, 0])
  useMusicRuntime.setState({ ready: ['pad:A'], enabled: true })
  expect(apc.send).toHaveBeenLastCalledWith([144, 56, 5])
  useMusicRuntime.setState({ queued: [pad] })
  expect(apc.send).toHaveBeenLastCalledWith([144, 56, 2])
  useMusicRuntime.setState({ queued: [], active: [pad] })
  expect(apc.send).toHaveBeenLastCalledWith([144, 56, 1])
  apc.send.mockClear()
  useMusicRuntime.setState({ elapsed: 1 })
  expect(apc.send).not.toHaveBeenCalled()
  useMidiState.setState({ editing: true, learning: { type: 'note', target: '0' } })
  send(56)
  useMidiState.setState({ editing: false })
  send(56)
  expect(press.mock.lastCall?.[0].id).toBe('0')
  expect(apc.send).toHaveBeenLastCalledWith([144, 56, 5])
  access.outputs.delete(apc.id)
  access.onstatechange?.()
  expect(useApcGrid.getState().output).toBe('')
  access.outputs.set(apc.id, apc)
  access.onstatechange?.()
  expect(useApcGrid.getState().output).toBe('')
  useMidiState.setState({ editing: true })
  apc.send.mockImplementationOnce(() => {
    throw new Error('port closed')
  })
  midi.selectOutput(apc.id)
  expect(useApcGrid.getState()).toMatchObject({ lost: true, output: '' })
  midi.selectOutput(apc.id)
  midi.dispose()
  expect(apc.send).toHaveBeenLastCalledWith([144, 56, 0])
  expect(useApcGrid.getState()).toMatchObject({ enabled: false, output: '' })
  expect(other.send).not.toHaveBeenCalled()
  expect(mk2.send).not.toHaveBeenCalled()
})
