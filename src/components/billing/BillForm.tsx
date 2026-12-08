import { useState, useEffect } from "react"
import {
  ArrowLeft,
  ReceiptIndianRupee,
  CheckCircle2,
  ShieldCheck,
  Plus,
  Trash2,
  IndianRupee,
  AlertCircle,
} from "lucide-react"
import {
  BILL_CHARGE_CATEGORIES,
  formatPatientAgeGender,
  getPublicPatientId,
  type BillChargeCategory,
  type Page,
  type Patient,
  type BillData,
  type BillItem,
} from "../../types"
import {
  computeCategorizedBillTotals,
  normalizeBillItemCategory,
} from "../../utils/billing"
import {
  Button,
  IconButton,
  Field,
  TextInput,
  SelectInput,
  StatusPill,
  FormSection,
  SavedBookmarkIcon,
} from "../common"
import { AppHeader } from "../layout"
import {
  saveLocalInvoice,
  finalizeLocalInvoice,
  getLocalInvoiceById,
  type LocalInvoiceItem,
  type LocalInvoiceRecord,
  type DesktopSessionContext,
} from "../../desktop/desktop-bridge"

export interface BillFormProps {
  go: (page: Page) => void
  patient: Patient
  bill: BillData
  onChange: (bill: BillData) => void
  desktopSession?: DesktopSessionContext | null
  onFinalized?: (invoice: LocalInvoiceRecord) => void
}

export function BillForm({
  go,
  patient,
  bill,
  onChange,
  desktopSession,
  onFinalized,
}: BillFormProps) {
  const [isSaving, setIsSaving] = useState(false)
  const [isFinalizing, setIsFinalizing] = useState(false)
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const isFinalized = bill.status === "FINALIZED"

  const {
    discountPaise,
    taxRatePercent,
    subtotalRupees,
    discountRupees,
    taxRupees,
    totalRupees,
    sectionTotals,
  } = computeCategorizedBillTotals(bill.items, bill.discount, bill.taxRatePercent)
  const amountPaidRupees = Math.min(
    totalRupees,
    Math.max(0, Number(bill.amountPaid ?? (bill.paymentStatus === "Paid" ? totalRupees : 0)) || 0),
  )
  const [amountPaidInput, setAmountPaidInput] = useState(() =>
    bill.amountPaid == null && bill.paymentStatus !== "Paid"
      ? ""
      : String(amountPaidRupees),
  )
  useEffect(() => {
    setAmountPaidInput(
      bill.amountPaid == null && bill.paymentStatus !== "Paid"
        ? ""
        : String(amountPaidRupees),
    )
  }, [bill.id, totalRupees])
  const paymentStatus =
    amountPaidRupees <= 0
      ? "Unpaid"
      : amountPaidRupees >= totalRupees
        ? "Paid"
        : "Partially paid"

  const updateAmountPaid = (amount: number) => {
    const normalizedAmount = Math.round(
      Math.min(totalRupees, Math.max(0, Number(amount) || 0)) * 100,
    ) / 100
    setAmountPaidInput(String(normalizedAmount))
    const nextPaymentStatus =
      normalizedAmount <= 0
        ? "Unpaid"
        : normalizedAmount >= totalRupees
          ? "Paid"
          : "Partially paid"

    onChange({
      ...bill,
      amountPaid: normalizedAmount,
      paymentStatus: nextPaymentStatus,
    })
  }

  const updatePaymentStatus = (status: string) => {
    if (status === "Paid") updateAmountPaid(totalRupees)
    if (status === "Unpaid") updateAmountPaid(0)
  }

  const handleAmountPaidInput = (value: string) => {
    setAmountPaidInput(value)
    if (value === "") {
      onChange({ ...bill, amountPaid: undefined, paymentStatus: "Unpaid" })
      return
    }

    const enteredAmount = Number(value)
    const normalizedAmount = Math.round(
      Math.min(totalRupees, Math.max(0, Number.isFinite(enteredAmount) ? enteredAmount : 0)) * 100,
    ) / 100
    if (enteredAmount > totalRupees) setAmountPaidInput(String(normalizedAmount))
    onChange({
      ...bill,
      amountPaid: normalizedAmount,
      paymentStatus:
        normalizedAmount <= 0
          ? "Unpaid"
          : normalizedAmount >= totalRupees
            ? "Paid"
            : "Partially paid",
    })
  }

  const updateItem = (id: number, updates: Partial<BillItem>) => {
    if (isFinalized) return
    onChange({
      ...bill,
      items: bill.items.map((item) =>
        item.id === id ? { ...item, ...updates } : item,
      ),
    })
  }

  const addItem = (category: BillChargeCategory = "All Other Charges") => {
    if (isFinalized) return
    onChange({
      ...bill,
      items: [
        ...bill.items,
        {
          id: Date.now() + Math.floor(Math.random() * 1000),
          category,
          description: "",
          quantity: 1,
          rate: 0,
        },
      ],
    })
  }

  const removeItem = (id: number) => {
    if (isFinalized || bill.items.length === 1) return
    onChange({
      ...bill,
      items: bill.items.filter((item) => item.id !== id),
    })
  }

  const canFinalize =
    bill.items.length > 0 &&
    bill.items.every(
      (item) => item.description.trim() && item.quantity >= 1 && item.rate >= 0,
    )

  const mapToLocalInvoiceItems = (): LocalInvoiceItem[] => {
    return bill.items.map((it) => {
      const desc = it.description.trim() || "Service"
      const qty = Math.max(1, Math.floor(Number(it.quantity) || 1))
      const unitPaise = Math.max(0, Math.round((Number(it.rate) || 0) * 100))
      const lineTotalPaise = qty * unitPaise
      return {
        category: normalizeBillItemCategory(it.category),
        description: desc,
        quantity: qty,
        unit_price_paise: unitPaise,
        total_paise: lineTotalPaise,
        name: desc,
        line_total_paise: lineTotalPaise,
      }
    })
  }

  const handleSaveDraft = async () => {
    if (isSaving || isFinalizing) return
    setErrorMessage(null)
    setIsSaving(true)
    try {
      const items = mapToLocalInvoiceItems()
      const invoiceDate = bill.date || new Date().toISOString().split("T")[0]

      {
        const clinicId = desktopSession?.clinic_id || "web-clinic"
        const savedId = await saveLocalInvoice({
          id: bill.id || null,
          clinic_id: clinicId,
          patient_id: patient.id,
          consultation_id: bill.consultationId || null,
          invoice_number: bill.invoiceNumber,
          invoice_date: invoiceDate,
          status: "DRAFT",
          payment_status: paymentStatus.toUpperCase().replace(" ", "_"),
          amount_paid_paise: Math.round(amountPaidRupees * 100),
          items,
          discount_paise: discountPaise,
          tax_rate_percent: taxRatePercent,
          notes: bill.notes || null,
        })
        if (savedId) {
          const persistedInvoice = await getLocalInvoiceById(clinicId, savedId)
          onChange({
            ...bill,
            id: savedId,
            status: "DRAFT",
            date: invoiceDate,
            invoiceNumber: persistedInvoice?.invoice_number || bill.invoiceNumber,
          })
        }
      }
      setSaveFeedback("Draft invoice saved.")
      window.setTimeout(() => setSaveFeedback(null), 2500)
    } catch (err: unknown) {
      console.error("Failed to save draft invoice:", err)
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to save draft invoice to storage.",
      )
    } finally {
      setIsSaving(false)
    }
  }

  const handleFinalizeBill = async () => {
    if (!canFinalize || isFinalizing || isSaving) return
    setErrorMessage(null)
    setIsFinalizing(true)
    try {
      const items = mapToLocalInvoiceItems()
      const invoiceDate = bill.date || new Date().toISOString().split("T")[0]

      {
        const clinicId = desktopSession?.clinic_id || "web-clinic"
        const savedId = await saveLocalInvoice({
          id: bill.id || null,
          clinic_id: clinicId,
          patient_id: patient.id,
          consultation_id: bill.consultationId || null,
          invoice_number: bill.invoiceNumber,
          invoice_date: invoiceDate,
          status: "DRAFT",
          payment_status: paymentStatus.toUpperCase().replace(" ", "_"),
          amount_paid_paise: Math.round(amountPaidRupees * 100),
          items,
          discount_paise: discountPaise,
          tax_rate_percent: taxRatePercent,
          notes: bill.notes || null,
        })

        const activeInvoiceId = savedId || bill.id
        if (!activeInvoiceId) {
          throw new Error("Failed to persist invoice before finalization: missing invoice ID.")
        }

        // Finalize saved invoice using finalize_local_invoice
        const finalizedRecord = await finalizeLocalInvoice(clinicId, activeInvoiceId)

        if (!finalizedRecord) {
          throw new Error("Invoice finalization returned no record.")
        }

        const updatedBill: BillData = {
          ...bill,
          id: finalizedRecord.id,
          invoiceNumber: finalizedRecord.invoice_number,
          date: finalizedRecord.invoice_date || invoiceDate,
          status: "FINALIZED",
          paymentStatus:
            finalizedRecord.payment_status === "PAID"
              ? "Paid"
              : finalizedRecord.payment_status === "PARTIALLY_PAID"
                ? "Partially paid"
                : "Unpaid",
          amountPaid: (finalizedRecord.amount_paid_paise || 0) / 100,
          discount: discountRupees,
          taxRatePercent: taxRatePercent,
          patientId: patient.id,
        }
        onChange(updatedBill)
        onFinalized?.(finalizedRecord)
      }

      // Automatically navigate to Bill Preview page
      go("bill-preview")
    } catch (err: unknown) {
      console.error("Failed to finalize invoice:", err)
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to finalize invoice. Record preserved.",
      )
    } finally {
      setIsFinalizing(false)
    }
  }

  useEffect(() => {
    const handleShortcut = (e: Event) => {
      const customEvent = e as CustomEvent<{ action: string }>
      const { action } = customEvent.detail || {}
      if (action === "add-bill-item") {
        addItem()
      } else if (action === "save-draft") {
        if (!isFinalized && !isSaving) {
          handleSaveDraft()
        }
      }
    }
    window.addEventListener("cliniqo-shortcut", handleShortcut)
    return () => {
      window.removeEventListener("cliniqo-shortcut", handleShortcut)
    }
  }, [bill, isFinalized, isSaving])

  return (
    <>
      <AppHeader
        title={isFinalized ? "View finalized bill" : "Create bill"}
        subtitle={`${patient.name} · ${getPublicPatientId(patient)}`}
      >
        <IconButton
          className="topbar-back"
          label="Back to patient profile"
          onClick={() => go("patient-profile")}
        >
          <ArrowLeft size={18} />
        </IconButton>
        {!isFinalized && (
          <Button
            variant="billing"
            icon={ReceiptIndianRupee}
            disabled={!canFinalize || isFinalizing || isSaving}
            loading={isFinalizing}
            onClick={handleFinalizeBill}
          >
            {isFinalizing ? "Finalizing bill..." : "Finalize bill"}
          </Button>
        )}
        {isFinalized && (
          <Button
            variant="billing"
            title="Print bill (Ctrl+P)"
            onClick={() => go("bill-preview")}
          >
            Print bill
          </Button>
        )}
      </AppHeader>

      <div className="page-content billing-page">
        {saveFeedback && (
          <div className="success-banner" role="status" aria-live="polite">
            <SavedBookmarkIcon size={19} className="shrink-0" />
            <div>
              <strong>{saveFeedback}</strong>
              <span>Changes are saved on this device.</span>
            </div>
          </div>
        )}

        {errorMessage && (
          <div
            className="error-box"
            role="alert"
            style={{
              marginBottom: "16px",
              padding: "12px",
              backgroundColor: "#fee2e2",
              color: "#b91c1c",
              borderRadius: "8px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <AlertCircle size={18} />
            <span>{errorMessage}</span>
          </div>
        )}

        {isFinalized && (
          <div className="bill-immutable-callout">
            <ShieldCheck size={20} style={{ flexShrink: 0 }} />
            <div>
              <strong>Finalized Medical Invoice (Immutable)</strong>
              <p style={{ margin: 0, fontSize: "11px", opacity: 0.9 }}>
                This invoice has been finalized in accordance with clinical and
                financial audit integrity standards. Line items, quantities, and
                totals are locked and cannot be edited.
              </p>
            </div>
          </div>
        )}

        <div className="patient-strip">
          <span className="avatar subtle">{patient.initials}</span>
          <div>
            <strong>{patient.name}</strong>
            <small>
              {formatPatientAgeGender(
                patient.age,
                patient.gender,
                "years",
                patient.ageMonths,
              )}{" "}
              · {patient.phone || "—"}
            </small>
          </div>
          <StatusPill tone={isFinalized ? "success" : "warning"}>
            {isFinalized ? "Finalized bill" : "Local draft"}
          </StatusPill>
        </div>

        <FormSection icon={ReceiptIndianRupee} title="Bill details">
          <div className="form-grid four bill-meta">
            <Field label="Invoice number">
              <TextInput
                value={bill.invoiceNumber}
                disabled={isFinalized}
                onChange={(event) =>
                  onChange({ ...bill, invoiceNumber: event.target.value })
                }
              />
            </Field>
            <Field label="Invoice date">
              <TextInput
                type="date"
                value={bill.date}
                disabled={isFinalized}
                onChange={(event) =>
                  onChange({ ...bill, date: event.target.value })
                }
              />
            </Field>
            <Field label="Payment status">
              <SelectInput
                value={paymentStatus}
                disabled={isFinalized || totalRupees <= 0}
                onChange={(event) => updatePaymentStatus(event.target.value)}
                aria-label="Payment status"
              >
                <option value="Unpaid">Unpaid</option>
                <option value="Partially paid" disabled>Partially paid</option>
                <option value="Paid">Paid</option>
              </SelectInput>
            </Field>
            <Field label="GST / Tax configuration">
              <SelectInput
                value={String(bill.taxRatePercent ?? 0)}
                disabled={isFinalized}
                onChange={(event) =>
                  onChange({
                    ...bill,
                    taxRatePercent: Number(event.target.value),
                  })
                }
              >
                <option value="0">0% (GST Exempt / Nil)</option>
                <option value="5">5% GST</option>
                <option value="12">12% GST</option>
                <option value="18">18% GST</option>
              </SelectInput>
            </Field>
          </div>

          {BILL_CHARGE_CATEGORIES.map((category) => {
            const categoryItems = bill.items.filter(
              (item) => normalizeBillItemCategory(item.category) === category,
            )
            const categorySubtotal =
              sectionTotals[category]?.subtotalRupees ?? 0

            return (
              <div className="bill-category-section" key={category}>
                <div className="bill-category-section-head">
                  <div>
                    <strong>{category}</strong>
                    <small>
                      {categoryItems.length}{" "}
                      {categoryItems.length === 1 ? "charge" : "charges"}
                    </small>
                  </div>
                  <span className="bill-category-subtotal">
                    Subtotal: ₹
                    {categorySubtotal.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </span>
                </div>

                {!isFinalized && (
                  <div className="bill-category-add-row">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Plus}
                      title={`Add item to ${category} (Ctrl+Shift+I)`}
                      onClick={() => addItem(category)}
                    >
                      Add Charge
                    </Button>
                  </div>
                )}

                {categoryItems.length > 0 ? (
                  <>
                    <div className="bill-items-head">
                      <span>Service or item</span>
                      <span>Qty</span>
                      <span>Unit Rate (₹)</span>
                      <span>Amount (₹)</span>
                      <span />
                    </div>

                    <div className="bill-items">
                      {categoryItems.map((item) => (
                        <div className="bill-item-row" key={item.id}>
                          <TextInput
                            aria-label="Service or item"
                            value={item.description}
                            disabled={isFinalized}
                            onChange={(event) =>
                              updateItem(item.id, {
                                description: event.target.value,
                              })
                            }
                            placeholder={`e.g. ${category} item`}
                          />
                          <TextInput
                            aria-label="Quantity"
                            type="number"
                            min="1"
                            disabled={isFinalized}
                            value={item.quantity}
                            onChange={(event) =>
                              updateItem(item.id, {
                                quantity: Math.max(
                                  1,
                                  Number(event.target.value),
                                ),
                              })
                            }
                          />
                          <div className="money-input">
                            <IndianRupee size={14} />
                            <input
                              aria-label="Rate"
                              type="number"
                              min="0"
                              disabled={isFinalized}
                              value={item.rate || ""}
                              onChange={(event) =>
                                updateItem(item.id, {
                                  rate: Math.max(0, Number(event.target.value)),
                                })
                              }
                              placeholder="0"
                            />
                          </div>
                          <strong>
                            ₹
                            {(item.quantity * item.rate).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                              },
                            )}
                          </strong>
                          <IconButton
                            label="Remove item"
                            onClick={() => removeItem(item.id)}
                            disabled={isFinalized || bill.items.length === 1}
                          >
                            <Trash2 size={16} />
                          </IconButton>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="bill-category-empty">
                    No charges added under {category}.
                  </p>
                )}
              </div>
            )
          })}

          <div className="form-grid one" style={{ marginTop: "18px" }}>
            <Field label="Invoice / Payment remarks (Optional)">
              <TextInput
                value={bill.notes ?? ""}
                disabled={isFinalized}
                onChange={(event) =>
                  onChange({ ...bill, notes: event.target.value })
                }
                placeholder="e.g. UPI Ref / Cheque # / Insurance Pre-auth note"
              />
            </Field>
          </div>

          <div className="bill-summary">
            {BILL_CHARGE_CATEGORIES.map((category) => {
              const sec = sectionTotals[category]
              if (!sec || sec.itemCount === 0) return null
              return (
                <div key={category} className="bill-summary-category">
                  <span>{category}</span>
                  <strong>
                    ₹
                    {sec.subtotalRupees.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                </div>
              )
            })}
            <div>
              <span>Subtotal</span>
              <strong>
                ₹
                {subtotalRupees.toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </div>
            <label>
              <span>Discount</span>
              <div className="money-input">
                <IndianRupee size={14} />
                <input
                  aria-label="Discount"
                  type="number"
                  min="0"
                  disabled={isFinalized}
                  value={bill.discount || ""}
                  onChange={(event) =>
                    onChange({
                      ...bill,
                      discount: Math.max(0, Number(event.target.value)),
                    })
                  }
                  placeholder="0"
                />
              </div>
            </label>
            {taxRatePercent > 0 && (
              <div>
                <span>Tax ({taxRatePercent}% GST)</span>
                <strong>
                  + ₹
                  {taxRupees.toLocaleString("en-IN", {
                    minimumFractionDigits: 2,
                  })}
                </strong>
              </div>
            )}
            <div className="bill-total">
              <span>Grand Total</span>
              <strong>
                ₹
                {totalRupees.toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                })}
              </strong>
            </div>
            <label>
              <span>Amount already paid</span>
              <div className="money-input">
                <IndianRupee size={14} />
                <input
                  aria-label="Amount already paid"
                  type="number"
                  min="0"
                  max={totalRupees}
                  step="0.01"
                  disabled={isFinalized}
                  value={amountPaidInput}
                  onChange={(event) => handleAmountPaidInput(event.target.value)}
                />
              </div>
            </label>
            <div>
              <span>Balance due</span>
              <strong>₹{Math.max(0, totalRupees - amountPaidRupees).toLocaleString("en-IN", { minimumFractionDigits: 2 })}</strong>
            </div>
          </div>
        </FormSection>

        <div className="patient-form-actions">
          <div>
            <strong>
              {isFinalized ? "Finalized medical invoice" : "Review bill draft"}
            </strong>
          </div>
          <Button variant="ghost" onClick={() => go("patient-profile")}>
            {isFinalized ? "Back to patient" : "Cancel"}
          </Button>
          {!isFinalized && (
            <Button
              variant="billing"
              icon={ReceiptIndianRupee}
              disabled={!canFinalize || isFinalizing || isSaving}
              loading={isFinalizing}
              onClick={handleFinalizeBill}
            >
              {isFinalizing ? "Finalizing bill..." : "Finalize bill"}
            </Button>
          )}
          {isFinalized && (
            <Button
              variant="billing"
              onClick={() => go("bill-preview")}
            >
              Print bill
            </Button>
          )}
        </div>
      </div>
    </>
  )
}

export default BillForm
