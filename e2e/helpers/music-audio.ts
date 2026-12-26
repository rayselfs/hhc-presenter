import { expect, type Page } from '@playwright/test'

export async function verifyAudioOutput(page: Page): Promise<void> {
  await page.evaluate(() => {
    const devices = navigator.mediaDevices
    Object.defineProperty(devices, 'enumerateDevices', {
      configurable: true,
      value: async () => [{ kind: 'audiooutput', deviceId: 'usb', label: 'USB Music' }]
    })
    Object.defineProperty(devices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        throw new DOMException('Denied', 'NotAllowedError')
      }
    })
    Object.defineProperty(AudioContext.prototype, 'setSinkId', {
      configurable: true,
      value: async function (this: AudioContext, id: string) {
        Object.defineProperty(this, 'sinkId', { configurable: true, value: id })
      }
    })
  })
  await page.locator('a[href="#/music"]').click()
  const open = page.getByTestId('music-audio')
  const select = page.getByTestId('audio-output')
  await open.click()
  await select.selectOption('usb')
  await expect(page.getByTestId('audio-tone')).toBeDisabled()
  await page.getByTestId('audio-apply').click()
  await expect(open).toContainText('USB Music')
  await page.keyboard.press('Control+Comma')
  await expect(select).toHaveValue('usb')
  await page.keyboard.press('Escape')
  await expect(select).not.toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => []
    })
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
  })
  await expect(page.getByTestId('music-enable')).toBeVisible()
  await expect(open).toHaveClass(/mp-danger/)
  await open.click()
  await expect(page.getByTestId('audio-apply')).toBeDisabled()
  await select.selectOption('')
  await page.getByTestId('audio-apply').click()
  await expect(page.getByTestId('music-prepare')).toBeVisible()
  await expect(open).not.toHaveClass(/mp-danger/)
}
