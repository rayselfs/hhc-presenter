import { waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PersonalChangePage } from '@shared/personal-cloud'
import type { PersonalCloudProvider } from '../personal-cloud-provider'
import { openFileExplorerDB, resetFileExplorerDBForTests } from '../file-explorer-db'
import { getDerivedAsset, resetMediaWorkDBForTests } from '../media-work-db'
import { acquirePersonalSyncLease, commitPersonalLocalMutation } from '../personal-sync-db'
import {
  commitPersonalChangePage,
  personalLocalNodeId,
  pullPersonalChanges
} from '../personal-sync-pull'
import { lockMediaResources } from '../media-resource-locks'
import { usePersonalSyncStore } from '../../stores/personal-sync'

const { mockEnsureSourceMediaMetadata, mockGenerateThumbnail } = vi.hoisted(() => ({
  mockEnsureSourceMediaMetadata: vi.fn(),
  mockGenerateThumbnail: vi.fn()
}))

vi.mock('../media-metadata', () => ({
  ensureSourceMediaMetadata: mockEnsureSourceMediaMetadata
}))

vi.mock('../thumbnail-generator', () => ({
  generateThumbnail: mockGenerateThumbnail
}))

const page: PersonalChangePage = {
  collection: { id: 'space', revision: 100 },
  items: [
    {
      id: 'remote',
      collectionId: 'space',
      kind: 'file',
      name: 'image.png',
      revision: 1,
      assetId: 'asset'
    }
  ],
  nextCursor: 'next',
  hasMore: false,
  reset: true
}
const signal = (): AbortSignal => new AbortController().signal
beforeEach(async () => {
  vi.clearAllMocks()
  await Promise.all([resetFileExplorerDBForTests(), resetMediaWorkDBForTests()])
  Object.defineProperty(window, 'api', { configurable: true, value: undefined })
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-source')
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  globalThis.fetch = vi.fn(
    async () =>
      new Response(new Uint8Array([112, 110, 103]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' }
      })
  )
  mockEnsureSourceMediaMetadata.mockResolvedValue(null)
  mockGenerateThumbnail.mockResolvedValue('data:image/jpeg;base64,dGh1bWI=')
  usePersonalSyncStore.setState({ activeOwnerId: 'alice' })
  const db = await openFileExplorerDB()
  await db.put('personal-sync-state', {
    ownerId: 'alice',
    collectionId: 'space',
    rootId: 'root',
    collectionRevision: 0,
    sequence: 0
  })
  await acquirePersonalSyncLease('alice', 'worker')
})

it('prepares a thumbnail after a downloaded personal snapshot commits', async () => {
  const api = {
    ensureSpace: vi.fn(async () => ({
      ...page.collection,
      usedBytes: 3,
      quotaBytes: 100 * 1024 ** 3
    })),
    getUsage: vi.fn(async () => ({
      activeBytes: 3,
      trashBytes: 0,
      protectedBytes: 0,
      usedBytes: 3,
      quotaBytes: 100 * 1024 ** 3,
      overrideBytes: null
    })),
    getChanges: vi.fn(async () => page),
    createUpload: vi.fn(async () => {
      throw new Error('unused')
    }),
    getUpload: vi.fn(async () => {
      throw new Error('unused')
    }),
    completeUpload: vi.fn(async () => {
      throw new Error('unused')
    }),
    mutate: vi.fn(async () => {
      throw new Error('unused')
    }),
    purgeTrash: vi.fn(async () => ({ purgedItemIds: [] })),
    uploadSnapshot: vi.fn(async () => undefined),
    downloadSnapshot: vi.fn(async () => ({
      id: 'snapshot',
      blob: new Blob(['one'], { type: 'image/png' }),
      storage: 'indexed-db' as const,
      size: 3,
      mimeType: 'image/png'
    }))
  } satisfies PersonalCloudProvider

  await pullPersonalChanges('alice', 'worker', api, signal())

  await waitFor(async () => {
    expect(await getDerivedAsset('snapshot', 'cover-thumbnail')).toMatchObject({
      status: 'ready',
      mimeType: 'image/jpeg'
    })
  })
  expect(
    await (await openFileExplorerDB()).get('folder-items', 'personal:space:remote')
  ).toBeDefined()
})

it('commits a page with its snapshot and advances only to revisions actually observed', async () => {
  await commitPersonalChangePage(
    'alice',
    'worker',
    undefined,
    page,
    new Map([
      ['remote', { id: 'snapshot', blob: new Blob(['one']), size: 3, mimeType: 'image/png' }]
    ]),
    signal()
  )
  const db = await openFileExplorerDB()
  expect(await db.get('personal-sync-state', 'alice')).toMatchObject({
    cursor: 'next',
    collectionRevision: 1
  })
  expect(await db.get('folder-items', personalLocalNodeId('space', 'remote'))).toMatchObject({
    personalOwnerId: 'alice',
    url: 'blob:snapshot',
    expiresAt: null
  })
})

it('journals a cloud purge and frees the snapshot after playback ends', async () => {
  const release = lockMediaResources(['snapshot'])
  await commitPersonalChangePage(
    'alice',
    'worker',
    undefined,
    page,
    new Map([
      ['remote', { id: 'snapshot', blob: new Blob(['one']), size: 3, mimeType: 'image/png' }]
    ]),
    signal()
  )
  await commitPersonalChangePage(
    'alice',
    'worker',
    'next',
    {
      ...page,
      items: [
        {
          ...page.items[0],
          revision: 2,
          assetId: undefined,
          deletedAt: new Date().toISOString(),
          purged: true
        }
      ],
      nextCursor: 'purged'
    },
    new Map(),
    signal()
  )
  const db = await openFileExplorerDB()
  expect(await db.get('folder-items', personalLocalNodeId('space', 'remote'))).toBeUndefined()
  expect(
    await db.get('personal-sync-nodes', personalLocalNodeId('space', 'remote'))
  ).toBeUndefined()
  expect(await db.get('file-blobs', 'snapshot')).toMatchObject({ refCount: 0 })
  expect(await db.getAll('resource-cleanup-journal')).toMatchObject([
    { blobId: 'snapshot', deleteBlobRecord: true }
  ])
  release()
  await waitFor(async () => {
    expect(await db.get('file-blobs', 'snapshot')).toBeUndefined()
    expect(await db.getAll('resource-cleanup-journal')).toEqual([])
  })
})

it('rolls back the entire page and cursor when one active file has no download', async () => {
  await expect(
    commitPersonalChangePage(
      'alice',
      'worker',
      undefined,
      {
        ...page,
        items: [
          { id: 'folder', collectionId: 'space', kind: 'folder', name: 'Folder', revision: 1 },
          ...page.items
        ]
      },
      new Map(),
      signal()
    )
  ).rejects.toThrow('download')
  const db = await openFileExplorerDB()
  expect(await db.get('folder-records', personalLocalNodeId('space', 'folder'))).toBeUndefined()
  expect(await db.get('personal-sync-state', 'alice')).not.toHaveProperty('cursor')
})

it('retains a local edit made while the remote content was downloading', async () => {
  await commitPersonalLocalMutation({
    ownerId: 'alice',
    nodeId: 'local',
    remoteId: 'remote',
    operationId: 'operation',
    localRevision: 1,
    catalog: {
      id: 'local',
      parentId: 'root',
      type: 'file',
      name: 'Local.png',
      size: 3,
      mimeType: 'image/png',
      url: 'blob:local-blob',
      createdAt: 1,
      sortIndex: 0,
      expiresAt: null
    },
    mutation: { type: 'create-file', name: 'Local.png', parentId: '' },
    snapshot: { id: 'local-blob', blob: new Blob(['two']), size: 3 }
  })
  await commitPersonalChangePage(
    'alice',
    'worker',
    undefined,
    page,
    new Map([
      ['remote', { id: 'remote-blob', blob: new Blob(['one']), size: 3, mimeType: 'image/png' }]
    ]),
    signal()
  )
  const db = await openFileExplorerDB()
  expect(await db.get('folder-items', 'local')).toMatchObject({
    name: 'Local.png',
    url: 'blob:local-blob'
  })
  expect(await db.get('personal-sync-nodes', 'local')).toMatchObject({
    remoteHead: page.items[0],
    remoteRevision: 0
  })
  expect(await db.get('file-blobs', 'remote-blob')).toBeUndefined()
  expect(await db.getAll('personal-sync-outbox')).toHaveLength(1)
})

it('does not advance the observed collection revision halfway through pagination', async () => {
  await commitPersonalChangePage(
    'alice',
    'worker',
    undefined,
    {
      ...page,
      items: [{ id: 'folder', collectionId: 'space', kind: 'folder', name: 'Folder', revision: 5 }],
      hasMore: true
    },
    new Map(),
    signal()
  )
  const db = await openFileExplorerDB()
  expect(await db.get('personal-sync-state', 'alice')).toMatchObject({
    collectionRevision: 0,
    pullRevision: 5
  })
  await commitPersonalChangePage(
    'alice',
    'worker',
    'next',
    { ...page, items: [], nextCursor: 'done' },
    new Map(),
    signal()
  )
  expect(await db.get('personal-sync-state', 'alice')).toMatchObject({
    collectionRevision: 5,
    cursor: 'done'
  })
})

it('frees a replaced snapshot while keeping the new content after a journal retry', async () => {
  const db = await openFileExplorerDB()
  const snapshots = (id: string): Parameters<typeof commitPersonalChangePage>[4] =>
    new Map([['remote', { id, blob: new Blob(['abc']), size: 3, mimeType: 'image/png' }]])
  await commitPersonalChangePage('alice', 'worker', undefined, page, snapshots('before'), signal())
  await commitPersonalChangePage(
    'alice',
    'worker',
    'next',
    {
      ...page,
      items: [{ ...page.items[0], revision: 2, assetId: 'second' }]
    },
    snapshots('after'),
    signal()
  )
  await waitFor(async () => expect(await db.get('file-blobs', 'before')).toBeUndefined())
  expect(await db.get('file-blobs', 'after')).toMatchObject({ refCount: 1 })
  expect(await db.get('folder-items', personalLocalNodeId('space', 'remote'))).toMatchObject({
    url: 'blob:after'
  })
})
