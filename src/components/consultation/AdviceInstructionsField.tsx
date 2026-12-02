import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Pencil, Trash2, X } from "lucide-react"
import {
  deleteAdviceInstruction,
  getAdviceInstructions,
  saveAdviceInstruction,
  type AdviceInstructionRecord,
} from "../../desktop/desktop-bridge"
import { SearchableOptionSelect, TextInput } from "../common"

interface AdviceInstructionsFieldProps {
  clinicId: string
  value: string
  onChange: (value: string) => void
}

function normalizeAdviceText(text: string): string {
  return text.trim().split(/\s+/).join(" ").toLowerCase()
}

export function AdviceInstructionsField({
  clinicId,
  value,
  onChange,
}: AdviceInstructionsFieldProps) {
  const [entries, setEntries] = useState<AdviceInstructionRecord[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState("")
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const skipAutoSaveAfterDeleteRef = useRef(false)

  const persistAdvice = async (text: string) => {
    if (
      entries.some(
        (entry) => normalizeAdviceText(entry.text) === normalizeAdviceText(text),
      )
    ) {
      return
    }

    setSaveState("saving")
    try {
      const saved = await saveAdviceInstruction({ clinic_id: clinicId, text })
      if (saved) {
        setEntries((current) => [
          saved,
          ...current.filter((entry) => entry.id !== saved.id),
        ])
        setSaveState("saved")
      } else {
        setSaveState("error")
      }
    } catch {
      setSaveState("error")
    }
  }

  useEffect(() => {
    let cancelled = false
    getAdviceInstructions(clinicId)
      .then((records) => {
        if (!cancelled) setEntries(records)
      })
      .catch(() => {
        if (!cancelled) setSaveState("error")
      })
    return () => {
      cancelled = true
    }
  }, [clinicId])

  useEffect(() => {
    if (skipAutoSaveAfterDeleteRef.current) {
      skipAutoSaveAfterDeleteRef.current = false
      return
    }
    const text = value.trim()
    if (!text) return
    if (entries.some((entry) => normalizeAdviceText(entry.text) === normalizeAdviceText(text))) {
      return
    }

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    setSaveState("idle")
    saveTimerRef.current = setTimeout(async () => {
      await persistAdvice(text)
    }, 800)

    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    }
  }, [clinicId, entries, value])

  useEffect(
    () => () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    },
    [],
  )

  const saveEditedEntry = async () => {
    const text = editingText.trim()
    if (!editingId || !text) return
    if (
      entries.some(
        (entry) =>
          entry.id !== editingId &&
          normalizeAdviceText(entry.text) === normalizeAdviceText(text),
      )
    ) {
      setSaveState("error")
      return
    }
    try {
      const updated = await saveAdviceInstruction({
        clinic_id: clinicId,
        id: editingId,
        text,
      })
      if (!updated) return
      setEntries((current) => [
        updated,
        ...current.filter((entry) => entry.id !== updated.id),
      ])
      if (normalizeAdviceText(value) === normalizeAdviceText(entries.find((entry) => entry.id === editingId)?.text || "")) {
        onChange(updated.text)
      }
      setEditingId(null)
      setEditingText("")
    } catch {
      setSaveState("error")
    }
  }

  const removeEntry = async (id: string) => {
    try {
      await deleteAdviceInstruction(clinicId, id)
      const removed = entries.find((entry) => entry.id === id)
      if (removed && normalizeAdviceText(value) === normalizeAdviceText(removed.text)) {
        skipAutoSaveAfterDeleteRef.current = true
      }
      setEntries((current) => current.filter((entry) => entry.id !== id))
      setDeletingId(null)
      if (editingId === id) {
        setEditingId(null)
        setEditingText("")
      }
    } catch {
      setSaveState("error")
    }
  }

  const options = useMemo(() => {
    const seen = new Set<string>()
    return entries.flatMap((entry) => {
      const normalized = normalizeAdviceText(entry.text)
      if (!normalized || seen.has(normalized)) return []
      seen.add(normalized)
      return [{ value: entry.text, label: entry.text, meta: entry }]
    })
  }, [entries])

  const renderOptionAction = (option: { meta?: any }) => {
    const entry = option.meta as AdviceInstructionRecord | undefined
    if (!entry) return null

    if (editingId === entry.id) {
      return (
        <div
          className="medicine-option-actions advice-option-edit"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <TextInput
            autoFocus
            aria-label="Edit saved advice"
            value={editingText}
            onChange={(event) => setEditingText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault()
                void saveEditedEntry()
              }
              if (event.key === "Escape") {
                setEditingId(null)
                setEditingText("")
              }
            }}
          />
          <button
            type="button"
            className="medicine-option-action"
            aria-label="Save advice edit"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void saveEditedEntry()}
          >
            <Check size={15} />
          </button>
          <button
            type="button"
            className="medicine-option-action"
            aria-label="Cancel advice edit"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setEditingId(null)
              setEditingText("")
            }}
          >
            <X size={15} />
          </button>
        </div>
      )
    }

    if (deletingId === entry.id) {
      return (
        <div className="medicine-option-actions advice-option-confirm">
          <span title="Existing consultation records remain unchanged.">
            Remove? History stays.
          </span>
          <button
            type="button"
            className="medicine-option-action advice-option-confirm-remove"
            aria-label={`Confirm delete saved advice: ${entry.text}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void removeEntry(entry.id)}
          >
            <Check size={15} />
          </button>
          <button
            type="button"
            className="medicine-option-action"
            aria-label="Cancel advice deletion"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDeletingId(null)}
          >
            <X size={15} />
          </button>
        </div>
      )
    }

    return (
      <div className="medicine-option-actions">
        <button
          type="button"
          className="medicine-option-action"
          aria-label={`Edit saved advice: ${entry.text}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setEditingId(entry.id)
            setEditingText(entry.text)
            setDeletingId(null)
          }}
        >
          <Pencil size={14} />
        </button>
        <button
          type="button"
          className="medicine-option-action"
          aria-label={`Delete saved advice: ${entry.text}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setDeletingId(entry.id)}
        >
          <Trash2 size={15} />
        </button>
      </div>
    )
  }

  const saveMessage =
    saveState === "saving"
      ? "Saving to reusable advice…"
      : saveState === "saved"
        ? "Saved for this clinic"
        : saveState === "error"
          ? "Could not save advice. It will retry when you edit this field."
          : "New advice is saved automatically for reuse."

  return (
    <div className="field advice-instructions-field">
      <label className="field-label" htmlFor="advice-instructions">
        Adv. instructions
      </label>
      <SearchableOptionSelect
        id="advice-instructions"
        value={value}
        options={options}
        onChange={onChange}
        placeholder="Reason or tests to bring"
        ariaLabel="Search and select advice or instructions"
        emptyMessage="No saved advice matches. Continue typing to add it for reuse."
        showAllOptionsOnFocus
        renderOptionAction={renderOptionAction}
        onInputBlur={() => {
          if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
          const text = value.trim()
          if (text) void persistAdvice(text)
        }}
      />
      <span className="field-hint" aria-live="polite">
        {saveMessage}
      </span>
    </div>
  )
}

export default AdviceInstructionsField
