import { describe, it, expect, vi, afterEach } from 'vitest'
import { newBank } from '../../../stores/music'
import { MusicEngine } from '../engine'
import { localAudio, readLimited } from '../assets'
import type { FolderRecord, FileItemRecord } from '@shared/types/folder'

const file: FileItemRecord = {
  type: 'file',
  parentId: 'file-root',
  name: 'x.wav',
  id: 'x',
  size: 100,
  url: 'blob:x',
  sortIndex: 0,
  createdAt: 0,
  expiresAt: null,
  mimeType: 'audio/wav'
}
const folder: FolderRecord = {
  id: 'dir',
  name: 'Music',
  parentId: 'file-root',
  createdAt: 0,
  expiresAt: null,
  sortIndex: 0
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('local music', () => {
  it('rejects leases, shared and unresolvable or cyclic parents', () => {
    const child = { ...file, parentId: 'dir' }
    expect(localAudio(child, { dir: folder })).toBe(true)
    expect(localAudio({ ...file, sourceExpiresAt: Date.now() + 10000 }, {})).toBe(false)
    for (const parent of [
      { ...folder, sharedRecipientId: 'one' },
      { ...folder, parentId: 'dir' },
      { ...folder, deletedAt: 1 },
      { ...folder, parentId: 'missing' },
      { ...folder, expiresAt: 1 }
    ])
      expect(localAudio(child, { dir: parent })).toBe(false)
  })
  it('rejects excess bytes even when the response has no declared length', async () => {
    await expect(readLimited(new Response(new Uint8Array(9)), 8)).rejects.toThrow('size')
  })
  it('discards a late decode after panic and lets a fresh preparation win', async () => {
    vi.stubGlobal('api', {})
    vi.stubGlobal(
      'Audio',
      class {
        duration = 1
        onloadedmetadata?: () => void
        load(): void {
          this.onloadedmetadata?.()
        }
        removeAttribute = vi.fn()
        pause = vi.fn()
      }
    )
    const pending = Promise.withResolvers<AudioBuffer>()
    const decode = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ length: 8, numberOfChannels: 1, sampleRate: 48000 })
    const start = vi.fn()
    const node = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: { value: 1, cancelScheduledValues: vi.fn() },
      start,
      stop: vi.fn()
    }
    const ctx = {
      state: 'running',
      createGain: () => node,
      createBufferSource: () => ({ ...node }),
      decodeAudioData: decode,
      currentTime: 0
    }
    let key = 'same'
    const engine = new MusicEngine(
      () => {},
      () => ctx as unknown as AudioContext,
      async () => new Blob([new Uint8Array(8)]),
      async () => ({ key, expires: Infinity })
    )
    await engine.enable()
    const first = engine.prepare('x', 'pad')
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce())
    engine.panic()
    await engine.prepare('x', 'pad')
    pending.resolve({ length: 8, numberOfChannels: 1, sampleRate: 48000 } as AudioBuffer)
    await first
    expect(engine.snapshot().ready).toEqual(['pad:x'])
    expect(start).not.toHaveBeenCalled()
    engine.press(
      {
        id: 'one',
        itemId: 'x',
        mode: 'gate',
        label: 'a',
        gain: 1,
        clipGainDb: 0,
        group: '',
        loop: true
      },
      'a'
    )
    expect(start).toHaveBeenCalledOnce()
    key = 'changed'
    await engine.prepare('x', 'song')
    expect(engine.snapshot().ready).not.toContain('pad:x')
    engine.refresh()
    await vi.waitFor(() => expect(engine.snapshot().ready).toEqual([]))
    expect(node.stop).toHaveBeenCalledOnce()
    engine.panic()
    expect(engine.snapshot().active).toEqual([])
  })
})

it('keeps a cancelled backing track muted when play resolves late', async () => {
  vi.stubGlobal('api', {})
  const wait = Promise.withResolvers<void>()
  const start = vi.fn(() => wait.promise)
  const pause = vi.fn()
  vi.stubGlobal(
    'Audio',
    class {
      duration = 1
      onloadedmetadata?: () => void
      play = start
      pause = pause
      load(): void {
        this.onloadedmetadata?.()
      }
      removeAttribute = vi.fn()
    }
  )
  const gains: { value: number }[] = []
  const ctx = {
    state: 'running',
    createGain: () => {
      const gain = {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setTargetAtTime(value: number) {
          this.value = value
        }
      }
      gains.push(gain)
      return { connect: vi.fn(), disconnect: vi.fn(), gain }
    },
    createMediaElementSource: () => ({ connect: vi.fn(), disconnect: vi.fn() })
  }
  const engine = new MusicEngine(
    vi.fn(),
    () => ctx as unknown as AudioContext,
    async () => new Blob(['sample']),
    async () => ({ key: 'same', expires: Infinity })
  )
  await engine.enable()
  await engine.prepare('song', 'song')
  const p = engine.playSong('song', 'first', -6)
  engine.songClipGain('first', 'song', -9)
  expect(gains[2].value).toBeCloseTo(10 ** (-9 / 20))
  expect(start).toHaveBeenCalledOnce()
  engine.panic()
  engine.backing(1)
  expect(gains[1].value).toBe(0)
  wait.resolve()
  await p
  expect(gains[1].value).toBe(0)
  expect(engine.snapshot().song).toBeUndefined()
  await engine.playSong('song', 'first', -6)
  engine.songClipGain('second', 'song', -15)
  engine.songClipGain('first', 'other', -20)
  expect(gains[2].value).toBeCloseTo(10 ** (-6 / 20))
  await engine.playSong('song', 'second', -15)
  engine.backing(0.44)
  expect(gains[1].value).toBe(0.44)
  expect(gains[2].value).toBeCloseTo(10 ** (-15 / 20))
})

it('keeps the previous backing when a replacement rejects and cancels delayed playback on fade', async () => {
  vi.stubGlobal('api', {})
  const later = Promise.withResolvers<void>()
  const play = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('codec'))
    .mockReturnValueOnce(later.promise)
  vi.stubGlobal(
    'Audio',
    class {
      duration = 30
      currentTime = 7
      onloadedmetadata?: () => void
      play = play
      pause = vi.fn()
      load(): void {
        this.onloadedmetadata?.()
      }
      removeAttribute = vi.fn()
    }
  )
  const gain = (): object => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: {
      value: 1,
      cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn()
    }
  })
  const ctx = { state: 'running', createGain: gain, createMediaElementSource: gain, currentTime: 0 }
  const engine = new MusicEngine(
    vi.fn(),
    () => ctx as unknown as AudioContext,
    async () => new Blob(['sample']),
    async () => ({ key: 'same', expires: Infinity })
  )
  await engine.enable()
  await engine.prepare('a', 'song')
  await engine.playSong('a')
  await engine.prepare('b', 'song')
  await engine.playSong('b')
  expect(engine.snapshot()).toMatchObject({ song: 'a', elapsed: 7 })
  engine.removeSong('unrelated')
  expect(engine.snapshot().song).toBe('a')
  const pending = engine.playSong('b', 'next')
  engine.removeSong('next')
  later.resolve()
  await pending
  expect(engine.snapshot().song).toBe('a')
  const again = engine.playSong('b')
  engine.fade(2)
  await again
  expect(engine.snapshot().song).toBe('a')
  engine.panic()
})

it('keeps staged and current gain in sync, stops a pending track and never leaves orphan voices', async () => {
  vi.stubGlobal('api', {})
  vi.stubGlobal(
    'Audio',
    class {
      duration = 2
      onloadedmetadata?: () => void
      load(): void {
        this.onloadedmetadata?.()
      }
      pause = vi.fn()
      removeAttribute = vi.fn()
    }
  )
  const nodes: { stop: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> }[] = []
  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: {
        value: 0,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn()
      }
    }),
    createBufferSource: () => {
      const source = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() }
      nodes.push(source)
      return source
    },
    decodeAudioData: async () => ({ sampleRate: 48000, length: 96000, numberOfChannels: 1 })
  }
  const engine = new MusicEngine(
    vi.fn(),
    () => ctx as unknown as AudioContext,
    async () => new Blob(['a']),
    async () => ({ key: 'same', expires: Infinity })
  )
  await engine.enable()
  await engine.prepare('a', 'pad')
  engine.configure({ sections: true })
  const a = {
    id: 'a',
    mode: 'toggle' as const,
    itemId: 'a',
    channel: 1,
    label: 'A',
    group: '',
    gain: 1,
    clipGainDb: 0,
    loop: true
  }
  const b = { ...a, id: 'b', channel: 2 }
  engine.launch([a, b])
  engine.stopChannel(2)
  expect(engine.snapshot().queued).toHaveLength(0)
  engine.launch([a], false, [], 'Intro')
  expect(engine.snapshot().nextScene).toBe('Intro')
  expect(engine.snapshot().boundary).toBe('1.1')
  ctx.currentTime = 0.06
  engine.trackStatus(1)
  expect(engine.snapshot().scene).toBe('Intro')
  engine.launch([a])
  expect(engine.snapshot().stopping).toEqual([])
  engine.cancelRow()
  expect(engine.trackStatus(1)?.position).toBeCloseTo(0.01)
  engine.toggleMix('solo', 1)
  expect(engine.isAudible(1)).toBe(true)
  expect(engine.isAudible(8)).toBe(false)
  engine.toggleMix('mute', 1)
  expect(engine.isAudible(1)).toBe(false)
  engine.toggleMix('solo', 1)
  engine.toggleMix('mute', 1)
  expect(engine.isAudible(8)).toBe(true)
  engine.press({ ...a, id: 'gate', channel: 3, loop: false, mode: 'gate' }, 'key')
  engine.launch([b])
  engine.release('key')
  expect(engine.snapshot().queued[0].id).toBe('b')
  engine.padClipGain('a', -10)
  engine.padClipGain('b', 3)
  engine.level('a', 0.3)
  engine.level('b', 0)
  expect(engine.snapshot().queued[0]).toMatchObject({ gain: 0, clipGainDb: 3 })
  expect(engine.snapshot().active[0].clipGainDb).toBe(-10)
  expect(engine.snapshot().active[0].gain).toBe(0.3)
  engine.cancelRow()
  expect(engine.snapshot().active[0].gain).toBe(0.3)
  engine.press({ ...a, loop: false, mode: 'trigger' }, 'preview')
  expect(engine.snapshot().active[0].loop).toBe(true)
  engine.launch([], false, ['keep', 'stop'])
  expect(engine.snapshot().scheduled).toBe(true)
  expect(engine.snapshot().stopping).toContain(1)
  engine.cancelRow()
  expect(engine.snapshot().scheduled).toBe(false)
  expect(engine.snapshot().active).toHaveLength(1)
  engine.launch([], false, ['keep', 'stop'])
  ctx.currentTime += 2.01
  engine.cancelRow()
  expect(engine.snapshot().active).toHaveLength(0)
  const oneShot = { ...a, id: 'hit', mode: 'trigger' as const, loop: false }
  engine.press(oneShot, 'x')
  expect(engine.snapshot().scene).toBeUndefined()
  engine.launch([], false, ['keep', 'stop'])
  engine.press({ ...oneShot, id: 'hit2' }, 'y')
  expect(engine.snapshot()).toMatchObject({ scheduled: false, error: 'sceneConflict' })
  engine.stopChannel(1)
  engine.launch([b], false, ['keep', 'stop'])
  engine.press({ ...a, id: 'separate', channel: 3 }, 'other')
  expect(engine.snapshot()).toMatchObject({ scheduled: true, error: 'scenePending' })
  expect(engine.snapshot().queued[0].id).toBe('b')
  engine.press({ ...oneShot, channel: 0 }, 'safe')
  expect(engine.snapshot().scheduled).toBe(true)
  engine.press(oneShot, 'conflict')
  expect(engine.snapshot()).toMatchObject({ scheduled: false, error: 'sceneConflict' })
  engine.panic()
  engine.launch([a])
  ctx.currentTime += 2.01
  engine.launch([b], false, ['keep', 'stop'])
  engine.press(a, 'toggle')
  expect(engine.snapshot()).toMatchObject({ scheduled: false, error: 'sceneConflict', active: [] })
  engine.press({ ...oneShot, mode: 'gate' }, 'first')
  engine.launch([b], false, ['keep', 'stop'])
  engine.press({ ...oneShot, mode: 'gate' }, 'second')
  expect(engine.snapshot()).toMatchObject({ scheduled: false, error: 'sceneConflict' })
  engine.panic()
  const clip = { ...a, channel: 0, color: 0, start: 0.1, end: 1.6, loopStart: 0.25, loopEnd: 1.25 }
  engine.configure({ sections: false })
  engine.press({ ...clip, loop: false }, 'tap')
  expect(nodes.at(-1)?.start).toHaveBeenCalledWith(ctx.currentTime, 0.1, 1.5)
  engine.stopChannel()
  engine.press(clip, 'loop')
  ctx.currentTime += 0.375
  engine.press({ ...clip, id: 'legato', legato: true }, 'second')
  expect(nodes.at(-1)?.start).toHaveBeenCalledWith(ctx.currentTime, 0.625)
  expect(engine.snapshot().active).toHaveLength(1)
  engine.panic()
  engine.press({ ...clip, mode: 'repeat', loop: false, quantum: 1 }, 'key')
  expect(engine.snapshot().queued).toHaveLength(1)
  engine.release('key')
  expect(engine.snapshot().queued).toHaveLength(0)
  engine.press({ ...clip, mode: 'repeat', loop: false, quantum: 1 }, 'key')
  ctx.currentTime += 0.1
  expect(engine.trackStatus(0)?.length).toBe(0.5)
  engine.release('key')
  expect(engine.snapshot().active).toHaveLength(0)
  for (let i = 0; i < 7; i++) engine.press({ ...a, id: 'existing' + i, channel: i }, 'tap')
  engine.press({ ...a, id: 'queued', quantum: 4, channel: 7 }, 'tap')
  engine.press({ ...a, id: 'extra', channel: 2 }, 'tap')
  expect(engine.snapshot().error).toBe('limit')
  expect(engine.snapshot().active).toHaveLength(7)
  engine.cancelRow()
  engine.press({ ...a, id: 'extra', channel: 2 }, 'tap')
  expect(engine.snapshot().active).toHaveLength(8)
  engine.panic()
  engine.configure({ sections: true })
  const page = newBank()
  page.pads[0] = { ...a, channel: 0, color: 0 }
  page.pads[8] = { ...a, channel: 0, id: 'second', color: 1 }
  page.rows[0] = 'Verse'
  page.rows[1] = 'Chorus'
  page.follow = { 0: { action: 'next', bars: 1 }, 1: { action: 'stop', bars: 1 } }
  engine.launchScene(() => page, 0)
  ctx.currentTime += 0.06
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scene: 'Verse', nextScene: 'Chorus', boundary: '2.1' })
  ctx.currentTime += 2
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scene: 'Chorus', stopping: [0] })
  ctx.currentTime += 2
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scheduled: false, active: [] })
  engine.launchScene(() => page, 0)
  ctx.currentTime += 0.06
  engine.trackStatus(0)
  engine.cancelRow()
  ctx.currentTime += 3
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scheduled: false, scene: 'Verse' })
  engine.panic()
  page.pads[8] = null
  engine.launchScene(() => page, 0)
  ctx.currentTime += 0.06
  engine.trackStatus(0)
  expect(engine.snapshot().nextScene).toBe('Chorus')
  ctx.currentTime += 2
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scene: 'Chorus', stopping: [0] })
  engine.panic()
  ctx.currentTime += 2
  engine.trackStatus(0)
  expect(engine.snapshot()).toMatchObject({ scheduled: false, active: [] })
  page.follow = { 0: { action: 'again', bars: 1 } }
  engine.launchScene(() => page, 0)
  ctx.currentTime += 0.06
  for (let i = 0; i < 50; i++) {
    engine.trackStatus(0)
    expect(engine.snapshot().boundary).toBe(i + 2 + '.1')
    ctx.currentTime += 2
  }
  engine.panic()
  engine.launch([b, { ...a, itemId: 'missing' }])
  expect(engine.snapshot().queued).toHaveLength(0)
  for (let i = 0; i < 100; i++) {
    engine.launch([a, b])
    ctx.currentTime += 2.01
    engine.launch([a])
    engine.panic()
    expect(engine.snapshot()).toMatchObject({ queued: [], active: [] })
  }
  expect(nodes.every((n) => n.stop.mock.calls.length === 1)).toBe(true)
})
