import { expect, test } from '@playwright/test'
import { completeOnboarding } from './helpers'

for (const file of [
  { name: 'Broken.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') },
  { name: 'Broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7\n%%EOF') }
]) {
  test(`retains the live timer when the first media selection is ${file.name}`, async ({
    page,
    context
  }) => {
    await page.goto('/')
    await completeOnboarding(page)
    const opened = context.waitForEvent('page')
    await page.getByTestId('btn-start').click()
    const projection = await opened
    const digits = projection.locator('.timer-digits').first()
    await expect(digits).toBeVisible()

    await page.locator('a[href="#/files"]').click()
    await page.locator('input[type="file"]:not([webkitdirectory])').first().setInputFiles(file)
    await page.getByText(file.name, { exact: true }).first().dblclick()
    await expect(page.getByText('No presentable files found').first()).toBeVisible()
    await expect(page).toHaveURL(/#\/files$/)
    await expect(digits).toBeVisible()
    expect(context.pages()).toHaveLength(2)
  })
}
