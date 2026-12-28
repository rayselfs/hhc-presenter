import { test, expect, type Locator } from '@playwright/test'
import { completeOnboarding } from './helpers'
test('LINE cached images to custom local folder', async ({ page }) => {
  await page.route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page.evaluate(async () => {
    const open = (name: string): Promise<IDBDatabase> =>
      new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open(name)
        r.onsuccess = () => resolve(r.result)
      })
    const db = await open('hhc-file-explorer'),
      media = await open('hhc-media-work')
    const pictures = await Promise.all(
      ['red', 'green', 'blue'].map(
        (color) =>
          new Promise<Blob>((resolve) => {
            const c = document.createElement('canvas')
            c.width = 120
            c.height = 80
            const g = c.getContext('2d')!
            g.fillStyle = color
            g.fillRect(0, 0, 120, 80)
            c.toBlob((b) => resolve(b!))
          })
      )
    )
    const t = db.transaction(['folder-records', 'folder-items', 'file-blobs'], 'readwrite'),
      m = media.transaction('derived-assets', 'readwrite')
    const common = { sortIndex: 0, createdAt: Date.now(), expiresAt: null, parentId: 'file-root' }
    t.objectStore('folder-records').put({
      ...common,
      id: 'line',
      name: 'Line test',
      syncLink: {
        providerType: 'hhc-line',
        providerConnectionId: 'fixture',
        remoteFolderId: 'test',
        status: 'active'
      }
    })
    t.objectStore('folder-records').put({ ...common, id: 'dest', name: 'My folder', sortIndex: 1 })
    pictures.forEach((blob, i) => {
      const id = 'img-' + i
      t.objectStore('folder-items').put({
        ...common,
        id,
        parentId: 'line',
        type: 'file',
        name: id + '.png',
        mimeType: 'image/png',
        url: 'blob:' + id,
        size: blob.size,
        sortIndex: i
      })
      t.objectStore('file-blobs').put({
        id,
        blob,
        size: blob.size,
        storage: 'indexed-db',
        refCount: 1
      })
      m.objectStore('derived-assets').put({
        id,
        sourceBlobId: id,
        lookupKey: id + ':cover-thumbnail:default',
        kind: 'cover-thumbnail',
        variant: 'default',
        status: 'ready',
        storage: 'indexed-db',
        blob
      })
    })
    await Promise.all([t, m].map((tx) => new Promise((resolve) => (tx.oncomplete = resolve))))
    db.close()
    media.close()
  })
  await page.reload()
  const row = (id: string): Locator => page.locator('[data-item-id="' + id + '"]').first()
  await row('line').dblclick()
  await expect(page.locator('[data-item-id] img')).toHaveCount(3)
  await row('img-0').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ControlOrMeta+c')
  await page.locator('nav[aria-label="Folder path"] button').first().click()
  await row('dest').dblclick()
  await expect(page.getByText('My folder', { exact: true }).first()).toBeVisible()
  await page.keyboard.press('ControlOrMeta+v')
  await expect(page.getByText(/^img-\d.png$/)).toHaveCount(3)
  const read = (): Promise<{ decoded: number[]; thumbs: number; jobs: number; images: number }> =>
    page.evaluate(async () => {
      const open = (name: string): Promise<IDBDatabase> =>
        new Promise<IDBDatabase>((resolve) => {
          const r = indexedDB.open(name)
          r.onsuccess = () => resolve(r.result)
        })
      const db = await open('hhc-file-explorer'),
        media = await open('hhc-media-work')
      type RecordRow = {
        parentId: string
        id: string
        url: string
        blob: Blob
        kind: string
        sourceBlobId: string
      }
      const all = (db: IDBDatabase, key: string): Promise<RecordRow[]> =>
        new Promise<RecordRow[]>((resolve) => {
          const r = db.transaction(key).objectStore(key).getAll()
          r.onsuccess = () => resolve(r.result)
        })
      const copies = (await all(db, 'folder-items')).filter((i) => i.parentId === 'dest')
      const ids = copies.map((i) => i.url.slice(5))
      const files = (await all(db, 'file-blobs')).filter((i) => ids.includes(i.id))
      const decoded = await Promise.all(
        files.map(async (i) => (await createImageBitmap(i.blob)).width)
      )
      const thumbs = (await all(media, 'derived-assets')).filter(
        (i) => ids.includes(i.sourceBlobId) && i.kind === 'cover-thumbnail'
      ).length
      const jobs = (await all(media, 'jobs')).filter((i) => ids.includes(i.sourceBlobId)).length
      db.close()
      media.close()
      return {
        decoded,
        thumbs,
        jobs,
        images: document.querySelectorAll('[data-item-id] img').length
      }
    })
  await expect.poll(read).toMatchObject({ decoded: [120, 120, 120], thumbs: 3, images: 3 })
  await page.goto('/#/files')
  await page.evaluate(async () => {
    const open = (name: string): Promise<IDBDatabase> =>
      new Promise((resolve) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => resolve(request.result)
      })
    const db = await open('hhc-file-explorer')
    const media = await open('hhc-media-work')
    const tx = db.transaction(['folder-items', 'file-blobs'], 'readwrite')
    const copies = await new Promise<Array<{ url: string; parentId: string }>>((resolve) => {
      const req = tx.objectStore('folder-items').getAll()
      req.onsuccess = () => resolve(req.result.filter((row) => row.parentId === 'dest'))
    })
    for (let i = 0; i < 3; i++) {
      tx.objectStore('folder-items').delete('img-' + i)
      tx.objectStore('file-blobs').delete('img-' + i)
    }
    const cache = media.transaction('derived-assets', 'readwrite')
    const assets = cache.objectStore('derived-assets')
    const request = assets.getAll()
    request.onsuccess = () => {
      const asset = request.result.find((asset) => asset.sourceBlobId === copies[0].url.slice(5))
      assets.put({ ...asset, blob: new Blob(['corrupt'], { type: 'image/jpeg' }) })
    }
    await Promise.all(
      [tx, cache].map(
        (transaction) =>
          new Promise((resolve, reject) => {
            transaction.oncomplete = resolve
            transaction.onabort = reject
          })
      )
    )
    db.close()
    media.close()
  })
  await page.reload()
  await row('dest').dblclick()
  await expect(page.getByText(/^img-\d.png$/)).toHaveCount(3)
  await expect.poll(read).toMatchObject({ decoded: [120, 120, 120], thumbs: 3, images: 3 })
  const channel = (locator: Locator): Promise<number> =>
    locator
      .evaluate(async (node) => {
        const img = node as HTMLImageElement
        await img.decode()
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(img, 0, 0, 1, 1)
        const rgb = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3)
        return rgb.indexOf(Math.max(...rgb))
      })
      .catch(() => -1)
  for (let i = 0; i < 3; i++) {
    const image = page.locator('[data-item-id] img[alt="img-' + i + '.png"]').first()
    await expect.poll(() => channel(image), { timeout: 10_000 }).toBe(i)
  }
  const next = page.context().waitForEvent('page')
  await page.getByText('img-0.png', { exact: true }).first().dblclick()
  const screen = await next
  for (let i = 0; i < 3; i++) {
    if (i) await page.keyboard.press('ArrowRight')
    await expect.poll(() => channel(screen.locator('img:visible').first())).toBe(i)
  }

  await page.getByTestId('media-back-to-files').click()
  await page.goto('/#/files')
  await page.reload()
  if (!(await row('dest').isVisible()))
    await page.locator('nav[aria-label="Folder path"] button').first().click()
  await row('dest').click()
  await page.keyboard.press('Delete')
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Move to trash', exact: true }).click()
  await expect(row('dest')).toHaveCount(0)
  await page.goto('/#/trash')
  await row('dest').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete Permanently' }).click()
  await expect(dialog).toContainText('3 entries')
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(row('dest')).toHaveCount(0)
  await page.reload()
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const count = async (name: string, stores: string[]): Promise<number[]> => {
          const db = await new Promise<IDBDatabase>((resolve) => {
            const req = indexedDB.open(name)
            req.onsuccess = () => resolve(req.result)
          })
          const result = await Promise.all(
            stores.map(
              (store) =>
                new Promise<number>((resolve) => {
                  const req = db.transaction(store).objectStore(store).getAll()
                  req.onsuccess = () =>
                    resolve(
                      req.result.filter((row) => !row.sourceBlobId?.startsWith('img-')).length
                    )
                })
            )
          )
          db.close()
          return result
        }
        return [
          ...(await count('hhc-file-explorer', [
            'folder-items',
            'file-blobs',
            'resource-cleanup-journal'
          ])),
          ...(await count('hhc-media-work', ['derived-assets']))
        ]
      })
    )
    .toEqual([0, 0, 0, 0])
})
test('trash and expiry on startup', async ({ page }) => {
  await page.route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('hhc-file-explorer')
      r.onsuccess = () => resolve(r.result)
    })
    const t = db.transaction(['folder-records', 'folder-items', 'file-blobs'], 'readwrite')
    const common = { sortIndex: 0, createdAt: 1, expiresAt: null, parentId: 'file-root' }
    t.objectStore('folder-records').put({ ...common, id: 'custom', name: 'Custom' })
    for (const [id, extra] of Object.entries({
      nested: { parentId: 'custom', originalParentId: 'custom', deletedAt: Date.now() - 1000 },
      recent: { deletedAt: Date.now() - 1000 },
      old: { deletedAt: 1 },
      expired: { expiresAt: 1 }
    })) {
      t.objectStore('folder-items').put({
        ...common,
        id,
        type: 'file',
        name: id + '.txt',
        url: 'blob:' + id,
        mimeType: 'text/plain',
        size: 1,
        ...extra
      })
      t.objectStore('file-blobs').put({ id, blob: new Blob(['a']), refCount: 1 })
    }
    await new Promise((r) => (t.oncomplete = r))
    db.close()
  })
  await page.goto('/#/trash')
  await page.reload()
  await expect(page.getByText('nested.txt', { exact: true })).toBeVisible()
  await expect(page.getByText('recent.txt', { exact: true })).toBeVisible()
  const row = page.locator('[data-item-id="expired"]').first()
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Restore' }).click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('recent.txt', { exact: true })).toBeVisible()
  await expect(row).toHaveCount(0)
})
test('compare actual output volume and slider', async ({ page, context }) => {
  await page.route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles('e2e/fixtures/vlc/healthy.mp4')
  const popup = context.waitForEvent('page')
  await page.getByText('healthy.mp4', { exact: true }).first().dblclick()
  const projection = await popup
  const output = projection.locator('video').first()
  await expect(output).toBeAttached()
  const slider = page.locator('.vol-range').first()
  const btn = slider.locator('../..').locator('button').first()
  await btn.hover()
  await slider.fill('0.2')
  await expect.poll(() => output.evaluate((el: HTMLVideoElement) => el.volume)).toBeCloseTo(0.2)
  await slider.press('Home')
  await expect.poll(() => output.evaluate((el: HTMLVideoElement) => el.volume)).toBe(0)
  await btn.click()
  await expect.poll(() => output.evaluate((el: HTMLVideoElement) => el.volume)).toBeCloseTo(0.2)
  await expect(slider).toHaveValue('0.2')
})
test('stale delete confirmation in two tabs', async ({ page, context }) => {
  await context.route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('hhc-file-explorer')
      r.onsuccess = () => resolve(r.result)
    })
    const t = db.transaction(['folder-items', 'file-blobs'], 'readwrite')
    t.objectStore('folder-items').put({
      id: 'restoreme',
      type: 'file',
      sortIndex: 0,
      createdAt: 1,
      expiresAt: null,
      name: 'restoreme.txt',
      url: 'blob:restoreme',
      mimeType: 'text/plain',
      size: 1,
      parentId: 'file-root',
      originalParentId: 'file-root',
      deletedAt: Date.now()
    })
    t.objectStore('file-blobs').put({ id: 'restoreme', blob: new Blob(['a']), refCount: 1 })
    await new Promise((r) => (t.oncomplete = r))
    db.close()
  })
  await page.goto('/#/trash')
  await page.reload()
  const second = await context.newPage()
  await second.goto('/#/trash')
  const selector = '[data-item-id="restoreme"]'
  await page.locator(selector).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete Permanently' }).click()
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Confirm' })
  await expect(confirm).toBeVisible()
  await second.locator(selector).first().click({ button: 'right' })
  await second.getByRole('menuitem', { name: 'Restore' }).click()
  await expect(second.locator(selector)).toHaveCount(0)
  await second.goto('/#/files')
  await expect(second.locator(selector).first()).toBeVisible()
  await confirm.click()
  await expect(page.locator(selector)).toHaveCount(0)
  await expect(second.locator(selector).first()).toBeVisible()
  await second.reload()
  const status = await second.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('hhc-file-explorer')
      r.onsuccess = () => resolve(r.result)
    })
    const read = (s: string): Promise<boolean> =>
      new Promise((resolve) => {
        const r = db.transaction(s).objectStore(s).get('restoreme')
        r.onsuccess = () => resolve(!!r.result)
      })
    return [await read('folder-items'), await read('file-blobs')]
  })
  expect(status).toEqual([true, true])
})
