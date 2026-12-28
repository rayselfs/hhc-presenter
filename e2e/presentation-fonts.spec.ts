import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import JSZip from 'jszip'
import { completeOnboarding, seedRawPptx } from './helpers'
import { pageDeck } from './helpers/presentation-fixtures'

const chinese = '投影測試'
const english = 'Projection sample'

async function fontDeck(): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await pageDeck(1))
  const path = 'ppt/slides/slide1.xml'
  const xml = await zip.file(path)!.async('string')
  let index = 0
  zip.file(
    path,
    xml.replace(/<a:r>.*?<\/a:r>/gs, (run) => {
      const font = index++ === 0 ? '標楷體' : 'Arial'
      return run
        .replaceAll('typeface="Noto Sans TC"', `typeface="${font}"`)
        .replace(/<a:t>.*?<\/a:t>/s, `<a:t>${font === 'Arial' ? english : chinese}</a:t>`)
    })
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

async function platformFonts(page: Page, locator: Locator): Promise<string[]> {
  await expect(locator).toBeVisible()
  await locator.evaluate((node) => node.setAttribute('data-probe-font', 'current'))
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    const { root } = await session.send('DOM.getDocument')
    const { nodeId } = await session.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '[data-probe-font="current"]'
    })
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts.filter((font) => font.glyphCount > 0).map((font) => font.familyName)
  } finally {
    await session.detach()
    await locator.evaluate((node) => node.removeAttribute('data-probe-font'))
  }
}

for (const editable of [false, true]) {
  test(`renders local song font aliases in ${editable ? 'editable' : 'raw PPTX'} projection`, async ({
    page,
    context
  }) => {
    test.setTimeout(90_000)
    await page.goto('/')
    await completeOnboarding(page)
    await page.goto('/#/files')
    const buffer = await fontDeck()
    if (editable) {
      await page.locator('input[type="file"]:not([webkitdirectory])').first().setInputFiles({
        name: 'Font probe.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        buffer
      })
    } else await seedRawPptx(page, 'Font probe.pptx', buffer)

    const file = page.getByText(editable ? 'Font probe.lpdeck' : 'Font probe.pptx', { exact: true })
    await expect(file).toBeVisible()
    await file.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Open Presentation|開啟簡報|打开演示文稿/ }).click()
    await expect(
      page
        .locator(
          editable ? '.presentation-stage [data-slide-surface]' : '[data-pptx-slide-surface] > *'
        )
        .first()
    ).toBeVisible()
    const popup = context.waitForEvent('page')
    await page.getByRole('button', { name: /Start projection|開始投影/ }).click()
    const projection = await popup
    const chineseText = projection.getByText(chinese, { exact: true }).first()
    const englishText = projection.getByText(english, { exact: true }).first()
    await expect(chineseText).toBeVisible()
    await expect(englishText).toBeVisible()
    await projection.evaluate(async () => {
      const probe = document.createElement('span')
      probe.id = 'direct-kai-probe'
      probe.style.fontFamily = '"DFKai-SB", "BiauKaiTC", serif'
      probe.style.fontWeight = '700'
      probe.style.position = 'absolute'
      probe.style.left = '-10000px'
      probe.textContent = '投影測試'
      document.body.append(probe)
      probe.getBoundingClientRect()
      await document.fonts.ready
    })
    // CI may run without any installed Kai font. An available platform face must be used.
    const direct = await platformFonts(projection, projection.locator('#direct-kai-probe'))
    const availableKai = direct.find((font) => /DFKai|BiauKai|標楷體/i.test(font))
    if (availableKai) expect(await platformFonts(projection, chineseText)).toContain(availableKai)
    await expect(chineseText).toHaveCSS('font-weight', '700')
    await expect(englishText).toHaveCSS('font-weight', '700')
    expect(await englishText.evaluate((node) => getComputedStyle(node).fontFamily)).toContain(
      'Arial'
    )
  })
}
