import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { cn } from "../../utils/cn"
import cliniqoLogo from "../../assets/logo.svg"
export { cliniqoLogo }
import {
  Check,
  ChevronDown,
  HeartPulse,
  Search,
  X,
  Loader2,
} from "lucide-react"

export type ButtonVariant =
  | "primary"
  | "process"
  | "billing"
  | "success"
  | "secondary"
  | "update"
  | "edit"
  | "admission"
  | "destructive"
  | "draft"
  | "ghost"
  | "danger"

export function Button({
  children,
  variant = "primary",
  size = "md",
  icon: Icon,
  className,
  loading = false,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: "sm" | "md" | "lg"
  icon?: ComponentType<{ size?: number; strokeWidth?: number }>
  loading?: boolean
}) {
  return (
    <button
      className={cn(
        "btn",
        `btn-${variant}`,
        size === "sm" && "btn-sm",
        size === "lg" && "btn-lg",
        loading && "opacity-80 cursor-wait",
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <Loader2 size={size === "sm" ? 15 : 17} className="animate-spin" />
      ) : (
        Icon && <Icon size={size === "sm" ? 15 : 17} strokeWidth={2} />
      )}
      {children}
    </button>
  )
}

export function IconButton({
  label,
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  children: ReactNode
}) {
  return (
    <button
      className={cn("icon-btn", className)}
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </button>
  )
}

export function Field({
  label,
  required,
  hint,
  error,
  children,
  className,
}: {
  label: string
  required?: boolean
  hint?: string
  error?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn("field", className)}>
      <span className="field-label">
        {label}
        {required && <span className="required"> *</span>}
      </span>
      {children}
      {(error || hint) && (
        <span className={cn("field-hint", error && "error-text")}>
          {error || hint}
        </span>
      )}
    </div>
  )
}

export function TextInput({
  className,
  ...props
}: React.ComponentPropsWithRef<"input">) {
  return <input className={cn("input", className)} {...props} />
}

export interface DateTimeFieldProps {
  /** Combined ISO-local datetime value (`YYYY-MM-DDTHH:mm` or `YYYY-MM-DD`). */
  value?: string
  /** Callback when combined `value` changes. */
  onChange?: (nextValue: string) => void
  /** Separate date (`YYYY-MM-DD`) when using split props. */
  dateValue?: string
  /** Separate time (`HH:mm`) when using split props. */
  timeValue?: string
  /** Callback when date changes in split-prop mode. */
  onDateChange?: (nextDate: string) => void
  /** Callback when time changes in split-prop mode. */
  onTimeChange?: (nextTime: string) => void
  dateAriaLabel?: string
  timeAriaLabel?: string
  name?: string
  required?: boolean
  disabled?: boolean
  className?: string
  fallbackDate?: string
  fallbackTime?: string
}

/**
 * Standardized two-box Date + Time input field with equal 50:50 widths and identical dimensions.
 * Supports both combined `YYYY-MM-DDTHH:mm` (`value`/`onChange`) and split (`dateValue`/`timeValue`) modes.
 */
export function DateTimeField({
  value,
  onChange,
  dateValue,
  timeValue,
  onDateChange,
  onTimeChange,
  dateAriaLabel = "Date",
  timeAriaLabel = "Time",
  name,
  required,
  disabled,
  className,
  fallbackDate = "",
  fallbackTime = "00:00",
}: DateTimeFieldProps) {
  const splitCombined = (raw?: string): { d: string; t: string } => {
    const trimmed = (raw || "").trim()
    if (!trimmed) return { d: "", t: "" }
    if (trimmed.includes("T")) {
      const [dPart, tPart = ""] = trimmed.split("T")
      return { d: dPart, t: tPart.slice(0, 5) }
    }
    if (trimmed.includes(" ")) {
      const [dPart, tPart = ""] = trimmed.split(" ")
      return { d: dPart, t: tPart.slice(0, 5) }
    }
    return { d: trimmed.slice(0, 10), t: "" }
  }

  const parsed = value !== undefined ? splitCombined(value) : null
  const resolvedDate = dateValue !== undefined ? dateValue : parsed?.d ?? ""
  const resolvedTime = timeValue !== undefined ? timeValue : parsed?.t ?? ""
  const combinedHidden =
    value !== undefined
      ? value
      : resolvedDate && resolvedTime
        ? `${resolvedDate}T${resolvedTime}`
        : resolvedDate

  return (
    <div className={cn("cliniqo-datetime-grid", className)}>
      {name && <input type="hidden" name={name} value={combinedHidden} />}
      <TextInput
        type="date"
        required={required}
        disabled={disabled}
        aria-label={dateAriaLabel}
        value={resolvedDate}
        onChange={(e) => {
          const nextDate = e.target.value
          if (onDateChange) {
            onDateChange(nextDate)
          }
          if (onChange) {
            const tPart = resolvedTime || fallbackTime
            onChange(nextDate ? (tPart ? `${nextDate}T${tPart}` : nextDate) : "")
          }
        }}
        className="cliniqo-datetime-input"
      />
      <TextInput
        type="time"
        required={required}
        disabled={disabled}
        aria-label={timeAriaLabel}
        value={resolvedTime}
        onChange={(e) => {
          const nextTime = e.target.value
          if (onTimeChange) {
            onTimeChange(nextTime)
          }
          if (onChange) {
            const dPart =
              resolvedDate ||
              fallbackDate ||
              new Date().toISOString().slice(0, 10)
            onChange(nextTime ? `${dPart}T${nextTime}` : dPart)
          }
        }}
        className="cliniqo-datetime-input"
      />
    </div>
  )
}

export function SelectInput(
  props: React.SelectHTMLAttributes<HTMLSelectElement>,
) {
  return <select className="input select-input" {...props} />
}

export type SearchOptionItem = {
  value: string
  label?: string
  badge?: string
  subtitle?: string
  meta?: any
}

export function SearchableOptionSelect({
  id,
  value,
  options,
  onChange,
  onSelectOption,
  placeholder,
  ariaLabel,
  emptyMessage,
  numericShortcuts,
  showAllOptionsOnFocus = false,
  renderOptionAction,
  onInputBlur,
}: {
  id: string
  value: string
  options: (string | SearchOptionItem)[]
  onChange: (value: string) => void
  onSelectOption?: (option: SearchOptionItem) => void
  placeholder: string
  ariaLabel: string
  emptyMessage: string
  numericShortcuts?: Record<string, string>
  showAllOptionsOnFocus?: boolean
  renderOptionAction?: (option: SearchOptionItem) => ReactNode
  onInputBlur?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const listRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [showAllOptions, setShowAllOptions] = useState(false)
  const [dropdownStyle, setDropdownStyle] = useState<CSSProperties | null>(null)
  const listId = `searchable-options-${id}`

  useEffect(() => {
    if (!open || typeof window === "undefined") {
      setDropdownStyle(null)
      return
    }

    const updatePosition = () => {
      const anchor = rootRef.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return

      const viewportH = window.innerHeight || 800
      const viewportW = window.innerWidth || 1200
      const spaceBelow = viewportH - rect.bottom - 8
      const spaceAbove = rect.top - 8
      const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow
      const clampedLeft = Math.max(
        12,
        Math.min(rect.left, viewportW - Math.max(rect.width, 240) - 12),
      )

      if (openUpward) {
        setDropdownStyle({
          position: "fixed",
          left: clampedLeft,
          minWidth: rect.width,
          width: "max-content",
          maxWidth: "min(520px, calc(100vw - 24px))",
          top: "auto",
          bottom: Math.max(8, viewportH - rect.top + 4),
          maxHeight: Math.min(260, Math.max(120, spaceAbove - 4)),
          marginTop: 0,
          zIndex: 99999,
        })
      } else {
        setDropdownStyle({
          position: "fixed",
          left: clampedLeft,
          minWidth: rect.width,
          width: "max-content",
          maxWidth: "min(520px, calc(100vw - 24px))",
          top: rect.bottom + 4,
          bottom: "auto",
          maxHeight: Math.min(260, Math.max(120, spaceBelow - 4)),
          marginTop: 0,
          zIndex: 99999,
        })
      }
    }

    updatePosition()
    window.addEventListener("scroll", updatePosition, true)
    window.addEventListener("resize", updatePosition)
    return () => {
      window.removeEventListener("scroll", updatePosition, true)
      window.removeEventListener("resize", updatePosition)
    }
  }, [open, options.length, value])

  // Normalize options into SearchOptionItem
  const normalizedOptions: SearchOptionItem[] = options.map((opt) =>
    typeof opt === "string" ? { value: opt, label: opt } : opt,
  )

  // Deduplicate by value
  const uniqueOptions = Array.from(
    new Map(normalizedOptions.map((item) => [item.value, item])).values(),
  )

  const lowerVal = (value || "").toLowerCase()
  const isExactSelectedOption =
    Boolean(lowerVal) &&
    uniqueOptions.some(
      (o) =>
        o.value.toLowerCase() === lowerVal ||
        (o.label && o.label.toLowerCase() === lowerVal),
    )

  const filteredOptions = showAllOptions || isExactSelectedOption
    ? uniqueOptions
    : uniqueOptions.filter(
        (option) =>
          (option.label || option.value).toLowerCase().includes(lowerVal) ||
          (option.subtitle && option.subtitle.toLowerCase().includes(lowerVal)),
      )

  // Ensure highlighted index stays in bounds when filteredOptions change
  useEffect(() => {
    if (open && filteredOptions.length > 0) {
      if (highlightedIndex < 0 || highlightedIndex >= filteredOptions.length) {
        setHighlightedIndex(0)
      }
    } else if (!open) {
      setHighlightedIndex(-1)
    }
  }, [open, filteredOptions.length])

  // Scroll highlighted option into view cleanly without page jump
  useEffect(() => {
    if (open && listRef.current) {
      const container = listRef.current
      if (highlightedIndex <= 0) {
        container.scrollTop = 0
      } else {
        const activeEl = container.children[
          highlightedIndex
        ] as HTMLElement | undefined
        if (activeEl) {
          const elTop = activeEl.offsetTop
          const elBottom = elTop + activeEl.offsetHeight
          if (elTop < container.scrollTop) {
            container.scrollTop = elTop
          } else if (elBottom > container.scrollTop + container.clientHeight) {
            container.scrollTop = elBottom - container.clientHeight
          }
        }
      }
    }
  }, [highlightedIndex, open])

  const selectOption = (option: SearchOptionItem) => {
    setOpen(false)
    setHighlightedIndex(-1)
    setShowAllOptions(false)
    if (onSelectOption) {
      onSelectOption(option)
    } else {
      onChange(option.value)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      numericShortcuts &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      numericShortcuts[e.key]
    ) {
      e.preventDefault()
      const targetVal = numericShortcuts[e.key]
      const matched = uniqueOptions.find(
        (o) =>
          o.value.toLowerCase() === targetVal.toLowerCase() ||
          (o.label && o.label.toLowerCase() === targetVal.toLowerCase()),
      )
      if (matched) {
        selectOption(matched)
      } else {
        onChange(targetVal)
        setOpen(false)
        setHighlightedIndex(-1)
      }
      return
    }

    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        if (showAllOptionsOnFocus) setShowAllOptions(true)
        setHighlightedIndex(0)
      } else if (filteredOptions.length > 0) {
        setHighlightedIndex((prev) =>
          prev < filteredOptions.length - 1 ? prev + 1 : 0,
        )
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (open && filteredOptions.length > 0) {
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredOptions.length - 1,
        )
      }
    } else if (e.key === "Enter") {
      if (
        open &&
        highlightedIndex >= 0 &&
        highlightedIndex < filteredOptions.length
      ) {
        e.preventDefault()
        selectOption(filteredOptions[highlightedIndex])
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault()
        setOpen(false)
        setHighlightedIndex(-1)
        setShowAllOptions(false)
      }
    }
  }

  return (
    <div
      ref={rootRef}
      className={cn(
        "medicine-combobox",
        open && "medicine-combobox-open option-menu-open",
      )}
    >
      <div className="medicine-search-input">
        <Search size={15} />
        <input
          id={id}
          value={value}
          role="combobox"
          aria-label={ariaLabel}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={
            open && highlightedIndex >= 0
              ? `${listId}-opt-${highlightedIndex}`
              : undefined
          }
          autoComplete="off"
          placeholder={placeholder}
          onFocus={(e) => {
            setOpen(true)
            if (showAllOptionsOnFocus) setShowAllOptions(true)
            try {
              e.currentTarget.select()
            } catch {}
            const matchIdx = filteredOptions.findIndex(
              (o) =>
                o.value.toLowerCase() === lowerVal ||
                (o.label && o.label.toLowerCase() === lowerVal),
            )
            setHighlightedIndex(matchIdx >= 0 ? matchIdx : 0)
          }}
          onBlur={(event) => {
            const nextTarget = event.relatedTarget
            if (
              nextTarget instanceof Node &&
              (rootRef.current?.contains(nextTarget) ||
                listRef.current?.contains(nextTarget))
            ) {
              return
            }
            onInputBlur?.()
            window.setTimeout(() => {
              const activeEl = document.activeElement
              if (
                !rootRef.current?.contains(activeEl) &&
                !listRef.current?.contains(activeEl)
              ) {
                setOpen(false)
                setShowAllOptions(false)
              }
            }, 150)
          }}
          onKeyDown={handleKeyDown}
          onChange={(event) => {
            const rawVal = event.target.value
            if (
              numericShortcuts &&
              rawVal.trim().length === 1 &&
              numericShortcuts[rawVal.trim()]
            ) {
              const targetVal = numericShortcuts[rawVal.trim()]
              const matched = uniqueOptions.find(
                (o) =>
                  o.value.toLowerCase() === targetVal.toLowerCase() ||
                  (o.label &&
                    o.label.toLowerCase() === targetVal.toLowerCase()),
              )
              if (matched) {
                selectOption(matched)
              } else {
                onChange(targetVal)
                setOpen(false)
                setHighlightedIndex(-1)
              }
              return
            }
            onChange(rawVal)
            setOpen(true)
            setShowAllOptions(false)
            setHighlightedIndex(0)
          }}
        />
        <ChevronDown size={15} />
      </div>
      {open &&
        (() => {
          const dropdownNode = (
            <div
              ref={listRef}
              className="medicine-options"
              id={listId}
              role="listbox"
              style={dropdownStyle ?? undefined}
            >
              {filteredOptions.length > 0 ? (
                filteredOptions.map((option, idx) => {
                  const isHighlighted = idx === highlightedIndex
                  const isSelected = value === option.value
                  const action = renderOptionAction?.(option)
                  const optionButton = (
                    <button
                      key={option.value}
                      id={`${listId}-opt-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected || isHighlighted}
                      className={cn(isHighlighted && "highlighted")}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectOption(option)}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: "2px",
                        padding: "8px 12px",
                        textAlign: "left",
                        width: action ? "auto" : "100%",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          width: "100%",
                          gap: "8px",
                        }}
                      >
                        <span
                          style={{
                            fontWeight: 500,
                            minWidth: 0,
                            wordBreak: "break-word",
                          }}
                        >
                          {option.label || option.value}
                        </span>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            flexShrink: 0,
                          }}
                        >
                          {option.badge && (
                            <span
                              style={{
                                fontSize: "12px",
                                fontWeight: 600,
                                padding: "2px 7px",
                                borderRadius: "4px",
                                whiteSpace: "nowrap",
                                flexShrink: 0,
                                backgroundColor:
                                  option.badge === "Clinic Library"
                                    ? "#ccfbf1"
                                    : option.badge === "Pharmacy Stock"
                                      ? "#dbeafe"
                                      : "#e0f2fe",
                                color:
                                  option.badge === "Clinic Library"
                                    ? "#0f766e"
                                    : option.badge === "Pharmacy Stock"
                                      ? "#1e40af"
                                      : "#0369a1",
                              }}
                            >
                              {option.badge}
                            </span>
                          )}
                          {isSelected && (
                            <Check size={15} style={{ flexShrink: 0 }} />
                          )}
                        </div>
                      </div>
                      {option.subtitle && (
                        <span
                          style={{
                            fontSize: "12px",
                            color: "#64748b",
                            wordBreak: "break-word",
                          }}
                        >
                          {option.subtitle}
                        </span>
                      )}
                    </button>
                  )
                  return action ? (
                    <div
                      key={option.value}
                      className="medicine-option-row"
                      role="presentation"
                    >
                      {optionButton}
                      {action}
                    </div>
                  ) : (
                    optionButton
                  )
                })
              ) : (
                <div className="medicine-no-results">{emptyMessage}</div>
              )}
            </div>
          )
          return typeof document !== "undefined"
            ? createPortal(dropdownNode, document.body)
            : dropdownNode
        })()}
    </div>
  )
}

export function TextArea({
  className,
  ...props
}: React.ComponentPropsWithRef<"textarea">) {
  return <textarea className={cn("input textarea", className)} {...props} />
}

export function StatusPill({
  tone = "neutral",
  children,
}: {
  tone?: "success" | "warning" | "danger" | "info" | "neutral"
  children: ReactNode
}) {
  return <span className={cn("status-pill", `status-${tone}`)}>{children}</span>
}

export function IpdStatusPill({
  variant = "admitted",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & {
  variant?: "admitted" | "discharged"
}) {
  const isDischarged = variant === "discharged"
  return (
    <span
      className={cn(
        "status-pill ipd-unified-pill",
        isDischarged ? "ipd-discharged-pill" : "ipd-admitted-pill",
        className,
      )}
      {...props}
    >
      <span className="ipd-unified-pill-dept">IPD</span>
      <span className="ipd-unified-pill-dot" aria-hidden="true">
        •
      </span>
      <span className="ipd-unified-pill-status">
        {isDischarged ? "Discharged" : "Admitted"}
      </span>
    </span>
  )
}

export function Modal({
  title,
  description,
  onClose,
  children,
  width = "medium",
}: {
  title: string
  description?: string
  onClose: () => void
  children: ReactNode
  width?: "small" | "medium" | "large" | "wide"
}) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [onClose])

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className={cn(
          "modal",
          width === "small" && "modal-small",
          width === "large" && "modal-large",
          width === "wide" && "modal-wide",
        )}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
      >
        <div className="modal-head">
          <div>
            <h2 id="modal-title">{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <IconButton label="Close dialog" onClick={onClose}>
            <X size={19} />
          </IconButton>
        </div>
        {children}
      </section>
    </div>
  )
}

export function CliniqoLogoIcon({
  size = 36,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1296 1296"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Cliniqo"
      role="img"
    >
      <defs>
        <linearGradient
          id="cliniqo-linear-gradient"
          x1="171.46"
          y1="1124.54"
          x2="1124.54"
          y2="171.46"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#036c70" />
          <stop offset="1" stopColor="#00a69a" />
        </linearGradient>
      </defs>
      <rect
        fill="url(#cliniqo-linear-gradient)"
        x="21"
        y="21"
        width="1254"
        height="1254"
        rx="513.7"
        ry="513.7"
      />
      <g>
        <path
          fill="#d7fffc"
          d="M795.32,262.64v112.28c0,47.17-18.74,92.41-52.09,125.76h0s-242.54,0-242.54,0v-238.04c0-31.25,25.34-56.59,56.59-56.59h181.45c31.25,0,56.59,25.34,56.59,56.59Z"
        />
        <path
          fill="#d7fffc"
          d="M795.32,795.32v238.04c0,31.25-25.34,56.59-56.59,56.59h-181.45c-31.25,0-56.59-25.34-56.59-56.59v-112.31c0-47.16,18.73-92.38,52.08-125.73h0s242.55,0,242.55,0Z"
        />
        <path
          fill="#aefffd"
          d="M500.68,500.68v242.54h0c-33.35,33.35-78.59,52.09-125.76,52.09h-112.28c-31.25,0-56.59-25.34-56.59-56.59v-181.45c0-31.25,25.34-56.59,56.59-56.59h238.04Z"
        />
        <polygon
          fill="#2dcbca"
          points="743.22 500.68 500.68 743.22 500.68 500.68 743.22 500.68"
        />
        <polygon
          fill="#2dcbca"
          points="795.32 552.75 795.32 795.32 552.76 795.32 795.32 552.75"
        />
        <path
          fill="#aefffd"
          d="M1089.95,557.27v181.45c0,31.25-25.34,56.59-56.59,56.59h-238.04v-242.57h0c33.34-33.34,78.55-52.07,125.7-52.07h112.35c31.25,0,56.59,25.34,56.59,56.59Z"
        />
      </g>
    </svg>
  )
}

export function Logo({ large = false }: { large?: boolean }) {
  return (
    <div className={cn("logo-lockup", large && "logo-large")}>
      <span className="logo-mark">
        <CliniqoLogoIcon size={large ? 44 : 36} className="logo-img" />
      </span>
      <span>
        <strong>Cliniqo</strong>
        <small>Doctor workspace</small>
      </span>
    </div>
  )
}

export function FormSection({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: ComponentType<{ size?: number }>
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="form-section">
      <div className="form-section-head">
        <span>
          <Icon size={18} />
        </span>
        <div>
          <h2>{title}</h2>
          {description && <p>{description}</p>}
        </div>
      </div>
      {children}
    </section>
  )
}

export function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmText = "Confirm",
  confirmLabel,
  cancelText = "Cancel",
  secondaryActionText,
  secondaryActionLoading = false,
  onSecondaryAction,
  isDangerous = false,
  confirmVariant,
  isLoading = false,
  error = null,
  onConfirm,
  onCancel,
}: {
  isOpen: boolean
  title: string
  description: string
  confirmText?: string
  confirmLabel?: string
  cancelText?: string
  secondaryActionText?: string
  secondaryActionLoading?: boolean
  onSecondaryAction?: () => void
  isDangerous?: boolean
  confirmVariant?: "primary" | "secondary" | "danger"
  isLoading?: boolean
  error?: string | null
  onConfirm: () => void
  onCancel: () => void
}) {
  if (!isOpen) return null

  const resolvedConfirmText = confirmLabel || confirmText
  const resolvedDangerous = isDangerous || confirmVariant === "danger"
  const busy = isLoading || secondaryActionLoading

  return (
    <Modal
      title={title}
      onClose={busy ? () => {} : onCancel}
      width={secondaryActionText ? "medium" : "small"}
    >
      <div className="p-4 space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {description}
        </p>
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
          >
            {error}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {cancelText}
          </Button>
          {secondaryActionText && onSecondaryAction && (
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              loading={secondaryActionLoading}
              onClick={onSecondaryAction}
            >
              {secondaryActionText}
            </Button>
          )}
          <Button
            type="button"
            variant={resolvedDangerous ? "danger" : "primary"}
            disabled={busy}
            loading={isLoading}
            onClick={onConfirm}
          >
            {resolvedConfirmText}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export { ShortcutGuideModal } from "./ShortcutGuideModal"
export { GlobalSearchModal, GlobalPatientSearch } from "./GlobalSearchModal"
export type { GlobalPatientSearchProps } from "./GlobalSearchModal"

export interface SavedBookmarkIconProps extends React.SVGProps<SVGSVGElement> {
  size?: number
  width?: number | string
  height?: number | string
  className?: string
  color?: string
}

export function SavedBookmarkIcon({
  size,
  width,
  height,
  className,
  color,
  style,
  ...props
}: SavedBookmarkIconProps) {
  const computedWidth = width ?? (size ? Math.round(size * 0.84) : 16)
  const computedHeight = height ?? (size ?? 19)

  return (
    <svg
      width={computedWidth}
      height={computedHeight}
      viewBox="0 0 20 24"
      fill={color || "currentColor"}
      xmlns="http://www.w3.org/2000/svg"
      className={cn("saved-bookmark-icon shrink-0", className)}
      aria-hidden="true"
      style={{
        display: "inline-block",
        verticalAlign: "middle",
        flexShrink: 0,
        ...style,
      }}
      {...props}
    >
      <path d="M 5.5 2 L 14.5 2 C 16.43 2 18 3.57 18 5.5 L 18 19.5 C 18 21.1 16.6 22.3 15.1 22.1 C 14.2 22.0 13.4 21.4 12.8 20.8 L 10 17.2 L 7.2 20.8 C 6.6 21.4 5.8 22.0 4.9 22.1 C 3.4 22.3 2 21.1 2 19.5 L 2 5.5 C 2 3.57 3.57 2 5.5 2 Z" />
    </svg>
  )
}

export const BookmarkSuccessIcon = SavedBookmarkIcon
export { StartupSplash, type StartupSplashProps } from "./StartupSplash"
