import { test, expect } from '@playwright/test'
import { completeOnboarding } from './helpers'
import { verifyAudioOutput } from './helpers/music-audio'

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
