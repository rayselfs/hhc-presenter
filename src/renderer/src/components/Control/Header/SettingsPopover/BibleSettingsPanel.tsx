import { useTranslation } from 'react-i18next'
import { Slider } from '@heroui/react/slider'
import { Label } from '@heroui/react/label'
import { Select } from '@heroui/react/select'
import { ListBox } from '@heroui/react/list-box'
import { useBibleSettingsStore } from '@renderer/stores/bible-settings'
import { BUILT_IN_BIBLE_PROJECTION_TEMPLATES } from '@renderer/lib/bible-projection-templates'

export default function BibleSettingsPanel(): React.JSX.Element {
  const { t } = useTranslation()
  const fontSize = useBibleSettingsStore((s) => s.fontSize)
  const setFontSize = useBibleSettingsStore((s) => s.setFontSize)
  const scriptureTemplateId = useBibleSettingsStore((s) => s.scriptureTemplateId)
  const setScriptureTemplateId = useBibleSettingsStore((s) => s.setScriptureTemplateId)

  return (
    <div className="space-y-3">
      <Select
        variant="secondary"
        value={scriptureTemplateId}
        onChange={(key) => setScriptureTemplateId(String(key))}
        aria-label={t('bible.settings.template')}
      >
        <Label>{t('bible.settings.template')}</Label>
        <Select.Trigger className="rounded-full pl-5">
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {BUILT_IN_BIBLE_PROJECTION_TEMPLATES.map((template) => (
              <ListBox.Item
                key={template.id}
                id={template.id}
                textValue={template.name}
                className="data-[hovered=true]:bg-accent data-[hovered=true]:text-accent-foreground"
              >
                {template.name}
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>

      <Slider
        defaultValue={fontSize}
        minValue={20}
        maxValue={150}
        step={1}
        onChange={(value) => {
          if (typeof value === 'number') {
            setFontSize(value)
          }
        }}
        className="w-full"
      >
        <Label>{t('bible.settings.fontSize')}</Label>
        <Slider.Output className="text-sm text-muted-fg" />
        <Slider.Track className="mt-3 h-2 rounded-full bg-surface-secondary">
          <Slider.Fill className="bg-accent" />
          <Slider.Thumb className="size-4 rounded-full bg-accent" />
        </Slider.Track>
      </Slider>
    </div>
  )
}
