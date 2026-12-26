import { useEffect, useState } from 'react'
import { EVENTS } from '@renderer/config/events'
import { SHORTCUTS } from '@renderer/config/shortcuts'
import { matchesConfig } from '@renderer/lib/shortcut-config'
import { registerShortcut, unregisterShortcut } from '@renderer/lib/shortcut-registry'
import PreferencesDialog, { type PreferenceRoute } from './PreferencesDialog'

export default function PreferencesHost({ music }: { music: boolean }): React.JSX.Element | null {
  const [route, open] = useState<PreferenceRoute>()
  useEffect(() => {
    const config = SHORTCUTS.PREFERENCES.OPEN
    const shortcut = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !matchesConfig(event, config) ||
        document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')
      )
        return
      event.preventDefault()
      open(music ? 'audio' : 'general')
    }
    const routes: Record<string, PreferenceRoute> = {
      [EVENTS.OPEN_PREFERENCES]: 'general',
      [EVENTS.OPEN_AUDIO_PREFERENCES]: 'audio',
      [EVENTS.OPEN_SYNC_PREFERENCES]: 'media.general',
      [EVENTS.OPEN_BIBLE_PREFERENCES]: 'bible',
      'hhc:open-recovery-center': 'recovery'
    }
    const show = (e: Event): void => open(routes[e.type])
    for (const event of Object.keys(routes)) window.addEventListener(event, show)
    registerShortcut({ id: 'preferences.open', config, description: 'preferences.title' })
    window.addEventListener('keydown', shortcut)
    return () => {
      for (const event of Object.keys(routes)) window.removeEventListener(event, show)
      unregisterShortcut('preferences.open')
      window.removeEventListener('keydown', shortcut)
    }
  }, [music])
  return route ? (
    <PreferencesDialog
      key={route}
      isOpen
      initialRoute={route}
      onOpenChange={(visible) => {
        if (!visible) open(undefined)
      }}
    />
  ) : null
}
