import { isPresentationMimeType } from '@renderer/lib/presentation-media'
import { getFileBlobRecord } from '@renderer/lib/file-explorer-db'
import {
  useMediaProjectionStore,
  invalidatePendingMediaProjectionActions
} from '@renderer/stores/media-projection'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { createProjectionAdapter, type ProjectionAdapter } from '@renderer/lib/projection-adapter'
import { isElectron } from '@renderer/lib/env'
import {
  createProjectionSessionCoordinator,
  type ProjectionRecoveryState,
  type ProjectionCoordinatorViewState,
  type ProjectionSessionCoordinator,
  type ReplayableProjectionChannel
} from '@renderer/lib/projection-session-coordinator'
import { useSettingsStore } from '@renderer/stores/settings'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { isPersonalRecordVisible } from '@renderer/stores/personal-sync'
import type { ProjectionVlcFailure } from '@shared/ipc-channels'
import type {
  ProjectionChannel,
  ProjectionContentChannel,
  ProjectionContentMessageTuple,
  ProjectionFailure,
  ProjectionOperationResult,
  ProjectionOwner,
  ProjectionPayload,
  ProjectionSessionSnapshot
} from '@shared/projection-messages'

export type {
  ProjectionContentMessageTuple as ContentMessageTuple,
  ProjectionOwner
} from '@shared/projection-messages'

interface ProjectOptions {
  autoOpen?: boolean
}

export interface ProjectionSessionSummary {
  owner: ProjectionOwner | null
  status: 'closed' | 'opening' | 'connected' | 'projecting' | 'failed'
  label: string | null
  isBlackout: boolean
  failure: ProjectionFailure | null
}

interface ProjectionContextValue {
  isProjectionOpen: boolean
  projectionReadyCount: number
  activeOwner: ProjectionOwner
  recovery: ProjectionRecoveryState
  vlcFailure: ProjectionVlcFailure | null
  sessionSummary: ProjectionSessionSummary
  claimProjection: (owner: ProjectionOwner, options?: { unblank?: boolean }) => void
  ensureProjectionOpen: () => Promise<ProjectionOperationResult>
  startProjection: (
    owner: ProjectionOwner,
    payloads?: ProjectionContentMessageTuple[]
  ) => Promise<ProjectionOperationResult>
  stopProjection: () => Promise<void>
  retryProjection: () => Promise<ProjectionOperationResult>
  closeProjection: () => Promise<void>
  blackoutProjection: (enabled: boolean) => Promise<void>
  getProjectionIntentRevision: () => number
  getProjectionSnapshot: () => ProjectionSessionSnapshot | null
  project: <C extends ProjectionContentChannel>(
    channel: C,
    data: ProjectionPayload<C>,
    options?: ProjectOptions
  ) => Promise<void>
  send: <C extends ProjectionChannel>(channel: C, data: ProjectionPayload<C>) => void
  on: <C extends ProjectionChannel>(
    channel: C,
    handler: (data: ProjectionPayload<C>) => void
  ) => () => void
}

const CLOSED_RECOVERY_STATE: ProjectionRecoveryState = {
  status: 'closed',
  generation: 0,
  failure: null
}

const CLOSED_VIEW_STATE: ProjectionCoordinatorViewState = {
  snapshot: null,
  recovery: CLOSED_RECOVERY_STATE,
  activeOwner: 'timer'
}

const ProjectionContext = createContext<ProjectionContextValue | null>(null)

function getProjectionUrl(generation: number, sessionId: string): string {
  const query = new URLSearchParams({ generation: String(generation), session: sessionId })
  return `${location.origin}${location.pathname}#/projection?${query}`
}

function getAdapter(
  ref: React.RefObject<ProjectionAdapter | null>,
  browserSessionId: string
): ProjectionAdapter {
  if (!ref.current) ref.current = createProjectionAdapter('main', browserSessionId)
  return ref.current
}

function getReadyVlcItemId(coordinator: ProjectionSessionCoordinator): string | null {
  const recovery = coordinator.getRecoveryState()
  const snapshot = coordinator.getSnapshot()
  const show = snapshot?.media.show
  return recovery.status === 'ready' &&
    snapshot?.owner === 'media' &&
    !snapshot.showDefault &&
    !snapshot.isBlackout &&
    show?.playbackMode === 'vlc-embedded'
    ? show.itemId
    : null
}

function usesRenderStatus(mimeType: string | undefined): boolean {
  return Boolean(
    mimeType?.startsWith('image/') ||
    mimeType?.startsWith('video/') ||
    mimeType?.startsWith('audio/') ||
    mimeType === 'application/pdf' ||
    isPresentationMimeType(mimeType)
  )
}

export function ProjectionProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [isProjectionOpen, setIsProjectionOpen] = useState(false)
  const [projectionReadyCount, setProjectionReadyCount] = useState(0)
  const [vlcFailure, setVlcFailure] = useState<ProjectionVlcFailure | null>(null)
  const projectionDisplayId = useSettingsStore((state) => state.projectionDisplayId)
  const [browserSessionId] = useState(() => crypto.randomUUID())
  const adapterRef = useRef<ProjectionAdapter | null>(null)
  const playbackFailureRevisionRef = useRef<number | null>(null)
  const coordinatorRef = useRef<ProjectionSessionCoordinator | null>(null)
  const projectionWindowRef = useRef<Window | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const missedPongs = useRef(0)
  const [unresponsive, setUnresponsive] = useState(false)
  const browserGenerationRef = useRef(0)
  const isProjectionOpenRef = useRef(false)

  const updateOpen = useCallback((open: boolean): void => {
    isProjectionOpenRef.current = open
    setIsProjectionOpen(open)
  }, [])

  const getCoordinator = useCallback((): ProjectionSessionCoordinator => {
    if (!coordinatorRef.current) {
      coordinatorRef.current = createProjectionSessionCoordinator((channel, data) => {
        getAdapter(adapterRef, browserSessionId).send(channel, data)
      })
    }
    return coordinatorRef.current
  }, [browserSessionId])

  const subscribeCoordinator = useCallback(
    (listener: () => void) => getCoordinator().subscribe(listener),
    [getCoordinator]
  )
  const readCoordinator = useCallback(
    () => coordinatorRef.current?.getViewState() ?? CLOSED_VIEW_STATE,
    []
  )
  const {
    recovery,
    activeOwner,
    snapshot: projectionSnapshot
  } = useSyncExternalStore(subscribeCoordinator, readCoordinator, readCoordinator)

  const stopPolling = useCallback((): void => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current)
    pollTimerRef.current = null
  }, [])

  const endBrowserSession = useCallback((): void => {
    getCoordinator().endSession()
    getAdapter(adapterRef, browserSessionId).setGeneration(0)
    projectionWindowRef.current = null
    updateOpen(false)
    stopPolling()
  }, [browserSessionId, getCoordinator, stopPolling, updateOpen])

  const startPolling = useCallback((): void => {
    if (pollTimerRef.current) return
    missedPongs.current = 0
    setUnresponsive(false)
    pollTimerRef.current = setInterval(() => {
      if (projectionWindowRef.current?.closed) return endBrowserSession()
      if (getCoordinator().getRecoveryState().status !== 'ready') return
      if (missedPongs.current++ >= 4) setUnresponsive(true)
      getAdapter(adapterRef, browserSessionId).send('__system:ping', null)
    }, 1000)
  }, [browserSessionId, endBrowserSession, getCoordinator])

  useEffect(() => {
    const adapter = getAdapter(adapterRef, browserSessionId)
    const coordinator = getCoordinator()
    const syncCoordinatorState = (): void => {
      const next = coordinator.getRecoveryState()
      const renderSnapshot = coordinator.getSnapshot()
      const show = renderSnapshot?.media.show
      const media = useMediaProjectionStore.getState()
      if (
        renderSnapshot?.owner === 'media' &&
        show &&
        usesRenderStatus(show.mimeType) &&
        show.contentRevision !== undefined
      ) {
        if (
          media.projectionRenderStatus?.contentRevision !== show.contentRevision ||
          media.projectionRenderStatus?.itemId !== show.itemId ||
          ((next.status === 'opening' || next.status === 'recovering') &&
            media.projectionRenderStatus?.status !== 'preparing')
        ) {
          useMediaProjectionStore.setState({
            projectionRenderStatus: {
              itemId: show.itemId,
              blobId: show.blobId,
              contentRevision: show.contentRevision,
              status: 'preparing'
            }
          })
        }
      } else if (media.projectionRenderStatus) {
        useMediaProjectionStore.setState({ projectionRenderStatus: null })
      }
      const failedShow = coordinator.getSnapshot()
      const nativeFailureCurrent =
        next.status === 'ready' &&
        failedShow?.owner === 'media' &&
        !failedShow.showDefault &&
        !failedShow.isBlackout &&
        failedShow.media.show?.contentRevision === playbackFailureRevisionRef.current
      const vlcItemId =
        getReadyVlcItemId(coordinator) ??
        (nativeFailureCurrent ? failedShow?.media.show?.itemId : null)
      setVlcFailure((failure) =>
        failure && (!vlcItemId || (failure.itemId && failure.itemId !== vlcItemId)) ? null : failure
      )
    }
    const unsubscribeCoordinator = coordinator.subscribe(syncCoordinatorState)
    const unsubscribeReady = adapter.on('__system:ready', (data) => {
      if (
        !isElectron() &&
        coordinator.getRecoveryState().status === 'ready' &&
        coordinator.getRecoveryState().generation === data.generation
      ) {
        coordinator.beginGeneration({
          generation: data.generation,
          status: 'opening',
          reason: 'reload'
        })
      }
      coordinator.ready(data.generation)
      setProjectionReadyCount((count) => count + 1)
    })
    const unsubscribeRenderStatus = adapter.on('file:render-status', (data) => {
      const snapshot = coordinator.getSnapshot()
      const show = snapshot?.media.show
      if (
        coordinator.getRecoveryState().status !== 'ready' ||
        snapshot?.showDefault ||
        snapshot?.isBlackout ||
        snapshot?.owner !== 'media' ||
        !usesRenderStatus(show?.mimeType) ||
        show?.itemId !== data.itemId ||
        show.blobId !== data.blobId ||
        show.contentRevision !== data.contentRevision ||
        useMediaProjectionStore.getState().isEnded
      )
        return
      useMediaProjectionStore.setState({ projectionRenderStatus: data })
    })
    const unsubscribePlayback = adapter.on('file:playback-state', (data) => {
      if (!coordinator.recordPlayback(adapter.getGeneration(), data)) return
      const state = useMediaProjectionStore.getState()
      if (state.currentItem()?.id !== data.itemId) return
      const current = state.typeStates.video
      const renderStatus = state.projectionRenderStatus
      if (
        renderStatus?.itemId === data.itemId &&
        renderStatus.contentRevision === data.contentRevision &&
        data.phase !== 'preparing' &&
        coordinator.getSnapshot()?.media.show?.playbackMode === 'vlc-embedded'
      )
        useMediaProjectionStore.setState({
          projectionRenderStatus: { ...renderStatus, status: 'ready', reason: undefined }
        })
      if (
        data.volume !== undefined &&
        Number.isFinite(data.volume) &&
        data.volume >= 0 &&
        data.volume <= 1
      )
        useMediaProjectionStore.setState({
          outputVolume: data.volume,
          ...(data.volume > 0 ? { lastAudibleVolume: data.volume } : {})
        })
      state.setTypeState('video', {
        phase: data.phase,
        preparationPhase: data.preparationPhase,
        hasStarted: (current?.hasStarted ?? false) || data.currentTime > 0 || data.isPlaying,
        isPlaying: data.isPlaying,
        isEnded: data.isEnded,
        currentTime: data.currentTime,
        duration: data.duration,
        seekable: data.seekable,
        volume: data.volume ?? current?.volume
      })
    })

    let active = true
    let attemptedRevision = 0
    let attemptedGeneration = 0
    const unsubscribePlaybackError = adapter.on('file:playback-error', (data) => {
      const generation = adapter.getGeneration()
      if (
        !coordinator.isCurrentVideo(generation, data) ||
        (attemptedRevision === data.contentRevision && attemptedGeneration === generation)
      )
        return
      attemptedRevision = data.contentRevision
      attemptedGeneration = generation
      coordinator.recordPlayback(generation, {
        itemId: data.itemId,
        blobId: data.blobId,
        contentRevision: data.contentRevision,
        phase: data.transport === 'play' ? 'playing' : 'paused',
        currentTime: data.currentTime,
        duration: data.duration,
        isPlaying: data.transport === 'play',
        isEnded: false,
        volume: data.volume
      })
      const show = coordinator.getSnapshot()!.media.show
      const mediaSnapshotId = useMediaProjectionStore.getState().snapshot?.id
      const isCurrent = (): boolean =>
        active &&
        adapter.getGeneration() === generation &&
        coordinator.isCurrentVideo(generation, data) &&
        coordinator.getSnapshot()?.media.show === show &&
        useMediaProjectionStore.getState().snapshot?.id === mediaSnapshotId &&
        (!mediaSnapshotId || !useMediaProjectionStore.getState().isEnded)
      const fail = (code: ProjectionVlcFailure['code'], message: string): void => {
        if (!isCurrent()) return
        playbackFailureRevisionRef.current = data.contentRevision
        setVlcFailure({ itemId: data.itemId, code, recoverable: false, message })
      }
      void (async () => {
        if (!isElectron()) {
          fail(
            'runtime-missing',
            'This video cannot play in the browser. Open HHC Presenter desktop or convert it to a supported MP4.'
          )
          return
        }
        try {
          const source = await getFileBlobRecord(data.blobId)
          if (!isCurrent()) return
          if (source?.storage !== 'native-fs') {
            fail(
              'media-open-failed',
              'Desktop playback requires a local copy. Download or import this video, then present it again.'
            )
            return
          }
          const exists = await window.api.nativeFs.exists(data.blobId)
          if (!isCurrent()) return
          if (!exists) {
            fail(
              'media-open-failed',
              'The local video source is missing. Import this video again before presenting it.'
            )
            return
          }
          const info = await window.api.projectionVlc.getInfo()
          if (!isCurrent()) return
          if (info.status !== 'ready') {
            fail(
              'runtime-missing',
              info.message ??
                'Desktop video playback is unavailable. Install the packaged HHC Presenter or convert this video to a supported MP4.'
            )
            return
          }
          if (
            mediaSnapshotId &&
            !useMediaProjectionStore
              .getState()
              .promoteVideoPlayback(mediaSnapshotId, data.itemId, data.blobId)
          )
            return
          playbackFailureRevisionRef.current = null
          coordinator.promoteVideo(generation, data)
        } catch {
          fail(
            'playback-failed',
            'Video recovery failed. Check the local video source or convert it to a supported MP4, then present it again.'
          )
        }
      })()
    })

    if (isElectron()) {
      void window.api.projection.check().then((state) => {
        if (!active) return
        updateOpen(state.exists)
        if (state.lifecycle.generation > 0) {
          adapter.setGeneration(state.lifecycle.generation)
          coordinator.beginGeneration(state.lifecycle)
        }
      })
      const unsubscribeLifecycle = window.api.projection.onProjectionLifecycle((event) => {
        if (event.generation > 0) adapter.setGeneration(event.generation)
        coordinator.beginGeneration(event)
        const open =
          event.status === 'opening' || event.status === 'ready' || event.status === 'recovering'
        updateOpen(open)
        if (event.status === 'closed') {
          coordinator.endSession()
          adapter.setGeneration(0)
        }
      })
      const unsubscribeVlcFailure = window.api.projectionVlc.onFailure((failure) => {
        const vlcItemId = getReadyVlcItemId(coordinator)
        if (!vlcItemId || (failure.itemId && failure.itemId !== vlcItemId)) return
        const status = useMediaProjectionStore.getState().projectionRenderStatus
        if (status?.itemId === vlcItemId)
          useMediaProjectionStore.setState({
            projectionRenderStatus: { ...status, status: 'failed', reason: 'decode-failed' }
          })
        setVlcFailure(failure)
      })
      const unsubscribeVlcStarted = window.api.projectionVlc.onStarted((generation, itemId) => {
        const state = coordinator.getRecoveryState()
        const snapshot = coordinator.getSnapshot()
        setVlcFailure((failure) =>
          generation === state.generation &&
          state.status === 'ready' &&
          snapshot?.owner === 'media' &&
          !snapshot.showDefault &&
          !snapshot.isBlackout &&
          snapshot.media.show?.itemId === itemId &&
          failure
            ? null
            : failure
        )
      })

      return () => {
        active = false
        unsubscribeLifecycle()
        unsubscribeVlcFailure()
        unsubscribeVlcStarted()
        unsubscribeReady()
        unsubscribePlayback()
        unsubscribeRenderStatus()
        unsubscribePlaybackError()
        unsubscribeCoordinator()
        coordinator.dispose()
        coordinatorRef.current = null
        adapter.dispose()
        adapterRef.current = null
      }
    }

    const unsubscribePong = adapter.on('__system:pong', () => {
      if (!projectionWindowRef.current) return
      missedPongs.current = 0
      setUnresponsive(false)
      updateOpen(true)
    })
    const unsubscribeClosed = adapter.on('__system:closed', endBrowserSession)
    const handleBeforeUnload = (): void => {
      adapter.send('__system:close', null)
      projectionWindowRef.current?.close()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    return () => {
      active = false
      unsubscribePlaybackError()
      unsubscribePong()
      unsubscribeClosed()
      unsubscribeReady()
      unsubscribePlayback()
      unsubscribeRenderStatus()
      unsubscribeCoordinator()
      stopPolling()
      window.removeEventListener('beforeunload', handleBeforeUnload)
      projectionWindowRef.current?.close()
      coordinator.dispose()
      coordinatorRef.current = null
      adapter.dispose()
      adapterRef.current = null
    }
  }, [browserSessionId, endBrowserSession, getCoordinator, stopPolling, updateOpen])

  const openBrowserProjection = useCallback(async (): Promise<ProjectionOperationResult> => {
    const coordinator = getCoordinator()
    const adapter = getAdapter(adapterRef, browserSessionId)
    if (projectionWindowRef.current && !projectionWindowRef.current.closed) {
      const generation = adapter.getGeneration()
      return coordinator.waitForReady(generation)
    }

    browserGenerationRef.current += 1
    const generation = browserGenerationRef.current
    adapter.setGeneration(generation)
    coordinator.beginGeneration({ generation, status: 'opening', reason: 'created' })
    const win = window.open(
      getProjectionUrl(generation, browserSessionId),
      `hhc-projection-${browserSessionId}`,
      `popup,width=${screen.availWidth},height=${screen.availHeight},left=0,top=0`
    )
    if (!win) {
      coordinator.fail(generation, 'popup-blocked')
      return { ok: false, generation, reason: 'popup-blocked' }
    }
    projectionWindowRef.current = win
    win.blur()
    window.focus()
    updateOpen(true)
    startPolling()
    return coordinator.waitForReady(generation)
  }, [browserSessionId, getCoordinator, startPolling, updateOpen])

  const openElectronProjection = useCallback(async (): Promise<ProjectionOperationResult> => {
    const coordinator = getCoordinator()
    const adapter = getAdapter(adapterRef, browserSessionId)
    const state = coordinator.getRecoveryState()
    if (state.status === 'ready') return { ok: true, generation: state.generation }

    const result =
      state.status === 'failed'
        ? await window.api.projection.retry()
        : await window.api.projection.ensure(projectionDisplayId)
    const generation = result.generation
    if (generation <= 0) {
      coordinator.fail(state.generation, 'ready-timeout')
      return { ok: false, generation: state.generation, reason: 'ready-timeout' }
    }
    adapter.setGeneration(generation)
    coordinator.beginGeneration({ generation, status: 'opening', reason: 'created' })
    updateOpen(true)
    return coordinator.waitForReady(generation)
  }, [browserSessionId, getCoordinator, projectionDisplayId, updateOpen])

  const openProjection = useCallback(async (): Promise<ProjectionOperationResult> => {
    return isElectron() ? openElectronProjection() : openBrowserProjection()
  }, [openBrowserProjection, openElectronProjection])

  const retryProjection = useCallback(async (): Promise<ProjectionOperationResult> => {
    if (!isElectron()) {
      projectionWindowRef.current = null
      return openBrowserProjection()
    }
    const coordinator = getCoordinator()
    const state = coordinator.getRecoveryState()
    const snapshot = coordinator.getSnapshot()
    if (
      vlcFailure &&
      state.status === 'ready' &&
      snapshot?.owner === 'media' &&
      !snapshot.showDefault &&
      !snapshot.isBlackout &&
      snapshot.media.show &&
      (!vlcFailure.itemId || snapshot.media.show.itemId === vlcFailure.itemId)
    ) {
      coordinator.replay(state.generation)
      return { ok: true, generation: state.generation }
    }
    const result = await window.api.projection.retry()
    if (!result.retried || result.generation <= 0) {
      return {
        ok: false,
        generation: state.generation,
        reason: state.failure?.reason ?? 'ready-timeout'
      }
    }
    getAdapter(adapterRef, browserSessionId).setGeneration(result.generation)
    coordinator.beginGeneration({
      generation: result.generation,
      status: 'opening',
      reason: 'created'
    })
    updateOpen(true)
    return coordinator.waitForReady(result.generation)
  }, [browserSessionId, getCoordinator, openBrowserProjection, updateOpen, vlcFailure])

  const closeProjection = useCallback(async (): Promise<void> => {
    const coordinator = getCoordinator()
    const adapter = getAdapter(adapterRef, browserSessionId)
    invalidatePendingMediaProjectionActions()
    coordinator.invalidateIntent()
    if (isElectron()) {
      await window.api.projection.close()
    } else {
      adapter.send('__system:close', null)
      projectionWindowRef.current?.close()
      projectionWindowRef.current = null
      stopPolling()
    }
    coordinator.endSession()
    adapter.setGeneration(0)
    updateOpen(false)
  }, [browserSessionId, getCoordinator, stopPolling, updateOpen])

  useEffect(
    () =>
      useFileExplorerStore.subscribe((_state, previous) => {
        const itemId = getCoordinator().getSnapshot()?.media.show?.itemId
        const item = itemId ? previous.items[itemId] : undefined
        if (item && !isPersonalRecordVisible(item)) {
          getCoordinator().endSession()
          void closeProjection().catch(() => undefined)
        }
      }),
    [closeProjection, getCoordinator]
  )

  const claimProjection = useCallback(
    (owner: ProjectionOwner, options?: { unblank?: boolean }): void => {
      invalidatePendingMediaProjectionActions()
      getCoordinator().claim(owner, options?.unblank)
    },
    [getCoordinator]
  )

  const blackoutProjection = useCallback(
    async (enabled: boolean): Promise<void> => {
      if (enabled) await window.api?.projectionVlc?.stop?.({ force: true }).catch(() => {})
      getCoordinator().blackout(enabled)
    },
    [getCoordinator]
  )

  const getProjectionIntentRevision = useCallback(
    (): number => getCoordinator().getIntentRevision(),
    [getCoordinator]
  )

  const getProjectionSnapshot = useCallback(
    (): ProjectionSessionSnapshot | null => getCoordinator().getSnapshot(),
    [getCoordinator]
  )

  const startProjection = useCallback(
    async (
      owner: ProjectionOwner,
      payloads: ProjectionContentMessageTuple[] = []
    ): Promise<ProjectionOperationResult> => {
      const coordinator = getCoordinator()
      invalidatePendingMediaProjectionActions()
      coordinator.startSession(owner, payloads)

      let result: ProjectionOperationResult
      if (coordinator.getRecoveryState().status === 'ready') {
        result = {
          ok: true,
          generation: coordinator.getRecoveryState().generation
        }
      } else {
        result = await openProjection()
      }
      return result
    },
    [getCoordinator, openProjection]
  )

  const stopProjection = useCallback(async (): Promise<void> => {
    invalidatePendingMediaProjectionActions()
    const coordinator = getCoordinator()
    coordinator.invalidateIntent()
    const intentRevision = coordinator.getIntentRevision()
    await window.api?.projectionVlc?.stop?.({ force: true }).catch(() => {})
    if (coordinator.getIntentRevision() !== intentRevision) return
    await closeProjection()
  }, [closeProjection, getCoordinator])

  const send = useCallback(
    <C extends ProjectionChannel>(channel: C, data: ProjectionPayload<C>): void => {
      const coordinator = getCoordinator()
      if (channel === 'camera:signal' || channel === 'camera:ready') {
        getAdapter(adapterRef, browserSessionId).send(channel, data)
      } else if (channel === 'file:playback-state') {
        coordinator.recordPlayback(
          getAdapter(adapterRef, browserSessionId).getGeneration(),
          data as ProjectionPayload<'file:playback-state'>
        )
      } else if (channel === 'file:playback-error') {
        return
      } else if (channel === 'file:end') {
        coordinator.sendOneShot('file:end', null)
      } else if (!channel.startsWith('__system:')) {
        coordinator.project(
          channel as ReplayableProjectionChannel,
          data as ProjectionPayload<ReplayableProjectionChannel>
        )
      } else {
        getAdapter(adapterRef, browserSessionId).send(channel, data)
      }
    },
    [browserSessionId, getCoordinator]
  )

  const project = useCallback(
    async <C extends ProjectionContentChannel>(
      channel: C,
      data: ProjectionPayload<C>,
      options?: ProjectOptions
    ): Promise<void> => {
      const coordinator = getCoordinator()
      if (channel === 'file:end') {
        coordinator.sendOneShot('file:end', null)
      } else {
        coordinator.project(
          channel as ReplayableProjectionChannel,
          data as ProjectionPayload<ReplayableProjectionChannel>
        )
      }
      if (options?.autoOpen && !isProjectionOpenRef.current) await openProjection()
    },
    [getCoordinator, openProjection]
  )

  const on = useCallback(
    <C extends ProjectionChannel>(
      channel: C,
      handler: (data: ProjectionPayload<C>) => void
    ): (() => void) => getAdapter(adapterRef, browserSessionId).on(channel, handler),
    [browserSessionId]
  )

  const sessionSummary = useMemo<ProjectionSessionSummary>(() => {
    const status: ProjectionSessionSummary['status'] =
      recovery.status === 'failed'
        ? 'failed'
        : recovery.status === 'opening' || recovery.status === 'recovering'
          ? 'opening'
          : recovery.status === 'ready' && isProjectionOpen
            ? !unresponsive && projectionSnapshot && !projectionSnapshot.isBlackout
              ? 'projecting'
              : 'connected'
            : 'closed'

    return {
      owner: projectionSnapshot?.owner ?? null,
      status,
      label: projectionSnapshot?.media.show?.fileName ?? null,
      isBlackout: projectionSnapshot?.isBlackout ?? false,
      failure: recovery.failure
    }
  }, [isProjectionOpen, projectionSnapshot, recovery, unresponsive])

  const contextValue = useMemo(
    () => ({
      isProjectionOpen,
      projectionReadyCount,
      activeOwner,
      recovery,
      vlcFailure,
      sessionSummary,
      claimProjection,
      ensureProjectionOpen: openProjection,
      startProjection,
      stopProjection,
      retryProjection,
      closeProjection,
      blackoutProjection,
      getProjectionIntentRevision,
      getProjectionSnapshot,
      project,
      send,
      on
    }),
    [
      isProjectionOpen,
      projectionReadyCount,
      activeOwner,
      recovery,
      vlcFailure,
      sessionSummary,
      claimProjection,
      openProjection,
      startProjection,
      stopProjection,
      retryProjection,
      closeProjection,
      blackoutProjection,
      getProjectionIntentRevision,
      getProjectionSnapshot,
      project,
      send,
      on
    ]
  )

  return <ProjectionContext.Provider value={contextValue}>{children}</ProjectionContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useProjection(): ProjectionContextValue {
  const context = useContext(ProjectionContext)
  if (!context) throw new Error('useProjection must be used within a ProjectionProvider')
  return context
}
