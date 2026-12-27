import { useEffect, useState } from 'react'
import type { TimerPreset } from '@shared/types/timer'
import { useTranslation } from 'react-i18next'
import { Button } from '@heroui/react/button'
import { Plus } from 'lucide-react'
import { useTimerStore } from '@renderer/stores/timer'

function formatDurationLabel(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

interface PresetChipsProps {
  className?: string
}

export default function PresetChips({ className }: PresetChipsProps): React.JSX.Element {
  const { t } = useTranslation()
  const presets = useTimerStore((s) => s.presets)
  const totalDuration = useTimerStore((s) => s.totalDuration)
  const status = useTimerStore((s) => s.status)
  const applyPreset = useTimerStore((s) => s.applyPreset)
  const removePreset = useTimerStore((s) => s.removePreset)
  const addPreset = useTimerStore((s) => s.addPreset)

  const [removed, setRemoved] = useState<{ preset: TimerPreset; index: number }[]>([])
  useEffect(() => {
    if (!removed.length) return
    const timeout = window.setTimeout(() => setRemoved([]), 7000)
    return () => window.clearTimeout(timeout)
  }, [removed])

  const isRunning = status !== 'stopped'
  const hasDuplicate = presets.some((p) => p.durationSeconds === totalDuration)

  const handleAdd = (): void => {
    if (hasDuplicate) return
    const name = formatDurationLabel(totalDuration)
    addPreset(name, totalDuration)
  }

  const handleContextMenu = (e: React.MouseEvent, presetId: string): void => {
    e.preventDefault()
    if (isRunning) return
    const index = presets.findIndex((p) => p.id === presetId)
    setRemoved([...removed, { preset: presets[index], index }])
    removePreset(presetId)
  }

  const last = removed.at(-1)
  const undo = (): void => {
    if (!last) return
    if (!presets.some((p) => p.durationSeconds === last.preset.durationSeconds)) {
      const restored = [...presets]
      restored.splice(last.index, 0, last.preset)
      useTimerStore.setState({ presets: restored })
    }
    setRemoved(removed.slice(0, -1))
  }

  return (
    <div className={className}>
      <div className="flex flex-wrap gap-3 lg:w-18 lg:flex-col">
        {presets.map((preset) => (
          <Button
            key={preset.id}
            size="lg"
            variant="tertiary"
            isDisabled={isRunning}
            className="rounded-full w-18"
            aria-label={preset.name}
            onPress={() => !isRunning && applyPreset(preset.id)}
            onContextMenu={(e: React.MouseEvent) => handleContextMenu(e, preset.id)}
          >
            {preset.name}
          </Button>
        ))}
        <Button
          size="lg"
          variant="outline"
          className="rounded-full w-18"
          onPress={handleAdd}
          isDisabled={isRunning || hasDuplicate}
          aria-label={t('timer.addPreset')}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      {last && (
        <div role="status" className="mt-2 text-center text-xs lg:w-18">
          <span>{t('timer.presetRemoved', { time: last.preset.name })}</span>
          <Button size="sm" variant="outline" className="mx-1 mt-1" onPress={undo}>
            {t('presentationWorkspace.undo')}
          </Button>
        </div>
      )}
    </div>
  )
}
