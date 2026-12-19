import { expect, type Page } from '@playwright/test'
import { completeOnboarding } from '../helpers'

function tone(hz: number): Buffer {
  const frames = 8000 * 12
  const out = Buffer.alloc(44 + frames * 2)
  out.write('RIFF', 0)
  out.writeUInt32LE(out.length - 8, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(8000, 24)
  out.writeUInt32LE(16000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(frames * 2, 40)
  for (let n = 0; n < frames; n++)
    out.writeInt16LE(Math.round(5000 * Math.sin((n * 2 * Math.PI * hz) / 8000)), 44 + n * 2)
  return out
}

export async function verifyMusic(page: Page): Promise<void> {
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click({ timeout: 6000 })
  await page.evaluate(() => {
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = new Proxy(connect, {
      apply(target, node, args) {
        if (
          node instanceof GainNode &&
          args[0] === node.context.destination &&
          node.context instanceof AudioContext
        ) {
          const analyser = node.context.createAnalyser()
          analyser.fftSize = 4096
          analyser.smoothingTimeConstant = 0
          node.connect(analyser).connect(node.context.createMediaStreamDestination())
          Reflect.set(window, 'musicMeter', analyser)
          return args[0]
        }
        return Reflect.apply(target, node, args)
      }
    })
  })
  const levels = (): Promise<boolean[]> =>
    page.evaluate(() => {
      const meter: AnalyserNode = Reflect.get(window, 'musicMeter')
      if (!meter) return []
      const bins = new Float32Array(meter.frequencyBinCount)
      meter.getFloatFrequencyData(bins)
      return [440, 990].map(
        (hz) => bins[Math.round((hz * meter.fftSize) / meter.context.sampleRate)] > -65
      )
    })
  const upload = async (id: string, hz: number): Promise<void> => {
    await page
      .getByTestId(id)
      .setInputFiles({ name: hz + '.wav', mimeType: 'audio/wav', buffer: tone(hz) })
  }
  await page.getByTestId('music-enable').click()
  await page.getByTestId('music-edit').click()
  await upload('backing-upload', 440)
  await expect(page.getByTestId('backing-select').locator('option:checked')).toContainText(
    '440.wav'
  )
  await page.getByTestId('pad-0').click()
  await upload('pad-upload', 990)
  await expect(page.getByTestId('pad-0')).toContainText('990')
  await page.getByTestId('pad-mode').selectOption('toggle')
  await page.getByTestId('pad-loop').check()
  await page.getByTestId('music-live').click()
  await page.getByTestId('music-prepare').click()
  await page.getByTestId('backing-play').click()
  await expect.poll(levels).toEqual([true, false])
  await page.getByTestId('pad-0').click()
  await expect.poll(levels).toEqual([true, true])
  await page.getByTestId('backing-pause').click()
  await expect.poll(levels).toEqual([false, true])
  await page.getByTestId('backing-play').click()
  await page.locator('a[href="#/bible"]').click()
  await expect.poll(levels).toEqual([true, true])
  await page.getByTestId('music-panic').click()
  await expect.poll(levels).toEqual([false, false])
  await page.locator('a[href="#/music"]').click()
  await page.getByTestId('section-mode').click()
  await page.getByTestId('scene-0').click()
  await expect.poll(levels).toEqual([false, true])
  await page.getByTestId('scene-0').click()
  await page.getByTestId('cancel-scene').click()
  await expect.poll(levels).toEqual([false, true])
  await page.getByTestId('scene-0').click()
  await page.getByTestId('music-stop').click()
  await expect.poll(levels).toEqual([false, false])
  await expect(page.getByTestId('cancel-scene')).toHaveCount(0)
  await page.locator('a[href="#/bible"]').click()
  await page.reload()
  await page.locator('a[href="#/music"]').click()
  await expect(page.getByTestId('pad-0')).toContainText('990')
  await expect(page.getByTestId('music-panic')).toHaveCount(0)
}
