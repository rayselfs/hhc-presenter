import { multiPagePdf } from './helpers/pdf-fixtures'
import { expect, test, type Page } from '@playwright/test'
import { completeOnboarding } from './helpers'
import { monitorMix, sendCC, setClipDb, simulateMidi, tone } from './helpers/music-pads'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await completeOnboarding(page)
  await page.locator('a[href="#/music"]').click()
  await page.getByTestId('music-edit').click()
})

function longTone(): Buffer {
  const buffer = Buffer.alloc(44 + 8000 * 95 * 2)
  tone(660).copy(buffer)
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.writeUInt32LE(buffer.length - 44, 40)
  return buffer
}

async function putPad(page: Page, index: number, hz: number): Promise<void> {
  await page.getByTestId('pad-' + index).click()
  await page.getByTestId('pad-upload').setInputFiles({
    name: hz + '.wav',
    mimeType: 'audio/wav',
    buffer: tone(hz)
  })
  await expect(page.getByTestId('pad-' + index)).toContainText(String(hz))
}

async function connect(page: Page): Promise<void> {
  await simulateMidi(page)
  await page.getByRole('button', { name: 'MIDI', exact: true }).click()
  await page.getByRole('button', { name: 'Connect MIDI' }).click()
  await page.getByRole('combobox', { name: 'MIDI', exact: true }).selectOption('simulated')
}

test('a stale tab moving a fader cannot erase new songs or pad trims', async ({
  page,
  context
}) => {
  const other = await context.newPage()
  await other.goto(page.url())
  await other.getByTestId('music-enable').waitFor()
  await page.getByTestId('music-enable').click()
  await page.getByTestId('music-prepare').waitFor()
  await putPad(page, 0, 990)
  await setClipDb(page, 'pad', -6)
  await page.getByTestId('music-add-song').click()
  await expect(page.locator('.mp-songs button')).toHaveCount(2)
  await other.getByTestId('music-enable').click()
  await expect(other.getByRole('alert')).toBeVisible()
  const fader = other.locator('.mp-strip input').first()
  if (await fader.isEnabled()) await fader.press('Home')
  await other.close()
  await page.reload()
  await page.getByTestId('music-edit').click()
  await expect(page.locator('.mp-songs button')).toHaveCount(2)
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-6.0')
})

test('a late backing import leaves the more recent selection and gain intact', async ({ page }) => {
  await putPad(page, 0, 440)
  // Hold only the next local import. All IndexedDB transactions still run normally.
  await page.evaluate(() => {
    const locks = navigator.locks
    const original = locks.request.bind(locks)
    const gate = new Promise<void>((resolve) => Reflect.set(window, 'resumeImport', resolve))
    locks.request = new Proxy(original, {
      apply(target, self, args) {
        if (String(args[0]).startsWith('local-blob:')) {
          Reflect.set(window, 'importWaiting', true)
          return gate.then(() => Reflect.apply(target, self, args))
        }
        return Reflect.apply(target, self, args)
      }
    })
  })
  await page.getByTestId('backing-upload').setInputFiles({
    name: 'late.wav',
    mimeType: 'audio/wav',
    buffer: tone(990)
  })
  await page.waitForFunction(() => Reflect.get(window, 'importWaiting'))
  const pick = page.getByTestId('backing-select')
  await pick.selectOption({ label: '440.wav' })
  await setClipDb(page, 'backing', -12)
  await page.evaluate(() => Reflect.get(window, 'resumeImport')())
  await expect(page.locator('.mp-library')).toContainText('late.wav')
  await page.reload()
  await page.getByTestId('music-edit').click()
  await expect(pick.locator('option:checked')).toHaveText('440.wav')
  await expect(page.getByTestId('backing-clip-db')).toHaveValue('-12.0')
})

test('entering live mode or starting the backing ends the preview before a real launch', async ({
  page
}) => {
  const id = (key: string): ReturnType<Page['getByTestId']> => page.getByTestId(key)
  await id('music-enable').click()
  await putPad(page, 0, 990)
  await id('pad-mode').selectOption('toggle')
  await id('pad-loop').check()
  await id('backing-upload').setInputFiles({
    name: 'music.wav',
    mimeType: 'audio/wav',
    buffer: tone(440)
  })
  await expect(id('backing-select').locator('option:checked')).toHaveText('music.wav')
  await id('music-prepare').click()
  const preview = page.getByRole('button', { name: 'Preview on main' })
  await preview.click()
  await id('backing-play').click()
  await expect(id('backing-pause')).toBeVisible()
  await expect(id('pad-0')).toHaveAttribute('aria-pressed', 'false')
  await id('music-stop').click()
  await preview.click()
  await id('music-live').click()
  await id('pad-0').click()
  await expect(id('pad-0')).toHaveAttribute('aria-pressed', 'true')
})

test('reselecting a pad file or trying an oversized replacement preserves the mapped pad', async ({
  page
}) => {
  await page.getByTestId('music-enable').click()
  await putPad(page, 0, 440)
  await page.getByTestId('pad-mode').selectOption('gate')
  await page.getByTestId('pad-loop').check()
  await setClipDb(page, 'pad', -12)
  await connect(page)
  await page.getByRole('button', { name: 'Note · Pad', exact: true }).click()
  await page.evaluate(() => Reflect.get(window, 'keyDown')(56, 100))
  await expect(page.locator('.mp-midi')).toContainText('NOTE 56')
  await page.getByRole('button', { name: 'MIDI', exact: true }).click()
  const library = page.locator('.mp-library')
  await library.getByText('440.wav').click()
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-12.0')
  const buffer = longTone()
  await page
    .getByTestId('backing-upload')
    .setInputFiles({ name: 'long.wav', mimeType: 'audio/wav', buffer })
  await library.getByText('long.wav').click()
  await expect(page.getByRole('alert')).toContainText('90')
  await page.reload()
  await page.getByTestId('music-edit').click()
  await expect(page.getByTestId('pad-0')).toContainText('440')
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-12.0')
  await expect(page.getByTestId('pad-loop')).toBeChecked()
  await expect(page.getByTestId('pad-mode')).toHaveValue('gate')
  await connect(page)
  await expect(page.locator('.mp-midi')).toContainText('NOTE 56')
})

test('MIDI mute persists past a crossfade with a third pad queued', async ({ page }) => {
  const { levels } = await monitorMix(page)
  const id = (key: string): ReturnType<Page['getByTestId']> => page.getByTestId(key)
  await id('music-enable').click()
  for (const [index, hz] of [
    [0, 440],
    [2, 660],
    [1, 990]
  ]) {
    await putPad(page, index, hz)
    await id('pad-mode').selectOption('toggle')
    await id('pad-loop').check()
    if (index === 2) await id('pad-quantum').selectOption('4')
    else await page.getByRole('textbox', { name: /Choke group/ }).fill('pair')
  }
  await connect(page)
  await page.getByRole('button', { name: 'CC · Pad', exact: true }).click()
  await sendCC(page, 7, 100)
  await expect(page.locator('.mp-midi')).toContainText('CC 7')
  await page.getByRole('button', { name: 'MIDI', exact: true }).click()
  await id('music-live').click()
  await id('music-prepare').click()
  await id('pad-0').click()
  await expect.poll(levels).toEqual([true, false])
  await id('pad-2').click()
  await expect(id('pad-2')).toHaveClass(/queued/)
  await id('pad-1').evaluate(async (el) => {
    if (!(el instanceof HTMLButtonElement)) throw new Error('Expected pad button')
    el.click()
    const meter: AnalyserNode = Reflect.get(window, 'musicMeter')
    const start = meter.context.currentTime
    const cc = Reflect.get(window, 'sendCC')
    for (const value of [0, 127, 0]) cc(7, value)
    // Observe the signal after the 250 ms attack and a complete FFT window.
    await new Promise<void>((resolve) => {
      const tick = (): void => {
        if (meter.context.currentTime - start >= 0.45) resolve()
        else requestAnimationFrame(tick)
      }
      tick()
    })
  })
  await expect.poll(levels).toEqual([false, false])
  await sendCC(page, 7, 127)
  await expect.poll(levels).toEqual([false, true])
})

test('each unavailable pad explains its own problem while a healthy pad remains playable', async ({
  page
}) => {
  const id = (key: string): ReturnType<Page['getByTestId']> => page.getByTestId(key)
  await id('music-enable').click()
  await putPad(page, 0, 440)
  for (const [i, name, buffer] of [
    [1, 'broken.wav', Buffer.alloc(2304)],
    [2, 'long.wav', longTone()]
  ] as const) {
    await id('pad-' + i).click()
    await id('pad-upload').setInputFiles({ name, mimeType: 'audio/wav', buffer })
    await expect(id('pad-' + i)).toContainText(name.split('.')[0])
  }
  await id('music-prepare').click()
  await expect(id('pad-1')).toHaveAccessibleName(/Cannot play/)
  await expect(id('pad-2')).toHaveAccessibleName(/90 s/)
  await id('pad-1').click()
  await expect(page.locator('.mp-warning')).toContainText('Cannot play')
  await id('pad-2').click()
  await expect(page.locator('.mp-warning')).toContainText('90 s')
  await id('music-live').click()
  await expect(id('pad-1')).toBeDisabled()
  await expect(id('pad-2')).toBeDisabled()
  await expect(id('pad-0')).toBeEnabled()
})

test('a failed MIDI launch on another page offers recovery and a lost input is reported', async ({
  page
}) => {
  await page.getByTestId('music-enable').click()
  await putPad(page, 0, 990)
  await page.getByTestId('pad-mode').selectOption('gate')
  await page.getByTestId('pad-loop').check()
  await connect(page)
  await page.locator('.mp-midi input[type=checkbox]').first().check()
  await page.getByRole('button', { name: 'MIDI', exact: true }).click()
  await page.getByTestId('pad-4').click()
  await page.getByTestId('music-live').click()
  await page.getByTestId('music-back').click()
  await expect(page).toHaveURL(/#\/timer$/)
  await expect(page.getByTestId('music-prepare')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'keyDown')(56, 100))
  await expect(page.getByRole('alert').filter({ hasText: /Prepare/ })).toBeVisible()
  await page.evaluate(() => Reflect.get(window, 'keyDown')(56, 0))
  await page
    .getByRole('alert')
    .getByRole('button', { name: /Prepare/ })
    .click()
  await expect(page.getByTestId('pad-0')).toHaveClass(/selected/)
  await page.getByTestId('music-prepare').click()
  await expect(page.getByTestId('pad-0')).toBeEnabled()
  await page.evaluate(() => Reflect.get(window, 'keyDown')(56, 100))
  await expect(page.getByTestId('pad-0')).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => Reflect.get(window, 'disconnectMidi')())
  await expect(page.getByTestId('pad-0')).toHaveAttribute('aria-pressed', 'false')
  const lost = page.getByRole('alert').filter({ hasText: /disconnected/i })
  await expect(lost).toContainText('APC mini')
  await page.getByRole('button', { name: 'MIDI', exact: true }).click()
  await page.getByRole('combobox', { name: 'MIDI', exact: true }).selectOption('other')
  await expect(lost).toHaveCount(0)
})

test('the operator can stop one duplicate and see playing and selected songs elsewhere', async ({
  page
}) => {
  const id = (key: string): ReturnType<Page['getByTestId']> => page.getByTestId(key)
  await id('music-enable').click()
  await id('backing-upload').setInputFiles({
    name: '440.wav',
    mimeType: 'audio/wav',
    buffer: tone(440)
  })
  await expect(id('backing-select').locator('option:checked')).toHaveText('440.wav')
  await putPad(page, 0, 990)
  for (const n of [0, 1]) {
    if (n) {
      await id('pad-1').click()
      await page.locator('.mp-library').getByText('990.wav').click()
    }
    await id('pad-mode').selectOption('toggle')
    await id('pad-loop').check()
  }
  await id('music-add-song').click()
  const songs = page.locator('.mp-songs button')
  await songs.first().click()
  await id('music-live').click()
  await id('music-prepare').click()
  await id('backing-play').click()
  await id('pad-0').click()
  await id('pad-1').click()
  const voices = page.locator('.mp-voices button')
  await expect(voices).toHaveCount(2)
  expect(new Set(await voices.allInnerTexts()).size).toBe(2)
  await voices.first().click()
  await expect(voices).toHaveCount(1)
  await songs.nth(1).click()
  await page.getByTestId('music-back').click()
  await expect(page).toHaveURL(/#\/timer$/)
  await expect(page.getByTestId('music-prepare')).toHaveCount(0)
  const bar = id('music-panic').locator('..')
  await expect(bar).toContainText('Song 1')
  await expect(bar).toContainText('Song 2')
  await id('music-panic').click()
  await expect(id('music-panic')).toHaveCount(0)
})

test('an invalid loop endpoint keeps good songs available and the saved library untouched', async ({
  page
}) => {
  await putPad(page, 0, 440)
  await setClipDb(page, 'pad', -6)
  await putPad(page, 1, 990)
  await page.getByTestId('music-add-song').click()
  const original = await page.evaluate(() => {
    const key = 'hhc-music'
    const raw = localStorage.getItem(key)
    if (!raw) throw new Error('Music config missing')
    const config = JSON.parse(raw)
    config.state.config.boards[0].songs[0].pages[0].pads[1].loopEnd = 91
    const damaged = JSON.stringify(config)
    localStorage.setItem(key, damaged)
    return damaged
  })
  await page.reload()
  await page.getByTestId('music-edit').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.locator('.mp-songs button')).toHaveCount(2)
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-6.0')
  await page.locator('.mp-strip input').first().press('Home')
  expect(await page.evaluate(() => localStorage.getItem('hhc-music'))).toBe(original)
})

test('before enabling audio, validate a replacement and ask before discarding the previous settings', async ({
  page
}) => {
  await putPad(page, 0, 440)
  await setClipDb(page, 'pad', -9)
  const upload = page.getByTestId('pad-upload')
  await upload.setInputFiles({
    name: 'invalid.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.alloc(2048)
  })
  await expect(page.locator('.mp-warning')).toContainText('Cannot play')
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-9.0')
  await upload.setInputFiles({ name: 'replacement.wav', mimeType: 'audio/wav', buffer: tone(990) })
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-9.0')
  await page.locator('.mp-library').getByText('replacement.wav').click()
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByTestId('pad-0')).toContainText('replacement')
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('0.0')
  await expect(page.getByTestId('music-enable')).toBeVisible()
})

test('a late validation cannot prompt for the wrong pad after the operator switches slots', async ({
  page
}) => {
  const id = (key: string): ReturnType<Page['getByTestId']> => page.getByTestId(key)
  await putPad(page, 0, 440)
  await putPad(page, 1, 660)
  await id('backing-upload').setInputFiles({
    name: 'new.wav',
    mimeType: 'audio/wav',
    buffer: tone(990)
  })
  const replacement = page.locator('.mp-library').getByText('new.wav')
  await expect(replacement).toBeVisible()
  await page.evaluate(() => {
    const original = OfflineAudioContext.prototype.decodeAudioData
    const gate = new Promise<void>((resolve) => Reflect.set(window, 'releaseDecode', resolve))
    OfflineAudioContext.prototype.decodeAudioData = new Proxy(original, {
      async apply(target, self, args) {
        Reflect.set(window, 'decoding', true)
        await gate
        return Reflect.apply(target, self, args)
      }
    })
  })
  await id('pad-0').click()
  await replacement.click()
  await page.waitForFunction(() => Reflect.get(window, 'decoding'))
  await id('pad-1').click()
  await page.evaluate(() => Reflect.get(window, 'releaseDecode')())
  // A second, valid choice on the new slot must be the only confirmation.
  await replacement.click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('660')
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(id('pad-1')).toContainText('new')
  await expect(id('pad-0')).toContainText('440')
  await expect(dialog).toHaveCount(0)
})

test('a replacement deleted while confirmation is open cannot displace the original pad', async ({
  page,
  context
}) => {
  await putPad(page, 0, 440)
  await setClipDb(page, 'pad', -12)
  await page
    .getByTestId('backing-upload')
    .setInputFiles({ name: '990.wav', mimeType: 'audio/wav', buffer: tone(990) })
  await page.locator('.mp-library').getByText('990.wav').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()

  const other = await context.newPage()
  await other.goto('/#/files')
  await other.locator('[data-item-id]').filter({ hasText: 'Music Pads' }).first().dblclick()
  const file = other.locator('[data-item-id]').filter({ hasText: '990' }).first()
  await file.click({ button: 'right' })
  await other.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  await other
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Move to trash', exact: true })
    .click()
  await expect(file).toHaveCount(0)
  await other.close()

  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.locator('.mp-warning')).toContainText('unavailable')
  await expect(page.getByTestId('pad-0')).toContainText('440')
  await expect(page.getByTestId('pad-clip-db')).toHaveValue('-12.0')
})

test('preserves the projected PDF page and ignores media shortcuts while mixing', async ({
  page,
  context
}) => {
  await page.getByTestId('music-enable').click()
  await putPad(page, 0, 990)
  await page.getByTestId('pad-mode').selectOption('toggle')
  await page.getByTestId('pad-loop').check()
  await page.getByTestId('music-live').click()
  await page.getByTestId('music-prepare').click()
  await page.getByTestId('pad-0').click()
  await page.getByTestId('music-back').click()
  await page.locator('a[href="#/files"]').click()
  await page
    .locator('input[type="file"]:not([webkitdirectory])')
    .first()
    .setInputFiles({
      name: 'Slides.pdf',
      mimeType: 'application/pdf',
      buffer: multiPagePdf(3)
    })
  const ready = context.waitForEvent('page')
  await page.getByText('Slides.pdf').dblclick()
  const projection = await ready
  await page.getByRole('img', { name: 'page 2', exact: true }).click()
  const projectedRed = (): Promise<number> =>
    projection
      .locator('canvas')
      .first()
      .evaluate(
        (canvas: HTMLCanvasElement) =>
          canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0]
      )
  await expect.poll(projectedRed).toBe(170)
  await page.getByTestId('music-panic').locator('..').getByRole('button').first().click()
  await expect(page.locator('.music-workbench')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await page.getByTestId('music-back').click()
  await expect(page).toHaveURL(/#\/media$/)
  await expect.poll(projectedRed).toBe(170)
  await page.getByTestId('music-panic').click()
})
