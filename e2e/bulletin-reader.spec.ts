import { tone } from './helpers/music-pads'
import { _electron, expect, test, type BrowserContext, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { completeOnboarding } from './helpers'
import { closePackaged } from './helpers/packaged-app'
import { parseWeeklyDocument, type WeeklyIssue } from '../src/shared/weekly-reader'

test.use({ serviceWorkers: 'block' })

const accountId = 'reader-fixture'
const issue: WeeklyIssue = {
  issueId: '00000000-0000-4000-8000-000000000001',
  documentId: '00000000-0000-4000-8000-000000000002',
  issueNumber: 1800,
  title: 'Testimony',
  issueDate: '2026-11-22',
  revision: 1,
  series: 'general',
  locale: 'zh-Hant'
}
const older = {
  ...issue,
  issueNumber: 1799,
  title: 'Earlier message',
  issueId: '00000000-0000-4000-8000-000000000003',
  documentId: '00000000-0000-4000-8000-000000000004',
  issueDate: '2026-11-15'
}

function documentFixture(paper = false): Record<string, unknown> {
  const pages = [
    ['Cover reading'],
    Array.from({ length: 42 }, (_, i) => 'Reading passage ' + (i + 1) + ' — 今天我們一起讀週報。'),
    ['Third printed page'],
    ['Back cover']
  ]
  const sentences = pages.flatMap((paragraphs, p) =>
    paragraphs.map((text, i) => ({
      id: 'p' + p + '-s' + i,
      spans: [{ text, fontRole: 'body' }]
    }))
  )
  const time = Date.now()
  return {
    document: {
      ...issue,
      contentLocale: issue.locale,
      canonicalMetadata: {
        title: paper ? 'Heading one\nHeading two' : issue.title,
        issueNumber: issue.issueNumber,
        subtitle: '',
        date: issue.issueDate
      },
      content: {
        schemaVersion: '1',
        templateVersion: 'v1',
        printedBodyPageCount: 2,
        topicBlockIds: ['block-0-0'],
        pages: pages.map((_, i) => ({ id: 'paper-' + i, width: 420, height: 600 })),
        layoutManifest: {
          rendererVersion: 'v13',
          pages: pages.map((paragraphs, p) => ({
            pageId: 'paper-' + p,
            fixedSlots: paper
              ? [
                  {
                    id: 'heading',
                    element: 'title',
                    box: { x: 0.05, y: 0, width: 0.9, height: 0.06 },
                    style: { fontSize: 12, lineHeight: 17 }
                  },
                  {
                    id: 'date',
                    element: 'date',
                    box: { x: 0.05, y: 0.06, width: 0.9, height: 0.025 },
                    style: { fontSize: 9, lineHeight: 11 }
                  },
                  {
                    id: 'line',
                    element: 'topRule',
                    box: { x: 0.05, y: 0.085, width: 0.9, height: 0.002 }
                  }
                ]
              : [],
            slots: paragraphs.map((text, i) => ({
              id: 'slot-' + p + '-' + i,
              blockId: 'block-' + p + '-' + i,
              componentId: 'body',
              box: {
                x: 0.05,
                y: paper ? 0.1 + (0.9 * i) / paragraphs.length : i / paragraphs.length,
                width: 0.9,
                height: 0.015
              },
              fragments: [
                { sentenceId: 'p' + p + '-s' + i, start: 0, end: Array.from(text).length }
              ]
            }))
          }))
        },
        components: [
          {
            id: 'body',
            type: 'bodySection',
            bodySection: {
              paragraphs: [
                { sentences, ...(paper ? { style: { fontSize: 8, lineHeight: 9 } } : {}) }
              ]
            }
          }
        ]
      }
    },
    access: {
      accountId,
      documentId: issue.documentId,
      series: issue.series,
      contentLocale: issue.locale,
      revision: 1,
      currentRevision: 1,
      traceCode: 'TEST-RECEIPT',
      receiptId: '00000000-0000-4000-8000-000000000009',
      validatedAt: new Date(time).toISOString(),
      offlineValidUntil: new Date(time + 604800000).toISOString()
    }
  }
}

async function installBrowserApi(
  context: BrowserContext,
  hasPermission: boolean,
  paper = false
): Promise<void> {
  const token =
    'header.' +
    Buffer.from(JSON.stringify({ sub: accountId, roles: [], exp: 4102444800 })).toString(
      'base64url'
    ) +
    '.signature'
  await context.route('https://account.alive.org.tw/api/account/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    await route.fulfill({
      json: path.endsWith('/session')
        ? {
            authenticated: true,
            user: {
              id: accountId,
              display_name: 'Reader QA',
              email: 'reader@example.com',
              avatar_url: null
            },
            permissions: [],
            permission_availability: { status: 'available' }
          }
        : path.endsWith('/csrf-token')
          ? { csrf_token: 'csrf' }
          : { access_token: token, expires_in: 3600 }
    })
  })
  await context.route('https://www.alive.org.tw/api/operations/me/access', (route) =>
    route.fulfill({
      json: {
        entitlements: hasPermission ? [{ entitlementCode: 'bulletin.general.zh-Hant.access' }] : []
      }
    })
  )
  await context.route('https://www.alive.org.tw/api/member/bulletins/**', async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer ' + token)
    if (route.request().method() === 'POST') {
      const body = JSON.stringify({ data: documentFixture(paper), meta: {}, error: null })
      await route.fulfill({
        body,
        contentType: 'application/json',
        headers: {
          'Access-Control-Expose-Headers': 'X-HHC-Content-SHA256',
          'X-HHC-Content-SHA256': createHash('sha256').update(body).digest('hex')
        }
      })
      return
    }
    const items = [older, issue].map((row) => ({
      ...row,
      canonicalMetadata: { title: row.title },
      contentLocale: row.locale,
      onlineRevision: row.revision
    }))
    await route.fulfill({
      json: {
        data: {
          items: [
            ...items,
            { ...items[0], onlineRevision: null, canonicalMetadata: { title: 'PDF only' } }
          ],
          offset: 0,
          limit: 100,
          total: 3
        }
      }
    })
  })
}

async function verifyReader(page: Page, waitForProjection: () => Promise<Page>): Promise<void> {
  test.setTimeout(90_000)
  await completeOnboarding(page)
  await page.locator('a[href="#/bulletins"]').click()
  const row = page.getByRole('button', { name: /1800-Testimony/ })
  await expect(row).toBeVisible()
  await expect(page.getByRole('button', { name: /PDF only/ })).toHaveCount(0)
  const search = page.getByRole('searchbox')
  await search.fill('1799')
  await expect(page.getByRole('button', { name: /1799-Earlier message/ })).toBeVisible()
  await expect(row).toHaveCount(0)
  await search.fill('Testimony')
  const projectionReady = waitForProjection()
  await row.dblclick()
  const projection = await projectionReady
  await expect(projection.getByText('Cover reading', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Next page|下一頁|下一页/ }).click()
  const source = page
    .locator('[role="region"]')
    .filter({ has: page.locator('[data-bulletin-sentence="p1-s3"]') })
  const target = projection.locator('[role="region"]')
  await expect(target.locator('[data-bulletin-sentence="p1-s0"]')).toBeVisible()
  await expect(source).toHaveCSS('user-select', 'none')
  await page.getByRole('button', { name: /Highlight mode|螢光|畫重點|笔记|筆記/ }).click()
  const sentence = source.locator('[data-bulletin-sentence="p1-s0"]')
  const box = await sentence.boundingBox()
  if (!box) throw new Error('Missing first sentence')
  await page.mouse.move(box.x + 1, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 5, { steps: 8 })
  await page.mouse.up()
  const mark = sentence.locator('mark').first()
  await expect(mark).toBeVisible()
  const marked = await mark.innerText()
  await expect(target.locator('mark').first()).toHaveText(marked)
  await source.evaluate((node) => {
    node.scrollTop = node.scrollHeight / 2
  })
  await expect.poll(() => target.evaluate((node) => node.scrollTop)).toBeGreaterThan(50)
  await page.getByRole('button', { name: /Previous page|上一頁|上一页/ }).click()
  await expect(target.getByText('Cover reading', { exact: true })).toBeVisible()
  await projection.close()
  await page.reload()
  await expect(page).toHaveURL(/#\/bulletins$/)
  const reopened = waitForProjection()
  await row.dblclick()
  const nextProjection = await reopened
  await page.getByRole('button', { name: /Next page|下一頁|下一页/ }).click()
  await expect(nextProjection.locator('mark').first()).toHaveText(marked)

  await page.keyboard.press('Control+Comma')
  await page.getByTestId('category-bible').click()
  const desktop = page.url().startsWith('file:')
  if (!desktop) {
    await page.getByLabel('OpenAI API key').fill('sk-test-fixture')
    await page.getByRole('button', { name: 'Save key' }).click()
  }
  const openBible = page.getByRole('link', {
    name: /Open Bible recognition|前往經文辨識|前往经文识别/
  })
  const prompt = page.getByRole('alertdialog')
  await openBible.click()
  await expect(prompt).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(prompt).toBeHidden()
  await expect(openBible).toBeVisible()
  await expect(page).toHaveURL(/#\/bulletins\/present/)
  await expect(nextProjection.locator('mark').first()).toHaveText(marked)
  await openBible.click()
  await prompt.getByRole('button', { name: /Cancel|取消/ }).press('Enter')
  await expect(openBible).toBeVisible()
  await expect(nextProjection.locator('mark').first()).toHaveText(marked)
  await openBible.click()
  await prompt.getByRole('button', { name: /Stop projection|停止投影/ }).click()
  await expect(page).toHaveURL(/#\/bible$/)
  if (desktop) {
    // Electron hides the projection window for reuse.
    await expect
      .poll(() => page.evaluate(() => window.api.projection.check()))
      .toMatchObject({ lifecycle: { status: 'closed' } })
  } else {
    await expect.poll(() => nextProjection.isClosed()).toBe(true)
  }
}

test('keeps the live bulletin on the same page while opening and returning from music', async ({
  page,
  context
}) => {
  await installBrowserApi(context, true)
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click()
  await page.getByTestId('music-enable').click()
  await page.getByTestId('music-edit').click()
  await page.getByTestId('pad-0').click()
  await page.getByTestId('pad-upload').setInputFiles({
    name: '990.wav',
    mimeType: 'audio/wav',
    buffer: tone(990)
  })
  await expect(page.getByTestId('pad-0')).toContainText('990')
  await page.getByTestId('pad-mode').selectOption('toggle')
  await page.getByTestId('pad-loop').check()
  await page.getByTestId('music-live').click()
  await page.getByTestId('music-prepare').click()
  await page.getByTestId('pad-0').click()
  await page.getByTestId('music-back').click()
  await page.locator('a[href="#/bulletins"]').click()
  const ready = context.waitForEvent('page')
  await page.getByRole('button', { name: /1800-Testimony/ }).dblclick()
  const projection = await ready
  await expect(projection.getByText('Cover reading', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Next page|下一頁|下一页/ }).click()
  const passage = '[data-bulletin-sentence="p1-s0"]'
  await expect(projection.locator(passage)).toBeVisible()
  await page.getByTestId('music-panic').locator('..').getByRole('button').first().click()
  await expect(page.locator('.music-workbench')).toBeVisible()
  await page.keyboard.press('Control+Comma')
  await expect(page.getByTestId('audio-output')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('audio-settings')).not.toBeVisible()
  await expect(page.getByTestId('music-panic')).toBeAttached()
  await page.keyboard.press('ArrowRight')
  await expect(projection.locator(passage)).toBeVisible()
  await page.getByTestId('music-back').click()
  await expect(page.locator(passage)).toBeVisible()
  await expect(projection.locator(passage)).toBeVisible()
  await page.getByTestId('music-panic').click()
})

test('weekly archive closes a newly opened projection when the document is rejected', async ({
  context,
  page
}) => {
  await installBrowserApi(context, true)
  let rejectDocument!: () => void
  const pending = new Promise<void>((resolve) => {
    rejectDocument = resolve
  })
  await context.route('**/online/access?*', async (route) => {
    await pending
    await route.fulfill({ status: 200, json: { data: documentFixture(), error: null } })
  })
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/bulletins"]').click()
  const ready = context.waitForEvent('page')
  await page.getByRole('button', { name: /1800-Testimony/ }).dblclick()
  const projection = await ready
  const earlier = page.getByRole('button', { name: /1799-Earlier message/ })
  try {
    await expect(earlier).toBeDisabled()
  } finally {
    rejectDocument()
  }
  await expect(page.getByRole('alert')).toBeVisible()
  await expect.poll(() => projection.isClosed()).toBe(true)
  await expect(earlier).toBeEnabled()
  await earlier.click()
  await expect(page.getByRole('alert')).toBeHidden()
  expect(context.pages()).toHaveLength(1)
})

test('weekly archive preserves an existing timer projection on document rejection', async ({
  context,
  page
}) => {
  await installBrowserApi(context, true)
  await context.route('**/online/access?*', (route) => route.fulfill({ status: 503 }))
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/timer"]').click()
  const ready = context.waitForEvent('page')
  await page.getByRole('button', { name: /Start projection|開始投影/ }).click()
  const projection = await ready
  await expect(page.getByRole('button', { name: /Stop projection|停止投影/ })).toBeVisible()
  await page.locator('a[href="#/bulletins"]').click()
  await page.getByRole('button', { name: /1800-Testimony/ }).dblclick()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: /Stop projection|停止投影/ })).toBeVisible()
  expect(projection.isClosed()).toBe(false)
})

test('weekly archive opens the latest issue while earlier pages are pending', async ({
  context,
  page
}) => {
  await installBrowserApi(context, true)
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  await context.route('**/api/member/bulletins/online?*', async (route) => {
    const params = new URL(route.request().url()).searchParams
    expect(params.get('limit')).toBe('100')
    const offset = Number(params.get('offset'))
    expect([0, 100]).toContain(offset)
    const row = offset === 0 ? issue : older
    if (offset) await pending
    await route.fulfill({
      json: {
        data: {
          offset,
          limit: 100,
          total: 101,
          items: [
            {
              ...row,
              contentLocale: row.locale,
              onlineRevision: row.revision,
              canonicalMetadata: { title: row.title }
            }
          ]
        }
      }
    })
  })
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/bulletins"]').click()
  try {
    const latest = page.getByRole('button', { name: /1800-Testimony/ })
    await expect(latest).toBeVisible()
    const ready = context.waitForEvent('page')
    await latest.dblclick()
    const projection = await ready
    await expect(projection.getByText('Cover reading', { exact: true })).toBeVisible()
  } finally {
    resume()
  }
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: /1799-Earlier message/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /1800-Testimony/ })).toHaveCount(1)
})

test('weekly archive searches authorized online issues and follows paper pages, highlights and scroll', async ({
  page,
  context
}) => {
  await installBrowserApi(context, true)
  await page.goto('/')
  await verifyReader(page, () => context.waitForEvent('page'))
})

test('weekly archive denies a signed-in account without a bulletin edition', async ({
  page,
  context
}) => {
  await installBrowserApi(context, false)
  await page.goto('/')
  await completeOnboarding(page)
  await expect(page.getByRole('button', { name: 'Bulletins', exact: true })).toBeDisabled()
  await page.goto('/#/bulletins')
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await expect(page.getByText('Bulletins require an authorized ministry account.')).toBeVisible()
})

test('Electron bulletin presenter synchronizes preview and projection and retains local highlights', async () => {
  const executable = process.env.HHC_ELECTRON_EXECUTABLE
  test.skip(!executable, 'Set HHC_ELECTRON_EXECUTABLE for built-desktop acceptance')
  if (!executable) return
  const profile = await mkdtemp(join(tmpdir(), 'hhc-bulletins-'))
  const app = await _electron.launch({
    executablePath: executable,
    chromiumSandbox: true,
    args: [resolve('out/main/index.js'), '--user-data-dir=' + profile]
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(
      ({ ipcMain }, fixture) => {
        const handlers = {
          'hhc-auth:get-session': {
            userId: fixture.accountId,
            displayName: 'Reader QA',
            roles: [],
            permissions: [],
            permissionAvailability: { status: 'available' }
          },
          'weekly:editions': [{ series: 'general', locale: 'zh-Hant' }],
          'weekly:list': { items: fixture.issues, total: 2, offset: 0, limit: 100 },
          'speech:configured': true,
          'weekly:open': fixture.document
        }
        for (const [channel, response] of Object.entries(handlers)) {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, () => response)
        }
      },
      {
        accountId,
        issues: [older, issue],
        document: parseWeeklyDocument(documentFixture(), issue, accountId)
      }
    )
    await page.reload()
    await verifyReader(page, () => app.waitForEvent('window'))
  } finally {
    await closePackaged(app)
    await rm(profile, { recursive: true, force: true })
  }
})

test('previews paper without taking over, keeps an authorized page on 503 and exits on revocation', async ({
  page,
  context
}) => {
  await installBrowserApi(context, true, true)
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/bulletins"]').click()
  await page.getByRole('button', { name: /1800-Testimony/ }).click()
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
  const easy = page.locator('[data-bulletin-layout="reading"]')
  await expect(easy).toBeVisible()
  // Measured from the online easy edition at desktop width and default scale.
  await expect(easy).toHaveCSS('font-size', '18px')
  await expect(easy).toHaveCSS('line-height', '32.4px')
  await expect(easy.locator('[data-reading-kind="title"]')).toHaveCSS('font-size', '28.008px')
  const topic = easy.locator('[data-slot-id="slot-0-0"]')
  await expect(topic).toHaveAttribute('data-reading-kind', 'framed')
  await expect(topic).toHaveCSS('border-top-width', '1px')
  await expect(topic).toHaveCSS('font-size', '21.006px')
  expect(await topic.evaluate((el) => el.clientWidth)).toBeLessThan(664)
  await expect
    .poll(() =>
      easy.evaluate(async (el) => {
        await el.ownerDocument.fonts.ready
        return Array.from(el.ownerDocument.fonts).some(
          (face) => face.family.includes('Presenter Weekly Serif') && face.status === 'loaded'
        )
      })
    )
    .toBe(true)
  await page.getByRole('button', { name: 'Full page', exact: true }).click()
  const paper = page.locator('[data-bulletin-layout="page"]')
  await expect(paper).toBeVisible()
  expect(context.pages()).toHaveLength(1)
  await page.getByRole('button', { name: 'Next page' }).click()
  const ready = context.waitForEvent('page')
  await page.getByRole('button', { name: 'Present', exact: true }).click()
  const projection = await ready
  const projected = projection.locator('[data-bulletin-layout="page"]')
  await expect(projected.locator('[data-bulletin-sentence="p1-s0"]')).toBeVisible()
  for (const article of [paper, projected]) {
    const geometry = await article.evaluate((element) => {
      const page = element.getBoundingClientRect()
      const child = element.querySelector('[data-slot-id="slot-1-0"]')!.getBoundingClientRect()
      const title = element.querySelector('[data-slot-id="heading"] h2')!
      const date = element.querySelector('[data-slot-id="date"]')!.getBoundingClientRect()
      const rule = element.querySelector('[data-slot-id="line"]')!.getBoundingClientRect()
      return {
        headingHeight: (title.getBoundingClientRect().height * 600) / page.height,
        separate:
          title.getBoundingClientRect().bottom <= date.top &&
          date.bottom <= rule.top &&
          rule.bottom <= child.top,
        aspect: page.width / page.height,
        x: (child.left - page.left) / page.width,
        w: child.width / page.width
      }
    })
    expect(geometry.headingHeight).toBeCloseTo(34, 0)
    expect(geometry.separate).toBe(true)
    expect(geometry.aspect).toBeCloseTo(0.7)
    expect(geometry.x).toBeCloseTo(0.05)
    expect(geometry.w).toBeCloseTo(0.9)
  }
  await page.getByRole('button', { name: 'Fit width' }).click()
  await expect(projection.locator('[data-bulletin-layout="width"]')).toBeVisible()
  await page.getByRole('button', { name: 'Reading', exact: true }).click()
  const audience = projection.locator('[data-bulletin-layout="reading"]')
  await expect(audience).toBeVisible()
  await expect(easy.locator('[data-slot-id="slot-1-0"]')).toHaveCSS('width', '664px')
  for (const width of [1280, 1920, 3840]) {
    await projection.setViewportSize({ width, height: (width * 9) / 16 })
    await expect
      .poll(() =>
        audience.evaluate((el) => {
          const parent = el.parentElement!
          return [
            el.clientWidth,
            el.getBoundingClientRect().width > el.clientWidth,
            parent.scrollWidth === parent.clientWidth
          ]
        })
      )
      .toEqual([664, true, true])
  }
  await easy.evaluate((el) => {
    el.parentElement!.scrollTop = el.parentElement!.scrollHeight
  })
  await expect
    .poll(() =>
      audience.evaluate((el) => {
        const parent = el.parentElement!
        return Math.abs(parent.scrollHeight - parent.clientHeight - parent.scrollTop)
      })
    )
    .toBeLessThan(2)
  const access = 'https://www.alive.org.tw/api/operations/me/access'
  await context.route(access, (r) => r.fulfill({ status: 503, json: {} }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByText(/Connection interrupted/)).toBeVisible()
  await expect(projection.locator('[data-bulletin-sentence="p1-s0"]')).toBeVisible()
  await context.route(access, (r) => r.fulfill({ status: 403, json: {} }))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page).toHaveURL(/#\/bulletins$/)
  await expect.poll(() => projection.isClosed()).toBe(true)
})
