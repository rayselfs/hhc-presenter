import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Tooltip } from '@heroui/react/tooltip'
import { Button } from '@heroui/react/button'
import { useTimerStore } from '@renderer/stores/timer'

const ADJUSTMENTS = [10, 30, 60]

interface TimeAdjustmentProps {
  className?: string
}

export default function TimeAdjustment({ className }: TimeAdjustmentProps): React.JSX.Element {
  const { t } = useTranslation()
  const units = useId()
  const remainingSeconds = useTimerStore((s) => s.remainingSeconds)
  const addTime = useTimerStore((s) => s.addTime)
  const removeTime = useTimerStore((s) => s.removeTime)

  return (
    <div className={className}>
      <span id={units} className="sr-only">
        {t('timer.reminder.seconds')}
      </span>
      <div className="flex items-center gap-2 justify-center mb-3">
        {ADJUSTMENTS.map((seconds) => (
          <Tooltip closeDelay={0} delay={400} key={`remove-${seconds}`}>
            <Button
              className="bg-warning hover:brightness-105 hover:shadow-md text-zinc-950 dark:text-white w-16 px-1 whitespace-nowrap"
              isDisabled={remainingSeconds <= seconds}
              onPress={() => removeTime(seconds)}
              aria-describedby={units}
              aria-label={t('timer.removeTime', { seconds })}
            >
              {t('timer.removeTime', { seconds })}
            </Button>
            <Tooltip.Content>{t('timer.subtractSeconds', { seconds })}</Tooltip.Content>
          </Tooltip>
        ))}
      </div>
      <div className="flex items-center gap-2 justify-center">
        {ADJUSTMENTS.map((seconds) => (
          <Tooltip closeDelay={0} delay={400} key={`add-${seconds}`}>
            <Button
              className="bg-control-accent hover:brightness-95 text-white w-16 px-1 whitespace-nowrap"
              onPress={() => addTime(seconds)}
              aria-describedby={units}
              aria-label={t('timer.addTime', { seconds })}
            >
              {t('timer.addTime', { seconds })}
            </Button>
            <Tooltip.Content>{t('timer.plusSeconds', { seconds })}</Tooltip.Content>
          </Tooltip>
        ))}
      </div>
    </div>
  )
}
