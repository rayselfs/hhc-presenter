import { useContext } from 'react'
import { useRouteError, isRouteErrorResponse, useLocation, useNavigate } from 'react-router-dom'
import { usePresentationSessionRegistry } from '@renderer/contexts/PresentationSessionRegistryContext'
import { retryFailedPages } from '@renderer/lib/lazy-page'
import { RecoveryRoute } from '@renderer/lib/recovery-route'
import RecoveryScreen from './RecoveryScreen'

export default function RouteError(): React.JSX.Element {
  const error = useRouteError()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const sessions = usePresentationSessionRegistry()
  const lastSafe = useContext(RecoveryRoute)
  const code =
    isRouteErrorResponse(error) && error.status === 404
      ? 'notFound'
      : error instanceof Error && /dynamic.*import|module script|loading chunk/i.test(error.message)
        ? 'module'
        : 'page'
  const recover = async (retry: boolean): Promise<void> => {
    await (sessions.checkpointAll?.() ?? sessions.flushAll())
    const safe =
      lastSafe.current.find((route) => route !== pathname) ??
      (pathname === '/files' ? '/bible' : '/files')
    retryFailedPages()
    await navigate(retry ? pathname : safe, { replace: true })
  }
  return (
    <RecoveryScreen code={code} onRetry={() => recover(true)} onReturn={() => recover(false)} />
  )
}
