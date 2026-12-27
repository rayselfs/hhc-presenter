import { isFilePlaybackError } from '@shared/projection-messages'
import type {
  ProjectionChannel,
  ProjectionContentMessageTuple,
  ProjectionFailure,
  ProjectionLifecycleEvent,
  ProjectionLifecycleStatus,
  ProjectionOperationResult,
  ProjectionOwner,
  ProjectionPendingFileControls,
  ProjectionPayload,
  ProjectionSessionSnapshot
} from '@shared/projection-messages'

export type ReplayableProjectionChannel = Exclude<
  ProjectionChannel,
  | `__system:${string}`
  | 'file:playback-state'
  | 'file:playback-error'
  | 'file:render-status'
  | 'file:end'
  | 'camera:signal'
  | 'camera:ready'
>

export interface ProjectionRecoveryState {
  status: ProjectionLifecycleStatus
  generation: number
  failure: ProjectionFailure | null
}

export type ProjectionCoordinatorSend = <C extends ProjectionChannel>(
  channel: C,
  data: ProjectionPayload<C>
) => void

export interface ProjectionCoordinatorViewState {
  snapshot: ProjectionSessionSnapshot | null
  recovery: ProjectionRecoveryState
  activeOwner: ProjectionOwner
}

export interface ProjectionSessionCoordinator {
  startSession(owner: ProjectionOwner, payloads: ProjectionContentMessageTuple[]): void
  claim(owner: ProjectionOwner, unblank?: boolean): void
  blank(showDefault: boolean): void
  blackout(enabled: boolean): void
  project<C extends ReplayableProjectionChannel>(channel: C, data: ProjectionPayload<C>): void
  sendOneShot<C extends 'file:end'>(channel: C, data: ProjectionPayload<C>): void
  recordPlayback(generation: number, data: ProjectionPayload<'file:playback-state'>): boolean
  isCurrentVideo(generation: number, data: ProjectionPayload<'file:playback-error'>): boolean
  promoteVideo(generation: number, data: ProjectionPayload<'file:playback-error'>): boolean
  replay(generation: number): void
  beginGeneration(event: ProjectionLifecycleEvent): void
  ready(generation: number): void
  fail(generation: number, reason: ProjectionFailure['reason']): void
  waitForReady(generation: number): Promise<ProjectionOperationResult>
  endSession(): void
  getIntentRevision(): number
  invalidateIntent(): void
  getViewState(): ProjectionCoordinatorViewState
  getSnapshot(): ProjectionSessionSnapshot | null
  getRecoveryState(): ProjectionRecoveryState
  subscribe(listener: () => void): () => void
  dispose(): void
}

const DEFAULT_MEDIA_REPLAY_STATE = {
  positionSeconds: 0,
  durationSeconds: 0,
  isPlaying: false,
  isEnded: false,
  playlistEnded: false,
  volume: 1,
  playbackRate: 1,
  pdfPage: 1,
  pdfScroll: 0,
  pdfViewMode: 'single' as const,
  zoom: 1,
  pan: { x: 0, y: 0 }
}

function createEmptySnapshot(owner: ProjectionOwner): ProjectionSessionSnapshot {
  return {
    owner,
    showDefault: false,
    isBlackout: false,
    timer: {
      tick: null,
      stopwatch: null,
      overtimeMessage: null,
      timezone: null,
      ringColor: null
    },
    bible: {
      chapter: null,
      settings: null
    },
    media: {
      show: null,
      state: null
    }
  }
}

function reduceFileControl(
  snapshot: ProjectionSessionSnapshot,
  data: ProjectionPayload<'file:control'>
): ProjectionSessionSnapshot {
  const current = snapshot.media.state
  if (!current) return snapshot
  if ('itemId' in data && data.itemId !== undefined && data.itemId !== current.itemId) {
    return snapshot
  }

  let state = current
  switch (data.action) {
    case 'play':
    case 'pause':
    case 'seek':
    case 'volume':
      return snapshot
    case 'pdfPage':
      state = { ...current, pdfPage: data.value }
      break
    case 'pdfScroll':
      state = { ...current, pdfScroll: data.value }
      break
    case 'pdfViewMode':
      state = { ...current, pdfViewMode: data.value }
      break
    case 'zoom':
      state = { ...current, zoom: data.value }
      break
    case 'pan':
      state = { ...current, pan: { ...data.value } }
      break
  }

  return {
    ...snapshot,
    media: {
      ...snapshot.media,
      state
    }
  }
}

function reduceReplayableMessage(
  snapshot: ProjectionSessionSnapshot,
  channel: ReplayableProjectionChannel,
  data: ProjectionPayload<ReplayableProjectionChannel>
): ProjectionSessionSnapshot {
  switch (channel) {
    case 'timer:tick':
      return {
        ...snapshot,
        timer: { ...snapshot.timer, tick: data as ProjectionPayload<'timer:tick'> }
      }
    case 'timer:stopwatch':
      return {
        ...snapshot,
        timer: {
          ...snapshot.timer,
          stopwatch: data as ProjectionPayload<'timer:stopwatch'>
        }
      }
    case 'timer:overtime-message':
      return {
        ...snapshot,
        timer: {
          ...snapshot.timer,
          overtimeMessage: data as ProjectionPayload<'timer:overtime-message'>
        }
      }
    case 'settings:timezone':
      return {
        ...snapshot,
        timer: {
          ...snapshot.timer,
          timezone: data as ProjectionPayload<'settings:timezone'>
        }
      }
    case 'settings:timer-ring-color':
      return {
        ...snapshot,
        timer: {
          ...snapshot.timer,
          ringColor: data as ProjectionPayload<'settings:timer-ring-color'>
        }
      }
    case 'bible:chapter':
      return {
        ...snapshot,
        bible: {
          ...snapshot.bible,
          chapter: data as ProjectionPayload<'bible:chapter'>
        }
      }
    case 'bible:settings':
      return {
        ...snapshot,
        bible: {
          ...snapshot.bible,
          settings: data as ProjectionPayload<'bible:settings'>
        }
      }
    case 'file:show': {
      const show = data as ProjectionPayload<'file:show'>
      const replayState =
        snapshot.media.state?.itemId === show.itemId
          ? { ...snapshot.media.state, playlistEnded: false }
          : {
              itemId: show.itemId,
              ...DEFAULT_MEDIA_REPLAY_STATE,
              volume: show.initialVolume ?? DEFAULT_MEDIA_REPLAY_STATE.volume,
              pan: { ...DEFAULT_MEDIA_REPLAY_STATE.pan }
            }
      return {
        ...snapshot,
        media: {
          show,
          state: show.pdf
            ? {
                ...replayState,
                pdfPage: show.pdf.page,
                pdfScroll: show.pdf.scroll,
                pdfViewMode: show.pdf.viewMode
              }
            : replayState
        }
      }
    }
    case 'file:control':
      return reduceFileControl(snapshot, data as ProjectionPayload<'file:control'>)
    case 'bulletin:view':
      return { ...snapshot, bulletin: data as ProjectionPayload<'bulletin:view'> }
    case 'bulletin:scroll': {
      const scroll = data as ProjectionPayload<'bulletin:scroll'>
      return snapshot.bulletin?.page.id === scroll.pageId
        ? { ...snapshot, bulletin: { ...snapshot.bulletin, position: scroll.position } }
        : snapshot
    }
    case 'camera:state':
      return { ...snapshot, camera: data as ProjectionPayload<'camera:state'> }
    case 'timer:sync':
      return snapshot
  }
}

function endMediaSnapshot(snapshot: ProjectionSessionSnapshot): ProjectionSessionSnapshot {
  if (!snapshot.media.state) return snapshot
  return {
    ...snapshot,
    media: {
      ...snapshot.media,
      state: { ...snapshot.media.state, playlistEnded: true, isPlaying: false }
    }
  }
}

function reducePlaybackState(
  snapshot: ProjectionSessionSnapshot,
  data: ProjectionPayload<'file:playback-state'>
): ProjectionSessionSnapshot {
  if (
    !snapshot.media.state ||
    snapshot.media.state.itemId !== data.itemId ||
    (snapshot.media.show?.contentRevision !== undefined &&
      (snapshot.media.show.blobId !== data.blobId ||
        snapshot.media.show.contentRevision !== data.contentRevision)) ||
    snapshot.media.state.playlistEnded
  )
    return snapshot
  return {
    ...snapshot,
    media: {
      ...snapshot.media,
      state: {
        ...snapshot.media.state,
        positionSeconds: data.currentTime,
        durationSeconds: data.duration,
        isPlaying: data.isPlaying,
        isEnded: data.isEnded,
        playbackRate: data.playbackRate ?? snapshot.media.state.playbackRate ?? 1,
        seekable: data.seekable,
        volume: data.volume ?? snapshot.media.state.volume
      }
    }
  }
}

export function createProjectionSessionCoordinator(
  send: ProjectionCoordinatorSend,
  readyTimeoutMs = 5000
): ProjectionSessionCoordinator {
  let snapshot: ProjectionSessionSnapshot | null = null
  let recovery: ProjectionRecoveryState = {
    status: 'closed',
    generation: 0,
    failure: null
  }
  let viewState: ProjectionCoordinatorViewState = { snapshot, recovery, activeOwner: 'timer' }
  let intentRevision = 0
  let contentRevision = 0
  let replayedGeneration = 0
  let pendingFileControls: ProjectionPendingFileControls | null = null
  let seekDeadline = 0
  let disposed = false
  let readyTimer: ReturnType<typeof setTimeout> | null = null
  let waiter: {
    generation: number
    promise: Promise<ProjectionOperationResult>
    resolve: (result: ProjectionOperationResult) => void
  } | null = null
  const listeners = new Set<() => void>()

  const sendReplay = (generation: number): void => {
    if (!snapshot) return
    if (pendingFileControls?.seekSeconds !== undefined && performance.now() >= seekDeadline) {
      delete pendingFileControls.seekSeconds
      if (pendingFileControls.volume === undefined && !pendingFileControls.transport)
        pendingFileControls = null
    }
    send('__system:replay', {
      generation,
      snapshot,
      ...(pendingFileControls ? { pendingFileControls: { ...pendingFileControls } } : {})
    })
  }

  const notify = (): void => {
    if (disposed) return
    viewState = { snapshot, recovery, activeOwner: snapshot?.owner ?? viewState.activeOwner }
    for (const listener of listeners) listener()
  }

  const clearReadyTimer = (): void => {
    if (readyTimer !== null) {
      clearTimeout(readyTimer)
      readyTimer = null
    }
  }

  const resolveWaiter = (result: ProjectionOperationResult): void => {
    clearReadyTimer()
    const current = waiter
    waiter = null
    current?.resolve(result)
  }

  const scheduleReadyTimeout = (): void => {
    clearReadyTimer()
    if (!waiter || disposed) return
    const generation = waiter.generation
    readyTimer = setTimeout(() => {
      if (!waiter || waiter.generation !== generation || disposed) return
      api.fail(generation, 'ready-timeout')
    }, readyTimeoutMs)
  }

  const api: ProjectionSessionCoordinator = {
    startSession(owner, payloads) {
      intentRevision += 1
      snapshot = createEmptySnapshot(owner)
      pendingFileControls = null
      for (const [channel, original] of payloads) {
        const data =
          channel === 'file:show' ? { ...original, contentRevision: ++contentRevision } : original
        if (channel === 'file:end') {
          snapshot = endMediaSnapshot(snapshot)
          continue
        }
        snapshot = reduceReplayableMessage(
          snapshot,
          channel,
          data as ProjectionPayload<ReplayableProjectionChannel>
        )
      }
      if (recovery.status === 'ready' && recovery.generation > 0) {
        sendReplay(recovery.generation)
      }
      notify()
    },

    claim(owner, unblank = false) {
      intentRevision += 1
      if (!snapshot) snapshot = createEmptySnapshot(owner)
      const ownerChanged = snapshot.owner !== owner
      if (ownerChanged && snapshot.media.show) {
        snapshot = {
          ...snapshot,
          media: {
            ...snapshot.media,
            show: {
              ...snapshot.media.show,
              contentRevision: ++contentRevision
            }
          }
        }
      }
      snapshot = {
        ...snapshot,
        owner,
        ...(ownerChanged && snapshot.bulletin ? { bulletin: null } : {}),
        showDefault: unblank ? false : snapshot.showDefault,
        isBlackout: unblank ? false : snapshot.isBlackout
      }
      if (recovery.status === 'ready') {
        send('__system:active-owner', { owner })
        if (ownerChanged && owner === 'media') sendReplay(recovery.generation)
        if (unblank) {
          send('__system:blank', { showDefault: false })
          send('__system:blackout', { enabled: false })
        }
      }
      notify()
    },

    blank(showDefault) {
      if (!snapshot) return
      const wasBlank = snapshot.showDefault
      snapshot = { ...snapshot, showDefault }
      if (recovery.status === 'ready') {
        send('__system:blank', { showDefault })
        if (wasBlank && !showDefault) {
          sendReplay(recovery.generation)
        }
      }
      notify()
    },

    blackout(enabled) {
      if (!snapshot) return
      const wasBlackout = snapshot.isBlackout
      snapshot = { ...snapshot, isBlackout: enabled }
      if (recovery.status === 'ready') {
        send('__system:blackout', { enabled })
        if (wasBlackout && !enabled) {
          sendReplay(recovery.generation)
        }
      }
      notify()
    },

    project(channel, data) {
      if (!snapshot) return
      if (channel.startsWith('bulletin:') && snapshot.owner !== 'bulletin') return
      if (channel === 'file:control' && snapshot.media.state?.playlistEnded) return
      if (channel === 'file:show') {
        data = { ...data, contentRevision: ++contentRevision }
      }
      if (channel === 'file:show') {
        const show = data as ProjectionPayload<'file:show'>
        if (pendingFileControls?.itemId !== show.itemId) pendingFileControls = null
      }
      if (channel === 'file:control') {
        const control = data as ProjectionPayload<'file:control'>
        const itemId = snapshot.media.state?.itemId
        const controlItemId = 'itemId' in control ? control.itemId : undefined
        if (itemId && (controlItemId === undefined || controlItemId === itemId)) {
          const pending = pendingFileControls?.itemId === itemId ? pendingFileControls : { itemId }
          switch (control.action) {
            case 'play':
              pendingFileControls = { ...pending, transport: 'play' }
              break
            case 'pause':
              pendingFileControls = { ...pending, transport: 'pause' }
              break
            case 'seek':
              seekDeadline = performance.now() + 3000
              pendingFileControls = { ...pending, seekSeconds: control.value }
              break
            case 'volume':
              pendingFileControls = { ...pending, volume: control.value }
              break
          }
        }
      }
      snapshot = reduceReplayableMessage(
        snapshot,
        channel,
        data as ProjectionPayload<ReplayableProjectionChannel>
      )
      if (recovery.status === 'ready' && (channel !== 'timer:tick' || snapshot.owner === 'timer'))
        send(channel, data)
      notify()
    },

    sendOneShot(channel, data) {
      if (channel === 'file:end') {
        if (snapshot) snapshot = endMediaSnapshot(snapshot)
        pendingFileControls = null
      }
      if (recovery.status === 'ready') {
        send(channel, data)
        // The file child may not have subscribed when the playlist ends.
        sendReplay(recovery.generation)
      }
      notify()
    },

    recordPlayback(generation, data) {
      if (generation !== recovery.generation || !snapshot) return false
      const next = reducePlaybackState(snapshot, data)
      if (next === snapshot) return false
      snapshot = next
      if (pendingFileControls?.itemId === data.itemId) {
        const pending = { ...pendingFileControls }
        if (
          data.seekable === false ||
          (pending.seekSeconds !== undefined &&
            Math.abs(data.currentTime - pending.seekSeconds) <= 1)
        ) {
          delete pending.seekSeconds
        }
        if (
          pending.volume !== undefined &&
          data.volume !== undefined &&
          Math.abs(data.volume - pending.volume) <= 0.01
        ) {
          delete pending.volume
        }
        if (
          (pending.transport === 'play' && data.isPlaying) ||
          (pending.transport === 'pause' && !data.isPlaying)
        ) {
          delete pending.transport
        }
        pendingFileControls =
          data.isEnded ||
          (pending.seekSeconds === undefined &&
            pending.volume === undefined &&
            pending.transport === undefined)
            ? null
            : pending
      }
      notify()
      return true
    },

    isCurrentVideo(generation, data) {
      const show = snapshot?.media.show
      return (
        isFilePlaybackError(data) &&
        (data.errorCode === 3 || data.errorCode === 4) &&
        recovery.status === 'ready' &&
        recovery.generation === generation &&
        snapshot?.owner === 'media' &&
        !snapshot.media.state?.playlistEnded &&
        !snapshot.showDefault &&
        !snapshot.isBlackout &&
        show?.itemId === data.itemId &&
        show.blobId === data.blobId &&
        show.contentRevision === data.contentRevision &&
        show.playbackMode !== 'vlc-embedded' &&
        show.mimeType.startsWith('video/')
      )
    },

    promoteVideo(generation, data) {
      if (!api.isCurrentVideo(generation, data) || !snapshot?.media.show || !snapshot.media.state)
        return false
      snapshot = {
        ...snapshot,
        media: {
          ...snapshot.media,
          show: { ...snapshot.media.show, playbackMode: 'vlc-embedded', playbackVariant: 'source' }
        }
      }
      sendReplay(generation)
      notify()
      return true
    },

    replay(generation) {
      if (generation !== recovery.generation || recovery.status !== 'ready') return
      sendReplay(generation)
    },

    beginGeneration(event) {
      if (!Number.isSafeInteger(event.generation) || event.generation <= 0) return
      if (event.generation < recovery.generation) return
      if (event.status === 'ready') {
        if (event.generation === recovery.generation && recovery.status === 'ready') return
        recovery = {
          status: 'opening',
          generation: event.generation,
          failure: null
        }
        api.ready(event.generation)
        return
      }

      if (
        event.generation === recovery.generation &&
        (event.status === 'opening' || event.status === 'recovering')
      ) {
        replayedGeneration = 0
      }
      recovery = {
        status: event.status,
        generation: event.generation,
        failure:
          event.status === 'failed' && event.reason === 'renderer-crash'
            ? { generation: event.generation, reason: 'renderer-crash' }
            : null
      }
      if (waiter && event.generation !== waiter.generation) {
        waiter.generation = event.generation
        scheduleReadyTimeout()
      }
      if (event.status === 'failed' && recovery.failure) {
        resolveWaiter({
          ok: false,
          generation: event.generation,
          reason: recovery.failure.reason
        })
      }
      notify()
    },

    ready(generation) {
      if (
        disposed ||
        generation !== recovery.generation ||
        generation <= 0 ||
        recovery.status === 'failed' ||
        replayedGeneration === generation
      ) {
        return
      }
      recovery = { status: 'ready', generation, failure: null }
      replayedGeneration = generation
      if (snapshot) {
        sendReplay(generation)
      }
      resolveWaiter({ ok: true, generation })
      notify()
    },

    fail(generation, reason) {
      if (disposed || generation !== recovery.generation || generation <= 0) return
      recovery = {
        status: 'failed',
        generation,
        failure: { generation, reason }
      }
      resolveWaiter({ ok: false, generation, reason })
      notify()
    },

    waitForReady(generation) {
      if (recovery.status === 'ready' && generation === recovery.generation) {
        return Promise.resolve({ ok: true, generation })
      }
      if (recovery.status === 'failed' && generation === recovery.generation && recovery.failure) {
        return Promise.resolve({
          ok: false,
          generation,
          reason: recovery.failure.reason
        })
      }
      if (waiter) return waiter.promise

      let resolvePromise: (result: ProjectionOperationResult) => void = () => undefined
      const promise = new Promise<ProjectionOperationResult>((resolve) => {
        resolvePromise = resolve
      })
      waiter = {
        generation,
        promise,
        resolve: resolvePromise
      }
      scheduleReadyTimeout()
      return promise
    },

    endSession() {
      intentRevision += 1
      const generation = recovery.generation
      snapshot = null
      pendingFileControls = null
      replayedGeneration = 0
      recovery = { status: 'closed', generation: 0, failure: null }
      if (waiter) {
        resolveWaiter({ ok: false, generation, reason: 'ready-timeout' })
      }
      notify()
    },

    getIntentRevision() {
      return intentRevision
    },

    invalidateIntent() {
      intentRevision += 1
    },

    getSnapshot() {
      return snapshot
    },

    getViewState() {
      return viewState
    },

    getRecoveryState() {
      return recovery
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    dispose() {
      if (disposed) return
      const generation = recovery.generation
      disposed = true
      clearReadyTimer()
      const current = waiter
      waiter = null
      current?.resolve({ ok: false, generation, reason: 'ready-timeout' })
      listeners.clear()
    }
  }

  return api
}
