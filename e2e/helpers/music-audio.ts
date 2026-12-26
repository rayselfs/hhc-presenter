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

export async function verifyAudioInput(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', {
      configurable: true,
      value: async () => [{ kind: 'audioinput', deviceId: 'console', label: 'External mixer' }]
    })
    const ctx = new AudioContext()
    const destination = ctx.createMediaStreamDestination()
    const signal = ctx.createConstantSource()
    signal.offset.value = 0.05
    signal.connect(destination)
    signal.start()
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (options: MediaStreamConstraints) => {
        if (
          typeof options.audio !== 'object' ||
          JSON.stringify(options.audio.deviceId) !== JSON.stringify({ exact: 'console' })
        )
          throw new DOMException('Denied', 'NotAllowedError')
        await ctx.resume()
        const stream = destination.stream.clone()
        const track = stream.getAudioTracks()[0]
        const settings = track.getSettings()
        track.getSettings = () => ({ ...settings, deviceId: 'console' })
        const original = track.stop.bind(track)
        document.body.dataset.capture = 'live'
        track.stop = () => {
          original()
          document.body.dataset.capture = track.readyState
        }
        return stream
      }
    })
  })
  const open = page.getByTestId('music-audio')
  const settings = page.getByTestId('audio-settings')
  const input = page.getByTestId('audio-input')
  const monitor = page.getByTestId('audio-monitor')
  const capture = page.locator('body')
  await open.click()
  await expect(input).toHaveValue('')
  await page.getByTestId('audio-discover').click()
  await expect(settings.getByRole('alert')).toBeVisible()
  await input.selectOption('console')
  await page.getByTestId('audio-test-input').click()
  await expect
    .poll(() => settings.locator('meter').evaluate((m: HTMLMeterElement) => m.value))
    .toBeGreaterThan(-55)
  await page.keyboard.press('Escape')
  await expect(capture).toHaveAttribute('data-capture', 'ended')
  await open.click()
  await expect(input).toHaveValue('')
  await input.selectOption('console')
  await page.getByTestId('audio-apply').click()
  await expect(monitor).toHaveAttribute('aria-pressed', 'false')
  const start = async (): Promise<void> => {
    await monitor.click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /Confirm|確認|确认/ })
      .click()
    await expect(monitor).toHaveAttribute('aria-pressed', 'true')
  }
  await start()
  await open.click()
  await expect(page.getByTestId('audio-output')).toBeDisabled()
  await page.keyboard.press('Control+Shift+Period')
  await expect(capture).toHaveAttribute('data-capture', 'ended')
  await page.keyboard.press('Escape')
  await start()
  await page.getByTestId('music-back').click()
  await page.getByTestId('music-monitor-off').click()
  await expect(capture).toHaveAttribute('data-capture', 'ended')
  await page.reload()
  await page.locator('a[href="#/music"]').click()
  await expect(monitor).toHaveAttribute('aria-pressed', 'false')
  await expect(monitor).toBeDisabled()
}
