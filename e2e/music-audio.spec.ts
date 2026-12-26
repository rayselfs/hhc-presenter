import { test, expect } from '@playwright/test'
import { completeOnboarding } from './helpers'
import { verifyAudioOutput, verifyAudioInput } from './helpers/music-audio'

test('routes music separately, stops on output loss and allows explicit recovery', async ({
  page
}) => {
  await page.goto('/')
  await completeOnboarding(page)
  await verifyAudioOutput(page)
  await page.getByTestId('music-back').click()
  await page.keyboard.press('Control+Comma')
  await page.getByTestId('category-audio').click()
  await expect(page.getByTestId('audio-output')).toHaveValue('')
})

test('meters only on request and releases monitoring on panic, page changes and reload', async ({
  page
}) => {
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click()
  await verifyAudioInput(page)
})

for (const action of ['Escape', 'Cancel']) {
  test(`${action} cancels a delayed device switch without overwriting the saved output`, async ({
    page
  }) => {
    await page.goto('/')
    await completeOnboarding(page)
    await page.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
        value: async () => [{ deviceId: 'usb', kind: 'audiooutput', label: 'USB' }]
      })
      Object.defineProperty(AudioContext.prototype, 'setSinkId', {
        value: async function (this: AudioContext, id: string) {
          document.body.dataset.sink = 'waiting'
          await new Promise<void>((resolve) =>
            window.addEventListener('finish-switch', () => resolve(), { once: true })
          )
          Object.defineProperty(this, 'sinkId', { value: id })
          document.body.dataset.sink = 'resolved'
        }
      })
    })
    await page.locator('a[href="#/music"]').click()
    const open = page.getByTestId('music-audio')
    const output = page.getByTestId('audio-output')
    await open.click()
    await output.selectOption('usb')
    await page.getByTestId('audio-apply').click()
    await expect(page.locator('body')).toHaveAttribute('data-sink', 'waiting')
    if (action === 'Escape') await page.keyboard.press('Escape')
    else await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(output).not.toBeAttached()
    await open.click()
    await expect(output).toHaveValue('')
    await page.evaluate(() => window.dispatchEvent(new Event('finish-switch')))
    await expect(page.locator('body')).toHaveAttribute('data-sink', 'resolved')
    await expect(output).toBeEnabled()
    await expect(open).not.toContainText('USB')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('music-enable')).toBeVisible()
    await open.click()
    await expect(output).toHaveValue('')
  })
}

test('general reset restores both music devices only after confirmation', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      value: async () => [
        { deviceId: 'usb', kind: 'audiooutput', label: 'USB' },
        { deviceId: 'console', kind: 'audioinput', label: 'Mixer' }
      ]
    })
    Object.defineProperty(AudioContext.prototype, 'setSinkId', {
      value: async function (this: AudioContext, id: string) {
        Object.defineProperty(this, 'sinkId', { configurable: true, value: id })
        document.body.dataset.sink = id
      }
    })
  })
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click()
  const open = page.getByTestId('music-audio')
  const output = page.getByTestId('audio-output')
  const input = page.getByTestId('audio-input')
  await open.click()
  await output.selectOption('usb')
  await input.selectOption('console')
  await page.getByTestId('audio-apply').click()
  await expect(open).toContainText('USB')
  await open.click()
  const reset = page.getByRole('button', { name: 'Reset Settings', exact: true })
  const prompt = page.getByRole('alertdialog')
  await page.getByTestId('category-general').click()
  await reset.click()
  await prompt.getByRole('button', { name: 'Cancel' }).press('Enter')
  await page.getByTestId('category-audio').click()
  await expect(output).toHaveValue('usb')
  await expect(input).toHaveValue('console')
  await expect(page.locator('body')).toHaveAttribute('data-sink', 'usb')

  await page.getByTestId('category-general').click()
  await reset.click()
  await prompt.getByRole('button', { name: 'Reset Settings' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-sink', '')
  await page.getByTestId('category-audio').click()
  await expect(output).toHaveValue('')
  await expect(input).toHaveValue('')
  await page.reload()
  await open.click()
  await expect(output).toHaveValue('')
  await expect(input).toHaveValue('')
})
