import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createPersistName, hhcPersistStorage } from '../lib/persist-storage'

export const useAudioPreferences = create<{ output: string; input: string }>()(
  persist(() => ({ output: '', input: '' }), {
    name: createPersistName('music-devices'),
    storage: hhcPersistStorage,
    version: 0,
    partialize: ({ output, input }) => ({ output, input }),
    merge: (saved, current) => ({
      output:
        saved && typeof saved === 'object' && 'output' in saved && typeof saved.output === 'string'
          ? saved.output
          : current.output,
      input:
        saved && typeof saved === 'object' && 'input' in saved && typeof saved.input === 'string'
          ? saved.input
          : current.input
    })
  })
)

export const useAudioDevices = create<{ list: MediaDeviceInfo[]; failed: boolean }>(() => ({
  list: [],
  failed: false
}))
let revision = 0
export async function refreshAudioDevices(): Promise<void> {
  const token = ++revision
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    if (token === revision)
      useAudioDevices.setState({
        list: list.filter((d) => d.kind !== 'videoinput' && d.deviceId && d.deviceId !== 'default'),
        failed: false
      })
  } catch {
    if (token === revision) useAudioDevices.setState({ failed: true })
  }
}
