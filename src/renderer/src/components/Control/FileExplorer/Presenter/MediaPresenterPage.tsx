import { useCallback } from 'react'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'
import { getDescriptor } from '@renderer/lib/presenter-registry'
import { PresenterCommandContext } from '@renderer/contexts/PresenterCommandContext'
import { PreviewCacheProvider } from '@renderer/contexts/PreviewCacheContext'
import { ShortcutScope } from '@renderer/contexts/ShortcutScopeContext'
import type { FileControlPayload } from '@shared/projection-messages'
import PresenterHeader from './PresenterHeader'
import PresenterNavigation from './PresenterNavigation'
import PresenterSidebar from './PresenterSidebar'
import PresenterGrid from './PresenterGrid'
import MediaPreview from './Preview/MediaPreview'
import MediaToolbar from './MediaToolbar'
import GlassDivider from '@renderer/components/Common/GlassDivider'
import { usePreviewCache } from '@renderer/hooks/usePreviewCache'
import { useThumbnails } from '@renderer/hooks/useThumbnails'

interface Props {
  onExit: () => void
  onNext: () => void
  onToggleGrid: () => void
}

export default function MediaPresenterPage({
  onExit,
  onNext,
  onToggleGrid
}: Props): React.JSX.Element {
  const { project } = useProjection()

  const playlist = useMediaProjectionStore((s) => s.playlist)
  const { pdfPageThumbs } = usePreviewCache(playlist)
  const coverThumbnails = useThumbnails(playlist)
  const showGrid = useMediaProjectionStore((s) => s.showGrid)
  const isEnded = useMediaProjectionStore((s) => s.isEnded)
  const currentItem = useMediaProjectionStore((s) => s.currentItem())
  const descriptor = currentItem ? getDescriptor(currentItem.mimeType) : null

  const sendCommand = useCallback(
    (cmd: FileControlPayload) => {
      if (cmd.action === 'volume') {
        useMediaProjectionStore.setState({
          outputVolume: cmd.value,
          ...(cmd.value > 0 ? { lastAudibleVolume: cmd.value } : {})
        })
      }
      void project('file:control', cmd)
    },
    [project]
  )

  return (
    <PresenterCommandContext.Provider
      value={{ sendCommand, cancelPreparation: onExit, thumbnails: coverThumbnails }}
    >
      <PreviewCacheProvider pdfPageThumbs={pdfPageThumbs}>
        <div className="media-presenter h-full min-h-0 bg-surface" data-testid="media-presenter">
          <div className="flex h-full">
            <div className="presenter-current flex-3 lg:flex-2 min-w-0 flex flex-col h-full">
              <PresenterHeader onExit={onExit} />
              <MediaPreview
                currentItem={currentItem}
                descriptor={descriptor}
                onNext={onNext}
                isEnded={isEnded}
                onExit={onExit}
              >
                <MediaToolbar onToggleGrid={onToggleGrid} />
              </MediaPreview>
              <PresenterNavigation onNext={onNext} />
            </div>

            <GlassDivider vertical />

            <div className="flex-2 lg:flex-1 min-w-0 h-full">
              <PresenterSidebar previewCache={coverThumbnails} onNext={onNext} />
            </div>
          </div>

          {showGrid && (
            <ShortcutScope name="grid">
              <PresenterGrid previewCache={coverThumbnails} />
            </ShortcutScope>
          )}
        </div>
      </PreviewCacheProvider>
    </PresenterCommandContext.Provider>
  )
}
