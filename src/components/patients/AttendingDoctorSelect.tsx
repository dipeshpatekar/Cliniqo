import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { Check, ChevronDown, UserCheck } from "lucide-react"
import { cn } from "../../utils/cn"
import type { DesktopSessionContext } from "../../desktop/desktop-bridge"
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
      <div className="relative w-full">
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
          aria-label="Attending Doctor"
          className={cn("input pr-9 w-full", className)}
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
          className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-7 h-7 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors focus:outline-none"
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

export default AttendingDoctorSelect
