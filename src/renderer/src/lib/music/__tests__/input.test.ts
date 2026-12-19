import { expect, it, vi, afterEach } from 'vitest'
import { MidiInput } from '../midi-input'
import { MusicEngine } from '../engine'
import { initialMusic, useMidiState, useMusicStore } from '../../../stores/music'

afterEach(() => {
  vi.unstubAllGlobals()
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
  useMidiState.setState({ learning: { target: 'one', type: 'note' } })
  send(90)
  expect(press).not.toHaveBeenCalled()
  send(90)
  expect(press).toHaveBeenCalledOnce()
  useMidiState.setState({ editing: true })
  send(90)
  expect(press).toHaveBeenCalledOnce()
  send(0)
  useMidiState.setState({ editing: false })
  expect(release).toHaveBeenLastCalledWith(press.mock.calls[0][1])
  useMidiState.setState({ learning: { target: 'two', type: 'note' } })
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
