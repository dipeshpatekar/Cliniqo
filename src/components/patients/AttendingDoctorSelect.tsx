import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { Check, ChevronDown, Plus, Trash2, UserCheck } from "lucide-react"
import { cn } from "../../utils/cn"
import type {
  DesktopSessionContext,
  IpdAssignedDoctor,
} from "../../desktop/desktop-bridge"
import {
  getAvailableAttendingDoctors,
  type AttendingDoctorOption,
} from "./ipdHelpers"

export interface AttendingDoctorSelectProps {
  id?: string
  name?: string
  value: string
  onChange: (value: string) => void
  onSelectDoctor?: (doctor: AttendingDoctorOption) => void
  options?: AttendingDoctorOption[]
  desktopSession?: DesktopSessionContext | null
  placeholder?: string
  required?: boolean
  disabled?: boolean
  className?: string
  autoFocus?: boolean
  ariaLabel?: string
}

export function AttendingDoctorSelect({
  id,
  name = "attendingDoctorName",
  value,
  onChange,
  onSelectDoctor,
  options: externalOptions,
  desktopSession,
  placeholder = "Registered doctor name",
  required = false,
  disabled = false,
  className,
  autoFocus = false,
  ariaLabel,
}: AttendingDoctorSelectProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const [loadedOptions, setLoadedOptions] = useState<AttendingDoctorOption[]>([])
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Load available doctor options from desktop session & profile if not supplied externally
  useEffect(() => {
    if (externalOptions) return
    let active = true
    getAvailableAttendingDoctors(desktopSession)
      .then((opts) => {
        if (!active) return
        setLoadedOptions(opts)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [
    externalOptions,
    desktopSession?.doctor_id,
    desktopSession?.doctor_name,
    desktopSession?.clinic_id,
  ])

  const allOptions = useMemo(
    () => externalOptions || loadedOptions,
    [externalOptions, loadedOptions],
  )

  const normalizedVal = (value || "").trim().toLowerCase()

  // Determine if the current input value exactly matches an existing option
  const exactMatch = useMemo(() => {
    if (!normalizedVal) return false
    return allOptions.some(
      (opt) => opt.name.trim().toLowerCase() === normalizedVal,
    )
  }, [allOptions, normalizedVal])

  // If the value is empty or exactly matches an option, show all options so the user can easily switch
  // Otherwise, filter options based on the user's keystrokes
  const filteredOptions = useMemo(() => {
    if (!normalizedVal || exactMatch) {
      return allOptions
    }
    return allOptions.filter((opt) => {
      const nameMatch = opt.name.toLowerCase().includes(normalizedVal)
      const qualMatch = opt.qualification?.toLowerCase().includes(normalizedVal)
      const roleMatch = opt.role?.toLowerCase().includes(normalizedVal)
      return nameMatch || qualMatch || roleMatch
    })
  }, [allOptions, normalizedVal, exactMatch])

  // Close dropdown on click outside
  useEffect(() => {
    if (!isOpen) return
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false)
        setHighlightedIndex(-1)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    document.addEventListener("touchstart", handleClickOutside)
    return () => {
      document.removeEventListener("mousedown", handleClickOutside)
      document.removeEventListener("touchstart", handleClickOutside)
    }
  }, [isOpen])

  // Scroll highlighted item into view
  useEffect(() => {
    if (!isOpen || !listRef.current || highlightedIndex < 0) return
    const container = listRef.current
    const item = container.children[highlightedIndex] as HTMLElement | undefined
    if (item) {
      const itemTop = item.offsetTop
      const itemBottom = itemTop + item.offsetHeight
      if (itemTop < container.scrollTop) {
        container.scrollTop = itemTop
      } else if (itemBottom > container.scrollTop + container.clientHeight) {
        container.scrollTop = itemBottom - container.clientHeight
      }
    }
  }, [isOpen, highlightedIndex])

  const handleSelect = (doctor: AttendingDoctorOption) => {
    onChange(doctor.name)
    onSelectDoctor?.(doctor)
    setIsOpen(false)
    setHighlightedIndex(-1)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return

    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (!isOpen) {
        setIsOpen(true)
        setHighlightedIndex(0)
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) =>
          prev < filteredOptions.length - 1 ? prev + 1 : 0,
        )
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (isOpen && filteredOptions.length > 0) {
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredOptions.length - 1,
        )
      }
    } else if (e.key === "Enter") {
      if (
        isOpen &&
        highlightedIndex >= 0 &&
        highlightedIndex < filteredOptions.length
      ) {
        e.preventDefault()
        handleSelect(filteredOptions[highlightedIndex])
      }
    } else if (e.key === "Escape") {
      if (isOpen) {
        e.preventDefault()
        setIsOpen(false)
        setHighlightedIndex(-1)
      }
    } else if (e.key === "Tab") {
      setIsOpen(false)
      setHighlightedIndex(-1)
    }
  }

  const listId = id ? `${id}-options` : "attending-doctor-options"

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative w-full doctor-combobox",
        isOpen && "doctor-combobox-open option-menu-open",
      )}
    >
      <div className="doctor-combobox-input-wrap">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="text"
          value={value}
          onChange={(e) => {
            onChange(e.target.value)
            setIsOpen(true)
            setHighlightedIndex(0)
          }}
          onFocus={() => {
            if (!disabled) {
              setIsOpen(true)
            }
          }}
          onClick={() => {
            if (!disabled && !isOpen) {
              setIsOpen(true)
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={listId}
          aria-label={ariaLabel || "Incharge Dr."}
          className={cn("input pr-10 w-full", className)}
        />

        <button
          type="button"
          tabIndex={-1}
          aria-label={isOpen ? "Close doctor options" : "Open doctor options"}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation()
            if (disabled) return
            setIsOpen((prev) => {
              const next = !prev
              if (next) inputRef.current?.focus()
              return next
            })
          }}
          className="doctor-combobox-toggle text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors focus:outline-none"
        >
          <ChevronDown
            size={16}
            className={cn(
              "transition-transform duration-150",
              isOpen && "rotate-180",
            )}
          />
        </button>
      </div>

      {isOpen && !disabled && (
        <div
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="Doctor options"
          className="absolute top-[calc(100%+4px)] left-0 w-full min-w-[260px] max-h-60 overflow-y-auto z-[9999] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-xl py-1 text-slate-900 dark:text-slate-100"
        >
          {filteredOptions.length > 0 ? (
            filteredOptions.map((opt, idx) => {
              const isSelected =
                opt.name.trim().toLowerCase() === normalizedVal
              const isHighlighted = idx === highlightedIndex

              return (
                <button
                  key={`${opt.name}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => {
                    // Prevent input blur before click handler completes
                    e.preventDefault()
                    handleSelect(opt)
                  }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  className={cn(
                    "w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-sm transition-colors cursor-pointer",
                    isHighlighted
                      ? "bg-teal-50 dark:bg-slate-700/80 text-teal-900 dark:text-teal-100"
                      : "hover:bg-slate-50 dark:hover:bg-slate-700/50",
                  )}
                >
                  <div className="flex flex-col min-w-0 pr-1">
                    <div className="flex items-center gap-1.5 font-medium leading-snug truncate">
                      <span className="truncate">{opt.name}</span>
                      {opt.isPrimary ? (
                        <span className="shrink-0 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                          RMO
                        </span>
                      ) : (
                        <span className="shrink-0 px-1.5 py-0.2 rounded text-[10px] font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                          Consultant
                        </span>
                      )}
                    </div>
                    {(opt.qualification || opt.role) && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {opt.qualification ? opt.qualification : opt.role}
                      </div>
                    )}
                  </div>
                  {isSelected && (
                    <Check
                      size={15}
                      className="text-teal-600 dark:text-teal-400 shrink-0"
                    />
                  )}
                </button>
              )
            })
          ) : (
            <div className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400 italic">
              {value.trim() ? (
                <>
                  Custom doctor:{" "}
                  <span className="font-semibold not-italic">
                    &ldquo;{value.trim()}&rdquo;
                  </span>
                </>
              ) : (
                "No registered doctors found. You can type any doctor name."
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface IpdDoctorsSelectorProps {
  primaryDoctorName: string
  onPrimaryDoctorChange: (val: string) => void
  onSelectPrimaryDoctor: (doctor: AttendingDoctorOption) => void
  additionalDoctors: IpdAssignedDoctor[]
  onAdditionalDoctorsChange: (doctors: IpdAssignedDoctor[]) => void
  desktopSession?: DesktopSessionContext | null
  disabled?: boolean
  required?: boolean
  primaryInputName?: string
}

export function IpdDoctorsSelector({
  primaryDoctorName,
  onPrimaryDoctorChange,
  onSelectPrimaryDoctor,
  additionalDoctors,
  onAdditionalDoctorsChange,
  desktopSession,
  disabled = false,
  required = true,
  primaryInputName = "attendingDoctorName",
}: IpdDoctorsSelectorProps) {
  const [availableDoctors, setAvailableDoctors] = useState<
    AttendingDoctorOption[]
  >([])

  useEffect(() => {
    let active = true
    getAvailableAttendingDoctors(desktopSession)
      .then((opts) => {
        if (active) setAvailableDoctors(opts)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [
    desktopSession?.doctor_id,
    desktopSession?.doctor_name,
    desktopSession?.clinic_id,
  ])

  const handleAddRow = () => {
    if (disabled) return
    onAdditionalDoctorsChange([
      ...additionalDoctors,
      { id: null, name: "", qualification: null, registration: null },
    ])
  }

  const handleUpdateRow = (index: number, next: IpdAssignedDoctor) => {
    const trimmedKey = next.name.trim().toLowerCase()
    if (trimmedKey) {
      if (trimmedKey === primaryDoctorName.trim().toLowerCase()) return
      const duplicateElsewhere = additionalDoctors.some(
        (d, i) => i !== index && (d.name || "").trim().toLowerCase() === trimmedKey,
      )
      if (duplicateElsewhere) return
    }
    onAdditionalDoctorsChange(
      additionalDoctors.map((d, i) => (i === index ? next : d)),
    )
  }

  const handleRemoveRow = (index: number) => {
    if (disabled) return
    onAdditionalDoctorsChange(additionalDoctors.filter((_, i) => i !== index))
  }

  return (
    <div className="space-y-2.5">
      <AttendingDoctorSelect
        name={primaryInputName}
        required={required}
        value={primaryDoctorName}
        desktopSession={desktopSession}
        disabled={disabled}
        onChange={onPrimaryDoctorChange}
        onSelectDoctor={(doc) => {
          const primaryKey = doc.name.trim().toLowerCase()
          if (
            additionalDoctors.some(
              (d) => (d.name || "").trim().toLowerCase() === primaryKey,
            )
          ) {
            onAdditionalDoctorsChange(
              additionalDoctors.filter(
                (d) => (d.name || "").trim().toLowerCase() !== primaryKey,
              ),
            )
          }
          onSelectPrimaryDoctor(doc)
        }}
        placeholder="Select Incharge Dr."
        ariaLabel="Incharge Dr."
      />

      {!disabled && (
        <div>
          <button
            type="button"
            onClick={handleAddRow}
            data-testid="ipd-add-doctor-btn"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-teal-400 hover:text-teal-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-200 dark:hover:border-teal-500 transition-colors"
          >
            <Plus size={14} />
            Add Doctor
          </button>
        </div>
      )}

      {additionalDoctors.length > 0 && (
        <div
          className="space-y-2 pt-1"
          data-testid="ipd-additional-doctors-list"
        >
          {additionalDoctors.map((doc, idx) => {
            const excludedKeys = new Set<string>()
            const primaryKey = primaryDoctorName.trim().toLowerCase()
            if (primaryKey) excludedKeys.add(primaryKey)
            additionalDoctors.forEach((other, otherIdx) => {
              if (otherIdx !== idx) {
                const k = (other.name || "").trim().toLowerCase()
                if (k) excludedKeys.add(k)
              }
            })
            const rowOptions = availableDoctors.filter(
              (opt) => !excludedKeys.has(opt.name.trim().toLowerCase()),
            )
            const inchargeLabel = `Incharge Dr. ${idx + 2}`
            return (
              <div key={idx} className="space-y-1">
                <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                  {inchargeLabel}
                </span>
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <AttendingDoctorSelect
                      name={`additionalDoctor_${idx}`}
                      value={doc.name || ""}
                      options={rowOptions}
                      desktopSession={desktopSession}
                      disabled={disabled}
                      ariaLabel={inchargeLabel}
                      onChange={(val) =>
                        handleUpdateRow(idx, {
                          ...doc,
                          id: val.trim() ? doc.id : null,
                          name: val,
                        })
                      }
                      onSelectDoctor={(selected) =>
                        handleUpdateRow(idx, {
                          id: selected.id || null,
                          name: selected.name,
                          qualification: selected.qualification?.trim() || null,
                          registration:
                            selected.registrationNumber?.trim() || null,
                        })
                      }
                      placeholder={`Select ${inchargeLabel}`}
                    />
                  </div>
                  {!disabled && (
                    <button
                      type="button"
                      aria-label={`Remove Doctor ${idx + 2}`}
                      onClick={() => handleRemoveRow(idx)}
                      className="inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 dark:border-slate-700 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/30 transition-colors"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default AttendingDoctorSelect
