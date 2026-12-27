import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@heroui/react/button'
import { Input } from '@heroui/react/input'
import { Label } from '@heroui/react/label'
import { Modal } from '@heroui/react/modal'
import { TextField } from '@heroui/react/textfield'
import { Trash2 } from 'lucide-react'
import type { FolderRecord } from '@shared/types/folder'
import type { PersonalFolderGrant } from '@shared/personal-cloud'
import type { PresenterAccountLabel } from '@shared/hhc-auth'
import type { HhcLineCloudAuth } from '@renderer/lib/cloud-provider'
import { openFileExplorerDB } from '@renderer/lib/file-explorer-db'
import { createPersonalCloudProvider } from '@renderer/lib/personal-cloud-provider'
import {
  resolvePersonalAccountLabels,
  resolvePersonalShareTarget
} from '@renderer/lib/personal-share-account'
import { useTranslation } from 'react-i18next'

interface ShareFolderProps {
  folder: FolderRecord | null
  auth: HhcLineCloudAuth
  onClose(): void
}

export function ShareFolderDialog(props: ShareFolderProps): React.JSX.Element | null {
  const { auth, folder } = props
  if (!folder?.personalOwnerId || folder.personalOwnerId !== auth.getSession()?.userId) return null
  return (
    <ShareFolderForm
      key={JSON.stringify([folder.id, folder.personalOwnerId, auth.getAuthGeneration?.()])}
      {...props}
      folder={folder}
    />
  )
}

function ShareFolderForm({
  folder,
  auth,
  onClose
}: ShareFolderProps & { folder: FolderRecord }): React.JSX.Element {
  const { t } = useTranslation()
  const lookup = useRef(0)
  const [lookingUp, setLookingUp] = useState(false)
  const [remoteId, setRemoteId] = useState<string>()
  const [email, setEmail] = useState('')
  const [target, setTarget] = useState<PresenterAccountLabel | null>(null)
  const [shares, setShares] = useState<PersonalFolderGrant[]>([])
  const [labels, setLabels] = useState<Record<string, PresenterAccountLabel>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ownerId = folder.personalOwnerId!
  const generation = auth.getAuthGeneration?.()
  const api = useMemo(() => createPersonalCloudProvider(auth, ownerId), [auth, ownerId])

  const readRemoteId = useCallback(async (): Promise<string | undefined> => {
    const db = await openFileExplorerDB()
    const tx = db.transaction(['personal-sync-nodes', 'folder-records'])
    const [node, current] = await Promise.all([
      tx.objectStore('personal-sync-nodes').get(folder.id),
      tx.objectStore('folder-records').get(folder.id)
    ])
    if (
      auth.getSession()?.userId !== ownerId ||
      auth.getAuthGeneration?.() !== generation ||
      !current ||
      current.personalOwnerId !== ownerId ||
      current.deletedAt ||
      current.name !== folder.name ||
      (node && (node.ownerId !== ownerId || node.kind !== 'folder' || node.remoteHead?.purged))
    ) {
      throw new Error('Personal folder unavailable')
    }
    return node?.remoteRevision ? node.remoteId : undefined
  }, [auth, folder.id, folder.name, generation, ownerId])

  useEffect(() => {
    let active = true
    void readRemoteId()
      .then(async (id) => {
        if (!active) return
        if (!id) {
          setError(t('personalShare.pending'))
          return
        }
        const next = await api.listFolderShares(id)
        if (!active) return
        setRemoteId(id)
        setShares(next)
        if (!next.length) return
        const accounts = await resolvePersonalAccountLabels(
          auth,
          next.map((share) => share.granteeUserId)
        )
        if (active)
          setLabels(Object.fromEntries(accounts.map((account) => [account.userId, account])))
      })
      .catch(() => active && setError(t('personalShare.failed')))
    return () => {
      active = false
    }
  }, [api, auth, readRemoteId, t])

  const resolve = async (): Promise<void> => {
    const request = ++lookup.current
    setLookingUp(true)
    setError('')
    setTarget(null)
    try {
      const account = await resolvePersonalShareTarget(auth, email.trim())
      if (
        request === lookup.current &&
        auth.getSession()?.userId === ownerId &&
        auth.getAuthGeneration?.() === generation
      )
        setTarget(account)
    } catch (reason) {
      if (request !== lookup.current) return
      setError(
        reason && typeof reason === 'object' && 'status' in reason && reason.status === 404
          ? t('personalShare.notFound')
          : t('personalShare.failed')
      )
    } finally {
      if (request === lookup.current) setLookingUp(false)
    }
  }

  const share = async (): Promise<void> => {
    if (!target || !remoteId || busy) return
    setBusy(true)
    setError('')
    try {
      if ((await readRemoteId()) !== remoteId) throw new Error('Folder changed')
      const grant = await api.createFolderShare(remoteId, target.userId)
      setShares((current) => [...current.filter((item) => item.id !== grant.id), grant])
      setLabels((current) => ({ ...current, [target.userId]: target }))
      setEmail('')
      setTarget(null)
    } catch {
      setError(t('personalShare.failed'))
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (grant: PersonalFolderGrant): Promise<void> => {
    setBusy(true)
    try {
      if (
        !remoteId ||
        grant.folderItemId !== remoteId ||
        grant.ownerUserId !== ownerId ||
        (await readRemoteId()) !== remoteId
      )
        throw new Error('Folder changed')
      await api.revokeFolderShare(remoteId, grant.id)
      setShares((current) => current.filter((item) => item.id !== grant.id))
    } catch {
      setError(t('personalShare.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal>
      <Modal.Backdrop isOpen onOpenChange={onClose} isDismissable>
        <Modal.Container size="sm">
          <Modal.Dialog>
            <Modal.Header>
              <Modal.Heading>{t('personalShare.title', { name: folder.name })}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-4">
              <div className="flex items-end gap-2">
                <TextField
                  value={email}
                  isDisabled={busy || !remoteId}
                  onChange={(value) => {
                    lookup.current++
                    setEmail(value)
                    setTarget(null)
                    setLookingUp(false)
                    setError('')
                  }}
                  className="flex-1"
                >
                  <Label>{t('personalShare.email')}</Label>
                  <Input type="email" variant="secondary" />
                </TextField>
                <Button
                  variant="secondary"
                  isDisabled={busy || lookingUp || !remoteId || !email.trim()}
                  onPress={() => void resolve()}
                >
                  {t('personalShare.find')}
                </Button>
              </div>
              {target && (
                <div className="flex items-center justify-between rounded-xl bg-default-100 p-3">
                  <div>
                    <div>{t('personalShare.readOnly', { name: folder.name })}</div>
                    <div>{target.displayName}</div>
                    <div className="text-sm text-muted">{target.email}</div>
                  </div>
                  <Button variant="primary" isDisabled={busy} onPress={() => void share()}>
                    {t('personalShare.confirm')}
                  </Button>
                </div>
              )}
              {error && <p className="text-sm text-danger">{error}</p>}
              {shares.map((grant) => (
                <div
                  key={grant.id}
                  className="flex items-center justify-between border-t border-default-200 pt-3"
                >
                  <span>
                    {labels[grant.granteeUserId]?.displayName ?? t('personalShare.account')}
                  </span>
                  <Button
                    isIconOnly
                    variant="tertiary"
                    aria-label={t('personalShare.revoke')}
                    isDisabled={busy}
                    onPress={() => void revoke(grant)}
                  >
                    <Trash2 size={16} />
                  </Button>
                </div>
              ))}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="tertiary" onPress={onClose}>
                {t('common.close')}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  )
}
