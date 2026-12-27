import { MusicEngineProvider } from '@renderer/contexts/MusicEngineContext'
import MusicBar from './Music/MusicBar'
import { CameraSessionProvider } from '@renderer/contexts/CameraSessionContext'
import { Outlet, useLocation } from 'react-router-dom'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AppInitializationScreen from '@renderer/components/Control/AppInitializationScreen'
import PreferencesHost from './UserMenu/PreferencesHost'
import Sidebar from '@renderer/components/Control/Sidebar'
import Header from '@renderer/components/Control/Header/Header'
import PresentationWorkspaceHeader from '@renderer/components/Control/Header/PresentationWorkspaceHeader'
import PresentationNavigationGuard from '@renderer/components/Control/PresentationNavigationGuard'
import ProjectionRecoveryNotice from '@renderer/components/Control/ProjectionRecoveryNotice'
import FloatingTimer from '@renderer/components/Control/Timer/FloatingTimer'
import ConfirmDialog from '@renderer/components/Common/ConfirmDialog'
import TimerProjectionBridge from '@renderer/components/Control/Bridge/TimerProjectionBridge'
import MediaProjectionBridge from '@renderer/components/Control/Bridge/MediaProjectionBridge'
import { ProjectionProvider } from '@renderer/contexts/ProjectionContext'
import { TimerEngineProvider } from '@renderer/contexts/TimerEngineContext'
import { ContextMenuProvider } from '@renderer/contexts/ContextMenuContext'
import { ConfirmDialogProvider } from '@renderer/contexts/ConfirmDialogContext'
import { ShortcutScope, ShortcutScopeProvider } from '@renderer/contexts/ShortcutScopeContext'
import LanRemoteBridge from '@renderer/contexts/LanRemoteBridge'
import { AppInitContext } from '@renderer/contexts/AppInitContext'
import { initializeApp } from '@renderer/lib/app-init'
import { useFileExplorerStore } from '@renderer/stores/file-explorer'
import { useBibleFolderStore } from '@renderer/stores/folder'
import { useRefreshWeeklyAccess } from '@renderer/stores/weekly-access'
import { useAutoUpdateCheck } from '@renderer/hooks/useAutoUpdateCheck'
import { useHhcAuth } from '@renderer/contexts/HhcAuthContext'
import { createMeetingWindowsApi } from '@renderer/lib/meeting-windows-api'

const MusicPage = lazy(() => import('@renderer/pages/MusicPage'))

export default function Layout(): React.JSX.Element {
  const [initialized, setInitialized] = useState(false)
  const { session, getAccessToken, getAuthGeneration, refreshAfterUnauthorized, endSession } =
    useHhcAuth()
  const hhcSessionRef = useRef(session)
  useEffect(() => {
    hhcSessionRef.current = session
  }, [session])
  const hhcAuth = useMemo(
    () => ({
      getSession: () => hhcSessionRef.current,
      getAuthGeneration,
      getAccessToken,
      refreshAfterUnauthorized,
      endSession
    }),
    [endSession, getAccessToken, getAuthGeneration, refreshAfterUnauthorized]
  )
  const meetingWindows = useMemo(() => createMeetingWindowsApi(hhcAuth), [hhcAuth])
  const handleHhcAccessRevoked = useCallback(
    async (scope: { connectionId: string; rootFolderId: string }): Promise<void> => {
      const { revokeHhcLineRootAccess } = await import('@renderer/lib/hhc-line-access')
      await revokeHhcLineRootAccess({
        kind: 'root',
        providerConnectionId: scope.connectionId,
        rootFolderId: scope.rootFolderId
      })
    },
    []
  )
  const handleHhcProjectionAccessRevoked = useCallback(
    async (scope: { providerConnectionId: string; remoteItemId: string }): Promise<void> => {
      const { revokeHhcLineRootAccess } = await import('@renderer/lib/hhc-line-access')
      await revokeHhcLineRootAccess({ kind: 'root', ...scope })
    },
    []
  )
  const location = useLocation()
  const browsingFiles = useRef(false)
  useEffect(() => {
    browsingFiles.current = location.pathname === '/files'
  }, [location.pathname])
  const isPresentationWorkspace = location.pathname.startsWith('/presentations')
  const music = location.pathname === '/music'
  const isMediaWorkspace = location.pathname === '/media'
  const isBulletinWorkspace = location.pathname === '/bulletins/present'
  // Preserve live presenters and their access checks while the operator adjusts music.
  const musicOverlay =
    (isMediaWorkspace || isBulletinWorkspace) && location.state?.musicOverlay === true
  const fullWorkspace = isMediaWorkspace || isBulletinWorkspace || music
  useRefreshWeeklyAccess()
  useAutoUpdateCheck()

  useEffect(() => {
    const cleanup = initializeApp({
      hhcAuth,
      meetingWindows,
      getVisibleFolderId: () =>
        browsingFiles.current ? useFileExplorerStore.getState().currentFolderId : undefined,
      getHhcAuthGeneration: getAuthGeneration,
      onHhcAccessRevoked: handleHhcAccessRevoked
    })

    const isCoreReady = (): boolean =>
      useFileExplorerStore.getState().isInitialized && useBibleFolderStore.getState().isInitialized

    let cancelled = false
    const setReady = (): void => {
      if (!cancelled) setInitialized(true)
    }
    const trySetReady = (): void => {
      if (cancelled || !isCoreReady()) return
      setReady()
    }

    const timerId = setTimeout(trySetReady, 0)
    const unsub = useFileExplorerStore.subscribe(trySetReady)
    const unsub2 = useBibleFolderStore.subscribe(trySetReady)
    return () => {
      cancelled = true
      clearTimeout(timerId)
      cleanup()
      unsub()
      unsub2()
    }
  }, [getAuthGeneration, handleHhcAccessRevoked, hhcAuth, meetingWindows])

  if (!initialized) return <AppInitializationScreen />

  return (
    <AppInitContext.Provider value={initialized}>
      <ShortcutScopeProvider>
        <TimerEngineProvider>
          <ProjectionProvider>
            <MusicEngineProvider>
              <CameraSessionProvider>
                <ContextMenuProvider>
                  <ConfirmDialogProvider>
                    <div className="flex h-screen overflow-hidden bg-background text-foreground">
                      {!fullWorkspace && <Sidebar />}
                      <div inert={musicOverlay} className="flex flex-1 flex-col min-h-0 min-w-0">
                        <MusicBar />
                        {isPresentationWorkspace ? (
                          <PresentationWorkspaceHeader />
                        ) : fullWorkspace ? null : (
                          <Header />
                        )}
                        {(fullWorkspace || isPresentationWorkspace) && (
                          <ProjectionRecoveryNotice mediaWorkspace={isMediaWorkspace} />
                        )}
                        <main
                          className={
                            isPresentationWorkspace || fullWorkspace
                              ? 'flex-1 overflow-hidden'
                              : 'flex-1 overflow-y-auto py-4 px-3'
                          }
                        >
                          <Outlet />
                        </main>
                      </div>
                      {musicOverlay && (
                        <div className="absolute inset-0 z-10">
                          <ShortcutScope name="music">
                            <Suspense fallback={null}>
                              <MusicPage />
                            </Suspense>
                          </ShortcutScope>
                        </div>
                      )}
                      {!fullWorkspace && <FloatingTimer />}
                    </div>
                    <PreferencesHost music={music || musicOverlay} />
                    <ConfirmDialog />

                    <PresentationNavigationGuard />

                    <TimerProjectionBridge />
                    <MediaProjectionBridge onHhcAccessRevoked={handleHhcProjectionAccessRevoked} />
                    <LanRemoteBridge />
                  </ConfirmDialogProvider>
                </ContextMenuProvider>
              </CameraSessionProvider>
            </MusicEngineProvider>
          </ProjectionProvider>
        </TimerEngineProvider>
      </ShortcutScopeProvider>
    </AppInitContext.Provider>
  )
}
