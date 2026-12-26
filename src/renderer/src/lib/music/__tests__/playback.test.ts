import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { newBank } from '../../../stores/music'
import { MusicEngine, type Pad } from '../engine'

const pad: Pad = {
  id: 'a',
  itemId: 'a',
  label: 'A',
  mode: 'toggle',
  channel: 0,
  group: 'pair',
  gain: 0.8,
  clipGainDb: 0,
  loop: true
}
const other: Pad = { ...pad, id: 'b' }
const hit: Pad = {
  ...pad,
  id: 'hit',
  channel: 1,
  group: '',
  quantum: 4,
  mode: 'trigger',
  loop: false
}

type Gain = {
  value: number
  cancelScheduledValues: Mock
  cancelAndHoldAtTime: Mock
  setValueAtTime: Mock
  linearRampToValueAtTime: Mock
}
type Source = {
  connect: Mock
  disconnect: Mock
  start: Mock
  stop: Mock
  onended: (() => void) | null
}

function gainNode(): { connect: Mock; disconnect: Mock; gain: Gain } {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: {
      value: 1,
      cancelScheduledValues: vi.fn(),
      cancelAndHoldAtTime: vi.fn(),
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn()
    }
  }
}

function source(): Source {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    onended: null
  }
}

async function setup(): Promise<{
  engine: MusicEngine
  nodes: Source[]
  ctx: { currentTime: number }
  gains: Gain[]
  media: { play: Mock<() => Promise<void>>; onended?: () => void }[]
}> {
  vi.stubGlobal('api', {})
  class Audio {
    duration = 2
    onloadedmetadata?: () => void
    onended?: () => void
    play = vi.fn(async () => {})
    pause = vi.fn()
    load(): void {
      this.onloadedmetadata?.()
    }
    removeAttribute = vi.fn()
    constructor() {
      media.push(this)
    }
  }
  const media: Audio[] = []
  vi.stubGlobal('Audio', Audio)
  const nodes: Source[] = []
  const gains: Gain[] = []
  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => {
      const node = gainNode()
      gains.push(node.gain)
      return node
    },
    createMediaElementSource: source,
    createBufferSource: () => {
      const node = source()
      nodes.push(node)
      return node
    },
    decodeAudioData: async () => ({ sampleRate: 48000, length: 96000, numberOfChannels: 1 })
  }
  const engine = new MusicEngine(
    vi.fn(),
    () => ctx as unknown as AudioContext,
    async () => new Blob(['audio']),
    async (key) => ({ key, expires: Infinity })
  )
  await engine.enable()
  await engine.prepare('a', 'pad')
  return { engine, nodes, ctx, gains, media }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps the live fader independent from a group attack during a pending launch', async () => {
  const { engine, ctx, gains } = await setup()
  engine.press(pad, 'a')
  engine.press(hit, 'hit')
  ctx.currentTime = 0.25
  engine.press(other, 'b')
  ctx.currentTime = 0.31
  engine.level('b', 0)
  const fader = gains.find((g) =>
    g.setValueAtTime.mock.calls.some(([value, time]) => value === 0 && time === 0.31)
  )
  expect(fader).toBeDefined()
  expect(fader?.linearRampToValueAtTime).not.toHaveBeenCalled()
  engine.panic()
})

it('cancels only the scheduled cutoff, leaving the incoming attack intact', async () => {
  const { engine, ctx, gains } = await setup()
  engine.press(pad, 'a')
  ctx.currentTime = 0.3
  engine.press(other, 'b')
  ctx.currentTime = 0.33
  engine.press({ ...hit, quantum: 1, group: 'pair' }, 'hit')
  engine.cancelRow()
  const attack = gains.find((g) =>
    g.linearRampToValueAtTime.mock.calls.some(([value, time]) => value > 0 && time === 0.55)
  )
  expect(attack).toBeDefined()
  expect(attack?.cancelScheduledValues).not.toHaveBeenCalled()
  engine.panic()
})

it.each([0, 1] as const)(
  'replaces a toggle with a releasable gate at quantum %i',
  async (quantum) => {
    const { engine, ctx } = await setup()
    engine.press(pad, 'tap')
    const gate = { ...pad, mode: 'gate' as const, quantum }
    engine.press(gate, 'midi')
    ctx.currentTime = 0.6
    engine.press(gate, 'pointer')
    engine.release('pointer')
    expect(engine.snapshot().active[0].mode).toBe('gate')
    engine.release('midi')
    expect(engine.snapshot().active).toEqual([])
    engine.panic()
  }
)

it.each(['before', 'after', 'stop'])(
  'isolates old song completion from the next play (%s)',
  async (order) => {
    const { engine, media } = await setup()
    await engine.prepare('a', 'song')
    await engine.playSong('a')
    await engine.prepare('b', 'song')
    const wait = Promise.withResolvers<void>()
    media[2].play.mockReturnValueOnce(wait.promise)
    const play = engine.playSong('b')
    if (order === 'before') media[1].onended?.()
    if (order === 'stop') engine.stopSong()
    wait.resolve()
    await play
    if (order === 'after') media[1].onended?.()
    expect(engine.snapshot().song).toBe(order === 'stop' ? undefined : 'b')
    engine.panic()
  }
)

it.each(['short', 'empty'])('retains the original downbeat in a silent %s scene', async (kind) => {
  const { engine, nodes, ctx } = await setup()
  engine.configure({ sections: true })
  engine.launch(
    kind === 'short' ? [{ ...hit, end: 0.25 }] : [],
    false,
    [],
    'one',
    undefined,
    (at) => engine.launch([pad], false, [], 'two', at + 2)
  )
  ctx.currentTime = 0.4
  engine.trackStatus(0)
  if (kind === 'short') nodes[0].onended?.()
  ctx.currentTime = 0.9
  engine.launch([other], false, [], 'three')
  expect(nodes.at(-1)?.start).toHaveBeenCalledWith(2.05, 0)
  expect(engine.snapshot().boundary).toBe('2.1')
  engine.panic()
})

it('preserves the downbeat and both sides of a legato crossfade', async () => {
  const { engine, nodes, ctx, gains } = await setup()
  engine.press(pad, 'a')
  ctx.currentTime = 0.75
  engine.press({ ...other, legato: true }, 'b')
  expect(nodes[1].start).toHaveBeenCalledWith(0.75, 0.75)
  engine.press(hit, 'hit')
  expect(nodes[2].start).toHaveBeenCalledWith(2, 0, 2)
  expect(nodes[0].stop).toHaveBeenCalledWith(1)
  expect(
    gains.some((g) => g.linearRampToValueAtTime.mock.calls.some(([v, t]) => v === 1 && t === 1))
  ).toBe(true)
  engine.panic()
})

it('retains the reachable follow chain when preparing a different page', async () => {
  const { engine, ctx } = await setup()
  engine.configure({ sections: true })
  const page = newBank()
  for (const [row, id] of ['a', 'b', 'c', 'd'].entries()) {
    await engine.prepare(id, 'pad')
    page.pads[row * 8] = { ...pad, id, itemId: id, color: 0, channel: 0 }
  }
  page.follow = {
    0: { action: 'next', bars: 1 },
    1: { action: 2, bars: 1 },
    2: { action: 'again', bars: 1 }
  }
  engine.launchScene(() => page, 0)
  ctx.currentTime = 0.1
  engine.trackStatus(0)
  engine.trim(new Set())
  expect(engine.snapshot().ready).toEqual(['pad:a', 'pad:b', 'pad:c'])
  for (const time of [2.1, 4.1]) {
    ctx.currentTime = time
    engine.trackStatus(0)
  }
  expect(engine.snapshot().active[0].id).toBe('c')
  engine.panic()
})

it.each([0, 4] as const)(
  'keeps an eight-voice replacement after refusing voice nine at quantum %i',
  async (quantum) => {
    const { engine, ctx } = await setup()
    engine.press(pad, 'a')
    for (let i = 1; i < 8; i++)
      engine.press({ ...pad, id: String(i), channel: i, group: '' }, String(i))
    engine.press({ ...other, quantum: 4 }, 'b')
    engine.press({ ...hit, channel: 0, quantum }, 'hit')
    expect(engine.snapshot().error).toBe('limit')
    expect(engine.snapshot().queued[0]?.id).toBe('b')
    ctx.currentTime = 2.1
    engine.trackStatus(0)
    expect(engine.snapshot().active).toHaveLength(8)
    expect(engine.snapshot().active).toContainEqual(expect.objectContaining({ id: 'b' }))
    engine.panic()
  }
)

it('coalesces queued triggers while a second toggle cancels', async () => {
  const { engine } = await setup()
  engine.press(pad, 'a')
  engine.press(hit, 'first')
  engine.press(hit, 'second')
  expect(engine.snapshot()).toMatchObject({ queued: [hit], error: undefined })
  engine.cancelRow()
  engine.press({ ...hit, mode: 'toggle' }, 'first')
  engine.press({ ...hit, mode: 'toggle' }, 'second')
  expect(engine.snapshot()).toMatchObject({ queued: [], error: undefined })
  engine.panic()
})

it.each(['gate', 'repeat'] as const)(
  'prioritizes a second live %s hold over a conflicting scene',
  async (mode) => {
    const { engine, ctx } = await setup()
    engine.configure({ sections: true })
    const held = { ...hit, mode, quantum: 1 as const, channel: 0 }
    engine.press(held, 'midi')
    ctx.currentTime = 0.1
    engine.launch([pad])
    engine.press(held, 'key')
    engine.release('midi')
    expect(engine.snapshot()).toMatchObject({ scheduled: false, error: 'sceneConflict' })
    expect(engine.snapshot().active).toHaveLength(1)
    engine.release('key')
    expect(engine.snapshot().active).toHaveLength(0)
    engine.panic()
  }
)

it('automates both sides of a grouped switch while unrelated slots cut on the beat', async () => {
  const { engine, ctx, gains, nodes } = await setup()
  engine.configure({ sections: true })
  engine.press({ ...pad, quantum: 0 }, 'a')
  engine.press({ ...hit, quantum: 0 }, 'hit')
  engine.launch([other], false, ['keep', 'stop'])
  // Both the incoming attack and the hard cut must be programmed on the audio clock.
  expect(
    gains.filter((g) => g.setValueAtTime.mock.calls.some(([v, t]) => v === 0 && t === 2))
  ).toHaveLength(2)
  for (const target of [0, 1])
    expect(
      gains.some((g) =>
        g.linearRampToValueAtTime.mock.calls.some(([v, t]) => v === target && t === 2.25)
      )
    ).toBe(true)
  ctx.currentTime = 2.08
  engine.trackStatus(0)
  expect(nodes[0].stop).toHaveBeenCalledWith(2.25)
  expect(nodes[1].stop).toHaveBeenCalledWith()
  engine.panic()
})

it('ends only the preview when launching a real toggle, scene or backing', async () => {
  const { engine, nodes } = await setup()
  const preview = (): void => engine.press({ ...pad, mode: 'trigger', loop: false }, 'preview')
  preview()
  engine.press(pad, 'key')
  expect(nodes[0].stop).toHaveBeenCalled()
  engine.stopPreview()
  expect(engine.snapshot().active).toEqual([pad])
  engine.stop(pad.id)
  preview()
  await engine.prepare('song', 'song')
  await engine.playSong('song')
  expect(engine.snapshot().active).toEqual([])
  engine.stopSong()
  engine.configure({ sections: true })
  preview()
  engine.launch([other])
  expect(engine.snapshot().active).toEqual([])
  expect(engine.snapshot().queued).toEqual([other])
})

it('validates replacements offline without claiming output or filling the playback cache', async () => {
  await setup()
  const decode = vi
    .fn()
    .mockResolvedValue({ length: 96000, numberOfChannels: 1, sampleRate: 48000 })
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      sampleRate = 48000
      decodeAudioData = decode
    }
  )
  const makeContext = vi.fn()
  const inspect = vi.fn(async (key: string) => ({ key, expires: Infinity }))
  const engine = new MusicEngine(vi.fn(), makeContext, async () => new Blob(['audio']), inspect)
  const check = (): ReturnType<MusicEngine['validatePad']> =>
    engine.validatePad('a', new AbortController().signal)
  const controller = new AbortController()
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  decode.mockImplementationOnce(async () => {
    controller.abort()
    return { length: 12, numberOfChannels: 1, sampleRate: 48000 }
  })
  await expect(engine.validatePad('a', controller.signal)).rejects.toMatchObject({
    name: 'AbortError'
  })
  expect(revoke).toHaveBeenCalledOnce()
  revoke.mockRestore()
  const stamp = await check()
  expect(stamp).toEqual({ key: 'a', expires: Infinity })
  expect(await engine.isSourceCurrent('a', stamp)).toBe(true)
  inspect.mockResolvedValueOnce({ key: 'changed', expires: Infinity })
  expect(await engine.isSourceCurrent('a', stamp)).toBe(false)
  inspect.mockResolvedValueOnce({ key: 'a', expires: Date.now() - 1 })
  expect(await engine.isSourceCurrent('a', stamp)).toBe(false)
  inspect.mockRejectedValueOnce(new Error('missing'))
  expect(await engine.isSourceCurrent('a', stamp)).toBe(false)
  expect(makeContext).not.toHaveBeenCalled()
  expect(engine.snapshot().ready).toEqual([])
  decode.mockRejectedValueOnce(new Error('decode'))
  await expect(check()).rejects.toThrow('decode')
  decode.mockResolvedValueOnce({ length: 48000 * 91, numberOfChannels: 1, sampleRate: 48000 })
  await expect(check()).rejects.toThrow('size')
  decode.mockResolvedValueOnce({ length: 48000 * 90, numberOfChannels: 8, sampleRate: 48000 })
  await expect(check()).rejects.toThrow('size')
  await check()
})

it.each(['gate', 'repeat'] as const)(
  'ends the previous toggle on early release of the last queued %s hold',
  async (mode) => {
    const { engine, ctx, nodes } = await setup()
    const unrelated = { ...other, group: '' }
    engine.press(unrelated, 'other')
    engine.press(pad, 'tap')
    const held = { ...pad, mode, quantum: 4 as const }
    engine.press(held, 'midi')
    engine.press(held, 'key')
    ctx.currentTime = 0.1
    engine.release('midi')
    expect(engine.snapshot().queued[0]?.mode).toBe(mode)
    engine.release('key')
    expect(engine.snapshot()).toMatchObject({ active: [unrelated], queued: [] })
    expect(nodes[0].stop).not.toHaveBeenCalled()
    expect(nodes[1].stop).toHaveBeenCalledOnce()
    expect(nodes[2].stop).toHaveBeenCalledOnce()
    engine.panic()
  }
)

it('honors a new mode instead of treating a different queued mode as a second toggle', async () => {
  const { engine, ctx } = await setup()
  const toggle = { ...pad, quantum: 4 as const }
  engine.press({ ...toggle, mode: 'gate' }, 'hold')
  engine.press(toggle, 'tap')
  engine.release('hold')
  ctx.currentTime = 0.1
  engine.trackStatus(0)
  expect(engine.snapshot().active).toEqual([toggle])
  engine.panic()
})

it('cancels the new queued hold without stopping a different pad in the same group', async () => {
  const { engine, ctx } = await setup()
  engine.press(other, 'tap')
  engine.press({ ...pad, quantum: 4 }, 'toggle')
  engine.press({ ...pad, mode: 'repeat', quantum: 4 }, 'hold')
  expect(engine.snapshot().queued[0]?.mode).toBe('repeat')
  ctx.currentTime = 0.1
  engine.release('hold')
  expect(engine.snapshot()).toMatchObject({ active: [other], queued: [] })
  engine.panic()
})

it('starts a short grouped hit at full level when its predecessor expires before the beat even if ended is late', async () => {
  const { engine, nodes, gains, ctx } = await setup()
  engine.press({ ...pad, mode: 'trigger', loop: false, end: 0.25 }, 'tap')
  engine.press({ ...hit, group: pad.group, end: 0.02 }, 'hit')
  expect(nodes[1].start).toHaveBeenCalledWith(2, 0, 0.02)
  expect(gains.some((g) => g.linearRampToValueAtTime.mock.calls.some(([v]) => v === 1))).toBe(false)
  ctx.currentTime = 2.01
  nodes[0].onended?.()
  expect(engine.snapshot().active[0]?.id).toBe('hit')
  engine.panic()
})

it('removes only the affected attack when the matching group stops ahead of a switch', async () => {
  const { engine, ctx, gains } = await setup()
  engine.configure({ sections: true })
  engine.press({ ...pad, quantum: 0 }, 'a')
  engine.press({ ...other, channel: 1, group: 'other', quantum: 0 }, 'b')
  engine.launch([
    { ...hit, id: '1', channel: 0, group: 'pair' },
    { ...hit, id: '2', group: 'other' }
  ])
  const attacks = gains.filter((g) => g.linearRampToValueAtTime.mock.calls.some(([v]) => v === 1))
  expect(attacks).toHaveLength(2)
  ctx.currentTime = 0.3
  engine.stop('a')
  expect(attacks[0].cancelScheduledValues).toHaveBeenCalledWith(2)
  expect(attacks[1].cancelScheduledValues).not.toHaveBeenCalled()
  expect(engine.snapshot().queued).toHaveLength(2)
  engine.panic()
})

it.each(['gate', 'repeat'] as const)(
  'stops a %s when release races the exact launch boundary',
  async (mode) => {
    const { engine, ctx, nodes } = await setup()
    engine.press({ ...pad, mode, quantum: 1 }, 'midi')
    expect(nodes[0].start).toHaveBeenCalledWith(0.05, 0)
    const clock = vi.fn().mockReturnValueOnce(0.049).mockReturnValue(0.051)
    Object.defineProperty(ctx, 'currentTime', { get: clock })
    engine.release('midi')
    expect(engine.snapshot()).toMatchObject({ active: [], queued: [] })
    expect(nodes[0].stop).toHaveBeenCalledOnce()
    engine.panic()
  }
)

function outputSetup(): {
  engine: MusicEngine
  ctx: {
    sinkId: string
    setSinkId: Mock<(id: string) => Promise<void>>
    onsinkchange: (() => void) | null
    close: Mock
  }
  tone: Source
  master: ReturnType<typeof gainNode>
  envelope: ReturnType<typeof gainNode>
} {
  vi.stubGlobal('api', {})
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () =>
        ['usb', 'other'].map((deviceId) => ({ kind: 'audiooutput', deviceId }))
    }
  })
  const tone = source()
  const master = gainNode()
  const envelope = gainNode()
  const ctx = {
    state: 'running',
    sinkId: '',
    currentTime: 1,
    sampleRate: 48000,
    onsinkchange: null as (() => void) | null,
    createOscillator: () => tone,
    createGain: vi.fn(() => envelope).mockReturnValueOnce(master),
    setSinkId: vi.fn(async (id: string) => {
      ctx.sinkId = id
      ctx.onsinkchange?.()
    }),
    close: vi.fn(async () => {})
  }
  const engine = new MusicEngine(vi.fn(), () => ctx as unknown as AudioContext)
  return { engine, ctx, tone, master, envelope }
}

it('connects only after the requested output is ready and keeps it after a rejected switch', async () => {
  const { engine, ctx, master } = outputSetup()
  const before = Promise.withResolvers<void>()
  ctx.setSinkId.mockImplementationOnce(async (id) => {
    await before.promise
    ctx.sinkId = id
  })
  const opening = engine.enable('usb')
  expect(master.connect).not.toHaveBeenCalled()
  expect(await engine.testOutput()).toBe(false)
  expect(await engine.setOutput('other')).toBe(false)
  before.resolve()
  await opening
  expect(master.connect).toHaveBeenCalledOnce()
  expect(engine.sampleRate()).toBe(48000)
  ctx.setSinkId.mockRejectedValueOnce(new Error())
  expect(await engine.setOutput('other')).toBe(false)
  expect(engine.snapshot()).toMatchObject({ enabled: true, error: 'outputFailed' })
  expect(ctx.sinkId).toBe('usb')
  expect(await engine.setOutput('')).toBe(true)
  expect(ctx.sinkId).toBe('')
})

it('resets the live sink only when idle and ignores a reset cancelled by panic', async () => {
  const { engine, ctx } = outputSetup()
  await engine.enable('usb')
  await engine.testOutput()
  expect(await engine.resetDevices()).toBe(false)
  expect(ctx.sinkId).toBe('usb')
  engine.stopTest()
  ctx.setSinkId.mockRejectedValueOnce(new Error())
  expect(await engine.resetDevices()).toBe(false)
  expect(ctx.sinkId).toBe('usb')
  expect(await engine.resetDevices()).toBe(true)
  expect(ctx.sinkId).toBe('')
  await engine.setOutput('other')
  const delayed = Promise.withResolvers<void>()
  ctx.setSinkId.mockReturnValueOnce(delayed.promise)
  const reset = engine.resetDevices()
  expect(await engine.resetDevices()).toBe(false)
  engine.panic()
  delayed.resolve()
  expect(await reset).toBe(false)
})

it('forgets a disconnected sink without reopening audio during reset', async () => {
  const { engine, ctx } = outputSetup()
  await engine.enable('usb')
  engine.outputLost()
  ctx.sinkId = ''
  expect(engine.snapshot().error).toBe('outputLost')
  expect(await engine.resetDevices()).toBe(true)
  expect(engine.snapshot()).toMatchObject({ enabled: false, error: undefined })
  await engine.enable()
  expect(engine.snapshot().enabled).toBe(true)
  expect(ctx.setSinkId).toHaveBeenCalledOnce()
})

it.each(['unsupported', 'denied'])(
  'never connects to default when a sink is %s',
  async (reason) => {
    const { engine, ctx, master } = outputSetup()
    if (reason === 'unsupported') Reflect.deleteProperty(ctx, 'setSinkId')
    else ctx.setSinkId.mockRejectedValue(new Error())
    await engine.enable('usb')
    await engine.enable()
    expect(ctx.close).toHaveBeenCalledTimes(2)
    expect(master.connect).not.toHaveBeenCalled()
    expect(engine.snapshot().enabled).toBe(false)
  }
)

it('drops a late output switch after panic and keeps the new context independent', async () => {
  const { engine, ctx } = outputSetup()
  await engine.enable()
  const wait = Promise.withResolvers<void>()
  ctx.setSinkId.mockReturnValueOnce(wait.promise)
  const switching = engine.setOutput('usb')
  engine.panic()
  expect(ctx.close).toHaveBeenCalledOnce()
  await engine.enable('other')
  wait.resolve()
  expect(await switching).toBe(false)
  expect(engine.snapshot()).toMatchObject({ enabled: true, switchingOutput: false })
  expect(ctx.sinkId).toBe('other')
})

it('routes a short quiet test through master and disconnects on panic or unexpected sink change', async () => {
  const { engine, ctx, master, envelope, tone } = outputSetup()
  await engine.enable('usb')
  expect(await engine.testOutput()).toBe(true)
  expect(envelope.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.04, 1.01)
  expect(envelope.connect).toHaveBeenCalledWith(master)
  expect(tone.stop).toHaveBeenCalledWith(1.4)
  expect(await engine.setOutput('')).toBe(false)
  engine.panic()
  expect(tone.disconnect).toHaveBeenCalledOnce()
  expect(engine.snapshot().testing).toBe(false)
  await engine.testOutput()
  ctx.sinkId = ''
  ctx.onsinkchange?.()
  expect(ctx.close).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({ enabled: false, testing: false, error: 'outputLost' })
  expect(ctx.setSinkId).toHaveBeenCalledOnce()
})

it('blocks output changes and test tones during playback and pending sections', async () => {
  const { engine, ctx } = await setup()
  engine.launch([pad], true, [], 'Intro', 1)
  expect(await engine.resetDevices()).toBe(false)
  expect(await engine.setOutput('usb')).toBe(false)
  expect(engine.snapshot().error).toBe('outputBusy')
  ctx.currentTime = 2
  engine.trackStatus(0)
  expect(await engine.testOutput()).toBe(false)
  expect(engine.snapshot().error).toBe('outputBusy')
})

function microphone(ctx: object): {
  request: Mock
  stream: { getTracks: () => object[]; getAudioTracks: () => object[] }
  track: { onended: (() => void) | null; stop: Mock }
  input: Source
  analyser: { getFloatTimeDomainData: Mock }
} {
  const input = source()
  const analyser = {
    fftSize: 32,
    getFloatTimeDomainData: vi.fn((samples: Float32Array) => samples.set([0.1, -0.75]))
  }
  Object.assign(ctx, {
    createMediaStreamSource: () => input,
    createAnalyser: () => analyser,
    close: vi.fn(async () => {})
  })
  const track = { stop: vi.fn(), onended: null as (() => void) | null }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const request = vi.fn().mockResolvedValue(stream)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: request } })
  return { request, stream, track, input, analyser }
}

it('meters only the selected input after activation and releases it when a pad starts', async () => {
  const { engine, ctx } = await setup()
  const { request, track, input, analyser } = microphone(ctx)
  expect(await engine.startInput('', 'test')).toBe(false)
  expect(request).not.toHaveBeenCalled()
  expect(await engine.startInput('usb', 'test')).toBe(true)
  expect(request).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'usb' } } })
  expect(input.connect).toHaveBeenCalledExactlyOnceWith(analyser)
  expect(engine.inputLevel()).toBe(0.75)
  analyser.getFloatTimeDomainData.mockImplementationOnce((samples: Float32Array) =>
    samples.set([1.2])
  )
  expect(engine.inputLevel()).toBe(1)
  engine.press(pad, 'key')
  expect(track.stop).toHaveBeenCalledOnce()
  expect(engine.inputLevel()).toBe(0)
  expect(await engine.startInput('usb', 'test')).toBe(false)
  expect(engine.snapshot().error).toBe('inputBusy')
  expect(request).toHaveBeenCalledOnce()
})

it('routes only explicit monitoring through master and leaves playback running on track loss', async () => {
  const { engine, ctx, gains } = await setup()
  const { request, track, input } = microphone(ctx)
  await engine.prepare('song', 'song')
  await engine.playSong('song')
  expect(await engine.startInput('default', 'monitor')).toBe(true)
  expect(request).toHaveBeenCalledWith({ audio: true })
  expect(input.connect.mock.calls[1][0].gain).toBe(gains[0])
  engine.press(pad, 'key')
  expect(engine.snapshot()).toMatchObject({ inputMode: 'monitor', active: [pad], song: 'song' })
  track.onended?.()
  expect(input.disconnect).toHaveBeenCalledOnce()
  expect(track.stop).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({
    inputId: undefined,
    error: 'inputLost',
    enabled: true,
    active: [pad],
    song: 'song'
  })
})

it.each(['stopInput', 'panic', 'shutdown', 'dispose', 'inputLost', 'fade'] as const)(
  'stops a late microphone grant after %s without creating a monitor',
  async (stop) => {
    const { engine, ctx } = await setup()
    const { request, stream, track, input } = microphone(ctx)
    const wait = Promise.withResolvers<typeof stream>()
    request.mockReturnValueOnce(wait.promise)
    const pending = engine.startInput('usb', 'monitor')
    expect(engine.snapshot()).toMatchObject({
      inputPending: true,
      inputId: 'usb',
      inputMode: undefined
    })
    if (stop === 'fade') engine.fade(2)
    else engine[stop]()
    wait.resolve(stream)
    expect(await pending).toBe(false)
    expect(track.stop).toHaveBeenCalledOnce()
    expect(input.connect).not.toHaveBeenCalled()
    expect(engine.snapshot()).toMatchObject({ inputPending: false, inputId: undefined })
    if (stop === 'inputLost') expect(engine.snapshot().error).toBe('inputLost')
    if (stop === 'fade') engine.panic()
  }
)

it('requires a ready output and releases previous and failed streams on re-entry', async () => {
  const { engine, ctx } = outputSetup()
  const first = microphone(ctx)
  expect(await engine.startInput('usb', 'monitor')).toBe(false)
  expect(first.request).not.toHaveBeenCalled()
  await engine.enable()
  expect(await engine.startInput('usb', 'monitor')).toBe(true)
  expect(await engine.setOutput('speaker')).toBe(false)
  expect(await engine.testOutput()).toBe(false)
  expect(ctx.setSinkId).not.toHaveBeenCalled()
  const next = microphone(ctx)
  next.input.connect.mockImplementationOnce(() => {
    throw new Error('graph')
  })
  expect(await engine.startInput('new', 'test')).toBe(false)
  expect(first.track.stop).toHaveBeenCalledOnce()
  expect(next.track.stop).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({ inputId: undefined, error: 'inputFailed' })
  next.request.mockRejectedValueOnce(new Error('denied'))
  expect(await engine.startInput('new', 'monitor')).toBe(false)
  expect(engine.snapshot()).toMatchObject({ inputPending: false, error: 'inputFailed' })
})

it('rejects a mismatched device and never revives a replaced request', async () => {
  const { engine, ctx } = await setup()
  const old = microphone(ctx)
  Object.assign(old.track, { getSettings: () => ({ deviceId: 'other' }) })
  expect(await engine.startInput('usb', 'monitor')).toBe(false)
  expect(old.track.stop).toHaveBeenCalledOnce()
  expect(old.input.connect).not.toHaveBeenCalled()

  const delayed = microphone(ctx)
  const wait = Promise.withResolvers<typeof delayed.stream>()
  delayed.request.mockReturnValueOnce(wait.promise)
  const opening = engine.startInput('usb', 'monitor')
  const current = microphone(ctx)
  expect(await engine.startInput('current', 'test')).toBe(true)
  wait.resolve(delayed.stream)
  expect(await opening).toBe(false)
  expect(delayed.track.stop).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({ inputId: 'current', inputMode: 'test' })
  engine.panic()
  expect(current.track.stop).toHaveBeenCalledOnce()
})

it('does not activate a removed sink when switching outlasts the only removal event', async () => {
  const { engine, ctx, master } = outputSetup()
  const switching = Promise.withResolvers<void>()
  ctx.setSinkId.mockImplementationOnce(async (id) => {
    await switching.promise
    ctx.sinkId = id
  })
  const result = engine.setOutput('usb')
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [] } })
  switching.resolve()
  expect(await result).toBe(false)
  expect(master.connect).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({ enabled: false, error: 'outputLost' })
})

it('stops if the previous output disappeared during a rejected switch', async () => {
  const { engine, ctx } = outputSetup()
  await engine.enable('usb')
  const switching = Promise.withResolvers<void>()
  ctx.setSinkId.mockReturnValueOnce(switching.promise)
  const result = engine.setOutput('other')
  vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [] } })
  switching.reject(new Error('unavailable'))
  expect(await result).toBe(false)
  expect(ctx.close).toHaveBeenCalledOnce()
  expect(engine.snapshot()).toMatchObject({ enabled: false, error: 'outputLost' })
})
