import { useCallback, useEffect, useRef, useState } from 'react'
import { Mic, SlidersHorizontal, Check } from 'lucide-react'
import { EVENTS } from '@renderer/config/events'
import { useTranslation } from 'react-i18next'
import { useBibleSettingsStore } from '@renderer/stores/bible-settings'
import { useBibleStore } from '@renderer/stores/bible'
import { useSettingsStore } from '@renderer/stores/settings'
import { OpenAITranscription } from '@renderer/lib/openai-transcription'
import { VerseCandidates } from '@renderer/lib/verse-candidates'
import { hasSpeechKey } from '@renderer/lib/openai-key'

type Candidate = NonNullable<ReturnType<VerseCandidates['accept']>>
export default function SpeechRecognitionCard(): React.JSX.Element {
  const { t } = useTranslation()
  const version = useBibleSettingsStore((s) => s.selectedVersionId)
  const contentReady = useBibleStore((s) => Boolean(s.content.get(version)?.length))
  const loading = useBibleStore((s) => s.isLoading)
  const passage = useBibleStore((s) => s.currentPassage)
  const limit = useBibleSettingsStore((s) => s.speechMaxSessionSec)
  const speech = useSettingsStore((s) => s.speech)
  const session = useRef<OpenAITranscription | null>(null)
  const [status, setStatus] = useState<'idle' | 'preparing' | 'listening' | 'finishing'>('idle')
  const [error, setError] = useState('')
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const stop = useCallback(() => {
    const active = session.current
    session.current = null
    active?.close()
    setStatus('idle')
  }, [])
  useEffect(() => {
    setCandidates([])
    setError('')
    return stop
  }, [version, speech, stop])
  useEffect(() => {
    const offline = (): void => {
      if (session.current) {
        stop()
        setError(t('localSpeech.failed'))
      }
    }
    const keyChanged = (): void => {
      stop()
      setError('')
    }
    window.addEventListener('offline', offline)
    window.addEventListener('speech-key-changed', keyChanged)
    return () => {
      window.removeEventListener('offline', offline)
      window.removeEventListener('speech-key-changed', keyChanged)
    }
  }, [stop, t])
  useEffect(() => {
    if (status !== 'listening' || limit <= 0) return
    const timer = setTimeout(() => {
      stop()
      setError(t('localSpeech.deadlineReached'))
    }, limit * 1000)
    return () => clearTimeout(timer)
  }, [status, limit, stop, t])
  const start = async (): Promise<void> => {
    if (session.current || !contentReady) return
    setError('')
    const resolver = new VerseCandidates()
    const active = new OpenAITranscription({
      language: speech.recognitionLanguage,
      deviceId: speech.microphoneId,
      onText: (text) => {
        if (
          session.current !== active ||
          useBibleSettingsStore.getState().selectedVersionId !== version
        )
          return
        const results = resolver.acceptTurn(
          text,
          useBibleStore.getState().content.get(version) ?? []
        )
        if (results.length) setCandidates((prev) => [...results, ...prev].slice(0, 100))
      },
      onDisconnect: () => {
        if (session.current === active) {
          stop()
          setError(t('localSpeech.failed'))
        }
      }
    })
    session.current = active
    setStatus('preparing')
    try {
      if (!(await hasSpeechKey())) throw new Error('credential')
      if (session.current !== active) return
      await active.start()
      if (session.current !== active) return
      setStatus('listening')
    } catch (reason) {
      if (session.current === active) {
        stop()
        const message = reason instanceof Error ? reason.message : ''
        const http = /^(token|connection) HTTP ([1-5][0-9]{2})$/.exec(message)
        if (http)
          setError(
            t(http[1] === 'token' ? 'localSpeech.tokenHttp' : 'localSpeech.connectionHttp', {
              status: http[2]
            })
          )
        else if (
          reason instanceof DOMException &&
          ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError'].includes(
            reason.name
          )
        )
          setError(t('localSpeech.microphoneFailed'))
        else if (message === 'credential') setError(t('localSpeech.missingKey'))
        else if (message === 'tokenFailed' || message === 'insufficientQuota')
          setError(t(`localSpeech.${message}`))
        else setError(t('localSpeech.failed'))
      }
    }
  }
  const finish = async (): Promise<void> => {
    const active = session.current
    if (status !== 'listening' || !active) {
      stop()
      return
    }
    setStatus('finishing')
    try {
      await active.finish()
    } finally {
      if (session.current === active) stop()
    }
  }
  const listening = status === 'listening'
  const enabled = listening || status === 'preparing'
  const unavailable = !contentReady && status === 'idle'
  const statusText =
    error ||
    (unavailable
      ? t(loading ? 'localSpeech.loadingBible' : 'bible.preview.noContent')
      : t(`localSpeech.${status}`))
  return (
    <section className="flex min-h-0 max-h-full flex-col overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="flex shrink-0 items-center gap-3 p-3">
        <Mic
          aria-hidden="true"
          className={listening ? 'size-5 shrink-0 text-accent' : 'size-5 shrink-0 text-muted'}
        />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{t('localSpeech.listenLabel')}</h2>
          <p role="status" className={error ? 'text-xs text-danger' : 'text-xs text-muted'}>
            {statusText}
          </p>
        </div>
        {error && contentReady && status === 'idle' && (
          <button
            type="button"
            className="min-h-8 min-w-6 rounded-lg px-2 text-sm font-medium text-foreground underline hover:bg-default focus-visible:outline-2 focus-visible:outline-accent"
            onClick={() => void start()}
          >
            {t('localSpeech.retrySpeech')}
          </button>
        )}
        <button
          type="button"
          aria-label={t('localSpeech.settings')}
          title={t('localSpeech.settings')}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-default"
          onClick={() => window.dispatchEvent(new Event(EVENTS.OPEN_BIBLE_PREFERENCES))}
        >
          <SlidersHorizontal aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          role="switch"
          aria-label={t('localSpeech.listenLabel')}
          aria-checked={enabled}
          disabled={unavailable || status === 'finishing'}
          onClick={() => void (enabled ? finish() : start())}
          className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full border px-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 ${enabled ? 'border-accent bg-accent' : 'border-border bg-default'}`}
        >
          <span
            aria-hidden="true"
            className={`size-5 rounded-full shadow-sm transition-transform ${enabled ? 'translate-x-5 bg-accent-foreground' : 'translate-x-0 bg-foreground'}`}
          />
        </button>
      </div>
      {(enabled || candidates.length > 0) && (
        <div className="min-h-0 overflow-y-auto border-t border-border p-2">
          {candidates.length === 0 && (
            <p className="px-2 py-3 text-sm text-muted">{t('localSpeech.waiting')}</p>
          )}
          {candidates.map((c, i) => {
            const selected =
              passage?.bookNumber === c.bookNumber &&
              passage.chapter === c.chapter &&
              passage.verse === c.verse &&
              (passage.endVerse ?? passage.verse) === c.endVerse
            return (
              <button
                type="button"
                key={i + '-' + c.bookNumber + '-' + c.chapter + '-' + c.verse}
                aria-current={selected || undefined}
                title={t('localSpeech.preview')}
                className={`block w-full rounded-lg px-3 py-2 text-left hover:bg-default focus-visible:outline-2 focus-visible:outline-accent ${selected ? 'bg-accent-soft' : ''}`}
                onClick={() =>
                  useBibleStore.getState().navigateTo({
                    bookNumber: c.bookNumber,
                    chapter: c.chapter,
                    verse: c.verse,
                    endVerse: c.endVerse
                  })
                }
              >
                <span className="flex items-center gap-2 text-sm font-semibold">
                  {c.wholeChapter
                    ? t(
                        c.bookNumber === 19 ? 'localSpeech.wholePsalm' : 'localSpeech.wholeChapter',
                        { book: c.bookName, chapter: c.chapter }
                      )
                    : `${c.bookName} ${c.chapter}:${c.verse}`}
                  {c.endVerse !== c.verse && '–' + c.endVerse}
                  {selected && <Check aria-hidden="true" className="size-4 text-accent" />}
                </span>
                <span className="line-clamp-2 text-sm text-muted">{c.text}</span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
