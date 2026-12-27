import { lazy, useContext, useEffect, type ComponentType } from 'react'
import { useLocation } from 'react-router-dom'
import { RecoveryRoute } from './recovery-route'

const failed = new Set<() => void>()

// Chromium caches rejected module URLs. Only retry a bundled page next to this module.
function failedPageUrl(error: unknown): string | undefined {
  if (!(error instanceof TypeError)) return
  const url = error.message.match(/^Failed to fetch dynamically imported module: (\S+)$/)?.[1]
  const directory = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1)
  if (!url?.startsWith(directory)) return
  const file = url.slice(directory.length)
  if (/^[A-Za-z]+Page-[\w-]+\.js(?:\?retry=\d+)?$/.test(file)) return url.split('?')[0]
  return undefined
}

export function lazyPage<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>
) {
  let retryUrl: string | undefined
  let retries = 0
  const attempt = (): ReturnType<typeof load> => {
    const promise: ReturnType<typeof load> = retryUrl
      ? import(/* @vite-ignore */ `${retryUrl}?retry=${++retries}`)
      : load()
    return promise.catch((error: unknown) => {
      failed.add(() => {
        retryUrl = failedPageUrl(error)
        Component = lazy(attempt)
      })
      throw error
    })
  }
  let Component = lazy(attempt)
  return function Page(props: Props): React.JSX.Element {
    const { pathname } = useLocation()
    const lastSafe = useContext(RecoveryRoute)
    // Suspense commits this effect only when the page actually mounted.
    useEffect(() => {
      if (['/files', '/favorites', '/trash', '/bible', '/music', '/camera'].includes(pathname))
        lastSafe.current = [
          pathname,
          ...lastSafe.current.filter((route) => route !== pathname)
        ].slice(0, 2)
    }, [lastSafe, pathname])
    return <Component {...props} />
  }
}

export function retryFailedPages(): void {
  for (const reset of failed) reset()
  failed.clear()
}
