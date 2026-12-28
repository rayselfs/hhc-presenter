import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page, TestInfo } from '@playwright/test'
import { access, mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { launchPackaged as launchPackagedApp, closePackaged } from './helpers/packaged-app'
import { pageDeck } from './helpers/presentation-fixtures'
import { verifyVlcFixtures } from './helpers/vlc-fixtures'

interface PlaybackState {
  itemId: string
  phase: 'preparing' | 'ready' | 'playing' | 'paused' | 'ended'
  currentTime: number
  duration: number
  isPlaying: boolean
  isEnded: boolean
  seekable?: boolean
  preparationPhase?: 'inspection' | 'remux' | 'player'
  volume?: number
}

interface VlcFailure {
  code: string
  message: string
  itemId?: string
}

interface PackagedVlcEvidence {
  states: PlaybackState[]
  failures: VlcFailure[]
}

let electronApp: ElectronApplication | null = null
let processLogs = ''
let currentControl: Page | null = null
let currentUserDataPath: string | null = null

function packagedFfmpegPath(executablePath: string): string {
  const platformDir = process.platform === 'win32' ? 'win32-x64' : `darwin-${process.arch}`
  const executable = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const resources =
    process.platform === 'darwin'
      ? join(dirname(executablePath), '..', 'Resources')
      : join(dirname(executablePath), 'resources')
  return resolve(resources, 'video-engine', 'ffmpeg', platformDir, executable)
}

async function launchPackaged(
  executablePath: string,
  userDataPath: string
): Promise<{ app: ElectronApplication; control: Page }> {
  return launchPackagedApp(executablePath, userDataPath, (chunk) => {
    processLogs = `${processLogs}${chunk}`.slice(-64 * 1024)
  })
}

async function installVlcEvidenceCapture(control: Page): Promise<void> {
  await control.evaluate(() => {
    Reflect.set(window, '__packagedVlcEvidence', { states: [], failures: [] })
    const unsubscribeState = window.api.projection.onProjectionMessage(
      (_generation, channel, data) => {
        const evidence = Reflect.get(window, '__packagedVlcEvidence') as { states: unknown[] }
        if (channel === 'file:playback-state') evidence.states.push(data)
      }
    )
    const unsubscribeFailure = window.api.projectionVlc.onFailure((failure) => {
      const evidence = Reflect.get(window, '__packagedVlcEvidence') as { failures: unknown[] }
      evidence.failures.push(failure)
    })
    Reflect.set(window, '__packagedVlcUnsubscribe', [unsubscribeState, unsubscribeFailure])
  })
}

async function evidence(control: Page): Promise<PackagedVlcEvidence> {
  return control.evaluate(() => Reflect.get(window, '__packagedVlcEvidence'))
}

async function latestState(control: Page): Promise<PlaybackState | null> {
  return (await evidence(control)).states.at(-1) ?? null
}

async function startCurrentVideo(control: Page): Promise<void> {
  await control.evaluate(() => window.dispatchEvent(new CustomEvent('media:togglePlay')))
}

async function waitForItemState(control: Page, itemId: string): Promise<void> {
  await expect
    .poll(async () => (await latestState(control))?.itemId, { timeout: 20_000 })
    .toBe(itemId)
}

async function queueInitialVlcControls(control: Page, itemId: string): Promise<void> {
  await control.evaluate(async (targetItemId) => {
    const { lifecycle } = await window.api.projection.check()
    const generation = lifecycle.generation
    window.api.projection.send(generation, 'file:control', {
      action: 'volume',
      itemId: targetItemId,
      value: 0.4
    })
    window.api.projection.send(generation, 'file:control', {
      action: 'seek',
      itemId: targetItemId,
      value: 3
    })
    window.api.projection.send(generation, 'file:control', {
      action: 'play',
      itemId: targetItemId
    })
  }, itemId)
}

async function seekCurrentVideo(control: Page, seconds: number): Promise<void> {
  await control.evaluate(
    (offset) =>
      window.dispatchEvent(
        new CustomEvent('media:videoSeekRelative', { detail: { seconds: offset } })
      ),
    seconds
  )
}

async function selectGridItem(control: Page, fileName: string): Promise<void> {
  await control.getByRole('button', { name: /Grid|網格|网格/ }).click()
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const item = control.getByRole('button', { name: new RegExp(escaped) })
  await item.evaluate((button: HTMLButtonElement) => button.click())
  await expect(item).toHaveCount(0)
}

async function fixtureItemIds(
  userDataPath: string,
  fixtureHashes: Record<string, string>
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {}
  const nativeFiles = join(userDataPath, 'native-files')
  for (const id of await readdir(nativeFiles)) {
    const digest = createHash('sha256')
      .update(await readFile(join(nativeFiles, id)))
      .digest('hex')
    const fixture = Object.entries(fixtureHashes).find(([, hash]) => hash === digest)?.[0]
    if (fixture) ids[fixture] = id
  }
  return ids
}

async function expectPlayingState(control: Page, itemId?: string): Promise<PlaybackState> {
  await expect
    .poll(
      async () => {
        const state = await latestState(control)
        return Boolean(
          state &&
          (!itemId || state.itemId === itemId) &&
          state.isPlaying &&
          state.seekable === true &&
          state.duration >= 7.9 &&
          state.duration <= 8.1
        )
      },
      { timeout: 20_000 }
    )
    .toBe(true)
  return (await latestState(control))!
}

async function expectConfirmedSeek(control: Page, itemId: string, minimum: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const state = await latestState(control)
        return state?.itemId === itemId ? state.currentTime : -1
      },
      { timeout: 15_000 }
    )
    .toBeGreaterThanOrEqual(minimum)
}

async function attachEvidence(testInfo: TestInfo, userDataPath?: string): Promise<void> {
  await testInfo.attach('packaged-app-vlc.log', {
    body: Buffer.from(processLogs.slice(-64 * 1024)),
    contentType: 'text/plain'
  })
  if (!userDataPath) return
  const cache = join(userDataPath, 'video-remux-cache')
  const metadata: Array<{ file: string; content: string }> = []
  for (const file of await readdir(cache).catch(() => [] as string[])) {
    if (!file.endsWith('.json')) continue
    metadata.push({ file, content: await readFile(join(cache, file), 'utf8') })
  }
  await testInfo.attach('remux-metadata.json', {
    body: Buffer.from(JSON.stringify(metadata, null, 2)),
    contentType: 'application/json'
  })
}

test.afterEach(async ({ browserName: _browserName }, testInfo) => {
  const testedApp = electronApp
  try {
    await attachEvidence(testInfo, currentUserDataPath ?? undefined)
    if (currentControl && !currentControl.isClosed()) {
      await testInfo.attach('playback-evidence.json', {
        body: Buffer.from(JSON.stringify(await evidence(currentControl), null, 2)),
        contentType: 'application/json'
      })
    }
  } finally {
    electronApp = null
    currentControl = null
    currentUserDataPath = null
    processLogs = ''
    if (testedApp) await closePackaged(testedApp)
  }
})

test('launches packaged control and projection windows with recovery lifecycle', async ({
  browserName: _browserName
}, testInfo) => {
  test.setTimeout(90_000)
  const configuredPath = process.env.PACKAGED_APP_PATH
  if (!configuredPath) throw new Error('PACKAGED_APP_PATH is required')
  const userDataPath = testInfo.outputPath('user-data')
  ;({ app: electronApp } = await launchPackaged(resolve(configuredPath), userDataPath))
  const control = await electronApp.firstWindow()

  await control.getByTestId('btn-start').click()
  await expect.poll(() => electronApp?.windows().length ?? 0).toBe(2)
  const projection = electronApp.windows().find((window) => window.url().endsWith('#/projection'))
  if (!projection) throw new Error('Projection window did not open')
  await expect(projection.locator('.timer-digits').first()).toBeVisible()
  await projection.reload()
  await expect(projection.locator('.timer-digits').first()).toBeVisible()

  await control.evaluate(() => {
    window.location.hash = '/files'
  })
  await expect(control).toHaveURL(/#\/files$/)
  await expect(projection.locator('.timer-digits').first()).toBeVisible()
  await control.getByRole('button', { name: /Stop projection|停止投影/ }).click()
  await expect
    .poll(() => control.evaluate(() => window.api.projection.check()))
    .toMatchObject({ exists: false, lifecycle: { status: 'closed' } })
  expect(electronApp?.windows()).toHaveLength(2)
  expect(projection.isClosed()).toBe(false)
})

test('VLC production matrix', async ({ browserName: _browserName }, testInfo) => {
  test.setTimeout(180_000)
  const configuredPath = process.env.PACKAGED_APP_PATH
  if (!configuredPath) throw new Error('PACKAGED_APP_PATH is required')
  const packagedAppPath = resolve(configuredPath)
  const userDataPath = testInfo.outputPath('user-data')
  const fixtures = await verifyVlcFixtures(packagedFfmpegPath(packagedAppPath))
  await testInfo.attach('vlc-fixture-manifest.json', {
    body: fixtures.manifestBytes,
    contentType: 'application/json'
  })
  await testInfo.attach('vlc-fixture-manifest.sha256', {
    body: Buffer.from(createHash('sha256').update(fixtures.manifestBytes).digest('hex')),
    contentType: 'text/plain'
  })

  const launched = await launchPackaged(packagedAppPath, userDataPath)
  electronApp = launched.app
  const control = launched.control
  currentControl = control
  currentUserDataPath = userDataPath
  await control.evaluate(() => {
    window.location.hash = '/files'
  })
  await expect(control).toHaveURL(/#\/files$/)
  await installVlcEvidenceCapture(control)

  const orderedFiles = [
    'healthy.mp4',
    'healthy.mkv',
    'broken-cues-readable.mkv',
    'unreadable-truncated.mkv'
  ]
  await control
    .locator('input[type="file"]:not([webkitdirectory])')
    .first()
    .setInputFiles(orderedFiles.map((file) => fixtures.paths[file]))
  for (const file of orderedFiles)
    await expect(control.getByText(file, { exact: true })).toBeVisible()
  const itemIds = await fixtureItemIds(
    userDataPath,
    Object.fromEntries(fixtures.manifest.fixtures.map((fixture) => [fixture.file, fixture.sha256]))
  )
  expect(Object.keys(itemIds)).toHaveLength(orderedFiles.length)

  await test.step('native MP4 reports owner playback and confirmed seek', async () => {
    await control.getByText('healthy.mp4', { exact: true }).dblclick()
    await expect.poll(() => electronApp?.windows().length ?? 0).toBe(2)
    await startCurrentVideo(control)
    const state = await expectPlayingState(control, itemIds['healthy.mp4'])
    await seekCurrentVideo(control, 4)
    await expectConfirmedSeek(control, state.itemId, 3.5)
  })

  let healthyMkvItemId = ''
  await test.step('queued VLC controls and direct indexed MKV playback', async () => {
    await selectGridItem(control, 'healthy.mkv')
    await queueInitialVlcControls(control, itemIds['healthy.mkv'])
    await expectPlayingState(control, itemIds['healthy.mkv'])
    healthyMkvItemId = itemIds['healthy.mkv']
    await expectConfirmedSeek(control, healthyMkvItemId, 2.5)
    await test.step('live VLC frames, paused seek and resume (requires native video output)', async (step) => {
      step.skip(
        process.env.PACKAGED_VLC_LIVE_PREVIEW === '0',
        'This runner cannot create the native video output; validate live frames on a graphics-capable host.'
      )
      const liveImage = control.locator('img[data-vlc-live-preview="true"]')
      await expect(liveImage).toBeVisible({ timeout: 10_000 })
      await expect
        .poll(() => liveImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBeGreaterThan(0)
      const firstFrame = await liveImage.getAttribute('src')
      await expect
        .poll(() => liveImage.getAttribute('src'), { timeout: 5_000 })
        .not.toBe(firstFrame)
      await control.evaluate(async (itemId) => {
        const { lifecycle } = await window.api.projection.check()
        window.api.projection.send(lifecycle.generation, 'file:control', {
          action: 'pause',
          itemId
        })
      }, healthyMkvItemId)
      await expect.poll(async () => (await latestState(control))?.phase).toBe('paused')
      const pausedAt = Date.now()
      await expect
        .poll(async () => {
          const frame = await control.evaluate(
            (itemId) => window.api.projectionVlc.getPreviewFrame(itemId),
            healthyMkvItemId
          )
          return frame?.capturedAt ?? 0
        })
        .toBeGreaterThan(pausedAt + 500)
      const pausedFrame = await control.evaluate(
        (itemId) => window.api.projectionVlc.getPreviewFrame(itemId),
        healthyMkvItemId
      )
      expect(pausedFrame).not.toBeNull()
      await expect
        .poll(async () => {
          const frame = await control.evaluate(
            (itemId) => window.api.projectionVlc.getPreviewFrame(itemId),
            healthyMkvItemId
          )
          return frame?.capturedAt ?? 0
        })
        .toBeGreaterThan(pausedFrame!.capturedAt + 750)
      const laterPausedFrame = await control.evaluate(
        (itemId) => window.api.projectionVlc.getPreviewFrame(itemId),
        healthyMkvItemId
      )
      expect(laterPausedFrame?.imageDataUrl).toBe(pausedFrame!.imageDataUrl)
      await control.evaluate(async (itemId) => {
        const { lifecycle } = await window.api.projection.check()
        window.api.projection.send(lifecycle.generation, 'file:control', {
          action: 'seek',
          itemId,
          value: 1
        })
      }, healthyMkvItemId)
      await expect
        .poll(() => liveImage.getAttribute('src'), { timeout: 5_000 })
        .not.toBe(pausedFrame!.imageDataUrl)
      expect((await latestState(control))?.phase).toBe('paused')
      await control.evaluate(async (itemId) => {
        const { lifecycle } = await window.api.projection.check()
        window.api.projection.send(lifecycle.generation, 'file:control', { action: 'play', itemId })
      }, healthyMkvItemId)
      await expectPlayingState(control, healthyMkvItemId)
      const previewMetrics = await control.evaluate(async (itemId) => {
        const frame = await window.api.projectionVlc.getPreviewFrame(itemId)
        return (
          frame && {
            capturedAt: frame.capturedAt,
            captureDurationMs: frame.captureDurationMs,
            bytes: frame.imageDataUrl.length
          }
        )
      }, healthyMkvItemId)
      await testInfo.attach('vlc-live-preview-metrics.json', {
        body: Buffer.from(JSON.stringify(previewMetrics)),
        contentType: 'application/json'
      })
    })
    await test.step('native volume acknowledgement (requires audio output)', async (step) => {
      step.skip(
        process.env.PACKAGED_NATIVE_AUDIO === '0',
        'Hosted runners do not provide a reliable audio output device; validate volume on a device host.'
      )
      const confirmedVolume = (await latestState(control))?.volume
      await testInfo.attach('volume-acknowledgement.json', {
        body: Buffer.from(JSON.stringify({ requested: 0.4, confirmedVolume })),
        contentType: 'application/json'
      })
      expect(confirmedVolume).toBeCloseTo(0.4, 1)
    })

    await test.step('seek from the end and resume at the chosen position', async () => {
      await seekCurrentVideo(control, 10)
      await expect.poll(async () => (await latestState(control))?.isEnded).toBe(true)
      await seekCurrentVideo(control, -5)
      await expect
        .poll(async () => {
          const state = await latestState(control)
          return state?.phase === 'paused' && state.currentTime > 2 && state.currentTime < 4
        })
        .toBe(true)
      await startCurrentVideo(control)
      const resumed = await expectPlayingState(control, healthyMkvItemId)
      expect(resumed.currentTime).toBeGreaterThan(2)
      expect(resumed.currentTime).toBeLessThan(6)
    })

    const cache = join(userDataPath, 'video-remux-cache')
    await expect(access(join(cache, healthyMkvItemId + '.mkv'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(
      (await evidence(control)).states.some(
        (state) => state.itemId === healthyMkvItemId && state.preparationPhase === 'remux'
      )
    ).toBe(false)
  })

  let brokenItemId = ''
  await test.step('rapid replacement keeps the new VLC owner and broken cues remain recoverable', async () => {
    await selectGridItem(control, 'healthy.mkv')
    await selectGridItem(control, 'broken-cues-readable.mkv')
    brokenItemId = itemIds['broken-cues-readable.mkv']
    await waitForItemState(control, brokenItemId)
    await startCurrentVideo(control)
    await expectPlayingState(control, brokenItemId)
    await seekCurrentVideo(control, 4)
    await expectConfirmedSeek(control, brokenItemId, 3.5)
    const projection = electronApp!
      .windows()
      .find((window) => window.url().endsWith('#/projection'))
    if (!projection) throw new Error('Projection window did not open')
    await testInfo.attach('projection-renderer.png', {
      body: await projection.screenshot(),
      contentType: 'image/png'
    })
    await control.waitForTimeout(750)
    expect((await latestState(control))?.itemId).toBe(brokenItemId)
  })

  await test.step('repaired MKV reuses its source-hash cache', async () => {
    const sidecar = join(userDataPath, 'video-remux-cache', brokenItemId + '.json')
    const modified = (await stat(sidecar)).mtimeMs
    await selectGridItem(control, 'healthy.mkv')
    await waitForItemState(control, healthyMkvItemId)
    await startCurrentVideo(control)
    await expectPlayingState(control, healthyMkvItemId)
    await selectGridItem(control, 'broken-cues-readable.mkv')
    await waitForItemState(control, brokenItemId)
    await startCurrentVideo(control)
    await expectPlayingState(control, brokenItemId)
    expect((await stat(sidecar)).mtimeMs).toBe(modified)
  })

  await test.step('unreadable truncation fails and retry creates a fresh attempt', async () => {
    const unreadableItemId = itemIds['unreadable-truncated.mkv']
    const unreadableSource = join(userDataPath, 'native-files', unreadableItemId)
    const unreadableCache = join(userDataPath, 'video-remux-cache', unreadableItemId)
    await selectGridItem(control, 'broken-cues-readable.mkv')
    await waitForItemState(control, brokenItemId)
    await startCurrentVideo(control)
    await expectPlayingState(control, brokenItemId)
    await selectGridItem(control, 'unreadable-truncated.mkv')
    await expect
      .poll(
        async () =>
          (await evidence(control)).failures.filter(
            (failure) =>
              failure.itemId === unreadableItemId && failure.code === 'matroska-remux-failed'
          ).length,
        { timeout: 20_000 }
      )
      .toBe(1)
    const failedStates = (await evidence(control)).states.filter(
      (state) => state.itemId === unreadableItemId
    )
    expect([...new Set(failedStates.map((state) => state.phase))]).toEqual(['preparing'])
    expect(failedStates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ preparationPhase: 'inspection' }),
        expect.objectContaining({ preparationPhase: 'remux' })
      ])
    )
    await expect(access(`${unreadableCache}.mkv`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(`${unreadableCache}.json`)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      createHash('sha256')
        .update(await readFile(unreadableSource))
        .digest('hex')
    ).toBe(
      fixtures.manifest.fixtures.find((fixture) => fixture.file === 'unreadable-truncated.mkv')
        ?.sha256
    )
    await control.getByRole('button', { name: /Retry projection|重試投影|重试投影/ }).click()
    await expect
      .poll(
        async () =>
          (await evidence(control)).failures.filter(
            (failure) =>
              failure.itemId === unreadableItemId && failure.code === 'matroska-remux-failed'
          ).length,
        { timeout: 20_000 }
      )
      .toBe(2)
    await expect(access(`${unreadableCache}.mkv`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  await test.step('packaged restart removes only stale remux temps', async () => {
    await attachEvidence(testInfo, userDataPath)
    await closePackaged(electronApp!)
    electronApp = null
    const cache = join(userDataPath, 'video-remux-cache')
    await mkdir(cache, { recursive: true })
    const stale = join(cache, '.stale.e2e.tmp.mkv')
    const young = join(cache, '.young.e2e.tmp.mkv')
    await Promise.all([writeFile(stale, 'stale'), writeFile(young, 'young')])
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(stale, old, old)
    ;({ app: electronApp } = await launchPackaged(packagedAppPath, userDataPath))
    await expect
      .poll(() =>
        access(stale).then(
          () => true,
          () => false
        )
      )
      .toBe(false)
    await expect
      .poll(() =>
        access(young).then(
          () => true,
          () => false
        )
      )
      .toBe(true)
  })
})

test('persists generated document bytes through native storage', async ({
  browserName: _browserName
}, testInfo) => {
  const configuredPath = process.env.PACKAGED_APP_PATH
  if (!configuredPath) throw new Error('PACKAGED_APP_PATH is required')
  ;({ app: electronApp } = await launchPackaged(
    resolve(configuredPath),
    testInfo.outputPath('user-data')
  ))
  const control = await electronApp.firstWindow()
  const result = await control.evaluate(async () => {
    const id = crypto.randomUUID()
    const content = JSON.stringify({ schemaVersion: 1, name: 'Native generated snapshot' })
    try {
      const imported = await window.api.nativeFs.importFile(
        id,
        new File([content], 'generated.lpdeck', { type: 'application/vnd.hhc.presenter+json' })
      )
      const response = await fetch(window.api.nativeFs.getUrl(id, 'application/json'))
      return { size: imported.size, text: await response.text(), expected: content }
    } finally {
      await window.api.nativeFs.delete(id)
    }
  })
  expect(result.text).toBe(result.expected)
  expect(result.size).toBe(Buffer.byteLength(result.expected))
})

test('PPTX editable import, focused F5, 22 slides and persisted reopen', async ({
  browserName: _browserName
}, testInfo) => {
  test.setTimeout(120_000)
  const configuredPath = process.env.PACKAGED_APP_PATH
  if (!configuredPath) throw new Error('PACKAGED_APP_PATH is required')
  const userDataPath = testInfo.outputPath('user-data')
  const launched = await launchPackaged(resolve(configuredPath), userDataPath)
  electronApp = launched.app
  currentUserDataPath = userDataPath
  const control = launched.control
  const errors: string[] = []
  control.on('pageerror', (error) => errors.push(error.message))
  await control.evaluate(() => {
    window.location.hash = '/files'
  })
  await expect(control).toHaveURL(/#\/files$/)
  await control
    .locator('input[type="file"]:not([webkitdirectory])')
    .first()
    .setInputFiles({
      name: 'Twenty two pages.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      buffer: await pageDeck(22)
    })
  const file = control.getByText('Twenty two pages.lpdeck', { exact: true })
  await expect(file).toHaveCount(1)
  await file.click({ button: 'right' })
  await control.getByRole('menuitem', { name: /Open Presentation|開啟簡報|打开演示文稿/ }).click()
  await expect(control.getByTestId('presentation-ribbon-frame')).toBeVisible()
  await expect(control.locator('[data-slide-option]')).toHaveCount(22)
  const editorUrl = control.url()
  await control.locator('.presentation-stage [data-text-content]').first().dblclick()
  const focusedText = control.locator('.presentation-stage [contenteditable="true"]')
  await focusedText.fill('Edited opening page')
  await expect(focusedText).toBeFocused()
  await control.keyboard.press('F5')
  await expect(control).toHaveURL(/#\/media$/)
  await expect.poll(() => electronApp?.windows().length ?? 0).toBe(2)
  const projection = electronApp.windows().find((window) => window.url().endsWith('#/projection'))
  if (!projection) throw new Error('Projection window did not open')
  projection.on('pageerror', (error) => errors.push(error.message))
  await expect(projection.getByText('Edited opening page', { exact: true })).toBeVisible()
  for (let number = 2; number <= 22; number++) {
    await control.keyboard.press('ArrowRight')
    await expect(
      control.getByText(`Presenter page ${number}`, { exact: true }).first()
    ).toBeVisible()
    await expect(
      projection.getByText(`Presenter page ${number}`, { exact: true }).first()
    ).toBeVisible()
  }
  await testInfo.attach('pptx-slide-22.png', {
    body: await projection.screenshot(),
    contentType: 'image/png'
  })
  await control.keyboard.press('Escape')
  await expect
    .poll(() => control.evaluate(() => window.api.projection.check()))
    .toMatchObject({ exists: false, lifecycle: { status: 'closed' } })
  await expect(control).toHaveURL(editorUrl)
  await control.keyboard.press('ControlOrMeta+s')
  await expect(control.getByText(/^(Saved|已儲存|已保存)$/)).toBeVisible()
  await control.setViewportSize({ width: 1000, height: 768 })
  await control.reload()
  await expect(control.locator('[data-slide-option]')).toHaveCount(22)
  await expect(control.locator('[data-slide-option]').first()).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await expect(
    control.locator('.presentation-stage').getByText('Edited opening page', { exact: true })
  ).toBeVisible()
  expect(errors).toEqual([])
})

// Opt in with the silent UHD fixture described in e2e/fixtures/vlc/README.md.
const uhdFixture = process.env.PACKAGED_UHD_FIXTURE
if (uhdFixture) {
  test('UHD continuous playback, repeated seeking, end and replay', async ({
    browserName: _browserName
  }, testInfo) => {
    test.setTimeout(240_000)
    const executable = process.env.PACKAGED_APP_PATH
    if (!executable) throw new Error('PACKAGED_APP_PATH is required')
    currentUserDataPath = testInfo.outputPath('user-data')
    const launched = await launchPackaged(resolve(executable), currentUserDataPath)
    electronApp = launched.app
    const control = launched.control
    currentControl = control
    await control.evaluate(() => {
      window.location.hash = '/files'
    })
    await installVlcEvidenceCapture(control)
    await control
      .locator('input[type="file"]:not([webkitdirectory])')
      .first()
      .setInputFiles(resolve(uhdFixture))
    const row = control.locator('[data-item-id]').filter({ hasText: 'uhd-sample.mkv' }).first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    const start = Date.now()
    await row.dblclick()
    await expect.poll(() => electronApp?.windows().length ?? 0).toBe(2)
    // A poster or a frame produced only after pressing Play cannot satisfy this check.
    const frame = control.locator('img[data-vlc-live-preview="true"]')
    await expect(frame).toBeVisible({ timeout: 5_000 })
    await frame.evaluate((image: HTMLImageElement) => image.decode())
    const firstPreviewMs = Date.now() - start
    expect(firstPreviewMs).toBeLessThan(5000)
    const paused = await latestState(control)
    expect(paused?.isPlaying).toBe(false)
    expect(paused?.currentTime).toBeLessThan(0.25)
    await startCurrentVideo(control)
    expect(
      (await evidence(control)).states.some((state) => state.preparationPhase === 'remux')
    ).toBe(false)
    await expect(
      access(
        join(
          currentUserDataPath,
          'video-remux-cache',
          (await latestState(control))!.itemId + '.mkv'
        )
      )
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect.poll(async () => (await latestState(control))?.isPlaying).toBe(true)
    const initial = (await latestState(control))!
    expect([480, 4800]).toContain(Math.round(initial.duration))
    const started = Date.now()
    const rss: number[] = []
    for (let i = 1; i <= 12; i++) {
      const before = await frame.getAttribute('src')
      await expect
        .poll(async () => (await latestState(control))?.currentTime, {
          timeout: 15_000,
          intervals: [500]
        })
        .toBeGreaterThanOrEqual(initial.currentTime + i * 10)
      await expect(frame).toBeVisible()
      expect(await frame.getAttribute('src')).not.toBe(before)
      rss.push(
        await electronApp.evaluate(({ app }) =>
          app.getAppMetrics().reduce((total, process) => total + process.memory.workingSetSize, 0)
        )
      )
    }
    const elapsed = Date.now() - started
    console.log(JSON.stringify({ firstPreviewMs, elapsed, rssKiB: rss }))
    expect(elapsed).toBeLessThan(130_000)
    for (const seconds of [30, 30, 30]) await seekCurrentVideo(control, seconds)
    await expectConfirmedSeek(control, initial.itemId, 209)
    await seekCurrentVideo(control, -60)
    await expect.poll(async () => (await latestState(control))?.currentTime).toBeLessThan(160)
    await seekCurrentVideo(control, initial.duration + 1)
    await expect
      .poll(async () => (await latestState(control))?.isEnded, { timeout: 10_000 })
      .toBe(true)
    await startCurrentVideo(control)
    await expect
      .poll(
        async () => {
          const state = await latestState(control)
          return state?.isPlaying && state.currentTime < 10
        },
        { timeout: 10_000 }
      )
      .toBe(true)
    expect((await evidence(control)).failures).toEqual([])
  })
}
