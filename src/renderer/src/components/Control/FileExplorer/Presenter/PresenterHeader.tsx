import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, X } from 'lucide-react'
import { Button, Tooltip } from '@heroui/react'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { isPresentationWorkspaceItem } from '@renderer/lib/presentation-media'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'
import ReadinessIssueDrawer from './ReadinessIssueDrawer'

function formatElapsed(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatClock(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0')
  const m = String(date.getMinutes()).padStart(2, '0')
  const s = String(date.getSeconds()).padStart(2, '0')
  return `${h}:${m}:${s}`
}

interface PresenterHeaderProps {
  onExit: () => void
}

export default function PresenterHeader({ onExit }: PresenterHeaderProps): React.JSX.Element {
  const { t } = useTranslation()
  const [elapsed, setElapsed] = useState(0)
  const [clockTime, setClockTime] = useState(() => new Date())
  const [isReadinessOpen, setIsReadinessOpen] = useState(false)
  const isEnded = useMediaProjectionStore((state) => state.isEnded)
  const renderStatus = useMediaProjectionStore((state) => state.projectionRenderStatus)
  const readinessReport = useMediaProjectionStore((state) => state.lastReadinessReport)
  const playlist = useMediaProjectionStore((state) => state.playlist)
  const currentIndex = useMediaProjectionStore((state) => state.currentIndex)
  const current = playlist[currentIndex]
  const { isProjectionOpen, sessionSummary, getProjectionSnapshot } = useProjection()
  const disconnected = sessionSummary.status === 'failed' || sessionSummary.status === 'closed'
  const exitLabel = isProjectionOpen
    ? t('fileExplorer.presenter.endAndReturn')
    : current && isPresentationWorkspaceItem(current)
      ? t('fileExplorer.presenter.backToEditor')
      : t('fileExplorer.presenter.backToFiles')
  const source = useMediaProjectionStore((state) => state.sourceTransition)
  const sameItem = source && source.itemId === renderStatus?.itemId
  const transition = sameItem && renderStatus?.status === 'failed' ? null : source
  const showRenderStatus =
    !disconnected &&
    !(sameItem && renderStatus?.status === 'preparing') &&
    (renderStatus?.status !== 'ready' ||
      (sessionSummary.status === 'projecting' && sessionSummary.owner === 'media'))
  const retry = (itemId: string): void => {
    const state = useMediaProjectionStore.getState()
    const index = state.playlist.findIndex((item) => item.id === itemId)
    if (index < 0) return
    if (index === state.currentIndex) state.retryCurrentProjection()
    else void state.jumpTo(index)
  }
  const pdf = useMediaProjectionStore((state) => state.typeStates?.pdf)
  const slide = useMediaProjectionStore((state) => state.typeStates?.presentation)
  const rendered = playlist.find((item) => item.id === renderStatus?.itemId)
  const page =
    pdf?.itemId && pdf.itemId === rendered?.id
      ? pdf.viewMode === 'scroll'
        ? Math.floor(pdf.scrollPage ?? 0) + 1
        : pdf.currentPage
      : slide && rendered?.id === current?.id
        ? slide.slideIndex + 1
        : undefined
  const pendingIndex = playlist.findIndex((item) => item.id === transition?.itemId)
  const networkCount =
    readinessReport?.items.filter((item) => item.remoteItem && item.status === 'ready').length ?? 0
  const skippedIds = useMediaProjectionStore((state) => state.skippedReadinessIds)
  const skippedCount =
    readinessReport?.items.filter(
      (item) =>
        !playlist.some((entry) => entry.id === item.itemId) && !skippedIds.includes(item.itemId)
    ).length ?? 0

  useEffect(() => {
    const interval = setInterval(() => {
      setElapsed((s) => s + 1)
    }, 1000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    const interval = setInterval(() => {
      setClockTime(new Date())
    }, 1000)
    return () => clearInterval(interval)
  }, [])

  return (
    <div className="relative flex min-h-12 shrink-0 items-center justify-between gap-2 px-3 py-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Tooltip delay={250}>
          <Button
            variant="ghost"
            isIconOnly
            data-testid="media-back-to-files"
            onPress={onExit}
            aria-label={exitLabel}
            className="text-foreground/70 hover:text-foreground"
          >
            <X size={20} />
          </Button>
          <Tooltip.Content placement="bottom">{exitLabel}</Tooltip.Content>
        </Tooltip>
        <span className="text-foreground/70 text-lg font-mono">{formatElapsed(elapsed)}</span>
        {sessionSummary.status === 'failed' && !isEnded && (
          <span role="status" className="text-xs text-foreground">
            {t('fileExplorer.presenter.notSent')}
          </span>
        )}
        {renderStatus && showRenderStatus && !isEnded && (
          <span role="status" className="min-w-0 break-words text-xs text-default-500">
            {t(
              `fileExplorer.presenter.projectionStatus.${renderStatus.status}`,
              renderStatus.status === 'ready'
                ? 'Projected'
                : renderStatus.status === 'failed'
                  ? 'Projection failed'
                  : 'Preparing projection'
            )}
            {rendered && (
              <span className="inline-block max-w-44 truncate align-middle" title={rendered.name}>
                {' '}
                · {rendered.name}
              </span>
            )}
            {page !== undefined && <span> · {page}</span>}
            {renderStatus.status === 'failed' && (
              <>
                <span>
                  ·{' '}
                  {t(
                    `fileExplorer.presenter.projectionFailure.${renderStatus.reason ?? 'render-failed'}`
                  )}
                </span>
                <Button size="sm" variant="ghost" onPress={() => retry(renderStatus.itemId)}>
                  {t('fileExplorer.presenter.retryProjection', 'Retry projection')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => void useMediaProjectionStore.getState().next()}
                >
                  {t('fileExplorer.presenter.skipItem')}
                </Button>
              </>
            )}
          </span>
        )}
        {transition && !isEnded && (transition.status === 'failed' || !disconnected) && (
          <span role="status" className="min-w-0 text-xs text-foreground">
            {pendingIndex !== currentIndex && <>{t('fileExplorer.presenter.nextFile')} · </>}
            {t(`fileExplorer.presenter.projectionStatus.${transition.status}`)}
            <span className="inline-block max-w-44 truncate align-middle" title={transition.name}>
              {' '}
              · {transition.name}
            </span>
            {transition.status === 'failed' && (
              <>
                <span>
                  {' '}
                  ·{' '}
                  {t(
                    `fileExplorer.presenter.projectionFailure.${transition.reason ?? 'source-unavailable'}`
                  )}
                </span>
                {pendingIndex >= 0 && (
                  <Button size="sm" variant="ghost" onPress={() => retry(transition.itemId)}>
                    {t('fileExplorer.presenter.retryProjection')}
                  </Button>
                )}
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                const state = useMediaProjectionStore.getState()
                if (pendingIndex >= 0 && pendingIndex + 1 < playlist.length)
                  void state.jumpTo(pendingIndex + 1)
                else if (pendingIndex === state.currentIndex) {
                  // Drop the pending source without closing a different live projection.
                  const owner = getProjectionSnapshot()?.owner
                  if (owner && owner !== 'media') state.endLiveSession()
                  else onExit()
                } else void state.jumpTo(state.currentIndex)
              }}
            >
              {t('fileExplorer.presenter.skipItem')}
            </Button>
          </span>
        )}
        {networkCount > 0 && readinessReport && (
          <span className="text-xs text-default-500">
            {t('fileExplorer.presenter.networkReadiness', {
              local: readinessReport.summary.ready - networkCount,
              remote: networkCount
            })}
          </span>
        )}
        {readinessReport && (skippedCount > 0 || isReadinessOpen) && (
          <button
            type="button"
            className="flex items-center gap-1 rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning-700 hover:bg-warning/20"
            title={t('fileExplorer.presenter.readinessSummary', {
              defaultValue:
                '{{ready}} ready, {{preparing}} preparing, {{unsupported}} unsupported, {{missing}} missing, {{failed}} failed',
              ready: readinessReport.summary.ready - networkCount,
              preparing: readinessReport.summary.preparing,
              unsupported: readinessReport.summary.unsupported,
              missing: readinessReport.summary.missing,
              failed: readinessReport.summary.failed
            })}
            onClick={() => setIsReadinessOpen(true)}
            aria-expanded={isReadinessOpen}
          >
            <AlertTriangle size={12} />
            {t('fileExplorer.presenter.pendingItems', '{{count}} need attention', {
              count: skippedCount
            })}
          </button>
        )}
      </div>
      <span className="text-foreground/70 text-lg font-mono">{formatClock(clockTime)}</span>
      {isReadinessOpen && readinessReport && (
        <ReadinessIssueDrawer report={readinessReport} onClose={() => setIsReadinessOpen(false)} />
      )}
    </div>
  )
}
