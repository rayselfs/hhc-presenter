import { useEffect } from 'react'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { isElectron } from '@renderer/lib/env'
import {
  createLanRemoteSnapshot,
  executeLanRemoteCommand
} from '@renderer/lib/lan-remote-command-gateway'
import { useSettingsStore } from '@renderer/stores/settings'

const SNAPSHOT_INTERVAL_MS = 1000

export default function LanRemoteBridge(): null {
  const { isProjectionOpen, activeOwner, project } = useProjection()
  const enabled = useSettingsStore((state) => state.lanRemote.enabled)

  useEffect(() => {
    if (!enabled || !isElectron() || !window.api?.lanRemote) return
    return window.api.lanRemote.onCommand((command) => {
      void executeLanRemoteCommand(
        command,
        activeOwner === 'media' && isProjectionOpen
          ? (action, itemId) => project('file:control', { action, itemId })
          : undefined
      )
        .then(async (ack) => {
          if (ack.status === 'accepted')
            await window.api.lanRemote.publishState(createLanRemoteSnapshot(isProjectionOpen))
          await window.api.lanRemote.publishAck(ack)
        })
        .catch((error) => console.error('[lan-remote] Command publication failed', error))
    })
  }, [activeOwner, enabled, isProjectionOpen, project])

  useEffect(() => {
    if (!enabled || !isElectron() || !window.api?.lanRemote) return
    void window.api.lanRemote.publishState(createLanRemoteSnapshot(isProjectionOpen))
    const intervalId = window.setInterval(() => {
      void window.api.lanRemote.publishState(createLanRemoteSnapshot(isProjectionOpen))
    }, SNAPSHOT_INTERVAL_MS)
    return () => window.clearInterval(intervalId)
  }, [enabled, isProjectionOpen])

  return null
}
