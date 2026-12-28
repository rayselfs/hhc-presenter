import { useEffect, useState } from 'react'
import type { BulletinProjectionView } from '@shared/bulletin-projection'
import BulletinPageView from '@renderer/components/Control/Bulletin/BulletinPageView'

export default function BulletinProjection({
  view
}: {
  view: BulletinProjectionView
}): React.JSX.Element | null {
  const [expired, setExpired] = useState<number>()
  useEffect(() => {
    const until = view.validUntil
    if (!until) return
    const timer = window.setTimeout(() => setExpired(until), Math.max(0, until - Date.now()))
    return () => window.clearTimeout(timer)
  }, [view.validUntil])
  if (view.validUntil && expired === view.validUntil) return null
  return (
    <main className="flex h-screen w-screen flex-col bg-[#fffdf7] text-[#25231e]">
      <div className="min-h-0 flex-1">
        <BulletinPageView
          audience
          page={view.page}
          layout={view.layout}
          fontScale={view.fontScale}
          highlights={view.highlights}
          position={view.position}
        />
      </div>
      <footer className="flex justify-between px-[7%] pb-2 text-sm">
        <span>{view.page.label}</span>
        <span>{view.traceCode}</span>
      </footer>
    </main>
  )
}
