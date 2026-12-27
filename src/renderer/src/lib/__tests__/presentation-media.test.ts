import { describe, expect, it } from 'vitest'
import {
  canAccessPresentation,
  isPresentationWorkspaceItem,
  EDITABLE_PRESENTATION_MIME_TYPE,
  getPresentationWorkspacePath,
  isPresentationItem,
  isPresentationMimeType,
  PPTX_MIME_TYPE
} from '../presentation-media'
import type { FileItemRecord } from '@shared/types/folder'

function makeItem(overrides: Partial<FileItemRecord> = {}): FileItemRecord {
  return {
    id: 'deck-1',
    parentId: 'file-root',
    type: 'file',
    sortIndex: 0,
    createdAt: 1,
    expiresAt: null,
    name: 'Deck.pptx',
    url: 'blob:deck-1',
    size: 100,
    mimeType: PPTX_MIME_TYPE,
    ...overrides
  }
}

describe('presentation media helpers', () => {
  it('recognizes usable PPTX items', () => {
    expect(isPresentationMimeType(PPTX_MIME_TYPE)).toBe(true)
    expect(isPresentationItem(makeItem())).toBe(true)
    expect(isPresentationItem(makeItem({ url: 'unsupported:deck-1' }))).toBe(false)
    expect(isPresentationItem(makeItem({ mimeType: 'application/pdf' }))).toBe(false)
  })

  it('keeps shared decks read-only and stops on revocation, replacement or account changes', () => {
    const item = makeItem({ sharedRecipientId: 'a', mimeType: EDITABLE_PRESENTATION_MIME_TYPE })
    const root = {
      id: 'file-root',
      parentId: null,
      name: 'Share',
      createdAt: 1,
      expiresAt: null,
      sortIndex: 0,
      sharedRecipientId: 'a',
      syncLink: {
        providerType: 'hhc-share' as const,
        providerConnectionId: 'hhc-share:a',
        remoteFolderId: 'remote',
        status: 'active' as const
      }
    }
    const catalog = { items: { [item.id]: item }, folders: { [root.id]: root } }
    expect(isPresentationWorkspaceItem(item)).toBe(false)
    expect(canAccessPresentation(item, 'a', catalog)).toBe(true)
    expect(canAccessPresentation(item, 'b', catalog)).toBe(false)
    expect(canAccessPresentation(item, 'a', { ...catalog, folders: {} })).toBe(false)
    expect(canAccessPresentation({ ...item, url: 'changed' }, 'a', catalog)).toBe(false)
  })

  it('builds the workspace route with encoded item id', () => {
    expect(getPresentationWorkspacePath('deck 1')).toBe('/presentations/deck%201')
  })
})
