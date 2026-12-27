import { toast } from '@heroui/react/toast'
import i18n from '@renderer/i18n'
import { releaseHhcBrowserLease } from './hhc-content-lease'
import type { FileItemRecord } from '@shared/types/folder'
import { watchHhcSourceDeadline } from '@shared/hhc-assets'
import { useCallback, useEffect, useRef } from 'react'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { usePresentationSessionRegistry } from '@renderer/contexts/PresentationSessionRegistryContext'
import {
  useMediaProjectionStore,
  type MediaProjectionStore
} from '@renderer/stores/media-projection'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { isElectron } from '@renderer/lib/env'
import type { HhcLineCloudAuth } from '@renderer/lib/cloud-provider'
import {
  buildEditableSlideProjectionPayload,
  buildFileProjectionPayload,
  buildFileProjectionPayloadWithEditableSlide
} from '@renderer/lib/media-projection-payload'
import {
  canAccessPresentation,
  isLinePresentation,
  isEditablePresentationMimeType,
  isPresentationMimeType
} from '@renderer/lib/presentation-media'
import type { HhcLinePresentationSource } from './hhc-line-connect'
import type { PresentationSnapshotEntry } from './presentation-readiness'
import { getFileSource, openFileExplorerDB } from './file-explorer-db'
import {
  registerMediaProjectionPreflight,
  registerMediaSourcePreflight
} from '@renderer/lib/media-projection-preflight'
import type { EditablePresentationDocument } from '@renderer/lib/editable-presentation'
import type { PresentationEditorSession } from '@renderer/lib/presentation-editor-session'

function playlistContentChanged(
  prev: { id: string; mimeType: string; name: string }[],
  next: { id: string; mimeType: string; name: string }[]
): boolean {
  if (prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i++) {
    const p = prev[i]
    const n = next[i]
    if (p.id !== n.id || p.mimeType !== n.mimeType || p.name !== n.name) return true
  }
  return false
}

export interface HhcProjectionAccessRevoked {
  providerConnectionId: string
  remoteItemId: string
}

interface MediaProjectionSyncOptions {
  auth?: HhcLineCloudAuth
  onAccessRevoked?: (scope: HhcProjectionAccessRevoked) => void | Promise<void>
}

const RENEWAL_LEAD_MS = 30_000
const RENEWAL_RETRY_MS = 5_000

export function useMediaProjectionSync(options: MediaProjectionSyncOptions = {}): void {
  const {
    project,
    startProjection,
    stopProjection,
    retryProjection,
    vlcFailure,
    activeOwner,
    getProjectionIntentRevision,
    getProjectionSnapshot
  } = useProjection()
  const registry = usePresentationSessionRegistry()
  const projectSequenceRef = useRef(0)
  const pendingStartIntent = useRef<number | null>(null)
  const editableOwnershipRef = useRef(
    new Map<
      string,
      | {
          kind: 'session'
          session: PresentationEditorSession
          document: EditablePresentationDocument
        }
      | { kind: 'none' }
    >()
  )
  const didInitializeRef = useRef(false)
  const renewalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const projectCurrentItemRef = useRef<
    (
      state: MediaProjectionStore,
      startSession?: boolean,
      forceRemoteSource?: boolean
    ) => Promise<void>
  >(async () => undefined)
  const activeRemoteRef = useRef<{
    itemId: string
    providerConnectionId: string
    remoteItemId: string
    rootRemoteFolderId: string
    leaseId?: string
    browserLeaseUrl?: string
  } | null>(null)
  const { auth, onAccessRevoked } = options
  const sessionUserId = auth?.getSession()?.userId ?? null

  const canPresent = useCallback(
    (item: FileItemRecord): boolean => {
      const userId = auth?.getSession()?.userId
      const catalog = useFileExplorerStore.getState()
      return canAccessPresentation(item, userId, catalog)
    },
    [auth]
  )
  useEffect(
    () =>
      registerMediaProjectionPreflight(async (items) => {
        const nextOwnership = new Map(editableOwnershipRef.current)
        nextOwnership.clear()
        const ownedDocuments: Array<{
          itemId: string
          session: PresentationEditorSession
          document: EditablePresentationDocument
        }> = []
        const ownedWithoutSession: string[] = []
        for (const item of items) {
          if (!canPresent(item)) return false
          if (!isEditablePresentationMimeType(item.mimeType)) continue
          const session = registry.get(item.id)
          if (!session) {
            nextOwnership.set(item.id, { kind: 'none' })
            ownedWithoutSession.push(item.id)
            continue
          }
          const snapshot = session.getSnapshot()
          let document = snapshot.history.present
          if (
            !registry.hasPendingEditorWork?.(item.id) &&
            snapshot.draftKind === null &&
            snapshot.save?.status === 'saved'
          ) {
            nextOwnership.set(item.id, { kind: 'session', session, document })
            ownedDocuments.push({ itemId: item.id, session, document })
            continue
          }
          try {
            const finalized = await registry.finalizeAndFlush(item.id)
            if (!finalized) return false
            if (registry.get(item.id) !== session) {
              return { status: 'ready' as const, validate: () => false }
            }
            document = finalized
          } catch {
            return false
          }
          nextOwnership.set(item.id, { kind: 'session', session, document })
          ownedDocuments.push({ itemId: item.id, session, document })
        }
        return {
          status: 'ready' as const,
          validate: () => {
            const valid =
              items.every(canPresent) &&
              ownedDocuments.every(({ itemId, session, document }) => {
                const snapshot = session.getSnapshot()
                return (
                  registry.get(itemId) === session &&
                  snapshot.history.present === document &&
                  snapshot.draftKind == null
                )
              }) &&
              ownedWithoutSession.every((itemId) => registry.get(itemId) === undefined)
            if (valid) editableOwnershipRef.current = nextOwnership
            return valid
          }
        }
      }),
    [registry, canPresent]
  )

  const releaseLease = useCallback((leaseId: string): void => {
    const release = window.api?.hhcAssets?.releaseContentLease
    if (!release) return
    void release(leaseId).catch(() => release(leaseId).catch(() => undefined))
  }, [])

  const stagedSourceRef = useRef<{
    item: FileItemRecord
    source: HhcLinePresentationSource | null
  } | null>(null)
  const releasePrepared = useCallback(
    (prepared?: HhcLinePresentationSource | null): void => {
      if (prepared?.source.kind === 'browser-lease') releaseHhcBrowserLease(prepared.source.url)
      if (prepared?.source.kind === 'native-lease') releaseLease(prepared.source.leaseId)
    },
    [releaseLease]
  )

  const acquireSource = useCallback(
    async (item: FileItemRecord, entry: PresentationSnapshotEntry) => {
      if (!entry.remoteItem) return null
      if (!auth) throw new Error('Missing session')
      if (entry.remoteItem.providerConnectionId.startsWith('hhc-share:')) {
        const { ensurePersonalShareItemAvailableForPresentation } =
          await import('./personal-share-sync')
        if (!(await ensurePersonalShareItemAvailableForPresentation(auth, item)))
          throw new Error('Share unavailable')
        return null
      }
      if (entry.playbackMode === 'vlc-embedded' && isElectron()) {
        const { ensureHhcLineDesktopItemAvailableForPresentation } =
          await import('./hhc-line-connect')
        if (!(await ensureHhcLineDesktopItemAvailableForPresentation(auth, item)))
          throw new Error('Download unavailable')
        return null
      }
      const { prepareHhcLinePresentationSource } = await import('./hhc-line-connect')
      return prepareHhcLinePresentationSource(auth, item)
    },
    [auth]
  )

  useEffect(() => {
    let active = true
    const unregister = registerMediaSourcePreflight(async (item, entry, current) => {
      const intent = getProjectionIntentRevision()
      const valid = (): boolean =>
        active &&
        current() &&
        intent === getProjectionIntentRevision() &&
        canPresent(item) &&
        (item.sourceExpiresAt === undefined || item.sourceExpiresAt > Date.now())
      const target = { itemId: item.id, name: item.name }
      useMediaProjectionStore.setState({ sourceTransition: { ...target, status: 'preparing' } })
      let source: HhcLinePresentationSource | null = null
      let probing = false
      try {
        source = await acquireSource(item, entry)
        if (!valid()) return false
        if (item.mimeType.startsWith('image/') || item.mimeType === 'application/pdf') {
          const local = source
            ? null
            : await getFileSource(await openFileExplorerDB(), entry.blobId, item.mimeType)
          try {
            const url = source?.source.url ?? local?.url
            if (!url) throw new Error('Source unavailable')
            probing = true
            if (item.mimeType === 'application/pdf') {
              const { loadPdfjsLib } = await import('./pdfjs-loader')
              const task = (await loadPdfjsLib()).getDocument({ url })
              try {
                const page = await (await task.promise).getPage(1)
                if (!valid()) return false
                // Decode the first page before changing owners, keeping the probe bitmap small.
                const size = page.getViewport({ scale: 1 })
                const viewport = page.getViewport({
                  scale: 128 / Math.max(size.width, size.height)
                })
                const canvas = document.createElement('canvas')
                canvas.width = Math.max(1, Math.ceil(viewport.width))
                canvas.height = Math.max(1, Math.ceil(viewport.height))
                try {
                  await page.render({ canvas, viewport }).promise
                } finally {
                  canvas.width = canvas.height = 0
                }
              } finally {
                await task.destroy()
              }
            } else {
              const image = new Image()
              image.src = url
              await image.decode()
            }
          } finally {
            local?.revoke()
          }
        }
        if (!valid()) return false
        useMediaProjectionStore.setState({ sourceTransition: null })
        if (entry.remoteItem) {
          const staged = { item, source }
          stagedSourceRef.current = staged
          source = null
          // The store commits synchronously after preflight. Release if its final guard rejects.
          setTimeout(() => {
            if (stagedSourceRef.current === staged) {
              stagedSourceRef.current = null
              releasePrepared(staged.source)
            }
          }, 0)
        }
        return true
      } catch (error) {
        if (!valid()) return false
        const failure = error as { classification?: string; status?: number }
        const revoked =
          failure.classification === 'access-revoked' &&
          (failure.status === 403 || failure.status === 404)
        useMediaProjectionStore.setState({
          sourceTransition: {
            ...target,
            status: 'failed',
            reason:
              revoked || failure.classification === 'auth-required'
                ? 'auth-required'
                : probing
                  ? 'decode-failed'
                  : 'source-unavailable'
          }
        })
        if (!isElectron() && !getProjectionSnapshot()) void stopProjection()
        if (revoked && entry.remoteItem)
          await onAccessRevoked?.({
            providerConnectionId: entry.remoteItem.providerConnectionId,
            remoteItemId: entry.remoteItem.remoteItemId
          })
        return false
      } finally {
        releasePrepared(source)
      }
    })
    return () => {
      active = false
      unregister()
    }
  }, [
    acquireSource,
    canPresent,
    getProjectionIntentRevision,
    getProjectionSnapshot,
    onAccessRevoked,
    releasePrepared,
    stopProjection
  ])

  const clearRemoteSource = useCallback((): void => {
    if (renewalTimerRef.current) clearTimeout(renewalTimerRef.current)
    renewalTimerRef.current = null
    const active = activeRemoteRef.current
    if (active?.browserLeaseUrl) releaseHhcBrowserLease(active.browserLeaseUrl)
    const leaseId = active?.leaseId
    activeRemoteRef.current = null
    if (active) {
      useMediaProjectionStore.setState((state) => {
        const snapshot = state.snapshot
        const item = state.playlist.find((candidate) => candidate.id === active.itemId)
        if (!snapshot || !item) return state
        return {
          snapshot: {
            ...snapshot,
            entries: snapshot.entries.map((entry) => {
              if (entry.itemId !== active.itemId) return entry
              const { remoteSource: _remoteSource, ...rest } = entry
              return { ...rest, sourceUrl: item.url }
            })
          }
        }
      })
    }
    if (leaseId) releaseLease(leaseId)
  }, [releaseLease])

  const stopCurrentMedia = useCallback(
    (itemId: string): void => {
      const snapshot = getProjectionSnapshot()
      if (snapshot?.owner === 'media' && snapshot.media.show?.itemId === itemId)
        void stopProjection()
    },
    [getProjectionSnapshot, stopProjection]
  )

  const projectCurrentItem = useCallback(
    async (
      state: MediaProjectionStore,
      startSession = false,
      forceRemoteSource = false
    ): Promise<void> => {
      if (!startSession && getProjectionSnapshot()?.owner !== 'media') return
      const sequence = ++projectSequenceRef.current
      const intentRevision = getProjectionIntentRevision()
      const isCurrent = (): boolean =>
        sequence === projectSequenceRef.current && intentRevision === getProjectionIntentRevision()
      const item = state.currentItem()
      const failLineDeck = (): void => {
        if (!item || !isLinePresentation(item) || !isCurrent()) return
        // Web opens the popup during the click, before the first slide can own it.
        if (startSession && !isElectron() && !getProjectionSnapshot()) void stopProjection()
        else stopCurrentMedia(item.id)
        useMediaProjectionStore.getState().endLiveSession()
        toast.danger(i18n.t('presentationWorkspace.loadFailed'))
      }
      if (item && !canPresent(item)) return
      const snapshotEntry = state.snapshot?.entries.find((entry) => entry.itemId === item?.id)
      if (startSession)
        pendingStartIntent.current =
          getProjectionSnapshot()?.owner === 'media' ? null : intentRevision
      if (item && auth && snapshotEntry?.remoteItem) {
        try {
          const promoteLocalSource = (): boolean => {
            const latestItem = useMediaProjectionStore.getState().currentItem()
            if (!isCurrent() || latestItem?.id !== item.id || !canPresent(latestItem)) return false
            useMediaProjectionStore.setState((current) => {
              const snapshot = current.snapshot
              if (!snapshot || current.currentItem()?.id !== item.id) return current
              return {
                snapshot: {
                  ...snapshot,
                  entries: snapshot.entries.map((entry) => {
                    if (entry.itemId !== item.id) return entry
                    const {
                      remoteItem: _remoteItem,
                      remoteSource: _remoteSource,
                      ...localEntry
                    } = entry
                    return { ...localEntry, sourceUrl: latestItem.url }
                  })
                }
              }
            })
            return true
          }
          if (forceRemoteSource || !snapshotEntry.remoteSource) {
            const staged = stagedSourceRef.current
            if (staged?.item === item) stagedSourceRef.current = null
            else if (!snapshotEntry.remoteSource)
              useMediaProjectionStore.setState({
                sourceTransition: { itemId: item.id, name: item.name, status: 'preparing' }
              })
            const prepared =
              staged?.item === item ? staged.source : await acquireSource(item, snapshotEntry)
            if (!isCurrent() || !canPresent(item)) {
              releasePrepared(prepared)
              return
            }
            if (useMediaProjectionStore.getState().sourceTransition?.itemId === item.id)
              useMediaProjectionStore.setState({ sourceTransition: null })
            if (!prepared) {
              if (activeRemoteRef.current?.itemId === item.id) clearRemoteSource()
              if (!promoteLocalSource()) return
            }
            if (prepared && isCurrent()) {
              const previous = activeRemoteRef.current
              if (previous?.browserLeaseUrl) releaseHhcBrowserLease(previous.browserLeaseUrl)
              const leaseId =
                prepared.source.kind === 'native-lease' ? prepared.source.leaseId : undefined
              if (previous?.leaseId && previous.leaseId !== leaseId) {
                releaseLease(previous.leaseId)
              }
              const remoteSource = {
                providerConnectionId: prepared.providerConnectionId,
                remoteItemId: prepared.remoteItemId,
                rootRemoteFolderId: prepared.rootRemoteFolderId,
                ...(leaseId ? { leaseId } : {}),
                ...(prepared.source.kind === 'ticket'
                  ? { expiresAt: prepared.source.expiresAt }
                  : isLinePresentation(item) && prepared.source.sourceExpiresAt !== undefined
                    ? { expiresAt: prepared.source.sourceExpiresAt }
                    : {}),
                etag: prepared.source.etag
              }
              useMediaProjectionStore.setState((latest) => ({
                snapshot: latest.snapshot
                  ? {
                      ...latest.snapshot,
                      entries: latest.snapshot.entries.map((entry) =>
                        entry.itemId === item.id
                          ? { ...entry, sourceUrl: prepared.source.url, remoteSource }
                          : entry
                      )
                    }
                  : null
              }))
              activeRemoteRef.current = {
                itemId: item.id,
                providerConnectionId: prepared.providerConnectionId,
                remoteItemId: prepared.remoteItemId,
                rootRemoteFolderId: prepared.rootRemoteFolderId,
                ...(leaseId ? { leaseId } : {}),
                ...(prepared.source.kind === 'browser-lease'
                  ? { browserLeaseUrl: prepared.source.url }
                  : {})
              }
              if (renewalTimerRef.current) clearTimeout(renewalTimerRef.current)
              renewalTimerRef.current = null
              if (prepared.source.kind === 'ticket') {
                const delay = Math.max(
                  1_000,
                  prepared.source.expiresAt - Date.now() - RENEWAL_LEAD_MS
                )
                renewalTimerRef.current = setTimeout(() => {
                  void projectCurrentItemRef
                    .current(useMediaProjectionStore.getState(), false, true)
                    .catch(() => undefined)
                }, delay)
              }
            }
          }
        } catch (error) {
          if (!isCurrent()) return
          const classified = error as {
            classification?: string
            status?: number
            providerConnectionId?: string
            remoteItemId?: string
          }
          if (
            classified.classification === 'access-revoked' &&
            (classified.status === 403 || classified.status === 404) &&
            classified.providerConnectionId &&
            classified.remoteItemId
          ) {
            if (isLinePresentation(item)) failLineDeck()
            else {
              projectSequenceRef.current += 1
              clearRemoteSource()
              await stopProjection()
            }
            await onAccessRevoked?.({
              providerConnectionId: classified.providerConnectionId,
              remoteItemId: classified.remoteItemId
            })
          } else if (classified.classification === 'retryable' && snapshotEntry.remoteSource) {
            if (renewalTimerRef.current) clearTimeout(renewalTimerRef.current)
            renewalTimerRef.current = setTimeout(() => {
              void projectCurrentItemRef
                .current(useMediaProjectionStore.getState(), false, true)
                .catch(() => undefined)
            }, RENEWAL_RETRY_MS)
          } else if (isLinePresentation(item)) failLineDeck()
          else
            useMediaProjectionStore.setState({
              sourceTransition: {
                itemId: item.id,
                name: item.name,
                status: 'failed',
                reason:
                  classified.classification === 'auth-required'
                    ? 'auth-required'
                    : 'source-unavailable'
              }
            })
          return
        }
      }
      const latest = useMediaProjectionStore.getState()
      if (
        !isCurrent() ||
        latest.sessionRevision !== state.sessionRevision ||
        latest.currentItem()?.url !== item?.url ||
        latest.currentItem()?.mimeType !== item?.mimeType ||
        latest.currentItem()?.id !== item?.id ||
        latest.isPresenting !== state.isPresenting
      ) {
        return
      }
      const currentState = latest
      const basePayload = buildFileProjectionPayload(currentState)
      let payload = basePayload
      if (basePayload && item && isEditablePresentationMimeType(item.mimeType)) {
        const session = registry.get(item.id)
        let ownership = editableOwnershipRef.current.get(item.id)
        let initialSnapshot: ReturnType<PresentationEditorSession['getSnapshot']> | undefined
        if (!ownership) {
          if (session) {
            initialSnapshot = session.getSnapshot()
            if (initialSnapshot.draftKind != null) return
            ownership = { kind: 'session', session, document: initialSnapshot.history.present }
          } else {
            ownership = { kind: 'none' }
          }
          editableOwnershipRef.current.set(item.id, ownership)
        }
        if (ownership?.kind === 'session') {
          if (session !== ownership.session) return
          const snapshot = initialSnapshot ?? session.getSnapshot()
          if (snapshot.history.present !== ownership.document || snapshot.draftKind != null) return
          payload = buildEditableSlideProjectionPayload(
            basePayload,
            ownership.document,
            ownership.document.slideOrder[basePayload.presentation?.slideIndex ?? 0] ?? ''
          )
        } else if (ownership?.kind === 'none') {
          if (session) return
          try {
            payload = await buildFileProjectionPayloadWithEditableSlide(currentState)
          } catch (error) {
            if (!isLinePresentation(item)) throw error
            failLineDeck()
            return
          }
          if (
            !isCurrent() ||
            registry.get(item.id) !== undefined ||
            useMediaProjectionStore.getState().sessionRevision !== state.sessionRevision
          ) {
            return
          }
        }
      }
      if (!payload || (item && !canPresent(item))) return

      if (isCurrent()) {
        if (startSession) {
          pendingStartIntent.current = null
          void startProjection('media', [['file:show', payload]])
        } else {
          void project('file:show', payload)
        }
      }
    },
    [
      acquireSource,
      auth,
      canPresent,
      clearRemoteSource,
      getProjectionIntentRevision,
      getProjectionSnapshot,
      onAccessRevoked,
      project,
      registry,
      releasePrepared,
      releaseLease,
      startProjection,
      stopCurrentMedia,
      stopProjection
    ]
  )

  useEffect(() => {
    projectCurrentItemRef.current = projectCurrentItem
  }, [projectCurrentItem])

  useEffect(() => {
    const unsub = useMediaProjectionStore.subscribe((state, prev) => {
      if (!state.isPresenting) return

      const started =
        (!prev.isPresenting && state.isPresenting) || state.sessionRevision !== prev.sessionRevision
      const retryRequested = state.projectionRetryRevision !== prev.projectionRetryRevision
      const restart =
        pendingStartIntent.current === getProjectionIntentRevision() &&
        (retryRequested || state.currentIndex !== prev.currentIndex)
      if (!started && !restart && activeOwner !== 'media') return
      const indexChanged = state.currentItem()?.id !== prev.playlist[prev.currentIndex]?.id
      const playlistChanged =
        playlistContentChanged(prev.playlist, state.playlist) &&
        (indexChanged ||
          state.currentItem()?.url !== prev.playlist[prev.currentIndex]?.url ||
          state.currentItem()?.mimeType !== prev.playlist[prev.currentIndex]?.mimeType ||
          state.currentItem()?.name !== prev.playlist[prev.currentIndex]?.name)
      const endedCleared = prev.isEnded && !state.isEnded
      const presentationChanged =
        isPresentationMimeType(state.currentItem()?.mimeType) &&
        state.typeStates.presentation !== prev.typeStates.presentation

      if (
        started ||
        indexChanged ||
        playlistChanged ||
        endedCleared ||
        presentationChanged ||
        retryRequested
      ) {
        if (
          retryRequested &&
          vlcFailure &&
          state.snapshot?.entries[state.currentIndex]?.playbackMode === 'vlc-embedded'
        ) {
          void retryProjection()
          return
        }
        if (indexChanged || playlistChanged) clearRemoteSource()
        void projectCurrentItem(state, started || restart, retryRequested).catch(() => undefined)
      }
    })
    return () => {
      unsub()
    }
  }, [
    activeOwner,
    clearRemoteSource,
    getProjectionIntentRevision,
    projectCurrentItem,
    retryProjection,
    vlcFailure
  ])

  useEffect(() => {
    if (!useMediaProjectionStore.getState().isPresenting) {
      editableOwnershipRef.current.clear()
      clearRemoteSource()
    }
    const unsub = useMediaProjectionStore.subscribe((state, prev) => {
      if (prev.isPresenting && !state.isPresenting) {
        projectSequenceRef.current += 1
        pendingStartIntent.current = null
        editableOwnershipRef.current.clear()
        clearRemoteSource()
      }
    })
    return unsub
  }, [clearRemoteSource])

  useEffect(() => {
    const unsubscribe = useFileExplorerStore.subscribe((state) => {
      const playback = useMediaProjectionStore.getState()
      const item = playback.currentItem()
      if (item && !canPresent(item)) {
        projectSequenceRef.current += 1
        clearRemoteSource()
        stopCurrentMedia(item.id)
        playback.endLiveSession()
        return
      }
      if (item?.sourceExpiresAt !== undefined) {
        const root = state.folders[item.parentId]
        if (
          !state.items[item.id] ||
          root?.syncLink?.sourceControl?.state === 'paused' ||
          root?.syncLink?.status === 'access-revoked'
        ) {
          projectSequenceRef.current += 1
          clearRemoteSource()
          stopCurrentMedia(item.id)
          return
        }
      }
      const active = activeRemoteRef.current
      if (!active) return
      const root = Object.values(state.folders).find(
        (folder) =>
          folder.syncLink?.providerType === 'hhc-line' &&
          folder.syncLink.providerConnectionId === active.providerConnectionId &&
          folder.syncLink.remoteFolderId === active.rootRemoteFolderId
      )
      if (
        root &&
        root.syncLink?.status !== 'access-revoked' &&
        (!root.syncLink?.sourceControl || root.syncLink.sourceControl.state === 'active')
      )
        return
      projectSequenceRef.current += 1
      clearRemoteSource()
      stopCurrentMedia(active.itemId)
    })
    return unsubscribe
  }, [canPresent, clearRemoteSource, stopCurrentMedia])

  useEffect(() => {
    let cancel = (): void => undefined
    const schedule = (): void => {
      cancel()
      const state = useMediaProjectionStore.getState()
      const item = state.currentItem()
      if (state.isPresenting && item?.sourceExpiresAt !== undefined)
        cancel = watchHhcSourceDeadline(item.sourceExpiresAt, () => {
          const active = useMediaProjectionStore.getState()
          const current = active.currentItem()
          if (
            !active.isPresenting ||
            current?.id !== item.id ||
            current.sourceExpiresAt !== item.sourceExpiresAt
          )
            return
          projectSequenceRef.current += 1
          clearRemoteSource()
          stopCurrentMedia(item.id)
          if (isLinePresentation(item)) useMediaProjectionStore.getState().endLiveSession()
        })
    }
    schedule()
    const unsubscribe = useMediaProjectionStore.subscribe((state, previous) => {
      const current = state.playlist[state.currentIndex]
      const prior = previous.playlist[previous.currentIndex]
      if (
        current?.id !== prior?.id ||
        current?.sourceExpiresAt !== prior?.sourceExpiresAt ||
        state.isPresenting !== previous.isPresenting
      )
        schedule()
    })
    return () => {
      cancel()
      unsubscribe()
    }
  }, [clearRemoteSource, stopCurrentMedia])

  const previousSessionUserIdRef = useRef(sessionUserId)
  useEffect(() => {
    const previousUserId = previousSessionUserIdRef.current
    previousSessionUserIdRef.current = sessionUserId
    if (previousUserId && previousUserId !== sessionUserId) {
      projectSequenceRef.current += 1
      clearRemoteSource()
      const playback = useMediaProjectionStore.getState()
      if (getProjectionSnapshot()?.owner === 'media') void stopProjection()
      if (
        playback.playlist.some(
          (item) => item.sharedRecipientId || item.personalOwnerId || isLinePresentation(item)
        )
      )
        playback.endLiveSession()
    }
  }, [clearRemoteSource, sessionUserId, getProjectionSnapshot, stopProjection])

  useEffect(
    () => () => {
      projectSequenceRef.current += 1
      editableOwnershipRef.current.clear()
      clearRemoteSource()
    },
    [clearRemoteSource]
  )

  useEffect(() => {
    const unsub = useMediaProjectionStore.subscribe((state, prev) => {
      if (!state.isPresenting) return
      if (activeOwner !== 'media') return
      if (state.pan !== prev.pan) {
        void project('file:control', { action: 'pan', value: state.pan })
      }
    })
    return unsub
  }, [activeOwner, project])

  useEffect(() => {
    const unsub = useMediaProjectionStore.subscribe((state, prev) => {
      if (!state.isPresenting) return
      if (activeOwner !== 'media') return
      if (state.zoomLevel !== prev.zoomLevel) {
        void project('file:control', { action: 'zoom', value: state.zoomLevel })
      }
    })
    return unsub
  }, [activeOwner, project])

  useEffect(() => {
    const unsub = useMediaProjectionStore.subscribe((state, prev) => {
      if (!state.isPresenting) return
      if (activeOwner !== 'media') return
      if (state.isEnded && !prev.isEnded) {
        projectSequenceRef.current += 1
        void project('file:end', null)
      }
    })
    return unsub
  }, [activeOwner, project])

  useEffect(() => {
    if (didInitializeRef.current) return
    didInitializeRef.current = true
    const state = useMediaProjectionStore.getState()
    if (!state.isPresenting || activeOwner !== 'media') return
    void projectCurrentItem(state, true).catch(() => undefined)
  }, [activeOwner, projectCurrentItem])
}
