import { useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useTimerStore } from '@renderer/stores/timer'
import { useProjection } from '@renderer/contexts/ProjectionContext'
import { isTimerRoute, isFilesRoute } from '@renderer/lib/routes'
import TimerRing from '@renderer/components/Control/Timer/TimerRing'

function formatMMSS(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return (
    Math.floor(s / 60)
      .toString()
      .padStart(2, '0') +
    ':' +
    (s % 60).toString().padStart(2, '0')
  )
}

export default function FloatingTimer(): React.JSX.Element | null {
  const location = useLocation()
  const navigate = useNavigate()
  const { t } = useTranslation()
  const { activeOwner, isProjectionOpen } = useProjection()
  const status = useTimerStore((s) => s.status)
  const progress = useTimerStore((s) => s.progress)
  const remainingSeconds = useTimerStore((s) => s.remainingSeconds)

  const timer = useRef<HTMLDivElement>(null)
  const route = location.pathname
  const fabLabel = t('fileExplorer.fab.label', 'New')
  useLayoutEffect(() => {
    const el = timer.current
    const main = document.querySelector('main')
    if (!el || !main) return
    const files = isFilesRoute(route)
    if (!files && route !== '/camera' && route !== '/bible') return

    const place = (): void => {
      const controls = files
        ? main.querySelectorAll(`[aria-label="${CSS.escape(fabLabel)}"]`)
        : main.querySelectorAll(
            route === '/camera'
              ? 'button, input, [role="group"]'
              : 'section button, section [role="switch"]'
          )
      const boxes = Array.from(controls, (node) => node.getBoundingClientRect()).filter(
        (rect) => rect.width
      )
      const { innerWidth, innerHeight } = window
      // Leave room for the hover scale and the menu that opens above the file button.
      const bottom = files && boxes.length ? 12 : 16
      const size = el.offsetWidth
      const gap = 12
      for (let y = bottom; y < innerHeight - size - 56; y += size + gap) {
        for (let x = 16; x < innerWidth - size - main.offsetLeft; x += size + gap) {
          const right = innerWidth - x
          const base = innerHeight - y
          if (
            boxes.some(
              (r) =>
                r.left < right + gap &&
                r.right > right - size - gap &&
                r.top < base + gap &&
                r.bottom > base - size - gap
            )
          )
            continue
          el.style.right = `${x}px`
          el.style.bottom = `${y}px`
          return
        }
      }
    }
    place()
    const observer = new MutationObserver(place)
    observer.observe(main, { childList: true, subtree: true })
    window.addEventListener('resize', place)
    main.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      main.removeEventListener('scroll', place)
      el.style.removeProperty('bottom')
      el.style.removeProperty('right')
    }
  }, [route, status, fabLabel])

  if (status !== 'running' || isTimerRoute(route)) return null

  const hint = t(
    isProjectionOpen && activeOwner !== 'timer' ? 'timer.takeover' : 'timer.floatingTimer'
  )
  return (
    <div
      ref={timer}
      role="button"
      title={hint}
      tabIndex={0}
      className="fixed bottom-4 right-4 z-40 w-25 h-25 cursor-pointer rounded-xl flex items-center justify-center hover:scale-105 transition-transform bg-surface"
      onClick={() => navigate('/timer')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') navigate('/timer')
      }}
      aria-label={hint}
    >
      <TimerRing progress={progress * 100} size={85} color="accent">
        <span className="timer-digits text-2xl font-bold">{formatMMSS(remainingSeconds)}</span>
      </TimerRing>
    </div>
  )
}
