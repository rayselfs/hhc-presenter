import type { FileItemRecord, FolderRecord } from '@shared/types/folder'
import { EDITABLE_PRESENTATION_MIME_TYPE } from '@renderer/lib/presentation-media'

export function makeEditableItem(id = 'deck-1', name = 'Sunday.lpdeck'): FileItemRecord {
  return {
    id,
    parentId: 'file-root',
    type: 'file',
    sortIndex: 0,
    createdAt: 1,
    expiresAt: null,
    name,
    url: `blob:${id}`,
    size: 1024,
    mimeType: EDITABLE_PRESENTATION_MIME_TYPE
  }
}

export function makeLinePresentationRoot(state: 'active' | 'paused' = 'active'): FolderRecord {
  return {
    id: 'hhc-line:user-1:collection:collection-1',
    parentId: 'file-root',
    name: 'Sunday',
    createdAt: 1,
    expiresAt: null,
    sortIndex: 0,
    syncLink: {
      providerType: 'hhc-line',
      providerConnectionId: 'hhc-line:user-1',
      remoteFolderId: 'collection-1',
      status: 'active',
      sourceControl: {
        version: 1,
        collectionId: 'collection-1',
        state,
        policyRevision: 1,
        aclRevision: 1,
        bindingGeneration: 1
      }
    }
  }
}
