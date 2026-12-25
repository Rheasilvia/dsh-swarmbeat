import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
  findCatalogModel,
  IDLE_SWARM_SETTINGS_CATALOG,
  type SwarmSettingsCatalogState,
} from './executor-catalog.ts'
import {
  buildSettingsMutationOps,
  createDraftFromValues,
  draftMatchesBase,
  hasAnyUserOverride,
  resolveBaseSettingsValues,
  validateSettingsDraft,
  type SwarmSettingsDraft,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsMutationOp,
  type SwarmSettingsValidationErrors,
} from './settings-draft.ts'
import { usePopoverFocusDismiss } from './usePopoverFocusDismiss.ts'

export type SwarmSettingsSaveNotice = 'refused' | 'failed' | null

interface DirtyDraftState {
  readonly draft: SwarmSettingsDraft
  readonly baselineSnapshot: SwarmSettingsFormSnapshot
  readonly pendingReset: boolean
}

export interface UseSettingsPopoverOptions {
  readonly openSeq: number
  readonly form: SwarmSettingsFormSnapshot
  readonly catalog?: SwarmSettingsCatalogState
  readonly dialogRef: RefObject<HTMLDialogElement | null>
  readonly initialControlRef: RefObject<HTMLButtonElement | null>
  readonly cancelButtonRef: RefObject<HTMLButtonElement | null>
  readonly saveButtonRef: RefObject<HTMLButtonElement | null>
  readonly onSave: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision: number | undefined,
  ) => Promise<boolean>
  readonly onClose: () => void
}

export interface UseSettingsPopoverResult {
  readonly draft: SwarmSettingsDraft
  readonly validation: SwarmSettingsValidationErrors
  readonly fieldsDisabled: boolean
  readonly saving: boolean
  readonly saveNotice: SwarmSettingsSaveNotice
  readonly effortClearedNotice: boolean
  readonly canReset: boolean
  readonly canSave: boolean
  readonly handleFieldChange: <K extends keyof SwarmSettingsDraft>(
    key: K,
    value: SwarmSettingsDraft[K],
  ) => void
  readonly handleExecutorModelChange: (provider: string, model: string) => void
  readonly handleReset: () => void
  readonly handleSave: () => Promise<void>
  readonly handleKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => void
  readonly dismissWithFocusRestore: () => void
}

export function useSettingsPopover({
  openSeq,
  form,
  catalog = IDLE_SWARM_SETTINGS_CATALOG,
  dialogRef,
  initialControlRef,
  cancelButtonRef,
  saveButtonRef,
  onSave,
  onClose,
}: UseSettingsPopoverOptions): UseSettingsPopoverResult {
  const [dirtyState, setDirtyState] = useState<DirtyDraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<SwarmSettingsSaveNotice>(null)
  const [effortClearedNotice, setEffortClearedNotice] = useState(false)

  const savingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const { dismissWithFocusRestore } = usePopoverFocusDismiss({
    openSeq,
    dialogRef,
    initialControlRef,
    fallbackControlRef: cancelButtonRef,
    onClose,
  })

  const draft = dirtyState?.draft ?? createDraftFromValues(form.value)
  const baselineSnapshot = dirtyState !== null ? dirtyState.baselineSnapshot : form
  const pendingReset = dirtyState?.pendingReset ?? false
  const expectedRevision = baselineSnapshot.revision
  const validation = validateSettingsDraft(draft)
  const pendingOps = buildSettingsMutationOps(draft, baselineSnapshot, pendingReset)
  const fieldsDisabled = saving || form.status !== 'ready' || !form.writable
  const baseValues = resolveBaseSettingsValues(form)
  const canReset =
    !fieldsDisabled && (!draftMatchesBase(draft, baseValues) || hasAnyUserOverride(form.user))
  const canSave = !fieldsDisabled && validation.valid && pendingOps.length > 0

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null || saveNotice === null) return
    const active = document.activeElement
    const focusOnSave = saveButtonRef.current !== null && active === saveButtonRef.current
    if (dialog.contains(active) && !focusOnSave) return
    if (
      saveNotice === 'failed' &&
      saveButtonRef.current !== null &&
      !saveButtonRef.current.disabled
    ) {
      saveButtonRef.current.focus()
      return
    }
    const target =
      initialControlRef.current !== null && !initialControlRef.current.disabled
        ? initialControlRef.current
        : cancelButtonRef.current !== null && !cancelButtonRef.current.disabled
          ? cancelButtonRef.current
          : dialog
    target.focus()
  }, [cancelButtonRef, dialogRef, initialControlRef, saveButtonRef, saveNotice])

  const handleFieldChange = <K extends keyof SwarmSettingsDraft>(
    key: K,
    value: SwarmSettingsDraft[K],
  ): void => {
    setSaveNotice(null)
    if (key === 'executorEffort') setEffortClearedNotice(false)
    setDirtyState((prev) => {
      const baseDraft = prev?.draft ?? createDraftFromValues(form.value)
      return {
        draft: { ...baseDraft, [key]: value },
        baselineSnapshot: prev !== null ? prev.baselineSnapshot : form,
        pendingReset: prev?.pendingReset ?? false,
      }
    })
  }

  const handleExecutorModelChange = (provider: string, model: string): void => {
    setSaveNotice(null)
    let cleared = false
    setDirtyState((prev) => {
      const baseDraft = prev?.draft ?? createDraftFromValues(form.value)
      let nextEffort = baseDraft.executorEffort
      if (provider.length > 0 && model.length > 0 && nextEffort.length > 0) {
        const found = findCatalogModel(catalog.models, provider, model)
        if (
          found &&
          (found.metadata_status !== 'ready' || !found.efforts.some((opt) => opt.id === nextEffort))
        ) {
          nextEffort = ''
          cleared = true
        }
      }
      return {
        draft: {
          ...baseDraft,
          executorProvider: provider,
          executorModel: model,
          executorEffort: nextEffort,
        },
        baselineSnapshot: prev !== null ? prev.baselineSnapshot : form,
        pendingReset: prev?.pendingReset ?? false,
      }
    })
    setEffortClearedNotice(cleared)
  }

  const handleReset = (): void => {
    if (!canReset) return
    setSaveNotice(null)
    setEffortClearedNotice(false)
    const nextDraft = createDraftFromValues(resolveBaseSettingsValues(form))
    if (
      !hasAnyUserOverride(form.user) &&
      form.value !== undefined &&
      draftMatchesBase(nextDraft, form.value)
    ) {
      setDirtyState(null)
      return
    }
    setDirtyState({
      draft: nextDraft,
      baselineSnapshot: form,
      pendingReset: true,
    })
  }

  const handleSave = async (): Promise<void> => {
    if (savingRef.current || !canSave) return
    savingRef.current = true
    setSaving(true)
    setSaveNotice(null)
    try {
      const accepted = await onSave(pendingOps, expectedRevision)
      if (!mountedRef.current) return
      savingRef.current = false
      setSaving(false)
      if (accepted) {
        dismissWithFocusRestore()
        return
      }
      setDirtyState(null)
      setSaveNotice('refused')
    } catch {
      if (!mountedRef.current) return
      savingRef.current = false
      setSaving(false)
      setSaveNotice('failed')
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    dismissWithFocusRestore()
  }

  return {
    draft,
    validation,
    fieldsDisabled,
    saving,
    saveNotice,
    effortClearedNotice,
    canReset,
    canSave,
    handleFieldChange,
    handleExecutorModelChange,
    handleReset,
    handleSave,
    handleKeyDown,
    dismissWithFocusRestore,
  }
}
