import {
  captureTrashTarget,
  TrashTargetChanged,
  type TrashTarget
} from '@renderer/lib/explorer-trash-target'
import { useMusicEngine } from '@renderer/contexts/MusicEngineContext'
import { useMusicStore } from '@renderer/stores/music'
import { openFileExplorerDB } from '@renderer/lib/file-explorer-db'
import { Button } from '@heroui/react/button'
import { EVENTS } from '@renderer/config/events'
import { dismissSyncFolderPrompt, syncFolderPromptDismissed } from '@renderer/lib/onboarding'
import { useSettingsStore } from '@renderer/stores/settings'
import { createHhcLineProviderConnectionId } from '@renderer/lib/sync-db'
import { useItemSelection } from '@renderer/hooks/useItemSelection'
import PresentationDraftRecovery from '@renderer/components/Control/Presentation/PresentationDraftRecovery'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useNavigate } from 'react-router-dom'
import { toast } from '@heroui/react/toast'
import { FileExplorerShell, useFileContextMenu } from '@renderer/components/Control/FileExplorer'
import FileBrowser from '@renderer/components/Control/FileExplorer/FileBrowser'
import FileExplorerFAB from '@renderer/components/Control/FileExplorer/FileExplorerFAB'
import CloudFolderPickerDialog, {
  type CloudFolderPickerProvider
} from '@renderer/components/Control/FileExplorer/CloudFolderPickerDialog'
import type { ContextMenuEntry } from '@renderer/contexts/ContextMenuContext'
import { FolderModal } from '@renderer/components/Control/Folder/FolderModal'
import {
  createExplorerFolder,
  updateExplorerFolderProperties,
  deleteFolderFromStore,
  removeFileItemFromStore,
  useFileExplorerStore,
  FILE_EXPLORER_ROOT_ID
} from '@renderer/stores/file-explorer'
import {
  getUploadMediaPlatform,
  importFromFileInput,
  uploadFiles,
  uploadFolderFiles
} from '@renderer/lib/upload-utils'
import { LogOut, Presentation, RefreshCw, Share2, Unlink } from 'lucide-react'
import { createEditablePresentation } from '@renderer/lib/editable-presentation'
import { connectLocalSyncFolder, refreshLocalSyncConnection } from '@renderer/lib/local-sync-import'
import { getCloudProviderAdapter, type CloudRemoteFolder } from '@renderer/lib/cloud-provider'
import { unlinkSyncRootFolderFromApp } from '@renderer/lib/sync-unlink'
import { refreshSyncFolderOnNavigation } from '@renderer/lib/sync-folder-refresh'
import { isElectron } from '@renderer/lib/env'
import {
  computeExpiresAt,
  inferDuration,
  isFileItem,
  type AnyItemRecord,
  type FolderDuration,
  type FolderRecord
} from '@shared/types/folder'
import { useConfirm } from '@renderer/contexts/ConfirmDialogContext'
import { getMediaFileAcceptAttribute } from '@renderer/lib/media-capabilities'
import { getPresentationWorkspacePath } from '@renderer/lib/presentation-media'
import { usePresentationWorkspaceStore } from '@renderer/stores/presentation-workspace'
import {
  hasNameConflict,
  resolveUniqueFileName,
  resolveUniqueName,
  validateDisplayName
} from '@renderer/lib/file-naming'
import { isFolderReadOnlyBySyncLink, isPersonalRootFolder } from '@renderer/lib/sync-readonly'
import { SyncProviderIcon } from '@renderer/components/icons/SyncProviderIcon'
import { FolderPersistenceStatus } from '@renderer/components/Common/FolderPersistenceStatus'
import { buildPresentationItemActions } from '@renderer/lib/presentation-item-actions'
import { useHhcAuth } from '@renderer/contexts/HhcAuthContext'
import { PersonalCloudStatus } from '@renderer/components/Control/FileExplorer/PersonalCloudStatus'
import { PersonalCloudUsage } from '@renderer/components/Control/FileExplorer/PersonalCloudUsage'
import { ShareFolderDialog } from '@renderer/components/Control/FileExplorer/ShareFolderDialog'

import { useExplorerTransfer } from '@renderer/components/Control/FileExplorer/useExplorerTransfer'
import { explorerPath, isAccessibleFolder } from '@renderer/lib/file-explorer-search'
import { useExplorerView } from '@renderer/stores/explorer-view'
import { isPersonalRecordVisible, usePersonalSyncStore } from '@renderer/stores/personal-sync'
import {
  leavePersonalShare,
  personalShareContainerId,
  reconcilePersonalShares,
  refreshPersonalShareFolder
} from '@renderer/lib/personal-share-sync'

import { PersonalCloudHttpError } from '@shared/personal-cloud'
import { hasPresenterCloudAccess } from '@renderer/lib/hhc-permissions'
import { requestPersonalSync } from '@renderer/lib/personal-sync-runtime'

type FilesMode = 'local' | 'personal' | 'shared'

const ONE_DRIVE_PROVIDER = getCloudProviderAdapter('onedrive')
const ONE_DRIVE_FOLDER_PICKER_PROVIDER: CloudFolderPickerProvider = {
  providerType: 'onedrive',
  displayName: 'OneDrive',
  icon: React.createElement(SyncProviderIcon, {
    providerType: 'onedrive',
    className: 'size-5'
  }),
  listFolders: ONE_DRIVE_PROVIDER.listFolders,
  importFolder: ONE_DRIVE_PROVIDER.importFolder
}

function isInsideAnyFolder(
  folderId: string,
  targetFolderIds: Set<string>,
  foldersById: Record<string, FolderRecord>
): boolean {
  let currentId: string | null = folderId
  const seen = new Set<string>()
  while (currentId && !seen.has(currentId)) {
    seen.add(currentId)
    if (targetFolderIds.has(currentId)) return true
    currentId = foldersById[currentId]?.parentId ?? null
  }
  return false
}

export default function FilesPage({
  mode = 'local'
}: {
  mode?: FilesMode
}): React.JSX.Element | null {
  const auth = useHhcAuth()
  const { t } = useTranslation()
  const session = useRef(auth.session)
  useLayoutEffect(() => {
    session.current = auth.session
    return () => {
      session.current = null
    }
  }, [auth.session])
  const navigate = useNavigate()
  const activeOwnerId = usePersonalSyncStore((state) => state.activeOwnerId)
  const syncStatus = usePersonalSyncStore((state) => state.syncStatus)
  const allowed = hasPresenterCloudAccess(auth.session?.permissions)
  const ownerId =
    auth.status === 'unavailable' ||
    (auth.status === 'authenticated' && allowed && auth.session?.userId === activeOwnerId)
      ? activeOwnerId
      : null
  const [shareAttempt, setShareAttempt] = useState(0)
  const [shareResult, setShareResult] = useState<{
    owner: string
    attempt: number
    status: 'ready' | 'failed' | 'denied' | 'auth-required'
  }>()
  const shareStatus =
    shareResult?.owner === ownerId && shareResult?.attempt === shareAttempt
      ? shareResult.status
      : 'loading'
  const folders = useFileExplorerStore((state) => state.folders)
  const currentId = useFileExplorerStore((state) => state.currentFolderId)
  const navigateToFolder = useFileExplorerStore((state) => state.navigateToFolder)
  const root = Object.values(folders).find(
    (folder) => folder.personalOwnerId === ownerId && isPersonalRootFolder(folder)
  )
  const sharedRoot = ownerId ? folders[personalShareContainerId(ownerId)] : undefined
  const unavailable = currentId !== FILE_EXPLORER_ROOT_ID && !isAccessibleFolder(currentId, folders)
  const inScope =
    !unavailable &&
    (mode === 'personal'
      ? Boolean(ownerId && root && folders[currentId]?.personalOwnerId === ownerId)
      : mode === 'shared'
        ? Boolean(ownerId && sharedRoot && folders[currentId]?.sharedRecipientId === ownerId)
        : !folders[currentId]?.personalOwnerId && !folders[currentId]?.sharedRecipientId)

  useEffect(() => {
    if (mode !== 'shared' || !ownerId || auth.status !== 'authenticated') return
    let active = true
    const request = { owner: ownerId, attempt: shareAttempt }
    void reconcilePersonalShares({
      getSession: () => session.current,
      getAccessToken: auth.getAccessToken,
      refreshAfterUnauthorized: auth.refreshAfterUnauthorized,
      getAuthGeneration: auth.getAuthGeneration,
      endSession: auth.endSession
    }).then(
      () => {
        if (active) setShareResult({ ...request, status: 'ready' })
      },
      (error) => {
        if (!active) return
        const status = error instanceof PersonalCloudHttpError ? error.status : 0
        setShareResult({
          ...request,
          status: status === 403 ? 'denied' : status === 401 ? 'auth-required' : 'failed'
        })
      }
    )
    return () => {
      active = false
    }
  }, [auth, mode, ownerId, shareAttempt])

  useLayoutEffect(() => {
    if (unavailable) toast.warning(t('fileExplorer.unavailable'))
    const target = mode === 'personal' ? root : mode === 'shared' ? sharedRoot : undefined
    if (!inScope && (mode === 'local' || target))
      void navigateToFolder(target?.id ?? FILE_EXPLORER_ROOT_ID)
  }, [inScope, mode, navigateToFolder, root, sharedRoot, t, unavailable])
  const notice = (message: string, label?: string, action?: () => void): React.JSX.Element => (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
      <p role="status">{message}</p>
      {action && (
        <Button variant="secondary" onPress={action}>
          {label}
        </Button>
      )}
    </div>
  )
  if (mode === 'local') return inScope ? <FilesWorkspace key="local" mode={mode} /> : null
  const shared = mode === 'shared'
  if (auth.status === 'loading') return notice(t('userMenu.loadingAccount'))
  if (
    (auth.status === 'unavailable' && !inScope) ||
    auth.session?.permissionAvailability?.status === 'unavailable'
  )
    return notice(
      t('userMenu.accountUnavailable'),
      t('userMenu.retryConnection'),
      auth.retrySession
    )
  if (auth.signInStatus === 'pending')
    return notice(
      t('userMenu.signInPending'),
      t('userMenu.cancelSignIn'),
      () => void auth.cancelSignIn().catch(() => toast.danger(t('userMenu.signInFailed')))
    )
  if (auth.status === 'anonymous' || (shared ? shareStatus : syncStatus) === 'auth-required')
    return notice(
      t('personalCloud.loginRequired'),
      t('userMenu.login'),
      () => void auth.signIn().catch(() => toast.danger(t('userMenu.signInFailed')))
    )
  if (auth.status === 'authenticated' && (!allowed || (shared && shareStatus === 'denied')))
    return notice(
      t('personalCloud.permissionRequired'),
      t('fileExplorer.presenter.backToFiles'),
      () => navigate('/files')
    )
  const retryShare = (): void => setShareAttempt((value) => value + 1)
  if (!inScope) {
    if ((shared ? shareStatus : syncStatus) === 'failed' && ownerId)
      return notice(
        t('personalCloud.loadFailed'),
        t('userMenu.retryConnection'),
        shared ? retryShare : () => requestPersonalSync(ownerId)
      )
    return notice(t('personalCloud.idle'))
  }
  return (
    <FilesWorkspace
      key={`${mode}:${ownerId}`}
      mode={mode}
      onReconnect={
        auth.status === 'unavailable'
          ? auth.retrySession
          : shared && shareStatus === 'failed'
            ? retryShare
            : undefined
      }
      loading={shared ? shareStatus === 'loading' : syncStatus === 'syncing'}
    />
  )
}

function FilesWorkspace({
  mode,
  onReconnect,
  loading
}: {
  mode: FilesMode
  onReconnect?: () => void
  loading?: boolean
}): React.JSX.Element {
  const cloud = mode === 'personal'
  const shared = mode === 'shared'
  const { t } = useTranslation()
  const { session, getAccessToken, getAuthGeneration, refreshAfterUnauthorized, endSession } =
    useHhcAuth()
  const navigate = useNavigate()
  const music = useMusicEngine()
  const confirm = useConfirm()
  const currentFolderId = useFileExplorerStore((state) => state.currentFolderId)
  const foldersById = useFileExplorerStore((state) => state.folders)
  const getChildFolders = useFileExplorerStore((state) => state.getChildFolders)
  const addFolder = createExplorerFolder
  const persistenceStatus = useFileExplorerStore((state) => state.persistenceStatus)
  const persistenceError = useFileExplorerStore((state) => state.persistenceError)
  const isFolderStoreInitialized = useFileExplorerStore((state) => state.isInitialized)
  const retryInitialization = useFileExplorerStore((state) => state.retryInitialization)
  const retryPersistence = useFileExplorerStore((state) => state.retryPersistence)
  const { showItemMenu, showFolderMenu, showMultiSelectMenu, showEmptyAreaMenu } =
    useFileContextMenu()
  const selection = useItemSelection()
  const { selectedIds, setSelectedIds, clearSelection } = selection
  const clipboard = useExplorerView((state) => (shared ? null : state.clipboard))
  const setClipboard = useExplorerView((state) => state.setClipboard)
  const { transfer, progress } = useExplorerTransfer(clearSelection)
  const [isCreateFolderModalOpen, setIsCreateFolderModalOpen] = useState(false)
  const [isCreateSubmitting, setIsCreateSubmitting] = useState(false)
  const createSubmittingRef = useRef(false)
  const [createFolderName, setCreateFolderName] = useState('')
  const [createFolderDuration, setCreateFolderDuration] = useState<FolderDuration>('1day')
  const [isEditModalOpen, setIsEditModalOpen] = useState(false)
  const [isEditSubmitting, setIsEditSubmitting] = useState(false)
  const editSubmittingRef = useRef(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [sharingFolder, setSharingFolder] = useState<FolderRecord | null>(null)
  const [renameItemRequestId, setRenameItemRequestId] = useState<string | null>(null)
  const [editModalName, setEditModalName] = useState('')
  const [editModalDuration, setEditModalDuration] = useState<FolderDuration>('1day')
  const [editingIsFavorited, setEditingIsFavorited] = useState(false)
  const [hasOneDriveConnection, setHasOneDriveConnection] = useState(false)
  const [isOneDrivePickerOpen, setIsOneDrivePickerOpen] = useState(false)
  const [isOneDriveImporting, setIsOneDriveImporting] = useState(false)
  const downloadPolicy = useSettingsStore((state) => state.defaultSyncOfflinePolicy)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const dismissFolderPrompt = (): void => {
    if (!session) return
    dismissSyncFolderPrompt(session.userId)
    setDismissedFor(session.userId)
  }
  const [pickerOwner, setPickerOwner] = useState<string | null>(null)
  const [isHhcLineImporting, setIsHhcLineImporting] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const sessionRef = useRef(session)
  useLayoutEffect(() => {
    sessionRef.current = session
    return () => {
      sessionRef.current = null
    }
  }, [session])

  const hhcAuth = useMemo(
    () => ({
      getSession: () => sessionRef.current,
      getAuthGeneration,
      getAccessToken,
      refreshAfterUnauthorized,
      endSession
    }),
    [endSession, getAccessToken, getAuthGeneration, refreshAfterUnauthorized]
  )
  const hhcLineProvider = useMemo(() => getCloudProviderAdapter('hhc-line', hhcAuth), [hhcAuth])
  const hhcLinePickerProvider = useMemo<CloudFolderPickerProvider>(
    () => ({
      providerType: 'hhc-line',
      displayName: t('fileExplorer.syncSources.hhcLineName'),
      icon: React.createElement(SyncProviderIcon, {
        providerType: 'hhc-line',
        className: 'size-5'
      }),
      supportsFolderNavigation: false,
      listFolders: hhcLineProvider.listFolders,
      importFolder: hhcLineProvider.importFolder
    }),
    [hhcLineProvider, t]
  )

  const itemCount = useFileExplorerStore(
    useCallback(
      (state) =>
        (state._itemsByParent[currentFolderId]?.filter((item) => !item.deletedAt).length ?? 0) +
        (state._childFoldersByParent[currentFolderId]?.filter(
          (folder) => !folder.deletedAt && !isPersonalRootFolder(folder)
        ).length ?? 0),
      [currentFolderId]
    )
  )
  const searchCount = useExplorerView((state) =>
    state.view?.query ? state.view.visibleIds.length : null
  )
  const selectedCount = selectedIds.size
  const fileAccept = getMediaFileAcceptAttribute(getUploadMediaPlatform())
  const canAddSyncSourceHere = currentFolderId === FILE_EXPLORER_ROOT_ID
  const canAddLocalSyncFolder = isElectron() && canAddSyncSourceHere
  const canAddOneDriveFolder = canAddSyncSourceHere
  const canAddHhcLineFolder = canAddSyncSourceHere

  useEffect(() => {
    setPickerOwner(null)
  }, [session?.userId])
  const handleOpenHhcLinePicker = useCallback((): void => {
    if (!canAddHhcLineFolder) return
    if (!session) {
      toast.warning(t('fileExplorer.syncSources.hhcLineLoginRequired'))
      return
    }
    setPickerOwner(session.userId)
  }, [canAddHhcLineFolder, session, t])
  const isCurrentFolderReadOnly = useMemo(
    () => shared || isFolderReadOnlyBySyncLink(currentFolderId, foldersById),
    [currentFolderId, foldersById, shared]
  )

  const areIdsReadOnly = useCallback((ids: Set<string>): boolean => {
    const state = useFileExplorerStore.getState()
    for (const id of ids) {
      const folder = state.folders[id]
      const record = folder ?? state.items[id]
      if (
        !record ||
        record.deletedAt ||
        record.sharedRecipientId ||
        !isPersonalRecordVisible(record)
      )
        return true
      if (folder && isPersonalRootFolder(folder)) return true
      if (folder && isFolderReadOnlyBySyncLink(folder.id, state.folders)) return true
      const item = state.items[id]
      if (item && isFolderReadOnlyBySyncLink(item.parentId, state.folders)) return true
    }
    return false
  }, [])

  const getPresentationItemActions = useCallback(
    (item: AnyItemRecord): ContextMenuEntry[] => {
      return buildPresentationItemActions({
        item,
        openLabel: t('fileExplorer.contextMenu.openPresentation'),
        convertLabel: t('fileExplorer.contextMenu.convertPresentation'),
        openIcon: React.createElement(Presentation, { size: 14 }),
        navigate
      })
    },
    [navigate, t]
  )

  useEffect(() => {
    const el = folderInputRef.current
    if (el) {
      el.setAttribute('webkitdirectory', '')
      el.setAttribute('directory', '')
    }
  }, [])

  const refreshOneDriveConnection = useCallback(async (): Promise<void> => {
    if (!canAddOneDriveFolder) {
      setHasOneDriveConnection(false)
      return
    }
    setHasOneDriveConnection(Boolean(await ONE_DRIVE_PROVIDER.getConnectedAccount()))
  }, [canAddOneDriveFolder])

  useEffect(() => {
    void refreshOneDriveConnection()
    const handleConnectionChanged = (): void => {
      void refreshOneDriveConnection()
    }
    window.addEventListener('onedrive-connection-changed', handleConnectionChanged)
    return () => {
      window.removeEventListener('onedrive-connection-changed', handleConnectionChanged)
    }
  }, [refreshOneDriveConnection])

  const handleUploadFiles = useCallback((): void => {
    if (isCurrentFolderReadOnly) return
    fileInputRef.current?.click()
  }, [isCurrentFolderReadOnly])

  const handleUploadFolder = useCallback((): void => {
    if (isCurrentFolderReadOnly) return
    folderInputRef.current?.click()
  }, [isCurrentFolderReadOnly])

  const handleCreatePresentation = useCallback(async (): Promise<void> => {
    if (isCurrentFolderReadOnly) return
    try {
      const existingNames = useFileExplorerStore
        .getState()
        .getItems(currentFolderId)
        .filter(isFileItem)
        .map((item) => item.name)
      const name = resolveUniqueFileName(
        t('presentationWorkspace.untitledName', 'Untitled Presentation'),
        existingNames
      )
      const item = await createEditablePresentation(name, currentFolderId)
      usePresentationWorkspaceStore.getState().openDocument(item)
      navigate(getPresentationWorkspacePath(item.id))
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : String(error))
    }
  }, [currentFolderId, isCurrentFolderReadOnly, navigate, t])

  const handleAddLocalSyncFolder = useCallback(async (): Promise<void> => {
    try {
      const summary = await connectLocalSyncFolder()
      if (!summary) return
      if (summary.incomplete) {
        toast.warning(t('fileExplorer.scanIncomplete'))
        return
      }
      toast.success(
        t('fileExplorer.syncSources.localSyncConnected', {
          name: summary.connection.displayName,
          count: summary.itemCount
        })
      )
    } catch (error) {
      console.warn('[local-sync] Failed to connect folder', error)
      toast.danger(t('fileExplorer.syncSources.localSyncConnectFailed'))
    }
  }, [t])

  const handleAddOneDrive = useCallback(async (): Promise<void> => {
    if (!hasOneDriveConnection) {
      toast.warning(t('fileExplorer.syncSources.oneDriveLoginRequired'))
      return
    }
    setIsOneDrivePickerOpen(true)
  }, [hasOneDriveConnection, t])

  const handleImportOneDriveFolder = useCallback(
    async (folder: CloudRemoteFolder): Promise<void> => {
      setIsOneDrivePickerOpen(false)
      setIsOneDriveImporting(true)
      try {
        const result = await ONE_DRIVE_PROVIDER.importFolder(folder)
        toast.success(
          t('fileExplorer.syncSources.oneDriveFolderImported', {
            name: result.displayName,
            count: result.itemCount
          })
        )
      } catch (error) {
        console.warn('[onedrive] Failed to import folder', error)
        toast.danger(t('fileExplorer.syncSources.oneDriveImportFailed'))
      } finally {
        setIsOneDriveImporting(false)
      }
    },
    [t]
  )

  const handleImportHhcLineFolder = useCallback(
    async (folder: CloudRemoteFolder): Promise<void> => {
      setPickerOwner(null)
      setIsHhcLineImporting(true)
      const owner = sessionRef.current?.userId
      const generation = getAuthGeneration?.()
      try {
        const result = await hhcLineProvider.importFolder(folder)
        if (!owner || sessionRef.current?.userId !== owner || getAuthGeneration?.() !== generation)
          return
        dismissSyncFolderPrompt(owner)
        setDismissedFor(owner)
        if (result.rootFolderId)
          await useFileExplorerStore.getState().navigateToFolder(result.rootFolderId)
        toast.success(
          t('fileExplorer.syncSources.hhcLineFolderImported', {
            name: result.displayName,
            count: result.itemCount
          })
        )
      } catch (error) {
        if (sessionRef.current?.userId !== owner || getAuthGeneration?.() !== generation) return
        console.warn('[hhc-line] Failed to import collection', error)
        toast.danger(t('fileExplorer.syncSources.hhcLineImportFailed'))
      } finally {
        setIsHhcLineImporting(false)
      }
    },
    [hhcLineProvider, getAuthGeneration, t]
  )

  const findSyncRootFolder = useCallback((folderId: string): FolderRecord | null => {
    const state = useFileExplorerStore.getState()
    let current = state.folders[folderId] ?? null
    let root: FolderRecord | null = current?.syncLink ? current : null
    while (current?.parentId) {
      const parent = state.folders[current.parentId]
      if (
        !parent?.syncLink ||
        !root?.syncLink ||
        parent.syncLink.providerConnectionId !== root.syncLink.providerConnectionId
      ) {
        break
      }
      root = parent
      current = parent
    }
    return root
  }, [])

  useEffect(() => {
    const root = findSyncRootFolder(currentFolderId)
    if (!root?.syncLink) return
    void refreshSyncFolderOnNavigation(root.id, hhcAuth)
  }, [currentFolderId, findSyncRootFolder, hhcAuth])

  const isSyncRootFolder = useCallback((folder: FolderRecord): boolean => {
    return folder.parentId === FILE_EXPLORER_ROOT_ID && Boolean(folder.syncLink)
  }, [])

  const findSingleSelectedSyncRoot = useCallback(
    (targetIds: Set<string>): FolderRecord | null => {
      if (targetIds.size !== 1) return null
      const folder = useFileExplorerStore.getState().folders[[...targetIds][0]]
      return folder && isSyncRootFolder(folder) ? folder : null
    },
    [isSyncRootFolder]
  )

  const handleUnlinkSyncRoot = useCallback(
    async (root: FolderRecord): Promise<boolean> => {
      const confirmed = await confirm({
        title: t('fileExplorer.syncSources.unlinkTitle', { name: root.name }),
        description: t('fileExplorer.syncSources.unlinkDescription'),
        confirmLabel: t('fileExplorer.syncSources.unlink'),
        status: 'danger'
      })
      if (!confirmed) return false

      try {
        await unlinkSyncRootFolderFromApp(root)
        clearSelection()
        toast.success(t('fileExplorer.syncSources.unlinked'))
        return true
      } catch (error) {
        console.warn('[sync] Failed to unlink sync source', error)
        toast.danger(t('fileExplorer.syncSources.unlinkFailed'))
        return false
      }
    },
    [confirm, t, clearSelection]
  )

  const handleRefreshSyncFolder = useCallback(
    async (folderId: string): Promise<void> => {
      const root = findSyncRootFolder(folderId)
      const syncLink = root?.syncLink
      if (!root || !syncLink) return
      try {
        const generation = getAuthGeneration?.()
        const result =
          syncLink.providerType === 'local-fs'
            ? await refreshLocalSyncConnection(syncLink.providerConnectionId)
            : syncLink.providerType === 'hhc-share'
              ? await refreshPersonalShareFolder(hhcAuth, root.id, { forceRetry: true })
              : await (
                  syncLink.providerType === 'onedrive' ? ONE_DRIVE_PROVIDER : hhcLineProvider
                ).refreshFolder(root.id, { forceRetry: true })
        if (generation !== getAuthGeneration?.()) return
        if ('incomplete' in result && result.incomplete) {
          toast.warning(t('fileExplorer.scanIncomplete'))
          return
        }
        const changed =
          ('changedCount' in result ? result.changedCount : undefined) ??
          result.updatedItemCount + result.removedFolderCount + result.removedItemCount
        const queued = 'pendingFileCount' in result ? (result.pendingFileCount ?? 0) : 0
        const downloaded = 'downloadedCount' in result ? result.downloadedCount : 0
        const { failedFileCount: failed, disabledFileCount: disabled } = result
        const message =
          changed || queued || downloaded || failed || disabled
            ? t('fileExplorer.refreshCounts', { changed, queued, downloaded, failed, disabled })
            : t('fileExplorer.refreshIdle')
        if (failed || disabled || queued) toast.warning(message)
        else toast.success(message)
      } catch (error) {
        console.warn('[sync] Failed to refresh sync source', error)
        toast.danger(t('fileExplorer.syncSources.refreshFailed'))
      }
    },
    [findSyncRootFolder, hhcLineProvider, hhcAuth, getAuthGeneration, t]
  )

  const getRefreshSyncActions = useCallback(
    (
      folderId: string,
      labelKey: 'refreshSyncFolder' | 'resyncFile' = 'refreshSyncFolder'
    ): ContextMenuEntry[] => {
      const root = findSyncRootFolder(folderId)
      if (!root?.syncLink) return []
      if (root.syncLink.providerType === 'local-fs' && !isElectron()) return []
      const label =
        labelKey === 'resyncFile'
          ? t('fileExplorer.contextMenu.resyncFile')
          : t('fileExplorer.contextMenu.refreshSyncFolder')
      return [
        'separator',
        {
          id: 'refresh-sync-source',
          label,
          icon: React.createElement(RefreshCw, { size: 14 }),
          onAction: () => void handleRefreshSyncFolder(root.id)
        }
      ]
    },
    [findSyncRootFolder, handleRefreshSyncFolder, t]
  )

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
      await importFromFileInput(e.currentTarget, isCurrentFolderReadOnly, (files) =>
        uploadFiles(files, currentFolderId)
      )
    },
    [currentFolderId, isCurrentFolderReadOnly]
  )

  const handleFolderChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
      await importFromFileInput(e.currentTarget, isCurrentFolderReadOnly, (files) =>
        uploadFolderFiles(files, currentFolderId, addFolder)
      )
    },
    [currentFolderId, addFolder, isCurrentFolderReadOnly]
  )

  const handleCopy = useCallback(
    (targetIds: Set<string>): void => {
      const view = useExplorerView.getState().view
      if (
        shared ||
        !targetIds.size ||
        (view && [...targetIds].some((id) => !view.selectedIds.includes(id)))
      )
        return
      setClipboard({ itemIds: new Set(targetIds), mode: 'copy' })
    },
    [shared, setClipboard]
  )

  const handleCut = useCallback(
    (targetIds: Set<string>): void => {
      const view = useExplorerView.getState().view
      if (
        shared ||
        !targetIds.size ||
        (view && [...targetIds].some((id) => !view.selectedIds.includes(id)))
      )
        return
      if (areIdsReadOnly(targetIds)) return
      setClipboard({ itemIds: new Set(targetIds), mode: 'cut' })
    },
    [areIdsReadOnly, shared, setClipboard]
  )

  const handleEscape = useCallback((): void => {
    if (clipboard?.mode === 'cut') {
      setClipboard(null)
    }
  }, [clipboard, setClipboard])

  const handleDelete = useCallback(
    async (targetIds: Set<string>): Promise<boolean> => {
      if (shared || !targetIds.size) return false
      const view = useExplorerView.getState().view
      if (view && [...targetIds].some((id) => !view.selectedIds.includes(id))) return false
      const syncRoot = findSingleSelectedSyncRoot(targetIds)
      if (syncRoot) return handleUnlinkSyncRoot(syncRoot)
      if (areIdsReadOnly(targetIds)) return false
      const initial = useFileExplorerStore.getState()
      const targets: TrashTarget[] = []
      try {
        for (const id of targetIds)
          targets.push(
            captureTrashTarget(initial.folders[id] ?? initial.items[id], initial.folders)
          )
      } catch {
        toast.danger(t('fileExplorer.unavailable'))
        return false
      }
      const paths = targets.map(([record]) => {
        const path = explorerPath(
          record.parentId ?? FILE_EXPLORER_ROOT_ID,
          initial,
          t(cloud ? 'nav.cloudFiles' : 'fileExplorer.breadcrumb.root')
        )
        return path + '/' + record.name
      })
      const references = new Map<string, Set<string>>()
      const add = (id: string, label: string): void => {
        if (!id) return
        const names = references.get(id) ?? new Set<string>()
        names.add(label)
        references.set(id, names)
      }
      for (const board of useMusicStore.getState().config.boards) {
        for (const song of board.songs) {
          add(song.backing, song.name || t('music.backing'))
          for (const bank of song.pages)
            for (const pad of bank.pads) if (pad) add(pad.itemId, pad.label || 'Pad')
        }
      }
      const playing = music?.snapshot()
      if (playing?.song) add(playing.song, t('music.playing'))
      if (playing?.starting) add(playing.starting, t('music.loading'))
      for (const pad of playing?.active ?? []) add(pad.itemId, pad.label || 'Pad')
      const affected = new Map<string, string[]>()
      const folders = useFileExplorerStore.getState().folders
      const folderIds = [...targetIds].filter((id) => folders[id])
      if (references.size) {
        try {
          const db = folderIds.length ? await openFileExplorerDB() : undefined
          for (const id of references.keys()) {
            if (targetIds.has(id)) {
              affected.set(id, [id])
              continue
            }
            if (!db) continue
            const item = await db.get('folder-items', id)
            if (!item) continue
            const root = folderIds.find((key) =>
              isInsideAnyFolder(item.parentId, new Set([key]), folders)
            )
            if (root) affected.set(root, [...(affected.get(root) ?? []), id])
          }
        } catch (error) {
          toast.danger(error instanceof Error ? error.message : String(error))
          return false
        }
      }
      const labels = [
        ...new Set([...affected.values()].flat().flatMap((id) => [...(references.get(id) ?? [])]))
      ]
      const days = useSettingsStore.getState().trashRetentionDays
      const confirmed = await confirm({
        title: t('fileExplorer.trashTitle', { count: targetIds.size }),
        description: [
          paths.length === 1 ? paths[0] : '',
          cloud
            ? t('fileExplorer.trashCloud')
            : days > 0
              ? t('fileExplorer.trashRetention', { days })
              : t('fileExplorer.trashManual'),
          labels.length ? t('music.delete') + ' ' + labels.join(', ') : ''
        ]
          .filter(Boolean)
          .join('\n'),
        details:
          paths.length > 1
            ? { label: t('fileExplorer.trashDetails', { count: paths.length }), items: paths }
            : undefined,
        confirmLabel: t('fileExplorer.trashAction'),
        status: 'danger'
      })
      if (!confirmed) return false
      try {
        // Process nested selections before trashing an ancestor.
        for (const target of targets.sort((a, b) => b.length - a.length)) {
          const { id } = target[0]
          const state = useFileExplorerStore.getState()
          const latest = useExplorerView.getState().view
          const current = state.folders[id] ?? state.items[id]
          const previous = target[0]
          if (
            state.currentFolderId !== initial.currentFolderId ||
            (view &&
              (!latest || latest.query !== view.query || !latest.selectedIds.includes(id))) ||
            !current ||
            current.parentId !== previous.parentId ||
            current.name !== previous.name ||
            areIdsReadOnly(new Set([id]))
          )
            throw new Error(t('fileExplorer.unavailable'))
          if (state.folders[id]) {
            await deleteFolderFromStore(id, target)
          } else {
            await removeFileItemFromStore(id, target)
          }
          for (const source of affected.get(id) ?? []) music?.forget(source)
        }
        clearSelection()
        return true
      } catch (error) {
        toast.danger(
          error instanceof TrashTargetChanged
            ? t('fileExplorer.trashChanged')
            : error instanceof Error
              ? error.message
              : String(error)
        )
        return false
      }
    },
    [
      music,
      cloud,
      shared,
      confirm,
      t,
      areIdsReadOnly,
      findSingleSelectedSyncRoot,
      handleUnlinkSyncRoot,
      clearSelection
    ]
  )

  const handlePaste = useCallback(
    async (destination = currentFolderId): Promise<void> => {
      if (!clipboard || shared || (destination === currentFolderId && isCurrentFolderReadOnly))
        return
      if (
        destination !== currentFolderId &&
        !useExplorerView.getState().view?.visibleIds.includes(destination)
      )
        return
      if (useExplorerView.getState().clipboard !== clipboard) return
      await transfer(clipboard, destination)
    },
    [clipboard, currentFolderId, isCurrentFolderReadOnly, shared, transfer]
  )

  const openEditModal = useCallback((id: string): void => {
    if (editSubmittingRef.current) return
    const state = useFileExplorerStore.getState()
    const target = state.folders[id]
    if (!target) return
    if (isPersonalRootFolder(target)) return
    if (isFolderReadOnlyBySyncLink(target.id, state.folders)) return
    setEditingId(id)
    setEditModalName(target.name)
    setEditModalDuration(inferDuration(target.expiresAt, target.createdAt ?? Date.now()))
    setEditingIsFavorited(target.isFavorited ?? false)
    setIsEditModalOpen(true)
  }, [])

  const handleEditSubmit = useCallback(async (): Promise<void> => {
    if (!editingId || editSubmittingRef.current) return
    const name = editModalName.trim()
    if (!validateDisplayName(name)) {
      toast.danger(t('fileExplorer.invalidName', 'Invalid name'))
      return
    }
    const state = useFileExplorerStore.getState()
    const folder = state.folders[editingId]
    if (folder) {
      if (isFolderReadOnlyBySyncLink(folder.id, state.folders)) return
      const siblingNames = state
        .getChildFolders(folder.parentId ?? FILE_EXPLORER_ROOT_ID)
        .map((entry) => entry.name)
      if (hasNameConflict(name, siblingNames, { excludeName: folder.name })) {
        toast.danger(
          t('fileExplorer.folderAlreadyExists', 'A folder with this name already exists')
        )
        return
      }
    }
    editSubmittingRef.current = true
    setIsEditSubmitting(true)
    try {
      await updateExplorerFolderProperties(editingId, {
        name,
        expiresAt: computeExpiresAt(editModalDuration)
      })
      setIsEditModalOpen(false)
      setEditingId(null)
    } catch (error) {
      toast.danger(error instanceof Error ? error.message : String(error))
    } finally {
      editSubmittingRef.current = false
      setIsEditSubmitting(false)
    }
  }, [editingId, editModalName, editModalDuration, t])

  const handleItemContextMenu = useCallback(
    (itemId: string, event: React.MouseEvent): void => {
      const state = useFileExplorerStore.getState()
      const item = state.items[itemId]
      if (!item) return

      const isAlreadySelected = selectedIds.has(itemId)
      if (selectedIds.size > 1 && isAlreadySelected) {
        const isReadOnly = areIdsReadOnly(selectedIds)
        showMultiSelectMenu({
          selectedIds,
          event,
          onCopy: handleCopy,
          onCut: handleCut,
          onDelete: handleDelete,
          isReadOnly,
          canCopy: !shared
        })
        return
      }

      const isReadOnly = isFolderReadOnlyBySyncLink(item.parentId, state.folders)
      showItemMenu({
        item,
        isAlreadySelected,
        event,
        setSelected: setSelectedIds,
        onCopy: handleCopy,
        onCut: handleCut,
        onDelete: handleDelete,
        onEdit: useExplorerView.getState().view?.query
          ? undefined
          : (targetItem) => setRenameItemRequestId(targetItem.id),
        isReadOnly,
        canCopy: !shared,
        extraActions: [
          ...getPresentationItemActions(item),
          ...(isReadOnly ? getRefreshSyncActions(item.parentId, 'resyncFile') : [])
        ]
      })
    },
    [
      selectedIds,
      setSelectedIds,
      showMultiSelectMenu,
      showItemMenu,
      handleCopy,
      handleCut,
      handleDelete,
      getRefreshSyncActions,
      getPresentationItemActions,
      areIdsReadOnly,
      shared
    ]
  )

  const handleFolderContextMenu = useCallback(
    (folderId: string, event: React.MouseEvent): void => {
      const folder = useFileExplorerStore.getState().folders[folderId]
      if (!folder) return

      const isAlreadySelected = selectedIds.has(folderId)
      if (selectedIds.size > 1 && isAlreadySelected) {
        const isReadOnly = areIdsReadOnly(selectedIds)
        showMultiSelectMenu({
          selectedIds,
          event,
          onCopy: handleCopy,
          onCut: handleCut,
          onDelete: handleDelete,
          isReadOnly,
          canCopy: !shared
        })
        return
      }

      const isReadOnly =
        isPersonalRootFolder(folder) ||
        isFolderReadOnlyBySyncLink(folder.id, useFileExplorerStore.getState().folders)
      showFolderMenu({
        folder,
        isAlreadySelected,
        event,
        setSelected: setSelectedIds,
        clipboard,
        onCopy: handleCopy,
        onCut: handleCut,
        onPaste: handlePaste,
        onDelete: handleDelete,
        onEdit: (targetFolder) => openEditModal(targetFolder.id),
        isReadOnly,
        canCopy: !shared,
        extraActions: [
          ...(cloud &&
          folder.personalOwnerId === session?.userId &&
          !isPersonalRootFolder(folder) &&
          !folder.syncLink
            ? [
                {
                  id: 'share-folder',
                  label: t('personalShare.share'),
                  icon: React.createElement(Share2, { size: 14 }),
                  onAction: () => setSharingFolder(folder)
                }
              ]
            : []),
          ...getRefreshSyncActions(folder.id),
          ...(!shared && isSyncRootFolder(folder)
            ? [
                'separator' as const,
                {
                  id: 'unlink-sync-source',
                  label: t('fileExplorer.syncSources.unlink'),
                  icon: React.createElement(Unlink, { size: 14 }),
                  variant: 'danger' as const,
                  onAction: () => void handleUnlinkSyncRoot(folder)
                }
              ]
            : []),
          ...(shared && session && folder.parentId === personalShareContainerId(session.userId)
            ? [
                'separator' as const,
                {
                  id: 'leave-share',
                  label: t('personalShare.leave'),
                  icon: React.createElement(LogOut, { size: 14 }),
                  variant: 'danger' as const,
                  onAction: () =>
                    void confirm({
                      title: t('personalShare.leave'),
                      description: t('personalShare.leaveConfirm'),
                      confirmLabel: t('personalShare.leave')
                    }).then((accepted) =>
                      accepted ? leavePersonalShare(hhcAuth, folder) : undefined
                    )
                }
              ]
            : [])
        ]
      })
    },
    [
      selectedIds,
      setSelectedIds,
      clipboard,
      showMultiSelectMenu,
      showFolderMenu,
      handleCopy,
      handleCut,
      handlePaste,
      handleDelete,
      openEditModal,
      getRefreshSyncActions,
      handleUnlinkSyncRoot,
      isSyncRootFolder,
      areIdsReadOnly,
      t,
      shared,
      session,
      confirm,
      hhcAuth,
      cloud
    ]
  )

  const openCreateFolderModal = useCallback((): void => {
    if (isCurrentFolderReadOnly) return
    const existingNames = getChildFolders(currentFolderId).map((f) => f.name)
    const base = t('folder.untitledFolder')
    setCreateFolderName(resolveUniqueName(base, existingNames))
    setCreateFolderDuration('1day')
    setIsCreateFolderModalOpen(true)
  }, [getChildFolders, currentFolderId, t, isCurrentFolderReadOnly])

  const handleCreateFolderSubmit = useCallback(async (): Promise<void> => {
    if (createSubmittingRef.current) return
    const name = createFolderName.trim()
    if (isCurrentFolderReadOnly) return
    if (!validateDisplayName(name)) {
      toast.danger(t('fileExplorer.invalidName', 'Invalid name'))
      return
    }
    const siblingNames = getChildFolders(currentFolderId).map((folder) => folder.name)
    if (hasNameConflict(name, siblingNames)) {
      toast.danger(t('fileExplorer.folderAlreadyExists', 'A folder with this name already exists'))
      return
    }
    createSubmittingRef.current = true
    setIsCreateSubmitting(true)
    try {
      await addFolder(name, currentFolderId, computeExpiresAt(createFolderDuration))
      setIsCreateFolderModalOpen(false)
    } catch (error) {
      toast.danger(
        error instanceof Error ? error.message : t('fileExplorer.invalidName', 'Invalid name')
      )
    } finally {
      createSubmittingRef.current = false
      setIsCreateSubmitting(false)
    }
  }, [
    createFolderName,
    createFolderDuration,
    addFolder,
    currentFolderId,
    getChildFolders,
    t,
    isCurrentFolderReadOnly
  ])

  const handleEmptyAreaContextMenu = useCallback(
    (event: React.MouseEvent): void => {
      showEmptyAreaMenu({
        event,
        clipboard,
        onPaste: handlePaste,
        onNewFolder: openCreateFolderModal,
        onUploadFiles: handleUploadFiles,
        onUploadFolder: handleUploadFolder,
        onCreatePresentation: handleCreatePresentation,
        onAddLocalSyncFolder: canAddLocalSyncFolder
          ? () => void handleAddLocalSyncFolder()
          : undefined,
        onAddOneDrive: canAddOneDriveFolder ? () => void handleAddOneDrive() : undefined,
        onAddHhcLine: canAddSyncSourceHere ? handleOpenHhcLinePicker : undefined,
        isAddOneDriveDisabled: !hasOneDriveConnection,
        isAddHhcLineDisabled: !canAddHhcLineFolder,
        isReadOnly: isCurrentFolderReadOnly
      })
    },
    [
      clipboard,
      showEmptyAreaMenu,
      handlePaste,
      openCreateFolderModal,
      handleUploadFiles,
      handleUploadFolder,
      handleCreatePresentation,
      canAddLocalSyncFolder,
      canAddOneDriveFolder,
      canAddHhcLineFolder,
      canAddSyncSourceHere,
      handleOpenHhcLinePicker,
      handleAddLocalSyncFolder,
      handleAddOneDrive,
      hasOneDriveConnection,
      isCurrentFolderReadOnly
    ]
  )

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={fileAccept}
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        accept={fileAccept}
        className="hidden"
        onChange={(e) => void handleFolderChange(e)}
      />
      <FileExplorerShell
        actionContent={
          <FileExplorerFAB
            onUploadFiles={handleUploadFiles}
            onUploadFolder={handleUploadFolder}
            onCreatePresentation={handleCreatePresentation}
            onAddLocalSyncFolder={
              canAddLocalSyncFolder ? () => void handleAddLocalSyncFolder() : undefined
            }
            onAddOneDrive={canAddOneDriveFolder ? () => void handleAddOneDrive() : undefined}
            onAddHhcLine={canAddSyncSourceHere ? handleOpenHhcLinePicker : undefined}
            isAddOneDriveDisabled={!hasOneDriveConnection}
            isAddHhcLineDisabled={!canAddHhcLineFolder}
            isReadOnly={isCurrentFolderReadOnly}
          />
        }
        itemCount={searchCount ?? itemCount}
        selectedCount={selectedCount}
        endContent={cloud ? <PersonalCloudUsage /> : undefined}
      >
        {mode === 'local' &&
          canAddHhcLineFolder &&
          session &&
          dismissedFor !== session.userId &&
          !syncFolderPromptDismissed(session.userId) && (
            <section className="mx-3 mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                isDisabled={isHhcLineImporting}
                onPress={handleOpenHhcLinePicker}
              >
                {t('fileExplorer.cloudFolderPicker.joinTitle')}
              </Button>
              <Button variant="tertiary" onPress={dismissFolderPrompt}>
                {t('fileExplorer.cloudFolderPicker.later')}
              </Button>
            </section>
          )}
        {!shared && progress}
        <PresentationDraftRecovery />
        {cloud && <PersonalCloudStatus />}
        {onReconnect && (
          <div className="mx-3 mt-3 flex items-center gap-2 text-sm">
            <span role="status">{t('personalCloud.loadFailed')}</span>
            <Button variant="secondary" size="sm" onPress={onReconnect}>
              {t('userMenu.retryConnection')}
            </Button>
          </div>
        )}
        <FolderPersistenceStatus
          className="mx-3 mt-3"
          status={persistenceStatus}
          error={persistenceError}
          isInitialized={isFolderStoreInitialized}
          onRetryInitialization={retryInitialization}
          onRetryPersistence={retryPersistence}
        />
        <FileBrowser
          emptyMessage={
            onReconnect
              ? t('personalCloud.noCache')
              : loading
                ? t('personalCloud.syncing')
                : undefined
          }
          onUploadFiles={handleUploadFiles}
          onRefreshSyncFolder={handleRefreshSyncFolder}
          onItemContextMenu={handleItemContextMenu}
          onFolderContextMenu={handleFolderContextMenu}
          onEmptyAreaContextMenu={handleEmptyAreaContextMenu}
          selection={selection}
          onCopy={handleCopy}
          onCut={handleCut}
          onDelete={handleDelete}
          onPaste={() => void handlePaste()}
          onMove={(itemIds, destination) => transfer({ mode: 'cut', itemIds }, destination)}
          clipboard={clipboard}
          onEscape={handleEscape}
          renameItemRequestId={renameItemRequestId}
          onRenameItemRequestHandled={() => setRenameItemRequestId(null)}
          isCurrentFolderReadOnly={isCurrentFolderReadOnly}
        />
      </FileExplorerShell>
      <CloudFolderPickerDialog
        provider={ONE_DRIVE_FOLDER_PICKER_PROVIDER}
        isOpen={isOneDrivePickerOpen}
        isImporting={isOneDriveImporting}
        onClose={() => setIsOneDrivePickerOpen(false)}
        onImport={(folder) => void handleImportOneDriveFolder(folder)}
      />
      <CloudFolderPickerDialog
        key={session?.userId}
        provider={hhcLinePickerProvider}
        downloadPreference={t(`preferences.media.offlinePolicies.${downloadPolicy}`)}
        onOpenPreferences={() => {
          setPickerOwner(null)
          window.dispatchEvent(new Event(EVENTS.OPEN_SYNC_PREFERENCES))
        }}
        onOpenJoined={(localId) => {
          const owner = sessionRef.current?.userId
          const state = useFileExplorerStore.getState()
          const root = state.folders[localId]
          if (
            !owner ||
            !root ||
            root.deletedAt ||
            root.syncLink?.providerConnectionId !== createHhcLineProviderConnectionId(owner) ||
            root.syncLink.status === 'access-revoked'
          )
            return
          setPickerOwner(null)
          void state.navigateToFolder(localId)
        }}
        isOpen={Boolean(session && session.userId === pickerOwner)}
        isImporting={isHhcLineImporting}
        onClose={() => setPickerOwner(null)}
        onImport={(folder) => void handleImportHhcLineFolder(folder)}
      />
      <FolderModal
        isOpen={isCreateFolderModalOpen}
        isSubmitting={isCreateSubmitting}
        onClose={() => setIsCreateFolderModalOpen(false)}
        onSubmit={handleCreateFolderSubmit}
        editingFolder={null}
        folderName={createFolderName}
        onFolderNameChange={setCreateFolderName}
        folderDuration={createFolderDuration}
        onFolderDurationChange={setCreateFolderDuration}
        hideDuration={Boolean(foldersById[currentFolderId]?.personalOwnerId)}
      />
      <ShareFolderDialog
        folder={
          sharingFolder && !foldersById[sharingFolder.id]?.deletedAt
            ? (foldersById[sharingFolder.id] ?? null)
            : null
        }
        auth={hhcAuth}
        onClose={() => setSharingFolder(null)}
      />
      <FolderModal
        isOpen={isEditModalOpen}
        isSubmitting={isEditSubmitting}
        onClose={() => {
          if (editSubmittingRef.current) return
          setIsEditModalOpen(false)
          setEditingId(null)
        }}
        onSubmit={handleEditSubmit}
        editingFolder={editingId ? ({ id: editingId, name: editModalName } as FolderRecord) : null}
        folderName={editModalName}
        onFolderNameChange={setEditModalName}
        folderDuration={editModalDuration}
        onFolderDurationChange={setEditModalDuration}
        isRetentionLocked={editingIsFavorited}
        hideDuration={Boolean(editingId && foldersById[editingId]?.personalOwnerId)}
      />
      <Outlet />
    </>
  )
}
