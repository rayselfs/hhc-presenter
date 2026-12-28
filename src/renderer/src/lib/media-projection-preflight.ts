import type { PresentationSnapshotEntry } from './presentation-readiness'
import type { FileItemRecord } from '@shared/types/folder'

export type MediaProjectionPreflightResult =
  | { status: 'ready'; validate?: () => boolean }
  | { status: 'blocked' }

export type MediaProjectionPreflight = (
  items: readonly FileItemRecord[]
) => boolean | MediaProjectionPreflightResult | Promise<boolean | MediaProjectionPreflightResult>

let preflight: MediaProjectionPreflight | null = null

export function registerMediaProjectionPreflight(next: MediaProjectionPreflight): () => void {
  preflight = next
  return () => {
    if (preflight === next) preflight = null
  }
}

export function prepareMediaProjection(
  items: readonly FileItemRecord[]
): boolean | MediaProjectionPreflightResult | Promise<boolean | MediaProjectionPreflightResult> {
  return preflight?.(items) ?? true
}

type SourcePreflight = (
  item: FileItemRecord,
  entry: PresentationSnapshotEntry,
  current: () => boolean
) => Promise<boolean>

let sourcePreflight: SourcePreflight | null = null

export function registerMediaSourcePreflight(next: SourcePreflight): () => void {
  sourcePreflight = next
  return () => {
    if (sourcePreflight === next) sourcePreflight = null
  }
}

export function prepareMediaSource(
  ...args: Parameters<SourcePreflight>
): Promise<boolean> | undefined {
  return sourcePreflight?.(...args)
}

export function resetMediaProjectionPreflightForTests(): void {
  sourcePreflight = null
  preflight = null
}
