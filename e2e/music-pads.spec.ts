import { test, expect } from '@playwright/test'
import { completeOnboarding } from './helpers'
import { verifyMusic } from './helpers/music-pads'

test('mixes local backing and pad across pages without automatic replay', async ({ page }) => {
  await page.goto('/')
  await verifyMusic(page)
})

test('keeps panic in view on a narrow workbench', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 520 })
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click()
  await page.locator('.music-workbench').evaluate((el) => el.scrollTo(900, 900))
  await expect(page.getByTestId('music-stop')).toBeInViewport({ ratio: 1 })
})
