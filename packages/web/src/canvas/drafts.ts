import type { QueryClient } from '@tanstack/react-query'
import { BowerbirdApiError } from '@bowerbird/schema'
import { api } from '../lib/api'
import { t } from '../lib/i18n'
import { qk } from '../lib/keys'
import { confirm, promptNames } from '../overlays/dialogs'
import { toastError } from '../overlays/toast'

// Serialize sidebar operations with autosaves, including writes flushed when switching routes.
export const savingDrafts = new Map<string, Promise<void>>()
export const openDrafts = new Map<string, {
  title: string
  rename(title: string): void
  deleting(value: boolean): void
  removed(): void
}>()

type Draft = { id: string; title: string }

export async function enqueueDraftWrite(key: string, write: () => Promise<void>) {
  const next = (savingDrafts.get(key) ?? Promise.resolve()).then(write).catch(toastError)
  savingDrafts.set(key, next)
  await next
  if (savingDrafts.get(key) === next) savingDrafts.delete(key)
}

export async function renameDraft(qc: QueryClient, lib: string, draft: Draft) {
  const key = JSON.stringify([lib, draft.id])
  const title = openDrafts.get(key)?.title ?? draft.title
  const result = await promptNames({
    title: t('canvas.rename'), fields: [{ label: t('canvas.name'), value: title }],
    okLabel: t('canvas.rename'), validate: ([name]) => name?.trim() ? null : t('smart.errEmpty')
  })
  const name = result?.[0]?.trim()
  if (!name || name === title) return
  const open = openDrafts.get(key)
  if (open) return open.rename(name)
  await enqueueDraftWrite(key, async () => {
    const { workspace } = await api.canvases.get(lib, draft.id)
    if (!workspace) throw new Error(t('detail.loadFailed'))
    await api.canvases.put(lib, draft.id, { ...workspace, title: name })
    void qc.invalidateQueries({ queryKey: qk.canvases(lib) })
  })
}

export async function deleteDraft(qc: QueryClient, lib: string, draft: Draft) {
  const key = JSON.stringify([lib, draft.id])
  const name = openDrafts.get(key)?.title ?? draft.title
  if (!await confirm({ title: t('canvas.deleteTitle', { name }), body: t('canvas.deleteBoardHint'),
    confirmLabel: t('canvas.deleteBoard'), danger: true })) return
  // Cancel pending edits before waiting for writes already in flight, so unmount cannot recreate it.
  openDrafts.get(key)?.deleting(true)
  await enqueueDraftWrite(key, async () => {
    try {
      await api.canvases.remove(lib, draft.id)
    } catch (error) {
      if (!(error instanceof BowerbirdApiError && error.status === 404)) {
        openDrafts.get(key)?.deleting(false)
        throw error
      }
    }
    void qc.invalidateQueries({ queryKey: qk.canvases(lib) })
    openDrafts.get(key)?.removed()
  })
}
