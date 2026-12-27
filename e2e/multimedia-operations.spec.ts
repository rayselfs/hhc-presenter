import { test, expect, type Page } from '@playwright/test'
import { completeOnboarding } from './helpers'
import { pageDeck } from './helpers/presentation-fixtures'
import { getLanRemoteMobileHtml } from '../src/main/lan-remote/mobile-ui'
async function prepare(page: Page): Promise<void> {
  await page.context().route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('hhc-file-explorer')
      r.onsuccess = () => resolve(r.result)
    })
    const tx = db.transaction(['folder-records', 'folder-items', 'file-blobs'], 'readwrite')
    const common = { sortIndex: 0, parentId: 'file-root', createdAt: Date.now(), expiresAt: null }
    tx.objectStore('folder-records').put({ ...common, id: 'box', name: 'Documents' })
    for (const id of ['Alpha', 'Beta', 'Gamma']) {
      tx.objectStore('folder-items').put({
        ...common,
        id,
        parentId: id === 'Gamma' ? 'box' : 'file-root',
        name: id + '.txt',
        type: 'file',
        url: 'blob:' + id,
        mimeType: 'text/plain',
        size: 1
      })
      tx.objectStore('file-blobs').put({ id, blob: new Blob(['t']), refCount: 1 })
    }
    await new Promise((resolve) => (tx.oncomplete = resolve))
    db.close()
  })
  await page.reload()
  await expect(page.getByText('Alpha.txt', { exact: true }).first()).toBeVisible()
}
async function search(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Search files...' }).click()
  const query = page.getByPlaceholder('Search files...')
  await query.fill(name)
  await query.press('Enter')
}
test('selected search result and actual Delete target', async ({ page }) => {
  await prepare(page)
  await page.getByText('Alpha.txt', { exact: true }).first().click()
  await search(page, 'Beta')
  await expect(page.getByText('Alpha.txt', { exact: true })).toHaveCount(0)
  await page.getByText('Beta.txt', { exact: true }).click()
  await page.keyboard.press('Delete')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Move to trash', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.goto('/#/trash')
  await expect(page.getByText('Beta.txt', { exact: true })).toBeVisible()
  await expect(page.getByText('Alpha.txt', { exact: true })).toHaveCount(0)
})
test('search scope before and after visiting a folder', async ({ page }) => {
  await prepare(page)
  await search(page, 'Gamma')
  await expect(page.getByText('Gamma.txt', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByText('Documents', { exact: true }).first().dblclick()
  await expect(page.getByText('Gamma.txt', { exact: true }).first()).toBeVisible()
  await page.locator('nav[aria-label="Folder path"] button').first().click()
  await search(page, 'Gamma')
  await expect(page.getByText('Gamma.txt', { exact: true })).toBeVisible()
})
test('selected search result and actual projection target', async ({ page, context }) => {
  await prepare(page)
  const pics = await page.evaluate(() =>
    [111, 222].map((width) => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = 100
      const g = canvas.getContext('2d')!
      g.fillStyle = width === 111 ? '#ef4444' : '#0088ff'
      g.fillRect(0, 0, width, 100)
      return canvas.toDataURL().split(',')[1]
    })
  )
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles(
      pics.map((data, i) => ({
        name: i ? 'Blue.png' : 'Red.png',
        mimeType: 'image/png',
        buffer: Buffer.from(data, 'base64')
      }))
    )
  await expect(page.getByText('Blue.png', { exact: true }).first()).toBeVisible()
  await page.getByText('Red.png', { exact: true }).first().click()
  await search(page, 'Blue')
  await expect(page.getByText('Red.png', { exact: true })).toHaveCount(0)
  await page.getByText('Blue.png', { exact: true }).click()
  const ready = context.waitForEvent('page', { timeout: 4500 })
  await page.keyboard.press(
    (await page.evaluate(() => /Mac/.test(navigator.platform))) ? 'Meta+Enter' : 'Shift+F5'
  )
  const screen = await ready
  await expect
    .poll(() => screen.evaluate(() => Array.from(document.images).map((i) => i.naturalWidth)))
    .toContain(222)
})
for (const opened of [false, true])
  test('project folder with contents previously opened: ' + opened, async ({ page, context }) => {
    await prepare(page)
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('hhc-file-explorer')
        r.onsuccess = () => resolve(r.result)
      })
      const t = db.transaction(['folder-items', 'file-blobs'], 'readwrite')
      const id = 'photo'
      const bytes = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        ),
        (c) => c.charCodeAt(0)
      )
      t.objectStore('folder-items').put({
        id,
        parentId: 'box',
        type: 'file',
        name: 'Sample.png',
        mimeType: 'image/png',
        url: 'blob:photo',
        size: bytes.length,
        sortIndex: 0,
        createdAt: 1,
        expiresAt: null
      })
      t.objectStore('file-blobs').put({
        id,
        blob: new Blob([bytes], { type: 'image/png' }),
        refCount: 1
      })
      await new Promise((resolve) => (t.oncomplete = resolve))
      db.close()
    })
    await page.reload()
    const row = page.locator('[data-item-id="box"]').first()
    const project = page.getByRole('menuitem', { name: 'Project', exact: true })
    if (opened) {
      await row.dblclick()
      await expect(page.getByText('Sample.png', { exact: true }).first()).toBeVisible()
      await page.locator('nav[aria-label="Folder path"] button').first().click()
    }
    await row.click({ button: 'right' })
    await expect(project).toBeVisible()
    const ready = context.waitForEvent('page', { timeout: 7000 })
    await project.click()
    const screen = await ready
    await expect
      .poll(() =>
        screen.evaluate(() =>
          Array.from(document.images).some(
            (img) => img.naturalWidth === 1 && img.naturalHeight === 1
          )
        )
      )
      .toBe(true)
  })
test('local presentation edited in a copy', async ({ page }) => {
  await page.context().route('https://**/*', (r) => r.abort())
  await page.goto('/')
  await completeOnboarding(page)
  await page.goto('/#/files')
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles({
      name: 'First.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      buffer: await pageDeck(2)
    })
  const original = page.getByText('First.lpdeck', { exact: true })
  await original.click()
  await page.keyboard.press('ControlOrMeta+c')
  await page.keyboard.press('ControlOrMeta+v')
  await page.getByText('First 2.lpdeck', { exact: true }).dblclick()
  const box = page.locator('.presentation-stage [data-text-content]').first()
  await expect(box).toContainText('Presenter page 1')
  await box.dblclick()
  await page.locator('.presentation-stage [contenteditable="true"]').fill('Copy only')
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText(/^Saved$/)).toBeVisible()
  await page.goto('/#/files')
  await page.reload()
  await original.dblclick()
  await expect(box).toContainText('Presenter page 1')
  await page.goto('/#/files')
  await page.getByText('First 2.lpdeck', { exact: true }).dblclick()
  await expect(box).toContainText('Copy only')
})
test('folder context paste target', async ({ page }) => {
  await prepare(page)
  await page.getByText('Alpha.txt', { exact: true }).first().click()
  await page.keyboard.press('ControlOrMeta+c')
  await page.locator('[data-item-id="box"]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
  await page.locator('[data-item-id="box"]').first().dblclick()
  await expect(page.getByText('Alpha.txt', { exact: true }).first()).toBeVisible()
  await page.reload()
  if (await page.locator('[data-item-id="box"]').first().isVisible())
    await page.locator('[data-item-id="box"]').first().dblclick()
  await expect(page.getByText('Alpha.txt', { exact: true }).first()).toBeVisible()
})
test('LAN mobile UI confirms only matching commands and never replays on reconnect', async ({
  page
}) => {
  let sent = 0
  let offline = false
  let initializing = true
  const snapshot = {
    revision: 1,
    presentation: { currentName: 'Intro', currentIndex: 0, total: 2 },
    projection: { isOpen: true, source: 'bible' },
    timer: { status: 'running', remainingSeconds: 62 },
    stopwatch: { status: 'stopped', elapsedMs: 0 }
  }
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/*', async (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: getLanRemoteMobileHtml('fixture') })
    if (path === '/state') {
      if (initializing)
        return r.fulfill({
          json: { snapshot: { revision: 0, timer: { status: '' }, stopwatch: { status: '' } } }
        })
      return offline ? r.abort() : r.fulfill({ json: { snapshot } })
    }
    if (path !== '/command') return r.abort()
    sent++
    const { requestId } = r.request().postDataJSON()
    if (sent === 1) {
      await gate
      return r.fulfill({ json: { requestId: 'other', status: 'accepted' } })
    }
    if (sent === 2)
      return r.fulfill({ json: { requestId, status: 'rejected', reason: 'renderer-timeout' } })
    return r.fulfill({ json: { requestId, status: 'accepted' } })
  })
  await page.goto('http://presenter.invalid/')
  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
  await expect(page.locator('#state')).toHaveText('Waiting for Presenter')
  initializing = false
  await expect(page.locator('#state')).toContainText('Scripture')
  await expect(page.locator('#state')).toContainText('Intro · Timer 1:02 Running')
  expect(await page.evaluate(() => isSecureContext)).toBe(false)
  const next = page.getByRole('button', { name: 'Next' })
  const ack = page.getByRole('status')
  await next.click()
  await expect(ack).toHaveText('Next · Waiting for confirmation')
  await expect(next).toBeDisabled()
  await next.dispatchEvent('click')
  await expect.poll(() => sent).toBe(1)
  release()
  await expect(ack).toHaveText('Next · Unconfirmed')
  await page.setViewportSize({ width: 844, height: 390 })
  await next.click()
  await expect(ack).toContainText('Timed out')
  offline = true
  await expect(page.locator('#state')).toHaveText('Disconnected')
  await expect(next).toBeDisabled()
  offline = false
  await expect(next).toBeEnabled()
  expect(sent).toBe(2)
  await expect(ack).toContainText('Timed out')
  await next.click()
  await expect(ack).toHaveText('Next · Accepted by Presenter')
})
test('retry a failed image preview', async ({ page, context }) => {
  await prepare(page)
  const pic = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  await page
    .locator('input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles(['A.png', 'B.png'].map((name) => ({ name, mimeType: 'image/png', buffer: pic })))
  await expect(page.getByText('B.png', { exact: true }).first()).toBeVisible()
  const ready = context.waitForEvent('page')
  await page.getByText('A.png', { exact: true }).first().dblclick()
  await ready
  const preview = page.locator('.presenter-preview-stage img').first()
  await expect(preview).toHaveAttribute('alt', 'A.png')
  await preview.dispatchEvent('error')
  await page.getByRole('button', { name: 'Retry preview' }).click()
  await expect(preview).toHaveAttribute('alt', 'A.png')
})
