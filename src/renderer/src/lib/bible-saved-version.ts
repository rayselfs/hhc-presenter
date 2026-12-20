import { useBibleStore } from '@renderer/stores/bible'
import { useBibleSettingsStore } from '@renderer/stores/bible-settings'
import { switchVersionIndex } from './bible-search'

// Older entries without an edition follow the operator's current selection.
export function selectSavedBibleVersion(id: number): number | undefined {
  const { selectedVersionId, setSelectedVersionId } = useBibleSettingsStore.getState()
  const target = id > 0 ? id : selectedVersionId
  const { versions, content } = useBibleStore.getState()
  const version = versions.find((candidate) => candidate.id === target)
  if (!version) return undefined
  if (target !== selectedVersionId) {
    const books = content.get(target)
    if (!books?.length) return undefined
    setSelectedVersionId(target)
    void switchVersionIndex(target, version, books)
  }
  return target
}
