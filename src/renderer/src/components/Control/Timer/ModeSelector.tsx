import { Tabs } from '@heroui/react/tabs'
import { useTranslation } from 'react-i18next'
import { useTimerStore } from '@renderer/stores/timer'
import type { TimerMode } from '@shared/types/timer'
import { Timer, Menu, Clock, Watch } from 'lucide-react'

const TIMER_MODES: TimerMode[] = ['timer', 'both', 'clock', 'stopwatch']

const MODE_ICONS: Record<TimerMode, React.ReactNode> = {
  timer: <Timer size={18} />,
  both: <Menu size={18} />,
  clock: <Clock size={18} />,
  stopwatch: <Watch size={18} />
}

export default function ModeSelector(): React.JSX.Element {
  const { t } = useTranslation()
  const mode = useTimerStore((s) => s.mode)
  const setMode = useTimerStore((s) => s.setMode)

  return (
    <Tabs selectedKey={mode} onSelectionChange={(key) => setMode(key as TimerMode)}>
      <Tabs.ListContainer>
        <Tabs.List
          aria-label={t('timer.modeHint')}
          className="bg-transparent border border-border p-1 max-lg:gap-1"
        >
          {TIMER_MODES.map((m) => {
            const label = m === 'both' ? t('timer.bothLabel') : t(`timer.mode.${m}`)
            return (
              <Tabs.Tab
                key={m}
                id={m}
                data-testid={`mode-${m}`}
                aria-label={label}
                className="min-w-20 max-lg:min-w-0 max-lg:w-8 max-lg:px-0 data-[selected=true]:text-white"
              >
                {m === 'stopwatch' && <Tabs.Separator />}
                <span title={`${label} · ${t('timer.modeHint')}`} className="max-lg:hidden">
                  {t(`timer.mode.${m}`)}
                </span>
                <span
                  title={`${label} · ${t('timer.modeHint')}`}
                  aria-hidden="true"
                  className="lg:hidden"
                >
                  {MODE_ICONS[m]}
                </span>
                <Tabs.Indicator className="bg-control-accent" />
              </Tabs.Tab>
            )
          })}
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  )
}
