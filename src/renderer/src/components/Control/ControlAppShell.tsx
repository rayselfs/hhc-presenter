import { useRef } from 'react'
import { RecoveryRoute } from '@renderer/lib/recovery-route'
import { MediaImportStatus } from './FileExplorer/MediaImportStatus'
import { Outlet, useLocation } from 'react-router-dom'
import { PresentationSessionRegistryProvider } from '@renderer/contexts/PresentationSessionRegistryContext'
import { PresentationCloseDecisionProvider } from '@renderer/contexts/PresentationCloseDecisionContext'
import PresentationElectronCloseBridge from '@renderer/contexts/PresentationElectronCloseBridge'
import PresentationCloseDecisionDialog from './Header/PresentationCloseDecisionDialog'

export default function ControlAppShell(): React.JSX.Element {
  const { pathname } = useLocation()
  const lastSafe = useRef<string[]>([])
  return (
    <PresentationSessionRegistryProvider>
      <PresentationCloseDecisionProvider>
        <MediaImportStatus pathname={pathname} />
        <RecoveryRoute.Provider value={lastSafe}>
          <Outlet />
        </RecoveryRoute.Provider>
        <PresentationCloseDecisionDialog />
        <PresentationElectronCloseBridge />
      </PresentationCloseDecisionProvider>
    </PresentationSessionRegistryProvider>
  )
}
