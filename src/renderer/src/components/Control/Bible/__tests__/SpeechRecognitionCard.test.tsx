import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import '@renderer/i18n'
import { BiblePreview } from '../BiblePreview'
import SpeechRecognitionCard from '../SpeechRecognitionCard'
import { useBibleSettingsStore } from '@renderer/stores/bible-settings'
import { useBibleStore } from '@renderer/stores/bible'
const audio = vi.hoisted(() => ({
  emit: (_text: string): void => {},
  start: vi.fn().mockResolvedValue(undefined)
}))
const projection = vi.hoisted(() => ({ startProjection: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@renderer/contexts/ProjectionContext', () => ({ useProjection: () => projection }))
vi.mock('@renderer/lib/openai-key', () => ({ hasSpeechKey: async () => true }))
vi.mock('@renderer/lib/openai-transcription', () => ({
  OpenAITranscription: class {
    constructor(options: { onText: (text: string) => void }) {
      audio.emit = options.onText
    }
    start = audio.start
    close = vi.fn()
  }
}))
it('leaves Bible retries to the preview and reconnects speech only on request', async () => {
  useBibleSettingsStore.setState({ selectedVersionId: 1 })
  useBibleStore.setState({ content: new Map(), isLoading: false })
  audio.start.mockClear()
  render(<SpeechRecognitionCard />)
  expect(screen.getByRole('switch')).toBeDisabled()
  expect(screen.queryByRole('button', { name: /Retry|Reload|Reconnect/ })).toBeNull()
  act(() =>
    useBibleStore.setState({
      content: new Map([
        [1, [{ number: 19, name: 'Psalms', abbreviation: 'Ps', code: 'psa', chapters: [] }]]
      ])
    })
  )
  audio.start.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
  fireEvent.click(screen.getByRole('switch'))
  const retry = await screen.findByRole('button', { name: 'Reconnect speech' })
  expect(audio.start).toHaveBeenCalledTimes(1)
  fireEvent.click(retry)
  await waitFor(() => expect(audio.start).toHaveBeenCalledTimes(2))
  expect(screen.queryByRole('button', { name: 'Reconnect speech' })).toBeNull()
})

it('offers a chapter then a specific verse and only navigates after selection', async () => {
  useBibleSettingsStore.setState({ selectedVersionId: 1 })
  const initial = { bookNumber: 19, chapter: 23, verse: 1 }
  useBibleStore.setState({
    currentPassage: initial,
    content: new Map([
      [
        1,
        [
          {
            number: 43,
            name: '約翰福音',
            abbreviation: '約',
            code: 'John',
            chapters: [
              {
                number: 3,
                verses: [
                  { id: 1, number: 16, text: '測試節文' },
                  { id: 2, number: 17, text: '下一節' }
                ]
              }
            ]
          }
        ]
      ]
    ])
  })
  render(
    <>
      <SpeechRecognitionCard />
      <BiblePreview
        onSelectPassage={vi.fn()}
        selectedVerseIndex={0}
        onSelectedVerseIndexChange={vi.fn()}
        onContextMenu={vi.fn()}
        scrollBehaviorRef={{ current: 'instant' }}
        projectedPassage={initial}
        onProjected={vi.fn()}
      />
    </>
  )
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/listening|聆聽/i))
  act(() => audio.emit('約翰福音第三章'))
  expect(screen.getByRole('button', { name: /約翰福音 3.*測試節文/ })).toBeInTheDocument()
  expect(useBibleStore.getState().currentPassage).toEqual(initial)
  expect(projection.startProjection).not.toHaveBeenCalled()
  act(() => audio.emit('第十六至十七節'))
  const candidate = screen.getByRole('button', { name: /3:16–17/ })
  expect(candidate).toHaveTextContent('測試節文 下一節')
  expect(useBibleStore.getState().currentPassage).toEqual(initial)
  fireEvent.click(candidate)
  expect(useBibleStore.getState().currentPassage).toEqual({
    bookNumber: 43,
    chapter: 3,
    verse: 16,
    endVerse: 17
  })
  expect(projection.startProjection).not.toHaveBeenCalled()
  const previewVerse = screen.getByRole('button', { name: /^17\s*下一節$/ })
  act(() => audio.emit('約翰福音第三章第十六節'))
  expect(useBibleStore.getState().currentPassage?.endVerse).toBe(17)
  expect(projection.startProjection).not.toHaveBeenCalled()
  fireEvent.click(previewVerse)
  expect(projection.startProjection).toHaveBeenCalledExactlyOnceWith('bible', [
    ['bible:settings', expect.any(Object)],
    ['bible:chapter', expect.objectContaining({ bookNumber: 43, chapter: 3, currentVerse: 17 })]
  ])
})

it('opens the named psalm at the beginning only when selected', async () => {
  projection.startProjection.mockClear()
  const initial = { bookNumber: 19, chapter: 23, verse: 1 }
  useBibleSettingsStore.setState({ selectedVersionId: 1 })
  useBibleStore.setState({
    currentPassage: initial,
    content: new Map([
      [
        1,
        [
          {
            number: 19,
            name: '詩篇',
            abbreviation: '詩',
            code: 'psa',
            chapters: [{ number: 27, verses: [{ id: 1, number: 1, text: 'Opening verse' }] }]
          }
        ]
      ]
    ])
  })
  render(<SpeechRecognitionCard />)
  fireEvent.click(screen.getByRole('switch'))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/listening|聆聽/i))
  act(() => audio.emit('詩篇二十七篇'))
  const candidate = screen.getByRole('button', { name: /詩篇 27.*Opening verse/ })
  expect(candidate).not.toHaveTextContent('27:1')
  expect(useBibleStore.getState().currentPassage).toEqual(initial)
  fireEvent.click(candidate)
  expect(useBibleStore.getState().currentPassage).toMatchObject({
    bookNumber: 19,
    chapter: 27,
    verse: 1
  })
  expect(projection.startProjection).not.toHaveBeenCalled()
})
