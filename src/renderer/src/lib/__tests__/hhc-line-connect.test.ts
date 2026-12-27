import { makeLinePresentationRoot, makeEditableItem } from '@renderer/test/presentation-fixtures'
import { projectHhcAssetChangePage } from '@shared/hhc-assets'
import { isFileItem } from '@shared/types/folder'
import { MEDIA_CAPABILITIES } from '../media-capabilities'
import { analyzePresentationReadiness } from '../presentation-readiness'
import { getProjectionPlaylist } from '../presentability'
import { isPresentationWorkspaceItem } from '../presentation-media'
import formats from './fixtures/presenter-media-formats.json'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { HhcAssetApiError, type HhcAssetApi } from '../hhc-asset-api'
import type { HhcSession } from '@shared/hhc-auth'
import type {
  HhcAssetCollection,
  HhcAssetCollectionChangePage,
  HhcAssetCollectionItem
} from '@shared/hhc-assets'
import type { FolderRecord, SyncOfflinePolicy } from '@shared/types/folder'
import type { HhcLineCloudAuth } from '../cloud-provider'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '../file-explorer-db'
import {
  getSyncEntryByRemoteItem,
  putProviderConnection,
  putSyncEntry,
  resetSyncDBForTests
} from '../sync-db'
import * as syncDB from '../sync-db'
import * as syncRefresh from '../sync-refresh'
import { unlinkSyncRootFolderFromApp } from '../sync-unlink'
import * as syncDownloadQueue from '../sync-download-queue'
import * as syncMediaPreparation from '../sync-media-preparation'
import { isHhcLineRootAuthorized } from '../hhc-line-access'
import {
  importHhcLineCollection,
  ensureHhcLineDesktopItemAvailableForPresentation,
  listHhcLineCollections,
  listHhcLineCollectionChoices,
  prepareHhcLinePresentationSource,
  refreshHhcLineFolder
} from '../hhc-line-connect'
import { resetSyncDownloadQueueForTests } from '../sync-download-queue'

const mocks = vi.hoisted(() => ({
  electron: false,
  offlinePolicy: 'online-only' as SyncOfflinePolicy,
  api: null as HhcAssetApi | null,
  handleAccessError: vi.fn()
}))

vi.mock('../sync-refresh-lifetime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sync-refresh-lifetime')>()),
  withSyncConnectionMutation: (_id: string, operation: () => Promise<unknown>) => operation()
}))

vi.mock('../env', () => ({
  isElectron: () => mocks.electron,
  isWeb: () => !mocks.electron
}))

vi.mock('../hhc-asset-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hhc-asset-api')>()),
  createHhcAssetApi: vi.fn(async () => mocks.api)
}))

vi.mock('../hhc-line-access', () => ({
  updateHhcSourceControl: vi.fn(async () => undefined),
  handleHhcLineAccessError: mocks.handleAccessError,
  isHhcLineRootAuthorized: vi.fn(async () => true)
}))

vi.mock('@renderer/stores/settings', () => ({
  useSettingsStore: {
    getState: () => ({ defaultSyncOfflinePolicy: mocks.offlinePolicy })
  }
}))

const collection = (id: string, name: string): HhcAssetCollection => ({
  id,
  namespace: 'line.group.media-sync',
  name,
  revision: 1,
  createdAt: '2026-08-17T00:00:00Z',
  updatedAt: '2026-08-17T00:00:00Z'
})

function auth(
  sessionRef: { current: HhcSession | null },
  generationRef: { current: number } = { current: 0 }
): HhcLineCloudAuth {
  return {
    getSession: () => sessionRef.current,
    getAuthGeneration: () => generationRef.current,
    getAccessToken: vi.fn(async () => 'access-token'),
    refreshAfterUnauthorized: vi.fn(async () => 'refresh-token'),
    endSession: vi.fn(async () => undefined)
  }
}

function resetChanges(items: HhcAssetCollectionItem[] = []): HhcAssetApi['getCollectionChanges'] {
  return vi.fn(async (collectionId: string, cursor?: string) => ({
    collection: collection(collectionId, collectionId),
    items: cursor ? [] : items,
    tombstones: [],
    cursor: cursor ? `${collectionId}-revision-1` : `${collectionId}-reset-barrier`,
    hasMore: !cursor,
    reset: !cursor
  }))
}

function api(overrides: Partial<HhcAssetApi> = {}): HhcAssetApi {
  return {
    getCollectionControl: vi.fn(async () => {
      throw new HhcAssetApiError('access-revoked', 404)
    }),
    listCollections: vi.fn(async () => ({ collections: [], hasMore: false })),
    getCollectionChanges: resetChanges(),
    getCollectionItem: vi.fn(),
    issueContentTicket: vi.fn(),
    recordSyncReceipt: vi.fn(async () => undefined),
    getRemoteContentSource: vi.fn(),
    downloadContent: vi.fn(),
    ...overrides
  }
}

beforeEach(async () => {
  await resetFileExplorerDBForTests()
  await resetSyncDBForTests()
  mocks.electron = false
  mocks.offlinePolicy = 'online-only'
  mocks.api = api()
  Object.assign(useFileExplorerStore.getState(), {
    folders: {},
    items: {},
    _foldersArray: [],
    _itemsArray: [],
    _childFoldersByParent: {},
    _itemsByParent: {},
    loadedParents: new Set(['file-root'])
  })
  vi.spyOn(useFileExplorerStore.getState(), 'initialize').mockResolvedValue(undefined)
  mocks.handleAccessError.mockReset()
  mocks.handleAccessError.mockResolvedValue(undefined)
  resetSyncDownloadQueueForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('HHC LINE media parity', () => {
  const supported = MEDIA_CAPABILITIES.filter(
    (capability) => capability.web !== 'unsupported' || capability.electron !== 'unsupported'
  ).flatMap((capability) => capability.extensions.map((extension) => ({ extension, capability })))

  it('keeps the shared extension and MIME fixture in sync with Presenter', () => {
    expect(formats).toEqual(
      Object.fromEntries(
        supported.map(({ extension, capability }) => [extension, capability.canonicalMimeType])
      )
    )
  })

  it.each(['web', 'electron'] as const)(
    'imports each registered format on %s',
    async (platform) => {
      mocks.electron = platform === 'electron'
      const collectionId = 'collection-1'
      const sourceExpiresAt = new Date(Date.now() + 60_000).toISOString()
      const items = Object.entries(formats).map(([extension, mimeType]) => ({
        id: extension,
        collectionId,
        remoteItemId: `source-${extension}`,
        displayName: `sample.${extension}`,
        mimeType,
        sourceRevision: 'revision-1',
        createdRevision: 1,
        createdAt: '2026-08-17T00:00:00Z',
        sourceExpiresAt
      }))
      const changes = resetChanges(items)
      mocks.api = api({
        getCollectionChanges: async (id, cursor) =>
          projectHhcAssetChangePage(await changes(id, cursor))
      })
      const result = await importHhcLineCollection(
        auth({ current: { userId: 'user-1', displayName: 'Ada', roles: [] } }),
        { remoteItemId: collectionId, name: 'Sunday', parentRemoteItemId: null }
      )
      const db = await openFileExplorerDB()
      const files = (await db.getAll('folder-items')).filter(isFileItem)
      expect(files).toHaveLength(supported.length)
      expect(result.disabledCount).toBe(
        supported.filter(({ capability }) => capability[platform] === 'unsupported').length
      )
      vi.stubGlobal('api', { projectionVlc: { getInfo: async () => ({ status: 'ready' }) } })
      try {
        for (const { extension, capability } of supported) {
          const file = files.find((item) => item.name === `sample.${extension}`)!
          const support = capability[platform]
          const disabled = support === 'unsupported'
          expect(file, extension).toMatchObject({
            parentId: result.rootFolderId,
            mimeType: capability.canonicalMimeType,
            sourceExpiresAt: Date.parse(sourceExpiresAt)
          })
          expect(getProjectionPlaylist(files, file, platform).includes(file), extension).toBe(
            !disabled
          )
          expect(isPresentationWorkspaceItem(file), extension).toBe(extension === 'pptx')
          const report = await analyzePresentationReadiness([file], platform)
          expect(report.items[0], extension).toMatchObject(
            disabled
              ? { status: 'unsupported' }
              : {
                  status: 'ready',
                  support,
                  playbackMode: support === 'desktop-engine' ? 'vlc-embedded' : 'native',
                  remoteItem: { remoteItemId: extension },
                  ...(extension === 'mkv' && mocks.electron
                    ? { playbackVariant: 'matroska-remux' }
                    : {})
                }
          )
        }
      } finally {
        vi.unstubAllGlobals()
      }
      expect(mocks.api.downloadContent).not.toHaveBeenCalled()
      expect(await db.count('file-blobs')).toBe(0)
    }
  )
})

describe('HHC LINE collection connection', () => {
  it('routes a list 403 through the current account access owner', async () => {
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const currentAuth = auth(sessionRef)
    const error = Object.assign(new Error('forbidden'), {
      classification: 'access-revoked',
      status: 403
    })
    mocks.api = api({
      listCollections: vi.fn(async () => {
        throw error
      })
    })

    await expect(listHhcLineCollections(currentAuth)).rejects.toBe(error)
    expect(mocks.handleAccessError).toHaveBeenCalledWith(
      currentAuth,
      { kind: 'account', accountUserId: 'user-1' },
      error,
      { accountUserId: 'user-1', authGeneration: 0 }
    )
  })

  it.each(['account switch', 'same-user re-login'] as const)(
    'does not end the current session for a delayed list 401 after %s',
    async (transition) => {
      const actualAccess =
        await vi.importActual<typeof import('../hhc-line-access')>('../hhc-line-access')
      mocks.handleAccessError.mockImplementation(actualAccess.handleHhcLineAccessError)
      let rejectList!: (error: unknown) => void
      mocks.api = api({
        listCollections: vi.fn(
          () =>
            new Promise<Awaited<ReturnType<HhcAssetApi['listCollections']>>>((_, reject) => {
              rejectList = reject
            })
        )
      })
      const sessionRef: { current: HhcSession | null } = {
        current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
      }
      const generationRef = { current: 0 }
      const currentAuth = auth(sessionRef, generationRef)
      const pending = listHhcLineCollections(currentAuth)
      await vi.waitFor(() => expect(mocks.api?.listCollections).toHaveBeenCalledOnce())

      generationRef.current += 1
      sessionRef.current =
        transition === 'account switch'
          ? { userId: 'user-2', displayName: 'Grace', roles: ['media_sync_user'] }
          : { ...sessionRef.current!, roles: ['media_sync_user', 'reader'] }
      rejectList(Object.assign(new Error('expired'), { classification: 'auth-required' }))

      await expect(pending).rejects.toMatchObject({ classification: 'auth-required' })
      expect(currentAuth.endSession).not.toHaveBeenCalled()
    }
  )

  it('ends the current session exactly once for a current list 401', async () => {
    const actualAccess =
      await vi.importActual<typeof import('../hhc-line-access')>('../hhc-line-access')
    mocks.handleAccessError.mockImplementation(actualAccess.handleHhcLineAccessError)
    const currentAuth = auth({
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    })
    mocks.api = api({
      listCollections: vi.fn(async () => {
        throw Object.assign(new Error('expired'), { classification: 'auth-required' })
      })
    })

    await expect(listHhcLineCollections(currentAuth)).rejects.toMatchObject({
      classification: 'auth-required'
    })
    expect(currentAuth.endSession).toHaveBeenCalledOnce()
  })

  it('allows fallback only for a linked LINE deck with its own available offline blob', async () => {
    const currentAuth = auth({ current: { userId: 'user-1', displayName: 'Ada', roles: [] } })
    const root = makeLinePresentationRoot()
    const item = { ...makeEditableItem(), parentId: root.id }
    await expect(prepareHhcLinePresentationSource(currentAuth, item)).rejects.toThrow('unavailable')
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: item.name,
      itemId: item.id,
      blobId: item.id,
      mimeType: item.mimeType,
      status: 'available-offline'
    })
    await expect(prepareHhcLinePresentationSource(currentAuth, item)).rejects.toThrow('missing')
    await (await openFileExplorerDB()).put('file-blobs', { id: item.id, blob: new Blob(['deck']) })
    await expect(prepareHhcLinePresentationSource(currentAuth, item)).resolves.toBeNull()
    vi.mocked(isHhcLineRootAuthorized).mockResolvedValueOnce(false)
    await expect(prepareHhcLinePresentationSource(currentAuth, item)).rejects.toMatchObject({
      outcome: 'collection-paused'
    })
  })

  it('releases a LINE deck lease with an inconsistent source deadline', async () => {
    const currentAuth = auth({ current: { userId: 'user-1', displayName: 'Ada', roles: [] } })
    const root = makeLinePresentationRoot()
    const item = { ...makeEditableItem(), parentId: root.id, sourceExpiresAt: Date.now() + 60000 }
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: item.name,
      itemId: item.id,
      mimeType: item.mimeType,
      status: 'remote-only',
      sourceExpiresAt: item.sourceExpiresAt
    })
    mocks.electron = true
    const releaseContentLease = vi.fn(async () => undefined)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { hhcAssets: { releaseContentLease } }
    })
    mocks.api = api({
      getRemoteContentSource: async () => ({
        kind: 'native-lease',
        url: 'hhc-media://lease/1',
        leaseId: 'lease-1',
        etag: 'etag-1',
        sourceExpiresAt: Date.now() + 5000
      })
    })
    await expect(prepareHhcLinePresentationSource(currentAuth, item)).rejects.toMatchObject({
      classification: 'retryable'
    })
    expect(releaseContentLease).toHaveBeenCalledWith('lease-1')
  })

  it('leaves local media inert when there is no HHC session', async () => {
    await expect(
      prepareHhcLinePresentationSource(auth({ current: null }), {
        id: 'local-only',
        parentId: 'root',
        type: 'file',
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null,
        name: 'local.png',
        mimeType: 'image/png',
        size: 1,
        url: 'blob:local-only'
      })
    ).resolves.toBeNull()
  })

  it('classifies a connection account mismatch as auth-required rather than access-revoked', async () => {
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: 'photo.png',
      itemId: 'local-1',
      mimeType: 'image/png',
      status: 'remote-only'
    })

    await expect(
      prepareHhcLinePresentationSource(
        auth({ current: { userId: 'user-2', displayName: 'Grace', roles: [] } }),
        {
          id: 'local-1',
          parentId: 'root',
          type: 'file',
          sortIndex: 0,
          createdAt: 1,
          expiresAt: null,
          name: 'photo.png',
          mimeType: 'image/png',
          size: 1,
          url: 'hhc-line:asset-1'
        }
      )
    ).rejects.toMatchObject({ classification: 'auth-required' })
    expect(mocks.api?.getRemoteContentSource).not.toHaveBeenCalled()
  })

  it('propagates an Asset API 403 as access-revoked for the exact remote item', async () => {
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: 'photo.png',
      itemId: 'local-1',
      mimeType: 'image/png',
      status: 'remote-only'
    })
    mocks.api = api({
      getRemoteContentSource: vi.fn(async () => {
        throw Object.assign(new Error('HHC Asset request failed'), {
          classification: 'access-revoked',
          status: 403
        })
      })
    })

    const currentAuth = auth({
      current: { userId: 'user-1', displayName: 'Ada', roles: [] }
    })
    await expect(
      prepareHhcLinePresentationSource(currentAuth, {
        id: 'local-1',
        parentId: 'root',
        type: 'file',
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null,
        name: 'photo.png',
        mimeType: 'image/png',
        size: 1,
        url: 'hhc-line:asset-1'
      })
    ).rejects.toMatchObject({
      classification: 'access-revoked',
      status: 403,
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1'
    })
    expect(mocks.handleAccessError).toHaveBeenCalledWith(
      currentAuth,
      {
        kind: 'root',
        providerConnectionId: 'hhc-line:user-1',
        rootRemoteFolderId: 'collection-1',
        remoteItemId: 'asset-1'
      },
      expect.objectContaining({ classification: 'access-revoked', status: 403 }),
      { accountUserId: 'user-1', authGeneration: 0 }
    )
  })

  it('prepares an ephemeral source from the exact imported collection without persisting it', async () => {
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: 'photo.png',
      itemId: 'local-1',
      mimeType: 'image/png',
      status: 'remote-only'
    })
    mocks.api = api({
      getRemoteContentSource: vi.fn(async () => ({
        kind: 'ticket' as const,
        url: 'https://www.alive.org.tw/api/assets/content?ticket=secret',
        expiresAt: 123,
        etag: 'etag-1'
      }))
    })

    await expect(
      prepareHhcLinePresentationSource(
        auth({
          current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
        }),
        {
          id: 'local-1',
          parentId: 'root',
          type: 'file',
          sortIndex: 0,
          createdAt: 1,
          expiresAt: null,
          name: 'photo.png',
          mimeType: 'image/png',
          size: 1,
          url: 'hhc-line:asset-1'
        }
      )
    ).resolves.toMatchObject({
      providerConnectionId: 'hhc-line:user-1',
      rootRemoteFolderId: 'collection-1',
      source: { kind: 'ticket', url: expect.stringContaining('ticket=secret') }
    })
    expect(mocks.api.getRemoteContentSource).toHaveBeenCalledWith('collection-1', 'asset-1')
    expect((await getSyncEntryByRemoteItem('hhc-line:user-1', 'asset-1'))?.status).toBe(
      'remote-only'
    )
  })

  it.each(['logout', 'account switch'] as const)(
    'releases a native lease returned after %s before rejecting the stale source',
    async (transition) => {
      mocks.electron = true
      let resolveSource!: (source: {
        kind: 'native-lease'
        url: string
        leaseId: string
        etag: string
      }) => void
      const releaseContentLease = vi.fn(async () => undefined)
      Object.defineProperty(window, 'api', {
        configurable: true,
        value: { hhcAssets: { releaseContentLease } }
      })
      await putProviderConnection({
        id: 'hhc-line:user-1',
        providerType: 'hhc-line',
        displayName: 'HHC LINE',
        accountUserId: 'user-1'
      })
      await putSyncEntry({
        providerConnectionId: 'hhc-line:user-1',
        remoteItemId: 'asset-1',
        parentRemoteItemId: 'collection-1',
        kind: 'file',
        name: 'photo.png',
        itemId: 'local-1',
        mimeType: 'image/png',
        status: 'remote-only'
      })
      mocks.api = api({
        getRemoteContentSource: vi.fn(
          () =>
            new Promise<Awaited<ReturnType<HhcAssetApi['getRemoteContentSource']>>>((resolve) => {
              resolveSource = resolve
            })
        )
      })
      const sessionRef: { current: HhcSession | null } = {
        current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
      }
      const pending = prepareHhcLinePresentationSource(auth(sessionRef), {
        id: 'local-1',
        parentId: 'root',
        type: 'file',
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null,
        name: 'photo.png',
        mimeType: 'image/png',
        size: 1,
        url: 'hhc-line:asset-1'
      })
      await vi.waitFor(() => expect(mocks.api?.getRemoteContentSource).toHaveBeenCalledOnce())

      sessionRef.current =
        transition === 'logout'
          ? null
          : { userId: 'user-2', displayName: 'Grace', roles: ['media_sync_user'] }
      resolveSource({
        kind: 'native-lease',
        url: 'hhc-media://lease/123e4567-e89b-12d3-a456-426614174000?type=image%2Fpng',
        leaseId: '123e4567-e89b-12d3-a456-426614174000',
        etag: 'etag-1'
      })

      await expect(pending).rejects.toMatchObject({ classification: 'auth-required' })
      expect(releaseContentLease).toHaveBeenCalledWith('123e4567-e89b-12d3-a456-426614174000')
      expect(releaseContentLease).toHaveBeenCalledOnce()
    }
  )

  it('downloads desktop-engine content into persistent native storage before presentation', async () => {
    mocks.electron = true
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { nativeFs: { delete: vi.fn(async () => undefined) } }
    })
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: 'movie.mkv',
      itemId: 'local-1',
      mimeType: 'video/x-matroska',
      status: 'remote-only'
    })
    mocks.api = api({
      getCollectionItem: vi.fn(async () => ({
        id: 'asset-1',
        collectionId: 'collection-1',
        remoteItemId: 'source-1',
        displayName: 'movie.mkv',
        sourceRevision: 'hash-1',
        createdRevision: 1,
        mimeType: 'video/x-matroska',
        sizeBytes: 10,
        etag: 'etag-1',
        createdAt: '2026-08-17T00:00:00Z'
      })),
      downloadContent: vi.fn(async () => ({
        fileId: 'local-1',
        size: 10,
        mimeType: 'video/x-matroska'
      }))
    })
    const item = {
      id: 'local-1',
      parentId: 'root',
      type: 'file' as const,
      sortIndex: 0,
      createdAt: 1,
      expiresAt: null,
      name: 'movie.mkv',
      mimeType: 'video/x-matroska',
      size: 10,
      url: 'blob:local-1'
    }

    await expect(
      ensureHhcLineDesktopItemAvailableForPresentation(
        auth({
          current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
        }),
        item
      )
    ).resolves.toBe(true)

    expect(mocks.api.downloadContent).toHaveBeenCalledWith(
      {
        collectionId: 'collection-1',
        itemId: 'asset-1',
        rootRemoteFolderId: 'collection-1',
        targetFileId: 'local-1'
      },
      expect.any(AbortSignal)
    )
    expect((await getSyncEntryByRemoteItem('hhc-line:user-1', 'asset-1'))?.status).toBe(
      'available-offline'
    )
  })

  it('preserves status 403 when a queued desktop presentation download is access-revoked', async () => {
    mocks.electron = true
    await putProviderConnection({
      id: 'hhc-line:user-1',
      providerType: 'hhc-line',
      displayName: 'HHC LINE',
      accountUserId: 'user-1'
    })
    await putSyncEntry({
      providerConnectionId: 'hhc-line:user-1',
      remoteItemId: 'asset-1',
      parentRemoteItemId: 'collection-1',
      kind: 'file',
      name: 'movie.mkv',
      itemId: 'local-1',
      mimeType: 'video/x-matroska',
      status: 'remote-only'
    })
    mocks.api = api({
      getCollectionItem: vi.fn(async () => ({
        id: 'asset-1',
        collectionId: 'collection-1',
        remoteItemId: 'source-1',
        displayName: 'movie.mkv',
        sourceRevision: 'hash-1',
        createdRevision: 1,
        mimeType: 'video/x-matroska',
        sizeBytes: 10,
        etag: 'etag-1',
        createdAt: '2026-08-17T00:00:00Z'
      })),
      downloadContent: vi.fn(async () => {
        throw Object.assign(new Error('forbidden'), {
          classification: 'access-revoked',
          status: 403
        })
      })
    })

    await expect(
      ensureHhcLineDesktopItemAvailableForPresentation(
        auth({
          current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
        }),
        {
          id: 'local-1',
          parentId: 'root',
          type: 'file',
          sortIndex: 0,
          createdAt: 1,
          expiresAt: null,
          name: 'movie.mkv',
          mimeType: 'video/x-matroska',
          size: 10,
          url: 'blob:local-1'
        }
      )
    ).rejects.toMatchObject({ classification: 'access-revoked', status: 403 })
    expect(mocks.handleAccessError).toHaveBeenCalledWith(
      expect.anything(),
      {
        kind: 'root',
        providerConnectionId: 'hhc-line:user-1',
        rootRemoteFolderId: 'collection-1',
        remoteItemId: 'asset-1'
      },
      expect.objectContaining({ classification: 'access-revoked', status: 403 }),
      { accountUserId: 'user-1', authGeneration: 0 }
    )
  })
  it('collects every authorized page and excludes only roots imported by the current account', async () => {
    const currentRoot: FolderRecord = {
      id: 'root-current',
      name: 'Already imported',
      parentId: 'file-root',
      sortIndex: 0,
      createdAt: 1,
      expiresAt: null,
      syncLink: {
        providerType: 'hhc-line',
        providerConnectionId: 'hhc-line:user-1',
        remoteFolderId: 'collection-1',
        offlinePolicy: 'online-only',
        status: 'active'
      }
    }
    const otherAccountRoot: FolderRecord = {
      ...currentRoot,
      id: 'root-other',
      name: 'Other account root',
      sortIndex: 1,
      syncLink: {
        ...currentRoot.syncLink!,
        providerConnectionId: 'hhc-line:user-2',
        remoteFolderId: 'collection-2'
      }
    }
    Object.assign(useFileExplorerStore.getState(), {
      folders: { [currentRoot.id]: currentRoot, [otherAccountRoot.id]: otherAccountRoot },
      _foldersArray: [currentRoot, otherAccountRoot],
      _childFoldersByParent: { 'file-root': [currentRoot, otherAccountRoot] }
    })
    mocks.api = api({
      listCollections: vi
        .fn()
        .mockResolvedValueOnce({
          collections: [collection('collection-1', 'Imported')],
          cursor: 'page-2',
          hasMore: true
        })
        .mockResolvedValueOnce({
          collections: [collection('collection-2', 'Available')],
          hasMore: false
        })
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await expect(listHhcLineCollections(auth(sessionRef))).resolves.toEqual([
      {
        remoteItemId: 'collection-2',
        name: 'Available',
        parentRemoteItemId: null
      }
    ])
    expect(mocks.api.listCollections).toHaveBeenNthCalledWith(2, 'page-2', 0)
    mocks.api = api({
      listCollections: vi
        .fn()
        .mockResolvedValueOnce({
          collections: [collection('collection-1', 'Imported')],
          hasMore: false
        })
        .mockResolvedValueOnce({
          collections: [{ ...collection('collection-2', 'Available'), sourceGroupName: 'Team' }],
          hasMore: false
        })
    })
    expect(await listHhcLineCollectionChoices(auth(sessionRef))).toEqual([
      {
        remoteItemId: 'collection-1',
        name: 'Imported',
        parentRemoteItemId: null,
        localFolderId: currentRoot.id
      },
      {
        remoteItemId: 'collection-2',
        name: 'Available',
        parentRemoteItemId: null,
        sourceGroupName: 'Team'
      }
    ])
  })

  it('deduplicates concurrent imports and persists an active browser online-only root', async () => {
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const target = { remoteItemId: 'collection-1', name: 'Sunday', parentRemoteItemId: null }

    const [first, second] = await Promise.all([
      importHhcLineCollection(auth(sessionRef), target),
      importHhcLineCollection(auth(sessionRef), target)
    ])

    expect(first).toEqual(second)
    expect(mocks.api!.getCollectionChanges).toHaveBeenCalledTimes(2)
    const roots = await (await openFileExplorerDB()).getAll('folder-records')
    expect(roots).toEqual([
      expect.objectContaining({
        name: 'Sunday',
        syncLink: {
          providerConnectionId: 'hhc-line:user-1',
          providerType: 'hhc-line',
          remoteFolderId: 'collection-1',
          offlinePolicy: 'online-only',
          status: 'active'
        }
      })
    ])
  })

  it('uses the selected always-offline policy in Electron imports', async () => {
    mocks.electron = true
    mocks.offlinePolicy = 'always-offline'
    mocks.api = api({
      getCollectionChanges: resetChanges([
        {
          id: 'item-1',
          collectionId: 'collection-1',
          remoteItemId: 'source-1',
          displayName: 'photo.jpg',
          sourceRevision: 'sha256:one',
          createdRevision: 1,
          mimeType: 'image/jpeg',
          sizeBytes: 42,
          etag: 'etag-1',
          createdAt: '2026-08-17T00:00:00Z'
        }
      ])
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })

    const roots = await (await openFileExplorerDB()).getAll('folder-records')
    expect(roots[0].syncLink?.offlinePolicy).toBe('always-offline')
    const fileEntry = await getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')
    expect(fileEntry?.status).toBe('queued')
  })

  it('queues always-offline HHC imports in the background and refreshes downloaded media', async () => {
    mocks.electron = true
    mocks.offlinePolicy = 'always-offline'
    mocks.api = api({
      getCollectionChanges: resetChanges([
        {
          id: 'jpg-1',
          collectionId: 'collection-1',
          remoteItemId: 'source-jpg',
          displayName: 'photo.jpg',
          sourceRevision: 'sha256:jpg',
          createdRevision: 1,
          mimeType: 'image/jpeg',
          sizeBytes: 42,
          etag: 'etag-jpg',
          createdAt: '2026-08-17T00:00:00Z'
        },
        {
          id: 'pptx-1',
          collectionId: 'collection-1',
          remoteItemId: 'source-pptx',
          displayName: 'slides.pptx',
          sourceRevision: 'sha256:pptx',
          createdRevision: 1,
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          sizeBytes: 84,
          etag: 'etag-pptx',
          createdAt: '2026-08-17T00:00:00Z'
        }
      ])
    })
    const enqueue = vi.spyOn(syncDownloadQueue, 'enqueueSyncDownload').mockResolvedValue(null)
    const refreshAssets = vi
      .spyOn(syncMediaPreparation, 'refreshImportedMediaAssets')
      .mockResolvedValue(undefined)

    await importHhcLineCollection(
      auth({
        current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
      }),
      { remoteItemId: 'collection-1', name: 'Sunday', parentRemoteItemId: null }
    )

    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ offlinePolicy: 'always-offline' }),
        priority: 'background',
        canCommit: expect.any(Function),
        onFailed: expect.any(Function),
        onDownloaded: expect.any(Function)
      })
    )
    const assetCommitGuards: Array<() => boolean | Promise<boolean>> = []
    for (const [queued] of enqueue.mock.calls) {
      const canCommit = vi.fn(async () => true)
      assetCommitGuards.push(canCommit)
      await queued.onDownloaded?.(
        {
          blobId: queued.entry.itemId,
          size: queued.entry.size ?? 0,
          mimeType: queued.entry.mimeType!
        },
        canCommit
      )
    }
    expect(refreshAssets.mock.calls.map(([items]) => items.map((item) => item.name))).toEqual([
      ['photo.jpg'],
      ['slides.pptx']
    ])
    expect(refreshAssets.mock.calls.map(([, canCommit]) => canCommit)).toEqual(assetCommitGuards)
  })

  it('guards HHC background commits by account generation and active root access', async () => {
    mocks.offlinePolicy = 'always-offline'
    mocks.api = api({
      getCollectionChanges: resetChanges([
        {
          id: 'item-1',
          collectionId: 'collection-1',
          remoteItemId: 'source-1',
          displayName: 'photo.jpg',
          sourceRevision: 'sha256:one',
          createdRevision: 1,
          mimeType: 'image/jpeg',
          sizeBytes: 42,
          etag: 'etag-1',
          createdAt: '2026-08-17T00:00:00Z'
        }
      ])
    })
    const enqueue = vi.spyOn(syncDownloadQueue, 'enqueueSyncDownload').mockResolvedValue(null)
    const sessionRef: { current: HhcSession | null } = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const generationRef = { current: 7 }
    const currentAuth = auth(sessionRef, generationRef)

    await importHhcLineCollection(currentAuth, {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })

    const queued = enqueue.mock.calls[0]![0]
    expect(await queued.canCommit?.()).toBe(true)

    generationRef.current = 8
    expect(await queued.canCommit?.()).toBe(false)

    generationRef.current = 7
    sessionRef.current = { userId: 'user-2', displayName: 'Grace', roles: ['media_sync_user'] }
    expect(await queued.canCommit?.()).toBe(false)

    sessionRef.current = { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    vi.mocked(isHhcLineRootAuthorized).mockResolvedValueOnce(false)
    expect(await queued.canCommit?.()).toBe(false)

    for (const status of [403, 404]) {
      await queued.onFailed?.(
        Object.assign(new Error('access revoked'), { classification: 'access-revoked', status })
      )
    }
    expect(mocks.handleAccessError).toHaveBeenNthCalledWith(
      1,
      currentAuth,
      {
        kind: 'root',
        providerConnectionId: 'hhc-line:user-1',
        rootRemoteFolderId: 'collection-1',
        remoteItemId: 'item-1'
      },
      expect.objectContaining({ classification: 'access-revoked', status: 403 }),
      { accountUserId: 'user-1', authGeneration: 7 }
    )
    expect(mocks.handleAccessError).toHaveBeenNthCalledWith(
      2,
      currentAuth,
      expect.objectContaining({ kind: 'root', remoteItemId: 'item-1' }),
      expect.objectContaining({ classification: 'access-revoked', status: 404 }),
      { accountUserId: 'user-1', authGeneration: 7 }
    )
  })

  it('queues only new and changed HHC files during always-offline refresh', async () => {
    const original = [
      {
        id: 'updated-1',
        collectionId: 'collection-1',
        remoteItemId: 'source-updated',
        displayName: 'updated.jpg',
        sourceRevision: 'sha256:old',
        createdRevision: 1,
        mimeType: 'image/jpeg',
        sizeBytes: 42,
        etag: 'etag-old',
        createdAt: '2026-08-17T00:00:00Z'
      },
      {
        id: 'unchanged-1',
        collectionId: 'collection-1',
        remoteItemId: 'source-unchanged',
        displayName: 'unchanged.jpg',
        sourceRevision: 'sha256:same',
        createdRevision: 1,
        mimeType: 'image/jpeg',
        sizeBytes: 42,
        etag: 'etag-same',
        createdAt: '2026-08-17T00:00:00Z'
      }
    ]
    const getCollectionChanges = vi
      .fn()
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: original,
        tombstones: [],
        cursor: 'reset-barrier',
        hasMore: true,
        reset: true
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [],
        tombstones: [],
        cursor: 'revision-1',
        hasMore: false,
        reset: false
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [
          { ...original[0], sourceRevision: 'sha256:new', etag: 'etag-new', updatedRevision: 2 },
          original[1],
          {
            id: 'new-1',
            collectionId: 'collection-1',
            remoteItemId: 'source-new',
            displayName: 'new.jpg',
            sourceRevision: 'sha256:new-file',
            createdRevision: 2,
            mimeType: 'image/jpeg',
            sizeBytes: 42,
            etag: 'etag-new-file',
            createdAt: '2026-08-17T00:00:00Z'
          }
        ],
        tombstones: [],
        cursor: 'revision-2',
        hasMore: false,
        reset: false
      })
    mocks.api = api({ getCollectionChanges })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    mocks.offlinePolicy = 'on-demand'
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const db = await openFileExplorerDB()
    const [root] = await db.getAll('folder-records')
    for (const remoteItemId of ['updated-1', 'unchanged-1']) {
      const entry = await getSyncEntryByRemoteItem('hhc-line:user-1', remoteItemId)
      await putSyncEntry({ ...entry!, blobId: entry!.itemId, status: 'available-offline' })
      await db.put('file-blobs', { id: entry!.itemId!, blob: new Blob([remoteItemId]) })
    }
    const enqueue = vi.spyOn(syncDownloadQueue, 'enqueueSyncDownload').mockResolvedValue(null)

    mocks.offlinePolicy = 'always-offline'
    await refreshHhcLineFolder(auth(sessionRef), root.id)

    expect(enqueue).toHaveBeenCalledTimes(2)
    expect(enqueue.mock.calls.map(([queued]) => queued.request.remoteItemId).sort()).toEqual([
      'new-1',
      'updated-1'
    ])
    expect(enqueue.mock.calls.map(([queued]) => queued.request.remoteItemId)).not.toContain(
      'unchanged-1'
    )
  })

  it('refreshes a persisted HHC root with the selected offline policy', async () => {
    mocks.electron = true
    const remoteItem = {
      id: 'item-1',
      collectionId: 'collection-1',
      remoteItemId: 'source-1',
      displayName: 'photo.jpg',
      sourceRevision: 'sha256:one',
      createdRevision: 1,
      mimeType: 'image/jpeg',
      sizeBytes: 42,
      etag: 'etag-1',
      createdAt: '2026-08-17T00:00:00Z'
    }
    mocks.api = api({
      getCollectionChanges: vi
        .fn()
        .mockResolvedValueOnce({
          collection: collection('collection-1', 'Sunday'),
          items: [remoteItem],
          tombstones: [],
          cursor: 'reset-barrier',
          hasMore: true,
          reset: true
        })
        .mockResolvedValueOnce({
          collection: collection('collection-1', 'Sunday'),
          items: [],
          tombstones: [],
          cursor: 'revision-1',
          hasMore: false,
          reset: false
        })
        .mockResolvedValueOnce({
          collection: collection('collection-1', 'Sunday'),
          items: [{ ...remoteItem, updatedRevision: 2 }],
          tombstones: [],
          cursor: 'revision-2',
          hasMore: false,
          reset: false
        })
        .mockResolvedValueOnce({
          collection: collection('collection-1', 'Sunday'),
          items: [remoteItem],
          tombstones: [],
          cursor: 'reset-barrier-2',
          hasMore: true,
          reset: true
        })
        .mockResolvedValueOnce({
          collection: collection('collection-1', 'Sunday'),
          items: [],
          tombstones: [],
          cursor: 'revision-3',
          hasMore: false,
          reset: false
        })
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    mocks.offlinePolicy = 'on-demand'
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const [root] = await (await openFileExplorerDB()).getAll('folder-records')

    mocks.offlinePolicy = 'always-offline'
    await refreshHhcLineFolder(auth(sessionRef), root.id)

    const [refreshedRoot] = await (await openFileExplorerDB()).getAll('folder-records')
    const fileEntry = await getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')
    expect(refreshedRoot).toMatchObject({
      id: root.id,
      syncLink: { offlinePolicy: 'always-offline' }
    })
    expect(useFileExplorerStore.getState().folders[root.id]).toMatchObject({
      id: root.id,
      syncLink: { offlinePolicy: 'always-offline' }
    })
    expect(fileEntry?.status).toBe('queued')
  })

  it('full-scans an empty delta to reconcile existing remote-only files as always-offline', async () => {
    mocks.electron = true
    const remoteItem = {
      id: 'policy-item',
      collectionId: 'policy-collection',
      remoteItemId: 'policy-source',
      displayName: 'photo.jpg',
      sourceRevision: 'sha256:one',
      createdRevision: 1,
      mimeType: 'image/jpeg',
      sizeBytes: 42,
      etag: 'etag-1',
      createdAt: '2026-08-17T00:00:00Z'
    }
    mocks.api = api({ getCollectionChanges: resetChanges([remoteItem]) })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const enqueue = vi.spyOn(syncDownloadQueue, 'enqueueSyncDownload').mockResolvedValue(null)

    mocks.offlinePolicy = 'on-demand'
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'policy-collection',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const [root] = await (await openFileExplorerDB()).getAll('folder-records')
    await expect(getSyncEntryByRemoteItem('hhc-line:user-1', 'policy-item')).resolves.toMatchObject(
      { status: 'remote-only' }
    )

    mocks.offlinePolicy = 'always-offline'
    const summary = await refreshHhcLineFolder(auth(sessionRef), root.id)

    expect(summary.fullScanFallback).toBe(true)
    expect(enqueue.mock.calls.map(([job]) => job.request.remoteItemId)).toContain('policy-item')
  })

  it('keeps multiple imported collections independent', async () => {
    mocks.api = api({
      getCollectionChanges: resetChanges()
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-2',
      name: 'Youth',
      parentRemoteItemId: null
    })

    const roots = await (await openFileExplorerDB()).getAll('folder-records')
    expect(roots.map((root) => root.syncLink?.remoteFolderId).sort()).toEqual([
      'collection-1',
      'collection-2'
    ])
  })

  it('serializes distinct imports when resolving root names and positions', async () => {
    mocks.api = api({
      getCollectionChanges: resetChanges()
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await Promise.all([
      importHhcLineCollection(auth(sessionRef), {
        remoteItemId: 'collection-1',
        name: 'Sunday',
        parentRemoteItemId: null
      }),
      importHhcLineCollection(auth(sessionRef), {
        remoteItemId: 'collection-2',
        name: 'Sunday',
        parentRemoteItemId: null
      })
    ])

    const roots = (await (await openFileExplorerDB()).getAll('folder-records')).sort(
      (left, right) => left.sortIndex - right.sortIndex
    )
    expect(roots.map(({ name, sortIndex }) => ({ name, sortIndex }))).toEqual([
      { name: 'Sunday', sortIndex: 0 },
      { name: 'Sunday 2', sortIndex: 1 }
    ])
  })

  it('retries an active-looking root that has no completed cursor', async () => {
    const partialRoot: FolderRecord = {
      id: 'hhc-line:user-1:collection:collection-1',
      name: 'Sunday',
      parentId: 'file-root',
      sortIndex: 0,
      createdAt: 1,
      expiresAt: null,
      syncLink: {
        providerConnectionId: 'hhc-line:user-1',
        providerType: 'hhc-line',
        remoteFolderId: 'collection-1',
        offlinePolicy: 'online-only',
        status: 'active'
      }
    }
    Object.assign(useFileExplorerStore.getState(), {
      folders: { [partialRoot.id]: partialRoot },
      _foldersArray: [partialRoot],
      _childFoldersByParent: { 'file-root': [partialRoot] }
    })
    await (await openFileExplorerDB()).put('folder-records', partialRoot)
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })

    expect(mocks.api!.getCollectionChanges).toHaveBeenCalledTimes(2)
  })

  it.each(['plan', 'cursor'] as const)(
    'removes a partial import after a %s write failure so retry starts cleanly',
    async (failure) => {
      const remoteItem = {
        id: 'item-1',
        collectionId: 'collection-1',
        remoteItemId: 'source-1',
        displayName: 'photo.jpg',
        sourceRevision: 'sha256:one',
        createdRevision: 1,
        mimeType: 'image/jpeg',
        sizeBytes: 42,
        etag: '"etag-1"',
        createdAt: '2026-08-17T00:00:00Z'
      }
      mocks.api = api({
        getCollectionChanges: resetChanges([remoteItem])
      })
      const sessionRef = {
        current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
      }
      const target = {
        remoteItemId: 'collection-1',
        name: 'Sunday',
        parentRemoteItemId: null
      }
      const failureSpy =
        failure === 'plan'
          ? vi.spyOn(syncRefresh, 'applySyncRefreshPlan').mockRejectedValueOnce(new Error('write'))
          : vi.spyOn(syncDB, 'putSyncCursor').mockRejectedValueOnce(new Error('write'))

      await expect(importHhcLineCollection(auth(sessionRef), target)).rejects.toThrow('write')
      const db = await openFileExplorerDB()
      await expect(db.getAll('folder-records')).resolves.toEqual([])
      await expect(db.getAll('folder-items')).resolves.toEqual([])
      await expect(getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')).resolves.toBeUndefined()

      failureSpy.mockRestore()
      await importHhcLineCollection(auth(sessionRef), target)

      await expect(db.getAll('folder-records')).resolves.toHaveLength(1)
      await expect(db.getAll('folder-items')).resolves.toHaveLength(1)
    }
  )

  it('rejects a response completed after the account changes', async () => {
    let resolvePage!: (value: Awaited<ReturnType<HhcAssetApi['listCollections']>>) => void
    mocks.api = api({
      listCollections: vi.fn(
        () =>
          new Promise<Awaited<ReturnType<HhcAssetApi['listCollections']>>>((resolve) => {
            resolvePage = resolve
          })
      )
    })
    const sessionRef: { current: HhcSession | null } = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const pending = listHhcLineCollections(auth(sessionRef))
    await Promise.resolve()
    await Promise.resolve()
    sessionRef.current = { userId: 'user-2', displayName: 'Grace', roles: ['media_sync_user'] }
    resolvePage({ collections: [collection('collection-1', 'Sunday')], hasMore: false })

    await expect(pending).rejects.toThrow('HHC account changed')
  })

  it('rolls back the imported root when the account changes during its final commit', async () => {
    const remoteItem = {
      id: 'item-1',
      collectionId: 'collection-1',
      remoteItemId: 'source-1',
      displayName: 'photo.jpg',
      sourceRevision: 'sha256:one',
      createdRevision: 1,
      mimeType: 'image/jpeg',
      sizeBytes: 42,
      etag: '"etag-1"',
      createdAt: '2026-08-17T00:00:00Z'
    }
    mocks.api = api({
      getCollectionChanges: resetChanges([remoteItem])
    })
    const sessionRef: { current: HhcSession | null } = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    const db = await openFileExplorerDB()
    const put = db.put.bind(db)
    vi.spyOn(db, 'put').mockImplementation(async (storeName, value) => {
      const result = await put(storeName, value)
      if (storeName === 'folder-records' && 'id' in value && value.id.includes(':collection:')) {
        sessionRef.current = {
          userId: 'user-2',
          displayName: 'Grace',
          roles: ['media_sync_user']
        }
      }
      return result
    })

    await expect(
      importHhcLineCollection(auth(sessionRef), {
        remoteItemId: 'collection-1',
        name: 'Sunday',
        parentRemoteItemId: null
      })
    ).rejects.toThrow('HHC account changed')

    await expect(db.getAll('folder-records')).resolves.toEqual([])
    await expect(db.getAll('folder-items')).resolves.toEqual([])
    await expect(getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')).resolves.toBeUndefined()
  })

  it('rejects repeated collection cursors', async () => {
    mocks.api = api({
      listCollections: vi.fn(async () => ({
        collections: [],
        cursor: 'same-cursor',
        hasMore: true
      }))
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await expect(listHhcLineCollections(auth(sessionRef))).rejects.toThrow(
      'Invalid HHC collection pagination'
    )
    expect(mocks.api.listCollections).toHaveBeenCalledTimes(2)
  })

  it('bounds unique collection cursor chains', async () => {
    let page = 0
    mocks.api = api({
      listCollections: vi.fn(async () => {
        page += 1
        if (page > 1_000) throw new Error('unbounded collection pagination escaped')
        return {
          collections: [],
          cursor: `page-${page}`,
          hasMore: true
        }
      })
    })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }

    await expect(listHhcLineCollections(auth(sessionRef))).rejects.toThrow(
      'Invalid HHC collection pagination'
    )
    expect(mocks.api!.listCollections).toHaveBeenCalledTimes(1_000)
  })

  it('waits for a full snapshot when a delta cannot safely update pending entries', async () => {
    const remoteItem = {
      id: 'item-1',
      collectionId: 'collection-1',
      remoteItemId: 'source-1',
      displayName: 'photo.jpg',
      sourceRevision: 'sha256:one',
      createdRevision: 1,
      mimeType: 'image/jpeg',
      sizeBytes: 42,
      etag: '"etag-1"',
      createdAt: '2026-08-17T00:00:00Z'
    }
    const getCollectionChanges = vi
      .fn()
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [remoteItem],
        tombstones: [],
        cursor: 'reset-barrier-1',
        hasMore: true,
        reset: true
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [],
        tombstones: [],
        cursor: 'revision-1',
        hasMore: false,
        reset: false
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [],
        tombstones: [],
        cursor: 'revision-2',
        hasMore: false,
        reset: false
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [remoteItem],
        tombstones: [],
        cursor: 'reset-barrier-2',
        hasMore: true,
        reset: true
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [],
        tombstones: [],
        cursor: 'revision-3',
        hasMore: false,
        reset: false
      })
    mocks.api = api({ getCollectionChanges })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const entry = await getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')
    await putSyncEntry({ ...entry!, status: 'queued' })
    const [root] = await (await openFileExplorerDB()).getAll('folder-records')

    await refreshHhcLineFolder(auth(sessionRef), root.id)

    expect(getCollectionChanges).toHaveBeenNthCalledWith(3, 'collection-1', 'revision-1')
    expect(getCollectionChanges).toHaveBeenNthCalledWith(4, 'collection-1')
  })

  it('does not preserve downloaded metadata when the HHC blob is missing', async () => {
    mocks.electron = true
    const originalItem = {
      id: 'item-1',
      collectionId: 'collection-1',
      remoteItemId: 'source-1',
      displayName: 'photo.jpg',
      sourceRevision: 'sha256:one',
      createdRevision: 1,
      mimeType: 'image/jpeg',
      sizeBytes: 42,
      etag: '"etag-1"',
      createdAt: '2026-08-17T00:00:00Z'
    }
    const getCollectionChanges = vi
      .fn()
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [originalItem],
        tombstones: [],
        cursor: 'reset-barrier',
        hasMore: true,
        reset: true
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [],
        tombstones: [],
        cursor: 'revision-1',
        hasMore: false,
        reset: false
      })
      .mockResolvedValueOnce({
        collection: collection('collection-1', 'Sunday'),
        items: [{ ...originalItem, displayName: 'renamed.jpg', updatedRevision: 2 }],
        tombstones: [],
        cursor: 'revision-2',
        hasMore: false,
        reset: false
      })
    mocks.api = api({ getCollectionChanges })
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const entry = await getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')
    await putSyncEntry({ ...entry!, blobId: entry!.itemId, status: 'available-offline' })
    const [root] = await (await openFileExplorerDB()).getAll('folder-records')

    await refreshHhcLineFolder(auth(sessionRef), root.id)

    const refreshed = await getSyncEntryByRemoteItem('hhc-line:user-1', 'item-1')
    expect(refreshed).toMatchObject({
      name: 'renamed.jpg',
      status: 'remote-only'
    })
    expect(refreshed?.blobId).toBeUndefined()
  })

  it('removes an account-scoped root when the account changes after refresh writes', async () => {
    const sessionRef: { current: HhcSession | null } = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const [root] = await (await openFileExplorerDB()).getAll('folder-records')
    const apply = syncRefresh.applySyncRefreshPlan
    vi.spyOn(syncRefresh, 'applySyncRefreshPlan').mockImplementationOnce(async (plan) => {
      await apply(plan)
      sessionRef.current = {
        userId: 'user-2',
        displayName: 'Grace',
        roles: ['media_sync_user']
      }
    })

    await expect(refreshHhcLineFolder(auth(sessionRef), root.id)).rejects.toThrow(
      'HHC account changed'
    )
    await expect((await openFileExplorerDB()).getAll('folder-records')).resolves.toEqual([])
  })

  it('coalesces refreshes by root while allowing different roots to proceed', async () => {
    const sessionRef = {
      current: { userId: 'user-1', displayName: 'Ada', roles: ['media_sync_user'] }
    }
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-1',
      name: 'Sunday',
      parentRemoteItemId: null
    })
    await importHhcLineCollection(auth(sessionRef), {
      remoteItemId: 'collection-2',
      name: 'Youth',
      parentRemoteItemId: null
    })
    const roots = await (await openFileExplorerDB()).getAll('folder-records')
    const rootByCollection = new Map(roots.map((root) => [root.syncLink!.remoteFolderId, root]))
    const resolvers = new Map<string, (value: HhcAssetCollectionChangePage) => void>()
    const getCollectionChanges = vi.fn(
      (collectionId: string) =>
        new Promise<HhcAssetCollectionChangePage>((resolve) => {
          resolvers.set(collectionId, resolve)
        })
    )
    mocks.api!.getCollectionChanges = getCollectionChanges

    const first = refreshHhcLineFolder(auth(sessionRef), rootByCollection.get('collection-1')!.id)
    const duplicate = refreshHhcLineFolder(
      auth(sessionRef),
      rootByCollection.get('collection-1')!.id
    )
    const independent = refreshHhcLineFolder(
      auth(sessionRef),
      rootByCollection.get('collection-2')!.id
    )
    await vi.waitFor(() => expect(getCollectionChanges).toHaveBeenCalledTimes(2))

    expect(first).toBe(duplicate)
    for (const collectionId of ['collection-1', 'collection-2']) {
      resolvers.get(collectionId)!({
        collection: collection(collectionId, collectionId),
        items: [],
        tombstones: [],
        cursor: `${collectionId}-revision-2`,
        hasMore: false,
        reset: false
      })
    }
    await Promise.all([first, duplicate, independent])
  })
})

it.each(['success', 'revoked'])(
  'discards a delayed %s after unlinking a LINE root',
  async (result) => {
    const currentAuth = auth({ current: { userId: 'user-1', displayName: 'Ada', roles: [] } })
    const id = 'collection-1'
    const control = {
      version: 1 as const,
      collectionId: id,
      state: 'active' as const,
      policyRevision: 1,
      aclRevision: 1,
      bindingGeneration: 1
    }
    const source = {
      ...collection(id, 'Sunday'),
      sourcePolicyVersion: 1 as const,
      aclRevision: 1,
      bindingGeneration: 1
    }
    mocks.api = api({
      getCollectionControl: async () => control,
      getCollectionChanges: async (_, cursor) => ({
        collection: source,
        items: [],
        tombstones: [],
        cursor: cursor ? 'revision_1' : 'barrier',
        hasMore: !cursor,
        reset: !cursor
      })
    })
    await importHhcLineCollection(currentAuth, {
      remoteItemId: id,
      name: 'Sunday',
      parentRemoteItemId: null
    })
    const db = await openFileExplorerDB()
    const [root] = await db.getAll('folder-records')
    let release!: (page: HhcAssetCollectionChangePage) => void
    const original = mocks.api.getCollectionChanges
    let fail!: (error: Error) => void
    const pending = new Promise<HhcAssetCollectionChangePage>((resolve, reject) => {
      fail = reject
      release = resolve
    })
    const changes = vi.fn(() => pending)
    mocks.api.getCollectionChanges = changes
    const refresh = refreshHhcLineFolder(currentAuth, root.id)
    await vi.waitFor(() => expect(changes).toHaveBeenCalledOnce())
    await unlinkSyncRootFolderFromApp(root)
    if (result === 'revoked') {
      mocks.api.getCollectionChanges = original
      await importHhcLineCollection(currentAuth, {
        remoteItemId: id,
        name: 'Sunday',
        parentRemoteItemId: null
      })
      const replacement = await db.get('folder-records', root.id)
      expect(replacement).toBeDefined()
      fail(new HhcAssetApiError('access-revoked', 403))
      await expect(refresh).rejects.toThrow('Sync refresh was revoked')
      expect(await db.get('folder-records', root.id)).toEqual(replacement)
      expect(useFileExplorerStore.getState().folders[root.id]).toEqual(replacement)
      return
    }
    release({
      collection: source,
      items: [],
      tombstones: [],
      cursor: 'revision_2',
      hasMore: false,
      reset: false
    })
    await expect(refresh).rejects.toThrow('Sync refresh was revoked')
    expect(useFileExplorerStore.getState().folders[root.id]).toBeUndefined()
    expect(await db.get('folder-records', root.id)).toBeUndefined()
    expect(await syncDB.getSyncCursor('hhc-line:user-1', id)).toBeUndefined()
  }
)

it('keeps paused data and cursor, then resets after resume without redownloading valid B', async () => {
  const currentAuth = auth({ current: { userId: 'user-1', displayName: 'Ada', roles: [] } })
  const control: import('@shared/hhc-assets').HhcSourceControl = {
    version: 1,
    collectionId: 'collection-1',
    state: 'active' as const,
    policyRevision: 1,
    aclRevision: 1,
    bindingGeneration: 1
  }
  const sourceCollection = {
    ...collection('collection-1', 'Sunday'),
    sourcePolicyVersion: 1 as const,
    aclRevision: 1,
    bindingGeneration: 1
  }
  const sourceItem = {
    id: 'B',
    collectionId: 'collection-1',
    remoteItemId: 'original-B',
    displayName: 'B.jpg',
    sourceRevision: 'checksum',
    createdRevision: 1,
    createdAt: '2026-08-17T00:00:00Z',
    sourceExpiresAt: new Date(Date.now() + 60000).toISOString(),
    etag: 'etag',
    mimeType: 'image/jpeg',
    sizeBytes: 1
  }
  const changes = vi.fn(async (_id: string, cursor?: string) => ({
    collection: sourceCollection,
    items: cursor ? [] : [sourceItem],
    tombstones: [],
    cursor: cursor ? 'revision_1' : 'barrier',
    hasMore: !cursor,
    reset: !cursor
  }))
  const getControl = vi.fn(async () => control)
  mocks.api = api({ getCollectionChanges: changes, getCollectionControl: getControl })
  await importHhcLineCollection(currentAuth, {
    remoteItemId: 'collection-1',
    name: 'Sunday',
    parentRemoteItemId: null
  })
  const db = await openFileExplorerDB()
  const [root] = await db.getAll('folder-records')
  const entry = (await getSyncEntryByRemoteItem('hhc-line:user-1', 'B'))!
  await putSyncEntry({ ...entry, blobId: entry.itemId, status: 'available-offline' })
  await db.put('file-blobs', {
    id: entry.itemId!,
    blob: new Blob(['B']),
    sourceExpiresAt: Date.parse(sourceItem.sourceExpiresAt)
  })
  getControl.mockResolvedValue({ ...control, state: 'paused', policyRevision: 2 })
  await expect(refreshHhcLineFolder(currentAuth, root.id)).rejects.toMatchObject({
    outcome: 'collection-paused'
  })
  await expect(syncDB.getSyncCursor('hhc-line:user-1', 'collection-1')).resolves.toMatchObject({
    cursor: 'revision_1',
    sourceControl: control
  })
  expect(await getSyncEntryByRemoteItem('hhc-line:user-1', 'B')).toMatchObject({
    itemId: entry.itemId,
    status: 'available-offline'
  })
  getControl.mockResolvedValue({ ...control, policyRevision: 3 })
  changes.mockClear()
  const enqueue = vi.spyOn(syncDownloadQueue, 'enqueueSyncDownload').mockResolvedValue(null)
  mocks.offlinePolicy = 'always-offline'
  await refreshHhcLineFolder(currentAuth, root.id)
  expect(changes.mock.calls.some((args) => args.length === 1)).toBe(true)
  expect(enqueue).not.toHaveBeenCalled()
  await expect(getSyncEntryByRemoteItem('hhc-line:user-1', 'B')).resolves.toMatchObject({
    itemId: entry.itemId,
    blobId: entry.itemId,
    status: 'available-offline'
  })
  await expect(syncDB.getSyncCursor('hhc-line:user-1', 'collection-1')).resolves.toMatchObject({
    sourceControl: { policyRevision: 3 }
  })
  const local = (await db.get(
    'folder-items',
    entry.itemId!
  )) as import('@shared/types/folder').FileItemRecord
  const before = getControl.mock.calls.length
  await expect(prepareHhcLinePresentationSource(currentAuth, local)).resolves.toBeNull()
  expect(getControl.mock.calls.length).toBe(before)
})

it('keeps verified legacy and source pages when later discovery fails and retries from the first source page', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const list = vi
    .fn()
    .mockResolvedValueOnce({ collections: [collection('legacy', 'Legacy')], hasMore: false })
    .mockResolvedValueOnce({
      collections: [collection('source-partial', 'Partial')],
      hasMore: true,
      cursor: 'source-next'
    })
    .mockRejectedValueOnce(new HhcAssetApiError('retryable', 503))
  mocks.api = api({ listCollections: list })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).resolves.toEqual({
    folders: [
      { remoteItemId: 'legacy', name: 'Legacy', parentRemoteItemId: null },
      { remoteItemId: 'source-partial', name: 'Partial', parentRemoteItemId: null }
    ],
    incomplete: true
  })
  expect(list.mock.calls).toEqual([
    [undefined, 0],
    [undefined, 1],
    ['source-next', 1]
  ])
  list
    .mockResolvedValueOnce({ collections: [collection('legacy', 'Legacy')], hasMore: false })
    .mockResolvedValueOnce({ collections: [collection('source', 'Source')], hasMore: false })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).resolves.toHaveLength(2)
  expect(list.mock.calls.slice(3)).toEqual([
    [undefined, 0],
    [undefined, 1]
  ])
})

it('does not hide account authorization loss behind partial source results', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const failure = new HhcAssetApiError('auth-required', 401)
  mocks.api = api({
    listCollections: vi
      .fn()
      .mockResolvedValueOnce({ collections: [collection('legacy', 'Legacy')], hasMore: false })
      .mockRejectedValueOnce(failure)
  })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).rejects.toBe(failure)
})

it('discards the previous session list even if the same account signs in again', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const generationRef = { current: 0 }
  mocks.api = api({
    listCollections: vi
      .fn()
      .mockResolvedValueOnce({ collections: [], hasMore: false })
      .mockImplementationOnce(async () => {
        generationRef.current++
        return { collections: [collection('stale', 'Stale group')], hasMore: false }
      })
  })
  await expect(listHhcLineCollectionChoices(auth(sessionRef, generationRef))).rejects.toMatchObject(
    {
      classification: 'auth-required'
    }
  )
})

it('keeps authorized sources and the retry affordance across a partially filtered page and a complete final page', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  mocks.api = api({
    listCollections: vi
      .fn()
      .mockResolvedValueOnce({ collections: [], hasMore: false })
      .mockResolvedValueOnce({ collections: [], incomplete: true, hasMore: true, cursor: 'next' })
      .mockResolvedValueOnce({ collections: [collection('active', 'Active')], hasMore: false })
  })
  expect(await listHhcLineCollectionChoices(auth(sessionRef))).toEqual({
    folders: [{ remoteItemId: 'active', name: 'Active', parentRemoteItemId: null }],
    incomplete: true
  })
})

it.each([
  new HhcAssetApiError('access-revoked', 403),
  new HhcAssetApiError('fatal', 400),
  new HhcAssetApiError('retryable', 403, 'dependency-unavailable')
])('discards all earlier pages on permanent source discovery failure', async (failure) => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  mocks.api = api({
    listCollections: vi
      .fn()
      .mockResolvedValueOnce({ collections: [collection('legacy', 'Legacy')], hasMore: false })
      .mockResolvedValueOnce({
        collections: [collection('source', 'Source')],
        hasMore: true,
        cursor: 'next'
      })
      .mockRejectedValueOnce(failure)
  })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).rejects.toBe(failure)
})

it('keeps only the current legacy results when an older server stops at a paused source', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  mocks.api = api({
    listCollections: vi
      .fn()
      .mockResolvedValueOnce({ collections: [collection('legacy', 'Legacy')], hasMore: false })
      .mockRejectedValueOnce(new HhcAssetApiError('retryable', 423, 'collection-paused'))
  })
  expect(await listHhcLineCollectionChoices(auth(sessionRef))).toEqual({
    folders: [{ remoteItemId: 'legacy', name: 'Legacy', parentRemoteItemId: null }],
    incomplete: true
  })
})

it('keeps the first legacy page and reads the source scope after a retryable legacy page failure', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const list = vi
    .fn()
    .mockResolvedValueOnce({
      collections: [collection('legacy', 'Legacy')],
      hasMore: true,
      cursor: 'next'
    })
    .mockRejectedValueOnce(new HhcAssetApiError('retryable', 503))
    .mockResolvedValueOnce({ collections: [collection('source', 'Source')], hasMore: false })
  mocks.api = api({ listCollections: list })
  expect(await listHhcLineCollectionChoices(auth(sessionRef))).toEqual({
    folders: [
      { remoteItemId: 'legacy', name: 'Legacy', parentRemoteItemId: null },
      { remoteItemId: 'source', name: 'Source', parentRemoteItemId: null }
    ],
    incomplete: true
  })
  expect(list.mock.calls).toEqual([
    [undefined, 0],
    ['next', 0],
    [undefined, 1]
  ])
})

it('reports total unavailability when neither scope returns a page and retries both scopes from the beginning', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const list = vi
    .fn()
    .mockRejectedValueOnce(new HhcAssetApiError('retryable', 503))
    .mockRejectedValueOnce(new HhcAssetApiError('retryable', 503))
    .mockResolvedValueOnce({ collections: [], hasMore: false })
    .mockResolvedValueOnce({ collections: [], hasMore: false })
  mocks.api = api({ listCollections: list })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).rejects.toMatchObject({
    classification: 'retryable'
  })
  expect(await listHhcLineCollectionChoices(auth(sessionRef))).toEqual([])
  expect(list.mock.calls).toEqual([
    [undefined, 0],
    [undefined, 1],
    [undefined, 0],
    [undefined, 1]
  ])
})

it('does not request the source scope after legacy authorization loss', async () => {
  const sessionRef = { current: { userId: 'user-1', displayName: 'Ada', roles: [] } }
  const error = new HhcAssetApiError('access-revoked', 403)
  const list = vi
    .fn()
    .mockResolvedValueOnce({
      collections: [collection('legacy', 'Legacy')],
      hasMore: true,
      cursor: 'next'
    })
    .mockRejectedValueOnce(error)
  mocks.api = api({ listCollections: list })
  await expect(listHhcLineCollectionChoices(auth(sessionRef))).rejects.toBe(error)
  expect(list.mock.calls).toEqual([
    [undefined, 0],
    ['next', 0]
  ])
})
