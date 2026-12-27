import { useExplorerView } from '@renderer/stores/explorer-view'
import { useFileExplorerSearch, useCurrentFolderDisplay } from '@renderer/stores/file-explorer'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import ProjectionRecoveryNotice from '../ProjectionRecoveryNotice'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { ButtonGroup } from '@heroui/react/button-group'
import { Switch } from '@heroui/react/switch'
import { Label } from '@heroui/react/label'
import { useCameraLyricsStore } from '@renderer/stores/camera-lyrics'
import { Tooltip } from '@heroui/react/tooltip'
import { Button } from '@heroui/react/button'
import { toast } from '@heroui/react/toast'
import { X, Monitor } from 'lucide-react'
import CameraSelector from '@renderer/components/Control/Camera/CameraSelector'
import { useCameraStore } from '@renderer/stores/camera'
import ModeSelector from '@renderer/components/Control/Timer/ModeSelector'
import SettingsPopover from '@renderer/components/Control/Header/SettingsPopover/SettingsPopover'
import BibleSelector from '@renderer/components/Control/Bible/BibleSelector'
import SearchBarToggle from '@renderer/components/Control/Header/SearchBar/SearchBarToggle'
import Breadcrumb from '@renderer/components/Control/FileExplorer/Breadcrumb'
import ViewModeDropdown from '@renderer/components/Control/FileExplorer/ViewModeDropdown'
import SortDropdown from '@renderer/components/Control/FileExplorer/SortDropdown'
import {
  isTimerRoute,
  isBibleRoute,
  isFilesRoute,
  isFavoritesRoute,
  isTrashRoute
} from '@renderer/lib/routes'
import { EVENTS } from '@renderer/config/events'
import { useTimerStore } from '@renderer/stores/timer'
import {
  useFileExplorerStore,
  useFavoritesExplorerSettings,
  useTrashExplorerSettings
} from '@renderer/stores/file-explorer'
import { getExplorerProjectionPlaylist } from '@renderer/lib/file-explorer-projection'
import { useMediaProjectionStore } from '@renderer/stores/media-projection'
import { useBibleProjectionStore } from '@renderer/stores/bible-projection'
import {
  getProjectionHeaderState,
  startProjectionForRoute,
  stopProjectionSession
} from '@renderer/lib/projection-actions'
import { SHORTCUTS } from '@renderer/config/shortcuts'
import { useKeyboardShortcuts } from '@renderer/hooks/useKeyboardShortcuts'

export default function Header(): React.JSX.Element {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const { isProjectionOpen, ensureProjectionOpen, startProjection, stopProjection } =
    useProjection()
  const cameraReady = useCameraStore((state) => state.capturing)
  const showCameraControls = location.pathname === '/camera'
  const lyricsEnabled = useCameraLyricsStore((state) => state.enabled)
  const stopCurrentProjection = isProjectionOpen
  const projectionLabel = t(
    stopCurrentProjection ? 'projection.stopButton' : 'projection.startButton'
  )
  const hadToolbarFocus = useRef(false)
  useLayoutEffect(() => {
    if (!hadToolbarFocus.current) return
    hadToolbarFocus.current = false
    const entry =
      document.querySelector<HTMLElement>('nav [aria-current="page"]') ??
      document.querySelector<HTMLElement>('header button:not(:disabled):not([inert] *)')
    entry?.focus()
  }, [location.pathname])
  const mode = useTimerStore((s) => s.mode)

  const currentFolderId = useFileExplorerStore((state) => state.currentFolderId)
  const fileItems = useFileExplorerStore((state) => state._itemsArray)
  const biblePayloads = useBibleProjectionStore((state) => state.lastPayloads)
  const getFolderPath = useFileExplorerStore((state) => state.getFolderPath)
  const navigateToFolder = useFileExplorerStore((state) => state.navigateToFolder)
  const navigateToRoot = useFileExplorerStore((state) => state.navigateToRoot)
  const { viewMode, setViewMode, sortField, sortDir, setSortFieldAndDir, groupMode, setGroupMode } =
    useCurrentFolderDisplay()

  const favViewMode = useFavoritesExplorerSettings((state) => state.viewMode)
  const favSetViewMode = useFavoritesExplorerSettings((state) => state.setViewMode)
  const favSortField = useFavoritesExplorerSettings((state) => state.sortField)
  const favSortDir = useFavoritesExplorerSettings((state) => state.sortDir)
  const favSetSortFieldAndDir = useFavoritesExplorerSettings((state) => state.setSortFieldAndDir)

  const trashViewMode = useTrashExplorerSettings((state) => state.viewMode)
  const trashSetViewMode = useTrashExplorerSettings((state) => state.setViewMode)
  const trashSortField = useTrashExplorerSettings((state) => state.sortField)
  const trashSortDir = useTrashExplorerSettings((state) => state.sortDir)
  const trashSetSortFieldAndDir = useTrashExplorerSettings((state) => state.setSortFieldAndDir)

  const showTimerControls = isTimerRoute(location.pathname)
  const showBibleControls = isBibleRoute(location.pathname)
  const showFilesControls = isFilesRoute(location.pathname)
  const showFavoritesControls = isFavoritesRoute(location.pathname)
  const showTrashControls = isTrashRoute(location.pathname)
  const showExplorerControls = showFilesControls || showFavoritesControls || showTrashControls
  const view = useExplorerView((state) => state.view)
  const query = useFileExplorerSearch((state) => state.searchQuery.trim())
  const presentableItems = useMemo(() => {
    if (!showFilesControls) return []
    if (view) return view.folderId === currentFolderId && view.query === query ? view.playlist : []
    const folder = useFileExplorerStore.getState().folders[currentFolderId]
    if (
      query ||
      folder?.sharedRecipientId ||
      folder?.personalOwnerId ||
      location.pathname !== '/files'
    )
      return []
    return getExplorerProjectionPlaylist(
      fileItems.filter((item) => item.parentId === currentFolderId && !item.deletedAt)
    )
  }, [currentFolderId, fileItems, location.pathname, query, showFilesControls, view])
  const projectionHeaderState = getProjectionHeaderState({
    cameraReady,
    pathname: location.pathname,
    isProjectionOpen,
    biblePayloads,
    presentableItems
  })

  const activeViewMode = showFavoritesControls
    ? favViewMode
    : showTrashControls
      ? trashViewMode
      : viewMode
  const activeSetViewMode = showFavoritesControls
    ? favSetViewMode
    : showTrashControls
      ? trashSetViewMode
      : setViewMode
  const activeSortField = showFavoritesControls
    ? favSortField
    : showTrashControls
      ? trashSortField
      : sortField
  const activeSortDir = showFavoritesControls
    ? favSortDir
    : showTrashControls
      ? trashSortDir
      : sortDir
  const activeSetSortFieldAndDir = showFavoritesControls
    ? favSetSortFieldAndDir
    : showTrashControls
      ? trashSetSortFieldAndDir
      : setSortFieldAndDir

  const startCurrentRouteProjection = useCallback(async (): Promise<void> => {
    if (isProjectionOpen || projectionHeaderState.disabled) return
    const started = await startProjectionForRoute({
      pathname: location.pathname,
      startProjection,
      ensureProjectionOpen,
      biblePayloads,
      presentableItems,
      startMediaPresentation: (items, startIndex) =>
        view?.selectedIds.length
          ? useMediaProjectionStore
              .getState()
              .startPresentationWithReadiness(items, view.startIndex, { prioritizeStartItem: true })
          : useMediaProjectionStore.getState().startPresentationWithReadiness(items, startIndex),
      onNoProjectableFiles: () => toast.warning(t('fileExplorer.noProjectableFiles'))
    })
    if (started && isFilesRoute(location.pathname)) navigate('/media')
  }, [
    biblePayloads,
    ensureProjectionOpen,
    isProjectionOpen,
    location.pathname,
    presentableItems,
    projectionHeaderState.disabled,
    view,
    navigate,
    startProjection,
    t
  ])

  useKeyboardShortcuts(
    [
      {
        config: SHORTCUTS.PROJECTION.START,
        handler: () => {
          void startCurrentRouteProjection()
        },
        id: 'projection.start',
        description: t('shortcuts.projection.start')
      }
    ],
    { sectionKey: 'projection' }
  )

  const handleProjectionAction = async (): Promise<void> => {
    if (!stopCurrentProjection) {
      await startCurrentRouteProjection()
      return
    }

    await stopProjectionSession({ stopProjection }).catch(() => {
      toast.danger(t('toast.projectionCloseFailed'))
    })
  }

  const handleOpenBibleSelector = (): void => {
    window.dispatchEvent(new Event(EVENTS.OPEN_BIBLE_SELECTOR))
  }

  const handleBreadcrumbNavigate = (folderId: string | null): void => {
    useFileExplorerSearch.getState().setSearchQuery('')
    if (folderId === null) {
      navigateToRoot()
    } else {
      void navigateToFolder(folderId)
    }
  }

  return (
    <header
      onFocusCapture={() => {
        hadToolbarFocus.current = true
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget) hadToolbarFocus.current = false
      }}
      className={`relative items-center gap-2 p-2 ${showCameraControls ? 'grid grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)_minmax(0,1fr)]' : 'flex justify-end'}`}
    >
      {showCameraControls && (
        <Switch
          isSelected={lyricsEnabled}
          isDisabled={!cameraReady && !lyricsEnabled}
          onChange={(enabled) => useCameraLyricsStore.getState().setEnabled(enabled)}
          className="justify-self-start"
        >
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          <Label className="whitespace-nowrap">{t('cameraLyrics.title')}</Label>
        </Switch>
      )}
      {(showTimerControls || showBibleControls) && (
        <div
          className={`flex items-center gap-2 ${showBibleControls ? 'mr-auto min-w-0 [&>button]:shrink-0 max-[680px]:[header:has([data-search-open=true])_&]:hidden lg:absolute lg:left-2' : 'absolute left-2'}`}
        >
          <SettingsPopover
            variant={showBibleControls ? 'bible' : mode === 'stopwatch' ? 'stopwatch' : 'timer'}
          />
          <div
            inert={!showBibleControls}
            className={`min-w-0 lg:hidden transition-all duration-200 ${showBibleControls ? 'opacity-100 translate-x-0 pointer-events-auto' : 'opacity-0 -translate-x-3 pointer-events-none'}`}
          >
            <BibleSelector onOpenDialog={handleOpenBibleSelector} />
          </div>
        </div>
      )}

      <div
        inert={!showExplorerControls}
        className={`absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-2 max-w-[50%] max-[760px]:[header:has([data-search-open=true])_&]:hidden transition-all duration-200 ${showExplorerControls ? 'opacity-100 translate-x-0 pointer-events-auto' : 'opacity-0 -translate-x-3 pointer-events-none'}`}
      >
        <ButtonGroup size="lg">
          <ViewModeDropdown viewMode={activeViewMode} onViewModeChange={activeSetViewMode} />
          <SortDropdown
            sortField={activeSortField}
            sortDir={activeSortDir}
            onSortChange={activeSetSortFieldAndDir}
            groupMode={groupMode}
            onGroupChange={showFilesControls ? setGroupMode : undefined}
          />
        </ButtonGroup>
        {showFilesControls && (
          <Breadcrumb
            rootFolderId={
              location.pathname === '/cloud-files' || location.pathname === '/shared-files'
                ? getFolderPath(currentFolderId).find(
                    (folder) =>
                      folder.personalOwnerId || (folder.sharedRecipientId && !folder.syncLink)
                  )?.id
                : undefined
            }
            currentFolderId={currentFolderId}
            getFolderPath={getFolderPath}
            onNavigate={handleBreadcrumbNavigate}
          />
        )}
      </div>

      <div
        inert={!showTimerControls}
        className={`absolute inset-0 flex items-center lg:justify-center max-lg:justify-start max-lg:pl-14 pointer-events-none transition-all duration-200 ${showTimerControls ? 'opacity-100 translate-x-0' : 'opacity-0 -translate-x-3'}`}
      >
        <div className={showTimerControls ? 'pointer-events-auto' : undefined}>
          <ModeSelector />
        </div>
      </div>

      <div
        inert={!showBibleControls}
        className={`absolute inset-0 flex items-center justify-center pointer-events-none transition-all duration-200 ${showBibleControls ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-3'}`}
      >
        <div className={`max-lg:hidden ${showBibleControls ? 'pointer-events-auto' : ''}`}>
          <div data-testid="bible-header-controls">
            <BibleSelector onOpenDialog={handleOpenBibleSelector} />
          </div>
        </div>
      </div>

      {showCameraControls && (
        <div className="mx-auto flex w-full max-w-96 min-w-0 items-center">
          <CameraSelector />
        </div>
      )}
      <div
        className={`flex items-center justify-self-end gap-2 ${showBibleControls ? 'shrink-0 lg:max-w-[calc(50%-8rem)]' : ''}`}
      >
        {(showBibleControls || showFilesControls) && (
          <SearchBarToggle variant={showBibleControls ? 'bible' : 'fileExplorer'} />
        )}
        <ProjectionRecoveryNotice inline />
        <Tooltip closeDelay={0} delay={300}>
          <Button
            size="lg"
            isIconOnly
            variant="outline"
            className={`size-10 min-w-10 rounded-full p-0 ${
              stopCurrentProjection ? 'text-danger' : 'text-default-foreground'
            }`}
            onPress={() => void handleProjectionAction()}
            isDisabled={
              !stopCurrentProjection &&
              (showCameraControls ? !cameraReady : projectionHeaderState.disabled)
            }
            aria-label={projectionLabel}
          >
            {stopCurrentProjection ? <X className="size-4" /> : <Monitor className="size-4" />}
          </Button>
          <Tooltip.Content placement="bottom">
            {stopCurrentProjection ? t('projection.end') : projectionLabel}
          </Tooltip.Content>
        </Tooltip>
      </div>
    </header>
  )
}
