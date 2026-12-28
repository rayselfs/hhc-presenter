import { projectionSource } from '@renderer/lib/projection-source'
import { useState } from 'react'
import { Button } from '@heroui/react/button'
import { AlertTriangle, Monitor, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { useTimerStore } from '@renderer/stores/timer'
import { useStopwatchStore } from '@renderer/stores/stopwatch'

const FAILURE_KEYS = {
  'popup-blocked': 'popupBlocked',
  'ready-timeout': 'readyTimeout',
  'renderer-crash': 'rendererCrash'
} as const

export default function ProjectionRecoveryNotice({
  mediaWorkspace = false,
  inline = false
}: {
  mediaWorkspace?: boolean
  inline?: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const [retrying, setRetrying] = useState(false)
  const { recovery, vlcFailure, retryProjection, sessionSummary, getProjectionSnapshot } =
    useProjection()
  const render = useMediaProjectionStore((state) => state.projectionRenderStatus)
  const ended = useMediaProjectionStore((state) => state.isEnded)
  const running = useTimerStore((s) => s.status === 'running')
  const stopwatchRunning = useStopwatchStore((s) => s.status === 'running')
  if (mediaWorkspace && vlcFailure?.recoverable && !ended && render?.status === 'failed')
    return null

  const failed = Boolean(vlcFailure) || recovery.status === 'failed'
  const recovering = recovery.status === 'recovering' || (retrying && recovery.status === 'opening')
  if (!failed && !recovering) {
    if (!inline || sessionSummary.status === 'closed') return null
    const snapshot = getProjectionSnapshot()
    const { unavailable, source } = projectionSource(sessionSummary, snapshot, render)
    const label =
      sessionSummary.status === 'opening'
        ? t('projection.connecting')
        : unavailable
          ? t('projection.unavailable')
          : source
            ? t(`projection.source.${source}`)
            : t('projection.pending')
    return (
      <span
        role="status"
        tabIndex={0}
        aria-label={label}
        title={label}
        className="group relative flex shrink-0 items-center gap-1 text-sm"
      >
        <Monitor className="size-4" aria-hidden="true" />
        <span className="hidden xl:inline [header:has([data-search-open=true])_&]:hidden">
          {label}
        </span>
        <span
          aria-hidden="true"
          className="absolute right-0 top-full z-50 mt-2 hidden w-max rounded-lg bg-surface px-3 py-2 shadow-md group-focus-visible:block"
        >
          {label}
        </span>
      </span>
    )
  }

  const failureKey = recovery.failure ? FAILURE_KEYS[recovery.failure.reason] : 'rendererCrash'
  const titleKey = failed ? failureKey : 'recovering'
  const title = t(`projection.recovery.${titleKey}Title`)
  const explanation = vlcFailure?.message ?? t(`projection.recovery.${titleKey}Description`)
  const local = running
    ? t('projection.localTimer')
    : stopwatchRunning
      ? t('projection.localStopwatch')
      : ''
  const detail = [title, explanation, local].filter(Boolean).join(' · ')
  const canRetry = vlcFailure?.recoverable ?? failed
  const Icon = failed || retrying ? AlertTriangle : Monitor

  return (
    <div
      role="status"
      aria-live="polite"
      title={detail}
      tabIndex={0}
      className={`group relative flex shrink-0 items-center gap-1 text-xs ${inline ? '' : 'justify-center p-1'}`}
    >
      <Icon className={`size-4 shrink-0 ${failed ? 'text-danger' : ''}`} aria-hidden="true" />
      <div
        className={
          inline
            ? 'max-xl:sr-only max-w-44 truncate [header:has([data-search-open=true])_&]:sr-only'
            : ''
        }
      >
        <div className="truncate">{title}</div>
        <span className="sr-only">{explanation}</span>
        {local}
      </div>
      {canRetry && (
        <Button
          size="sm"
          isIconOnly
          variant="danger"
          aria-label={t('projection.recovery.retry')}
          onPress={() => {
            setRetrying(true)
            void retryProjection().finally(() => setRetrying(false))
          }}
        >
          <RotateCcw className="size-4" />
        </Button>
      )}
      <span
        aria-hidden="true"
        data-detail={detail}
        className="pointer-events-none absolute right-0 top-full z-50 hidden w-56 rounded-lg bg-surface px-3 py-2 shadow-md after:content-[attr(data-detail)] group-hover:block group-focus-within:block"
      />
    </div>
  )
}
