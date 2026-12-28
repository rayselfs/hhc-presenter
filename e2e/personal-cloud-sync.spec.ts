import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page
} from '@playwright/test'
import { completeOnboarding } from './helpers'
import type {
  PersonalMutationRequest,
  PersonalMutationResult,
  PersonalRemoteNode
} from '../src/shared/personal-cloud'

async function installAccount(context: BrowserContext): Promise<void> {
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'qa-owner', roles: [], exp: 4102444800 })).toString('base64url')}.signature`
  await context.route('https://account.alive.org.tw/api/account/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const json = path.endsWith('/session')
      ? {
          authenticated: true,
          user: {
            id: 'qa-owner',
            email: 'cloud-qa@example.com',
            display_name: 'Cloud QA',
            avatar_url: null
          },
          permissions: ['presenter:cloud:manage'],
          permission_availability: { status: 'available' }
        }
      : path.endsWith('/csrf-token')
        ? { csrf_token: 'qa-csrf' }
        : { access_token: token, expires_in: 3600 }
    await route.fulfill({ json })
  })
}

async function verifyConflict(browser: Browser, purged: boolean): Promise<void> {
  test.setTimeout(90000)
  const contexts = await Promise.all([browser.newContext(), browser.newContext()])
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6ZaoAAAAASUVORK5CYII=',
    'base64'
  )
  let remote: PersonalRemoteNode = {
    id: 'image',
    collectionId: 'space',
    kind: 'file',
    name: 'original.png',
    assetId: 'asset-image',
    revision: 1
  }
  const receipts = new Map<string, PersonalMutationResult>()
  let lostResponse = false
  const requests: PersonalMutationRequest[] = []
  const install = async (context: BrowserContext): Promise<void> => {
    await installAccount(context)
    await context.route('https://www.alive.org.tw/api/assets/personal-space**', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.endsWith('/changes')) {
        await route.fulfill({
          json: {
            collection: { id: 'space', revision: remote.revision },
            items: [remote],
            nextCursor: `cursor-${remote.revision}`,
            hasMore: false,
            reset: true
          }
        })
      } else if (path.endsWith('/content')) {
        await route.fulfill({ contentType: 'image/png', body: png })
      } else if (path.endsWith('/usage')) {
        await route.fulfill({
          json: {
            activeBytes: png.byteLength,
            trashBytes: 0,
            protectedBytes: 0,
            usedBytes: png.byteLength,
            quotaBytes: 100 * 1024 ** 3,
            overrideBytes: null
          }
        })
      } else if (path.endsWith('/mutations')) {
        const operation: PersonalMutationRequest = request.postDataJSON()
        requests.push(operation)
        const receipt = receipts.get(operation.operationId)
        if (receipt) {
          await route.fulfill({ json: receipt })
          return
        }
        if (operation.expectedRevision !== remote.revision) {
          await route.fulfill({
            status: 409,
            json: { error: { code: 'AST_CONFLICT', message: 'Revision changed' } }
          })
          return
        }
        expect(operation.type).toBe('rename')
        remote = { ...remote, name: operation.name!, revision: remote.revision + 1 }
        const result = {
          itemId: remote.id,
          nodeRevision: remote.revision,
          collectionRevision: remote.revision
        }
        receipts.set(operation.operationId, result)
        if (!lostResponse) {
          lostResponse = true
          await route.abort('failed')
          return
        }
        await route.fulfill({ json: result })
      } else {
        await route.fulfill({
          json: {
            id: 'space',
            revision: remote.revision,
            usedBytes: png.byteLength,
            quotaBytes: 100 * 1024 ** 3
          }
        })
      }
    })
  }
  const open = async (context: BrowserContext): Promise<Page> => {
    await install(context)
    const page = await context.newPage()
    await page.goto('/')
    await completeOnboarding(page)
    await page.getByRole('link', { name: 'Cloud documents', exact: true }).click()
    await expect(
      page.locator('[data-file-item][role="button"]').filter({ hasText: 'original.png' })
    ).toBeVisible()
    return page
  }
  const rename = async (page: Page, current: string, next: string): Promise<void> => {
    await page
      .locator('[data-file-item][role="button"]')
      .filter({ hasText: current })
      .click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
    const input = page.locator('textarea[aria-label]').filter({ visible: true })
    await input.fill(next)
    await input.press('Enter')
    await expect(
      page.locator('[data-file-item][role="button"]').filter({ hasText: `${next}.png` })
    ).toBeVisible()
  }
  try {
    const [a, b] = await Promise.all(contexts.map(open))
    await contexts[0].setOffline(true)
    await rename(a, 'original.png', 'offline')
    await rename(b, 'original.png', 'cloud')
    await expect.poll(() => remote.name).toBe('cloud.png')
    await expect
      .poll(() => requests.filter((request) => request.name === 'cloud.png').length, {
        timeout: 20000
      })
      .toBe(2)
    await expect(b.getByText('Cloud folder · Synced', { exact: true })).toHaveCount(0)
    expect(requests.filter((request) => request.name === 'cloud.png')).toHaveLength(2)
    expect(receipts.size).toBe(1)
    if (purged) {
      remote = {
        ...remote,
        revision: remote.revision + 1,
        assetId: undefined,
        deletedAt: new Date().toISOString(),
        purged: true
      }
    }
    await contexts[0].setOffline(false)
    await a.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(a.getByRole('button', { name: 'Save a local copy', exact: true })).toBeVisible({
      timeout: 20000
    })
    await a.getByRole('button', { name: 'Save a local copy', exact: true }).click()
    await a
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Save a local copy', exact: true })
      .click()
    const cloudItem = a.locator('[data-file-item][role="button"]').filter({ hasText: 'cloud.png' })
    if (purged) {
      await expect(a.getByRole('button', { name: 'Save a local copy', exact: true })).toBeHidden({
        timeout: 20000
      })
      await expect(cloudItem).toHaveCount(0)
    } else {
      await expect(cloudItem).toBeVisible({ timeout: 20000 })
    }
    const copies = await a.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('hhc-file-explorer')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const tx = db.transaction(['folder-items', 'file-blobs'])
      const blobs = new Promise<Array<{ id: string; blob: Blob }>>((resolve, reject) => {
        const request = tx.objectStore('file-blobs').getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const items = await new Promise<
        Array<{ name: string; url: string; personalOwnerId?: string; expiresAt: number | null }>
      >((resolve) => {
        const request = tx.objectStore('folder-items').getAll()
        request.onsuccess = () => resolve(request.result)
      })
      const sources = await blobs
      db.close()
      return Promise.all(
        items
          .filter((item) => item.name === 'offline.png' && !item.personalOwnerId)
          .map(async (item) => {
            if (item.expiresAt !== null) throw new Error('Recovery backup must be permanent')
            const source = sources.find((record) => record.id === item.url.slice(5))
            if (!source?.blob) throw new Error('Missing local backup bytes')
            return Array.from(new Uint8Array(await source.blob.arrayBuffer()))
          })
      )
    })
    expect(copies).toEqual([Array.from(png)])
    expect(remote.name).toBe('cloud.png')
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
}

for (const purged of [false, true]) {
  test(`two clients preserve an offline rename after a remote ${purged ? 'purge' : 'rename'} and replay a lost commit response`, async ({
    browser
  }) => {
    await verifyConflict(browser, purged)
  })
}

test('opens a nested shared image and stops displaying it when the grant is withdrawn', async ({
  context,
  page
}) => {
  await context.route('https://**/*', (route) => route.abort())
  await installAccount(context)
  const collection = { id: 'space', revision: 1, usedBytes: 0, quotaBytes: 100 * 1024 ** 3 }
  await context.route('https://www.alive.org.tw/api/assets/personal-space**', (route) => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({
      json: path.endsWith('/changes')
        ? { collection, items: [], nextCursor: 'done', hasMore: false, reset: true }
        : path.endsWith('/usage')
          ? { ...collection, activeBytes: 0, trashBytes: 0, protectedBytes: 0, overrideBytes: null }
          : collection
    })
  })
  const png = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 141
      canvas.height = 96
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = 'blue'
      ctx.fillRect(0, 0, 141, 96)
      return canvas.toDataURL().split(',')[1]
    }),
    'base64'
  )
  const root = { id: 'folder', collectionId: 'other', kind: 'folder', name: 'Photos', revision: 1 }
  const child = { ...root, id: 'child', parentId: 'folder', name: 'Event' }
  const image = {
    ...root,
    id: 'photo',
    parentId: 'child',
    name: 'Sample.png',
    kind: 'file',
    assetId: 'image',
    mimeType: 'image/png',
    sizeBytes: png.length
  }
  const grant = { grantId: 'grant', ownerUserId: 'other', collectionRevision: 1, root }
  let revoked = false
  let checked = false
  await context.route('https://www.alive.org.tw/api/assets/shared-folders**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/content')) return route.fulfill({ contentType: 'image/png', body: png })
    if (path.endsWith('/snapshot')) {
      if (revoked) {
        checked = true
        return route.fulfill({ status: 403, json: { error: 'access denied' } })
      }
      return route.fulfill({
        json: {
          grantId: 'grant',
          collectionRevision: 1,
          items: [root, child, image],
          nextCursor: '',
          hasMore: false,
          reset: true
        }
      })
    }
    return route.fulfill({ json: { folders: [{ ...grant, collectionRevision: revoked ? 2 : 1 }] } })
  })
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/shared-files')
  const row = (name: string): Locator =>
    page.locator('[data-item-id]').filter({ hasText: name }).first()
  await expect(row('Photos')).toBeVisible({ timeout: 10_000 })
  await row('Photos').dblclick()
  await row('Event').dblclick()
  const screen = context.waitForEvent('page', { timeout: 10_000 })
  await row('Sample.png').dblclick()
  const projection = await screen
  const showing = async (): Promise<boolean> =>
    !projection.isClosed() &&
    projection
      .evaluate(() => Array.from(document.images).some((img) => img.naturalWidth === 141))
      .catch(() => false)
  await expect.poll(showing, { timeout: 10_000 }).toBe(true)
  revoked = true
  await page.goto('/#/shared-files')
  await expect.poll(() => checked).toBe(true)
  await expect.poll(showing).toBe(false)
  await expect(row('Sample.png')).toHaveCount(0)
})
