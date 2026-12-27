import { projectionSource } from '@renderer/lib/projection-source'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'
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
  const { isProjectionOpen, activeOwner, project, sessionSummary, getProjectionSnapshot } =
    useProjection()
  const enabled = useSettingsStore((state) => state.lanRemote.enabled)

  const render = useMediaProjectionStore((state) => state.projectionRenderStatus)
  const source =
    enabled && isProjectionOpen
      ? projectionSource(sessionSummary, getProjectionSnapshot(), render).source
      : undefined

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
            await window.api.lanRemote.publishState(
              createLanRemoteSnapshot(isProjectionOpen, source)
            )
          await window.api.lanRemote.publishAck(ack)
        })
        .catch((error) => console.error('[lan-remote] Command publication failed', error))
    })
  }, [activeOwner, enabled, isProjectionOpen, project, source])

  useEffect(() => {
    if (!enabled || !isElectron() || !window.api?.lanRemote) return
    void window.api.lanRemote.publishState(createLanRemoteSnapshot(isProjectionOpen, source))
    const intervalId = window.setInterval(() => {
      void window.api.lanRemote.publishState(createLanRemoteSnapshot(isProjectionOpen, source))
    }, SNAPSHOT_INTERVAL_MS)
    return () => window.clearInterval(intervalId)
  }, [enabled, isProjectionOpen, source])

  return null
}
