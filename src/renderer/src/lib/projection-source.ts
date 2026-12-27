import type { ProjectionSessionSummary } from '@renderer/contexts/ProjectionContext'
import type { MediaProjectionStore } from '@renderer/stores/media-projection'
import type { ProjectionOwner, ProjectionSessionSnapshot } from '@shared/projection-messages'

export function projectionSource(
  sessionSummary: ProjectionSessionSummary,
  snapshot: ProjectionSessionSnapshot | null,
  render: MediaProjectionStore['projectionRenderStatus']
): { unavailable: boolean; source: ProjectionOwner | undefined } {
  const show = snapshot?.media.show
  const mediaStatus =
    show && render?.itemId === show.itemId && render.contentRevision === show.contentRevision
      ? render.status
      : undefined
  const unavailable =
    (snapshot?.owner === 'media' && mediaStatus === 'failed') ||
    (snapshot?.owner === 'camera' && snapshot.camera?.status === 'unavailable')
  const ready =
    sessionSummary.status === 'projecting' &&
    snapshot &&
    !snapshot.showDefault &&
    !snapshot.isBlackout &&
    snapshot.owner === sessionSummary.owner &&
    (snapshot.owner === 'media'
      ? mediaStatus === 'ready'
      : snapshot.owner === 'camera'
        ? snapshot.camera?.status === 'live'
        : snapshot.owner === 'bible'
          ? snapshot.bible.chapter
          : snapshot.owner === 'bulletin'
            ? snapshot.bulletin
            : snapshot.timer.tick)
  return { unavailable, source: ready ? snapshot.owner : undefined }
}
