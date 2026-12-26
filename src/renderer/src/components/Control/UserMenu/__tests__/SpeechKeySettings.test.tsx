vi.unmock('@heroui/react/alert-dialog')
vi.unmock('@heroui/react/button')

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import '@renderer/i18n'
import ConfirmDialog from '@renderer/components/Common/ConfirmDialog'
import { ConfirmDialogProvider } from '@renderer/contexts/ConfirmDialogContext'
import { ShortcutScopeProvider } from '@renderer/contexts/ShortcutScopeContext'
import { SpeechKeySettings } from '../SpeechKeySettings'

vi.mock('@renderer/lib/openai-key', () => ({ hasSpeechKey: async () => true }))

async function openBible(
  pathname: string,
  musicOverlay = false
): Promise<{
  user: ReturnType<typeof userEvent.setup>
  router: ReturnType<typeof createMemoryRouter>
  closePreferences: ReturnType<typeof vi.fn>
}> {
  const user = userEvent.setup()
  const closePreferences = vi.fn()
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <ShortcutScopeProvider>
            <ConfirmDialogProvider>
              <SpeechKeySettings onOpenBible={closePreferences} />
              <ConfirmDialog />
            </ConfirmDialogProvider>
          </ShortcutScopeProvider>
        )
      }
    ],
    { initialEntries: [{ pathname, state: { musicOverlay } }] }
  )
  render(<RouterProvider router={router} />)
  await user.click(await screen.findByRole('link', { name: 'Open Bible recognition' }))
  return { user, router, closePreferences }
}

it.each([false, true])(
  'keeps the bulletin and preferences until confirmed (music overlay %s)',
  async (overlay) => {
    const { user, router, closePreferences } = await openBible('/bulletins/present', overlay)
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Opening Bible recognition will stop the bulletin projection.')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    if (overlay) await user.keyboard('{Escape}')
    else await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(router.state.location).toMatchObject({
      pathname: '/bulletins/present',
      state: { musicOverlay: overlay }
    })
    expect(closePreferences).not.toHaveBeenCalled()

    await user.click(screen.getByRole('link', { name: 'Open Bible recognition' }))
    await user.click(await screen.findByRole('button', { name: 'Stop projection' }))
    expect(router.state.location.pathname).toBe('/bible')
    expect(closePreferences).toHaveBeenCalledOnce()
  }
)

it('opens Bible recognition directly from the bulletin list', async () => {
  const { router, closePreferences } = await openBible('/bulletins')
  expect(router.state.location.pathname).toBe('/bible')
  expect(closePreferences).toHaveBeenCalledOnce()
})
