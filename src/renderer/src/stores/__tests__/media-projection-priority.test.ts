import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileItemRecord } from '@shared/types/folder'
import type { PresentationReadinessReport } from '@renderer/lib/presentation-readiness'
import { registerMediaSourcePreflight } from '@renderer/lib/media-projection-preflight'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'

const { analyzePresentationReadiness, ensureSyncItemAvailableForPresentation } = vi.hoisted(() => ({
  analyzePresentationReadiness: vi.fn(),
  ensureSyncItemAvailableForPresentation: vi.fn()
}))

vi.mock('@renderer/lib/presentation-readiness', () => ({
  analyzePresentationReadiness,
  createPresentationSnapshot: vi.fn((files: FileItemRecord[]) => ({
    id: 'snapshot',
    createdAt: 1,
    entries: files.map((file, index) => ({
      index,
      itemId: file.id,
      blobId: file.id,
      name: file.name,
      mimeType: file.mimeType,
      sourceUrl: file.url
    }))
  })),
  getPresentationSnapshotResourceIds: vi.fn(() => [])
}))

vi.mock('@renderer/lib/cloud-provider', () => ({
  ensureSyncItemAvailableForPresentation
}))

vi.mock('@renderer/lib/media-resource-locks', () => ({
  lockMediaResources: vi.fn(() => vi.fn())
}))

function makeFile(id: string, name: string): FileItemRecord {
  return {
    id,
    name,
    mimeType: 'image/png',
    type: 'file',
    sortIndex: 0,
    parentId: 'root',
    size: 1024,
    url: `blob:${id}`,
    createdAt: 1,
    expiresAt: null
  }
}

function report(
  items: Array<{ itemId: string; status: 'ready' | 'preparing' }>
): PresentationReadinessReport {
  return {
    summary: {
      ready: items.filter((item) => item.status === 'ready').length,
      preparing: items.filter((item) => item.status === 'preparing').length,
      unsupported: 0,
      missing: 0,
      failed: 0
    },
    items: items.map((item) => ({
      itemId: item.itemId,
      blobId: item.itemId,
      status: item.status,
      reason: item.status === 'ready' ? 'ready-native' : 'sync-remote-only',
      support: item.status === 'ready' ? 'native' : null
    }))
  }
}

describe('startPresentationWithReadiness priority', () => {
  beforeEach(() => {
    useMediaProjectionStore.getState().exit()
    vi.clearAllMocks()
  })

  it.each(['image/png', 'application/pdf'])(
    'checks %s before committing the first media session',
    async (mimeType) => {
      const target = { ...makeFile('broken', 'broken'), mimeType }
      analyzePresentationReadiness.mockResolvedValueOnce(
        report([{ itemId: target.id, status: 'ready' }])
      )
      const probe = vi.fn(async () => false)
      const unregister = registerMediaSourcePreflight(probe)
      try {
        const result = await useMediaProjectionStore
          .getState()
          .startPresentationWithReadiness([target], 0)
        expect(probe).toHaveBeenCalledOnce()
        expect(result.summary.ready).toBe(0)
        expect(useMediaProjectionStore.getState()).toMatchObject({
          isPresenting: false,
          playlist: []
        })
      } finally {
        unregister()
      }
    }
  )

  it('downloads the requested sync item instead of falling back to the last ready item', async () => {
    const ready = makeFile('ready', 'ready.png')
    const requested = makeFile('requested', 'requested.png')
    analyzePresentationReadiness
      .mockResolvedValueOnce(
        report([
          { itemId: ready.id, status: 'ready' },
          { itemId: requested.id, status: 'preparing' }
        ])
      )
      .mockResolvedValueOnce(
        report([
          { itemId: ready.id, status: 'ready' },
          { itemId: requested.id, status: 'ready' }
        ])
      )
    ensureSyncItemAvailableForPresentation.mockResolvedValueOnce(true)

    await useMediaProjectionStore
      .getState()
      .startPresentationWithReadiness([ready, requested], 1, { prioritizeStartItem: true })

    expect(ensureSyncItemAvailableForPresentation).toHaveBeenCalledWith(requested)
    expect(useMediaProjectionStore.getState().playlist.map((item) => item.id)).toEqual([
      ready.id,
      requested.id
    ])
    expect(useMediaProjectionStore.getState().currentIndex).toBe(1)
  })
})
