import { createContext, useContext, useEffect, useState } from 'react'
import { refreshAudioDevices, useAudioDevices, useAudioPreferences } from '../stores/audio-devices'
import { MidiInput } from '../lib/music/midi-input'
import { MusicEngine } from '../lib/music/engine'
import { useMusicRuntime, useMusicStore } from '../stores/music'
import { useFileExplorerStore } from '../stores/file-explorer'
import { registerShortcut, unregisterShortcut } from '../lib/shortcut-registry'
import { matchesConfig } from '../lib/shortcut-config'
import { SHORTCUTS } from '../config/shortcuts'

const MidiContext = createContext<MidiInput | null>(null)
// eslint-disable-next-line react-refresh/only-export-components
export const useMidiInput = (): MidiInput | null => useContext(MidiContext)
const MusicContext = createContext<MusicEngine | null>(null)
// eslint-disable-next-line react-refresh/only-export-components
export const useMusicEngine = (): MusicEngine | null => useContext(MusicContext)

export function MusicEngineProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const [service, setService] = useState<{ engine: MusicEngine; midi: MidiInput } | null>(null)
  useEffect(() => {
    const engine = new MusicEngine((snapshot) => useMusicRuntime.setState(snapshot, true))
    const midi = new MidiInput(engine)
    const media = navigator.mediaDevices
    const unwatch = useAudioDevices.subscribe(({ list, failed }) => {
      const { output } = useAudioPreferences.getState()
      const live = engine.snapshot()
      if (
        output &&
        live.enabled &&
        !live.switchingOutput &&
        !failed &&
        !list.some((d) => d.kind === 'audiooutput' && d.deviceId === output)
      )
        engine.outputLost()
      else if (
        live.inputId &&
        live.inputId !== 'default' &&
        !failed &&
        !list.some((d) => d.kind === 'audioinput' && d.deviceId === live.inputId)
      )
        engine.inputLost()
    })
    if (useAudioPreferences.getState().output || useAudioPreferences.getState().input)
      void refreshAudioDevices()
    media?.addEventListener?.('devicechange', refreshAudioDevices)
    const sync = (): void => {
      const { config } = useMusicStore.getState()
      engine.master(config.master)
      engine.backing(config.backing)
      engine.channels(config.channels)
    }
    sync()
    const unmix = useMusicStore.subscribe(sync)
    let timerId: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      if (timerId) return
      timerId = setTimeout(() => {
        timerId = undefined
        engine.refresh()
      }, 75)
    }
    const files = useFileExplorerStore.subscribe((s, old) => {
      if (s.items !== old.items || s.folders !== old.folders) refresh()
    })
    const blur = (): void => engine.releaseAll('ui:')
    const onVisibility = (): void => {
      if (document.hidden) engine.stopInput()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const hide = (): void => {
      midi.dispose()
      engine.shutdown()
    }
    const panic = (e: KeyboardEvent): void => {
      if (
        matchesConfig(e, SHORTCUTS.MUSIC.PANIC) &&
        (engine.snapshot().enabled || engine.snapshot().switchingOutput)
      ) {
        e.preventDefault()
        engine.panic()
      }
    }
    const timer = setInterval(() => engine.tick(), 500)
    registerShortcut({
      id: 'music.panic',
      config: SHORTCUTS.MUSIC.PANIC,
      description: 'music.panic'
    })
    window.addEventListener('keydown', panic, true)
    window.addEventListener('pagehide', hide)
    window.addEventListener('blur', blur)
    window.addEventListener('focus', refresh)
    useMusicRuntime.setState(engine.snapshot(), true)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setService({ engine, midi })
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      unwatch()
      media?.removeEventListener?.('devicechange', refreshAudioDevices)
      unmix()
      files()
      clearTimeout(timerId)
      clearInterval(timer)
      midi.dispose()
      engine.dispose()
      unregisterShortcut('music.panic')
      window.removeEventListener('keydown', panic, true)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('blur', blur)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return (
    <MusicContext.Provider value={service?.engine ?? null}>
      <MidiContext.Provider value={service?.midi ?? null}>{children}</MidiContext.Provider>
    </MusicContext.Provider>
  )
}
