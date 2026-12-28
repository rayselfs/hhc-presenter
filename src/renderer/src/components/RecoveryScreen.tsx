import { useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  code: 'startup' | 'page' | 'module' | 'notFound'
  onRetry: () => void | Promise<void>
  onReturn?: () => void | Promise<void>
}

export default function RecoveryScreen({ code, onRetry, onReturn }: Props): React.JSX.Element {
  const { t } = useTranslation()
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const diagnostic = `HHC Presenter · ${code} · ${navigator.onLine ? 'online' : 'offline'}`
  const recover = async (action: Props['onRetry']): Promise<void> => {
    setBusy(true)
    try {
      await action()
    } catch {
      setFeedback(t('presentationWorkspace.saveFailed'))
    } finally {
      setBusy(false)
    }
  }
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(diagnostic)
      setFeedback(t('error.copied'))
    } catch {
      setFeedback(t('error.copyManually'))
    }
  }
  const button = 'rounded border border-separator px-3 py-2 text-sm hover:bg-surface-secondary'
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-8 text-foreground">
      <h1 className="text-2xl font-bold text-danger">{t('error.pageError')}</h1>
      <p>{t(navigator.onLine ? `error.${code}` : 'error.offline')}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => void recover(onRetry)}
        >
          {t('error.tryAgain')}
        </button>
        {onReturn && (
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => void recover(onReturn)}
          >
            {t('error.back')}
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <code className="select-text text-sm">{diagnostic}</code>
        <button type="button" className={button} onClick={() => void copy()}>
          {t('error.copy')}
        </button>
      </div>
      <p role="status">{feedback}</p>
    </div>
  )
}
