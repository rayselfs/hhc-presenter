import { expect, type Page } from '@playwright/test'
import { completeOnboarding } from '../helpers'

export function tone(hz: number): Buffer {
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

export async function simulateMidi(page: Page): Promise<void> {
  await page.evaluate(() => {
    const input = {
      id: 'simulated',
      name: 'APC mini',
      state: 'connected',
      onmidimessage: null as null | ((event: unknown) => void),
      close: async (): Promise<void> => {}
    }
    const lights: number[] = []
    const output = {
      id: 'leds',
      name: 'APC mini',
      state: 'connected',
      send: ([, note, color]: number[]) => {
        lights[note] = color
      },
      close: async (): Promise<void> => {}
    }
    Reflect.set(window, 'lights', lights)
    Reflect.set(window, 'keyDown', (note: number, value: number) =>
      input.onmidimessage?.({ target: input, data: new Uint8Array([144, note, value]) })
    )
    const access = {
      inputs: new Map([[input.id, input]]),
      outputs: new Map([[output.id, output]]),
      onstatechange: null as null | (() => void)
    }
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access })
    Reflect.set(window, 'disconnectMidi', () => {
      access.inputs.set('other', { ...input, id: 'other', name: 'Other', onmidimessage: null })
      input.state = 'disconnected'
      access.onstatechange?.()
    })
    Reflect.set(window, 'sendCC', (cc: number, value: number) =>
      input.onmidimessage?.({ target: input, data: new Uint8Array([176, cc, value]) })
    )
  })
}

export async function sendCC(page: Page, number: number, value: number): Promise<void> {
  await page.evaluate(([cc, v]) => Reflect.get(window, 'sendCC')(cc, v), [number, value])
}

export async function monitorMix(page: Page): Promise<{
  levels: () => Promise<boolean[]>
  spectrum: () => Promise<number[]>
}> {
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
  const spectrum = (): Promise<number[]> =>
    page.evaluate(() => {
      const meter: AnalyserNode = Reflect.get(window, 'musicMeter')
      if (!meter) return []
      const bins = new Float32Array(meter.frequencyBinCount)
      meter.getFloatFrequencyData(bins)
      return [440, 990].map(
        (hz) => bins[Math.round((hz * meter.fftSize) / meter.context.sampleRate)]
      )
    })
  const levels = async (): Promise<boolean[]> => (await spectrum()).map((value) => value > -65)
  return { levels, spectrum }
}

export async function verifyMusic(page: Page, withMidi = false): Promise<void> {
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click({ timeout: 6000 })
  const { levels, spectrum } = await monitorMix(page)
  const activity = page.locator('.mp-options [role="status"]')
  await expect(activity).toHaveText('Nothing playing')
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
  if (withMidi) {
    await simulateMidi(page)
    const click = (name: string): Promise<void> =>
      page.getByRole('button', { name, exact: true }).click()
    await click('MIDI')
    await page.locator('.mp-midi button').first().click()
    await page.locator('.mp-midi select').selectOption('simulated')
    await click('AKAI APC mini')
    await page.getByRole('alertdialog').getByRole('button').last().click()
    await expect(page.locator('.mp-midi')).toContainText('CC 56')
    await click('MIDI')
  }
  await page.getByTestId('music-live').click()
  await page.getByTestId('music-prepare').click()
  await page.getByTestId('backing-play').click()
  await expect.poll(levels).toEqual([true, false])
  await expect(activity).toHaveText('Playing')
  await page.getByTestId('pad-0').click()
  await expect.poll(levels).toEqual([true, true])
  await expect(activity).toHaveText('Playing · click to stop')
  await expect
    .poll(() =>
      page
        .locator('.mp-meter')
        .last()
        .locator('i')
        .evaluateAll(
          (nodes) =>
            nodes.filter((n) => parseFloat((n as HTMLElement).style.getPropertyValue('--peak')) > 0)
              .length
        )
    )
    .toBe(2)
  // Wait for a full, stable FFT window before comparing levels in dB.
  let reference = await spectrum()
  await expect
    .poll(
      async () => {
        const previous = reference
        reference = await spectrum()
        return Math.max(...reference.map((v, i) => Math.abs(v - previous[i])))
      },
      { intervals: [120] }
    )
    .toBeLessThan(0.1)
  const checkDb = async (backing: number, pad: number): Promise<void> => {
    await expect
      .poll(async () => {
        const [a, b] = await spectrum()
        return Math.max(Math.abs(a - reference[0] - backing), Math.abs(b - reference[1] - pad))
      })
      .toBeLessThan(0.2)
  }
  await page.getByTestId('music-edit').click()
  await setClipDb(page, 'backing', -6)
  await checkDb(-6, 0)
  await setClipDb(page, 'pad', 3)
  await checkDb(-6, 3)
  await page.getByTestId('music-live').click()
  if (withMidi) {
    for (const cc of [48, 56]) {
      await sendCC(page, cc, 0)
      await expect.poll(levels).toEqual([true, true])
      await sendCC(page, cc, 127)
      await sendCC(page, cc, 0)
      await expect.poll(levels).toEqual(cc === 48 ? [true, false] : [false, true])
      await sendCC(page, cc, 110)
      await expect.poll(levels).toEqual([true, true])
    }
    const strip = page.locator('.mp-strip').first()
    const switches = strip.locator('.mp-switches button')
    await switches.first().click()
    await expect.poll(levels).toEqual([true, false])
    await expect(page.locator('.mp-voices button')).toContainText('Muted')
    await switches.first().click()
    await switches.last().click()
    await expect.poll(levels).toEqual([false, true])
    await switches.last().click()
    await expect.poll(levels).toEqual([true, true])
    const faderDelta = 20 * Math.log10(110 / 127 / 0.8)
    await checkDb(-6 + faderDelta, 3 + faderDelta)
    await expect(page.locator('.mp-strip input[type="range"]').last()).toHaveValue('0.7')
  }
  await page.getByTestId('backing-pause').click()
  await expect.poll(levels).toEqual([false, true])
  await page.getByTestId('backing-play').click()
  await page.getByTestId('music-back').click()
  await expect(page).toHaveURL(/#\/timer$/)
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
  await page.getByTestId('music-back').click()
  await expect(page).toHaveURL(/#\/timer$/)
  await page.reload()
  await page.locator('a[href="#/music"]').click()
  await expect(page.getByTestId('pad-0')).toContainText('990')
  await expect(page.getByTestId('music-panic')).toHaveCount(0)
  await page.getByTestId('music-edit').click()
  await expect(page.getByTestId('backing-clip-db')).toHaveValue('-6.0')
  await page.getByTestId('pad-0').click()
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('3.0')
}

export async function setClipDb(page: Page, kind: 'pad' | 'backing', db: number): Promise<void> {
  const input = page.getByTestId(kind + '-clip-db')
  await input.fill(String(db))
  await input.press('Enter')
  await expect(input).toHaveValue(db.toFixed(1))
}
