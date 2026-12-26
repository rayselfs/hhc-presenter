import type { FileItemRecord } from '@shared/types/folder'

export const PPTX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
export const EDITABLE_PRESENTATION_MIME_TYPE = 'application/vnd.hhc.presenter+json'

export function isPresentationMimeType(mimeType: string | undefined): boolean {
  return mimeType === PPTX_MIME_TYPE || mimeType === EDITABLE_PRESENTATION_MIME_TYPE
}

export function isEditablePresentationMimeType(mimeType: string | undefined): boolean {
  return mimeType === EDITABLE_PRESENTATION_MIME_TYPE
}

export function isPresentationItem(item: FileItemRecord | undefined | null): boolean {
  return Boolean(
    item && isPresentationMimeType(item.mimeType) && !item.url.startsWith('unsupported:')
  )
}

export function isPresentationWorkspaceItem(item: FileItemRecord): boolean {
  // LINE decks are read-only. Play them like other media instead of opening the editor.
  return (
    isPresentationItem(item) &&
    !(isEditablePresentationMimeType(item.mimeType) && item.parentId.startsWith('hhc-line:'))
  )
}

export function getPresentationWorkspacePath(itemId: string): string {
  return `/presentations/${encodeURIComponent(itemId)}`
}
