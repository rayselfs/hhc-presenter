import { expect, test } from '@playwright/test'
import { completeOnboarding } from './helpers'

// A precached chunk bypasses the network failure injected below.
test.use({ serviceWorkers: 'block' })

test('retries a failed initial IndexedDB open and reaches the control workspace', async ({
  page,
  context
}) => {
  await context.route('**/api/bible/v2/versions', (route) => route.fulfill({ json: [] }))
  await context.route('**/api/account/v1/session', (route) =>
    route.fulfill({ json: { authenticated: false } })
  )
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB)
    let failOnce = true
    indexedDB.open = (name, version) => {
      if (name === 'hhc-file-explorer' && failOnce) {
        failOnce = false
        throw new DOMException('Synthetic initial open failure', 'UnknownError')
      }
      return open(name, version)
    }
  })
  await page.goto('/')
  await completeOnboarding(page)
  await expect(page.getByText('Synthetic initial open failure')).toBeVisible()
  await page.getByRole('button', { name: /Retry|重試|重试/ }).click()
  await expect(page.getByTestId('btn-start')).toBeVisible()
  await expect(page.getByText('Synthetic initial open failure')).not.toBeVisible()
})

test('returns past two failed modules and retries a real chunk without resetting the workspace', async ({
  page
}) => {
  let blocked = true
  let requests = 0
  await page.route(/\/(Favorites|Trash)Page-[\w-]+\.js/, (route) => {
    requests++
    return blocked ? route.abort() : route.continue()
  })
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/files"]').click()
  const upload = page.locator('input[type=file]').first()
  await expect(upload).toBeAttached()
  for (const path of ['favorites', 'trash']) {
    await page.locator(`a[href="#/${path}"]`).click()
    await expect(page.locator('code')).toContainText('module')
  }
  await page.getByRole('button', { name: 'Return to a safe page' }).click()
  await expect(upload).toBeAttached()
  await expect(page).toHaveURL(/#\/files$/)
  await page.locator('a[href="#/favorites"]').click()
  await expect(page.locator('code')).toContainText('module')
  blocked = false
  const previous = requests
  const start = await page.evaluate(() => performance.timeOrigin)
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('main a[href="#/files"]')).toBeVisible()
  expect(requests).toBeGreaterThan(previous)
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start)
})

test('allows desktop close requests when the control entry cannot load', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(window, 'api', {
      app: {
        onCloseRequested: (callback: () => void) => window.addEventListener('test-close', callback),
        confirmClose: async () => {
          document.body.dataset.closeConfirmed = 'true'
        }
      }
    })
  })
  await page.route(/\/control-entry-[\w-]+\.js/, (route) => route.abort())
  await page.goto('/')
  await expect(page.locator('code')).toContainText('startup')
  await page.evaluate(() => window.dispatchEvent(new Event('test-close')))
  await expect(page.locator('body')).toHaveAttribute('data-close-confirmed', 'true')
})
