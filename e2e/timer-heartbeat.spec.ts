import { expect, test } from '@playwright/test'
import { completeOnboarding } from './helpers'

test('a real Worker keeps an extended countdown moving past its original deadline', async ({
  page,
  context
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await context.route('**/api/bible/v2/versions', (route) => route.fulfill({ json: [] }))
  await context.route('**/api/account/v1/session', (route) =>
    route.fulfill({ json: { authenticated: false } })
  )
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('.timer-digits').first().click()
  const input = page.getByRole('textbox').filter({ visible: true })
  await input.fill('3s')
  await input.press('Enter')
  const popup = context.waitForEvent('page')
  await page.getByTestId('btn-start').click()
  await page.getByRole('button', { name: '+10', exact: true }).click()
  const projection = await popup
  await expect(page.locator('.timer-digits').first()).toHaveText(/00:0[1-9]/, { timeout: 15_000 })
  await expect(projection.locator('.timer-digits').first()).toHaveText(/00:0[1-9]/)
  await page.getByTestId('btn-pause').click()
  const paused = await page.locator('.timer-digits').first().textContent()
  await page.waitForTimeout(1200)
  await expect(page.locator('.timer-digits').first()).toHaveText(paused!)
  await page.getByTestId('btn-resume').click()
  await expect(page.locator('.timer-digits').first()).not.toHaveText(paused!)
  await page.getByTestId('btn-reset').click()
  await expect(page.locator('.timer-digits').first()).toHaveText('00:03')
  expect(errors).toEqual([])
})

test('Space controls the visible stopwatch and a silent projection loses its source label', async ({
  page,
  context
}) => {
  await page.goto('/')
  await completeOnboarding(page)
  await page.getByTestId('mode-stopwatch').click()
  const display = page.getByTestId('stopwatch-display')
  await expect(display).toHaveText('00:00')
  await display.click()
  const popup = context.waitForEvent('page')
  await page.keyboard.press('Space')
  const projection = await popup
  await expect(display).not.toHaveText('00:00')
  const source = page.locator('header [role=status]')
  await expect(source).toHaveAccessibleName('Timer')
  await page.keyboard.press('Space')
  await expect(page.getByTestId('btn-resume')).toBeVisible()
  await page.keyboard.press('r')
  await expect(display).toHaveText('00:00')
  await page.locator('a[href="#/files"]').click()
  await expect(page.getByRole('button', { name: 'Timer', exact: true })).toHaveCount(0)
  await projection.goto('/#/files')
  await projection.reload()
  await expect(source).toHaveAccessibleName('Awaiting confirmation', { timeout: 8500 })
})
