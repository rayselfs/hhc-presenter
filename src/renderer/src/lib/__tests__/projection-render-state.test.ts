import { describe, expect, it } from 'vitest'
import type { ProjectionSessionSnapshot } from '@shared/projection-messages'
import {
  initialProjectionRenderState,
  reduceProjectionRenderState,
  selectVisibleProjection
} from '../projection-render-state'

function snapshot(owner: ProjectionSessionSnapshot['owner']): ProjectionSessionSnapshot {
  return {
    owner,
    showDefault: false,
    isBlackout: false,
    timer: {
      tick: null,
      stopwatch: null,
      overtimeMessage: null,
      timezone: null,
      ringColor: null
    },
    bible: { chapter: null, settings: null },
    media: { show: null, state: null }
  }
}

it('applies a media replay in one reducer action', () => {
  const mediaSnapshot = snapshot('media')
  mediaSnapshot.media.show = {
    itemId: 'video-1',
    blobId: 'blob-1',
    fileName: 'video.mp4',
    mimeType: 'video/mp4',
    playlist: [],
    currentIndex: 0
  }
  mediaSnapshot.media.state = {
    itemId: 'video-1',
    positionSeconds: 18,
    durationSeconds: 100,
    isPlaying: true,
    isEnded: false,
    volume: 0.35,
    pdfPage: 1,
    pdfScroll: 0,
    pdfViewMode: 'single',
    zoom: 1,
    pan: { x: 0, y: 0 }
  }

  const next = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: {
      generation: 3,
      snapshot: mediaSnapshot,
      pendingFileControls: {
        itemId: 'video-1',
        seekSeconds: 42,
        volume: 0.7,
        transport: 'pause'
      }
    }
  })

  expect(next).toMatchObject({
    generation: 3,
    vlcStartRevision: 1,
    showDefault: false,
    activeContent: 'file',
    fileData: mediaSnapshot.media.show,
    mediaReplayState: {
      ...mediaSnapshot.media.state,
      positionSeconds: 42,
      volume: 0.7,
      isPlaying: false
    },
    fileControlEvent: null
  })
  expect(mediaSnapshot.media.state).toMatchObject({
    positionSeconds: 18,
    volume: 0.35,
    isPlaying: true
  })

  const retried = reduceProjectionRenderState(next, {
    type: 'replay',
    payload: { generation: 3, snapshot: mediaSnapshot }
  })
  expect(retried.vlcStartRevision).toBe(2)
})

it.each([
  { seekSeconds: 42, transport: undefined, position: 42, playing: false },
  { seekSeconds: 42, transport: 'play' as const, position: 42, playing: true },
  { seekSeconds: undefined, transport: 'play' as const, position: 0, playing: true }
])(
  'restores pending controls from EOF at $position seconds (playing=$playing)',
  ({ seekSeconds, transport, position, playing }) => {
    const media = snapshot('media')
    media.media.state = {
      itemId: 'clip',
      positionSeconds: 100,
      durationSeconds: 100,
      isPlaying: false,
      isEnded: true,
      volume: 0.35,
      pdfPage: 1,
      pdfScroll: 0,
      pdfViewMode: 'single',
      zoom: 1,
      pan: { x: 0, y: 0 }
    }
    const next = reduceProjectionRenderState(initialProjectionRenderState, {
      type: 'replay',
      payload: {
        generation: 2,
        snapshot: media,
        pendingFileControls: { itemId: 'clip', seekSeconds, transport }
      }
    })
    expect(next.mediaReplayState).toMatchObject({
      positionSeconds: position,
      isPlaying: playing,
      isEnded: false
    })
    expect(media.media.state).toMatchObject({ positionSeconds: 100, isEnded: true })
  }
)

it('selects intentional blackout without losing retained content', () => {
  const mediaSnapshot = snapshot('media')
  mediaSnapshot.media.show = {
    itemId: 'video-1',
    blobId: 'blob-1',
    fileName: 'video.mp4',
    mimeType: 'video/mp4',
    playlist: [],
    currentIndex: 0
  }
  const replayed = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: { generation: 3, snapshot: mediaSnapshot }
  })
  const blackedOut = reduceProjectionRenderState(replayed, {
    type: 'message',
    channel: '__system:blackout',
    data: { enabled: true }
  })

  expect(selectVisibleProjection(blackedOut)).toBe('blackout')
  expect(blackedOut.fileData).toEqual(mediaSnapshot.media.show)
})

describe('selectVisibleProjection', () => {
  it.each([
    ['timer', 'default'],
    ['bible', 'default'],
    ['media', 'default']
  ] as const)('keeps empty %s replay on the internal fallback', (owner, visible) => {
    const next = reduceProjectionRenderState(initialProjectionRenderState, {
      type: 'replay',
      payload: { generation: 3, snapshot: snapshot(owner) }
    })
    expect(selectVisibleProjection(next)).toBe(visible)
  })
})

it('applies incremental messages after replay', () => {
  const replayed = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: { generation: 3, snapshot: snapshot('timer') }
  })
  const next = reduceProjectionRenderState(replayed, {
    type: 'message',
    channel: 'timer:overtime-message',
    data: { message: 'Finish' }
  })
  expect(next.generation).toBe(3)
  expect(next.activeContent).toBe('timer')
})

it('replays camera framing and never lets a late camera state take another owner', () => {
  const camera = {
    sessionId: 'camera-1',
    status: 'live' as const,
    transform: { x: 0, y: -180, width: 1920, height: 1440 }
  }
  const next = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: { generation: 1, snapshot: { ...snapshot('camera'), camera } }
  })
  expect(selectVisibleProjection(next)).toBe('camera')
  const other = reduceProjectionRenderState(next, {
    type: 'message',
    channel: '__system:active-owner',
    data: { owner: 'timer' }
  })
  const late = reduceProjectionRenderState(other, {
    type: 'message',
    channel: 'camera:state',
    data: camera
  })
  expect(late.activeContent).toBe('timer')
})

it('retains PDF controls for remounts without accepting another item controls', () => {
  const shown = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'message',
    channel: 'file:show',
    data: {
      itemId: 'pdf',
      blobId: 'blob',
      fileName: 'test.pdf',
      mimeType: 'application/pdf',
      playlist: [],
      currentIndex: 0
    }
  })
  const paged = reduceProjectionRenderState(shown, {
    type: 'message',
    channel: 'file:control',
    data: { action: 'pdfPage', itemId: 'pdf', value: 7 }
  })
  expect(paged.fileData?.pdf?.page).toBe(7)
  const stale = reduceProjectionRenderState(paged, {
    type: 'message',
    channel: 'file:control',
    data: { action: 'pdfPage', itemId: 'old', value: 2 }
  })
  expect(stale).toBe(paged)
})

it('does not apply pending play commands over a terminal replay', () => {
  const media = snapshot('media')
  media.media.state = {
    itemId: 'last',
    positionSeconds: 20,
    durationSeconds: 100,
    isPlaying: false,
    isEnded: false,
    playlistEnded: true,
    volume: 1,
    pdfPage: 1,
    pdfScroll: 0,
    pdfViewMode: 'single',
    zoom: 1,
    pan: { x: 0, y: 0 }
  }
  const next = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: {
      generation: 2,
      snapshot: media,
      pendingFileControls: { itemId: 'last', transport: 'play', seekSeconds: 0 }
    }
  })
  expect(next.mediaReplayState).toEqual(media.media.state)
})

it('displays an authorized bulletin replay and removes it immediately on clear or handoff', () => {
  const bulletin = {
    page: { id: 'p1', label: '1', blocks: [] },
    traceCode: 'trace',
    fontScale: 1,
    position: null,
    highlights: []
  }
  const state = reduceProjectionRenderState(initialProjectionRenderState, {
    type: 'replay',
    payload: { generation: 2, snapshot: { ...snapshot('bulletin'), bulletin } }
  })
  expect(selectVisibleProjection(state)).toBe('bulletin')
  const cleared = reduceProjectionRenderState(state, {
    type: 'message',
    channel: 'bulletin:view',
    data: null
  })
  expect(selectVisibleProjection(cleared)).toBe('default')
  const handedOff = reduceProjectionRenderState(state, {
    type: 'message',
    channel: '__system:active-owner',
    data: { owner: 'timer' }
  })
  expect(handedOff.bulletin).toBeNull()
  expect(
    reduceProjectionRenderState(handedOff, {
      type: 'message',
      channel: 'bulletin:view',
      data: bulletin
    })
  ).toBe(handedOff)
})
