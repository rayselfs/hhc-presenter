import { AlertDialog } from '@heroui/react/alert-dialog'
import { Button } from '@heroui/react/button'
import { useOverlayState } from '@renderer/lib/use-overlay-state'
import { useTranslation } from 'react-i18next'
import { useEffect } from 'react'
import {
  useConfirmDialogState,
  type ConfirmDialogStatus
} from '@renderer/contexts/ConfirmDialogContext'
import { ShortcutScope } from '@renderer/contexts/ShortcutScopeContext'

type AlertDialogIconStatus = 'default' | 'accent' | 'success' | 'warning' | 'danger'

type TitleKey = 'common.warning' | 'common.danger' | 'common.info'

const STATUS_TITLES: Record<ConfirmDialogStatus, TitleKey> = {
  warning: 'common.warning',
  danger: 'common.danger',
  info: 'common.info'
}

const STATUS_ALERT: Record<ConfirmDialogStatus, AlertDialogIconStatus> = {
  warning: 'warning',
  danger: 'danger',
  info: 'accent'
}

const STATUS_CONFIRM_VARIANT: Record<ConfirmDialogStatus, 'danger' | 'primary'> = {
  warning: 'danger',
  danger: 'danger',
  info: 'primary'
}

export default function ConfirmDialog(): React.JSX.Element {
  const { t } = useTranslation()
  const { pending, settle } = useConfirmDialogState()
  const state = useOverlayState()

  useEffect(() => {
    if (pending) {
      state.open()
    } else {
      state.close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending])

  useEffect(() => {
    if (!pending) return undefined
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.isComposing || event.defaultPrevented) return
      if (event.repeat) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // A focused button must keep its own action, especially Cancel.
      if (event.target instanceof Element && event.target.closest('button, summary')) return
      event.preventDefault()
      settle(true)
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [pending, settle])

  if (!pending) return <></>

  const {
    status = 'warning',
    title,
    description,
    details,
    confirmLabel,
    cancelLabel
  } = pending.options
  const resolvedTitle = title !== undefined ? title : t(STATUS_TITLES[status])
  const alertStatus = STATUS_ALERT[status]
  const confirmVariant = STATUS_CONFIRM_VARIANT[status]

  return (
    <AlertDialog.Backdrop
      isOpen={state.isOpen}
      isDismissable
      isKeyboardDismissDisabled={false}
      onOpenChange={(open) => {
        if (!open) settle(false)
      }}
    >
      <AlertDialog.Container size="sm">
        <AlertDialog.Dialog className="p-3 pl-5 pt-5">
          <AlertDialog.Header>
            <AlertDialog.Icon status={alertStatus} />
            <AlertDialog.Heading>{resolvedTitle}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <ShortcutScope name="overlay">
              <p className="whitespace-pre-line break-words text-sm">{description}</p>
              {details && (
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer">{details.label}</summary>
                  <ul className="max-h-48 overflow-auto break-words">
                    {details.items.map((name, index) => (
                      <li key={index}>{name}</li>
                    ))}
                  </ul>
                </details>
              )}
            </ShortcutScope>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="tertiary" onPress={() => settle(false)}>
              {cancelLabel ?? t('common.cancel')}
            </Button>
            <Button variant={confirmVariant} onPress={() => settle(true)}>
              {confirmLabel ?? t('common.confirm')}
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  )
}
