import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { Button, ConfirmDialog, StatusPill } from "../common"
import {
  getLocalInvoices,
  updateLocalInvoicePayment,
  type DesktopSessionContext,
  type LocalInvoiceRecord,
} from "../../desktop/desktop-bridge"
import { formatDateDDMMYYYY, type Patient } from "../../types"
import { ChevronRight, Plus, ReceiptIndianRupee } from "lucide-react"

export function InvoicesTab({
  patient,
  desktopSession,
  onStartBill,
  onCountChange,
}: {
  patient: Patient
  desktopSession?: DesktopSessionContext | null
  onStartBill?: (patient: Patient, invoice?: LocalInvoiceRecord) => void
  onCountChange?: (count: number) => void
}) {
  const [invoices, setInvoices] = useState<LocalInvoiceRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [updatingInvoiceId, setUpdatingInvoiceId] = useState<string | null>(null)
  const [invoicePendingPayment, setInvoicePendingPayment] = useState<LocalInvoiceRecord | null>(null)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const clinicId = desktopSession?.clinic_id || "web-clinic"

  const markInvoicePaid = async (invoice: LocalInvoiceRecord) => {
    if (updatingInvoiceId || invoice.status !== "FINALIZED") return
    setPaymentError(null)
    setUpdatingInvoiceId(invoice.id)
    try {
      const updated = await updateLocalInvoicePayment(
        clinicId,
        invoice.id,
        Math.max(0, Number(invoice.total_paise) || 0),
      )
      if (!updated) throw new Error("Invoice payment could not be updated.")
      setInvoices((current) =>
        current.map((record) => (record.id === updated.id ? updated : record)),
      )
    } catch (error) {
      setPaymentError(
        error instanceof Error ? error.message : "Could not mark invoice as paid.",
      )
    } finally {
      setUpdatingInvoiceId(null)
    }
  }

  useEffect(() => {
    let mounted = true
    setLoading(true)
    const loadInvoices = () => getLocalInvoices(clinicId, patient.id)
    loadInvoices()
      .then((records) => {
        if (mounted) {
          setInvoices(records)
          onCountChange?.(records.length)
          setLoading(false)
        }
      })
      .catch((err) => {
        console.error("Failed to load patient invoices:", err)
        if (mounted) setLoading(false)
      })
    const handleInvoiceUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ clinicId: string }>).detail
      if (detail?.clinicId === clinicId) {
        loadInvoices().then((records) => {
          if (mounted) {
            setInvoices(records)
            onCountChange?.(records.length)
          }
        })
      }
    }
    window.addEventListener("cliniqo:invoice-updated", handleInvoiceUpdate)
    return () => {
      mounted = false
      window.removeEventListener("cliniqo:invoice-updated", handleInvoiceUpdate)
    }
  }, [desktopSession?.clinic_id, onCountChange, patient.id])

  return (
    <section className="panel record-list">
      <div className="panel-head">
        <div>
          <h2>Patient invoices</h2>
        </div>
        <Button size="sm" variant="billing" icon={Plus} onClick={() => onStartBill?.(patient)}>
          New bill
        </Button>
      </div>
      {loading ? (
        <div className="p-8 text-center text-slate-500 dark:text-slate-400">
          <p className="text-sm">Loading invoice records...</p>
        </div>
      ) : invoices.length > 0 ? (
        invoices.map((inv, idx) => {
          const match = inv.invoice_number.match(/INV-\d+-(\d+)/i)
          const seqPrefix = match
            ? `#${match[1].padStart(3, "0")}`
            : `#${String(idx + 1).padStart(3, "0")}`
          const totalPaise = Math.max(0, Number(inv.total_paise) || 0)
          const storedPaidPaise = Number(inv.amount_paid_paise)
          const amountPaidPaise = Math.min(
            totalPaise,
            Math.max(
              0,
              Number.isFinite(storedPaidPaise)
                ? storedPaidPaise
                : inv.payment_status === "PAID"
                  ? totalPaise
                  : 0,
            ),
          )
          const isPaid = totalPaise > 0 && amountPaidPaise >= totalPaise
          const isPartiallyPaid = amountPaidPaise > 0 && amountPaidPaise < totalPaise
          const amountPaid = amountPaidPaise / 100
          const balanceDuePaise = Math.max(0, totalPaise - amountPaidPaise)
          const balanceDue = balanceDuePaise / 100
          return (
            <div className="invoice-record-row" key={inv.id}>
              <button
                className="invoice-record-main"
                onClick={() => onStartBill?.(patient, inv)}
              >
                <span className="record-icon">
                  <ReceiptIndianRupee size={18} />
                </span>
                <span>
                  <strong>
                    {seqPrefix} · {inv.invoice_number} · ₹
                    {(totalPaise / 100).toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                  <small>
                    {inv.invoice_date
                      ? formatDateDDMMYYYY(inv.invoice_date)
                      : inv.created_at
                        ? formatDateDDMMYYYY(inv.created_at)
                        : "Today"}{" "}
                    · {inv.items ? inv.items.length : 0}{" "}
                    {inv.items && inv.items.length === 1 ? "item" : "items"}
                  </small>
                  {isPartiallyPaid && (
                    <small>
                      Balance due · ₹
                      {balanceDue.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </small>
                  )}
                </span>
                <div style={{ display: "flex", gap: "6px" }}>
                  <StatusPill
                    tone={isPaid ? "success" : isPartiallyPaid ? "warning" : "neutral"}
                  >
                    {isPaid
                      ? "Paid"
                      : isPartiallyPaid
                        ? `Partially paid · ₹${amountPaid.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
                        : "Unpaid"}
                  </StatusPill>
                </div>
                <ChevronRight size={17} />
              </button>
              {!isPaid && totalPaise > 0 && inv.status === "FINALIZED" && (
                <Button
                  size="sm"
                  variant="billing"
                  loading={updatingInvoiceId === inv.id}
                  disabled={updatingInvoiceId !== null}
                  aria-label={`Mark ${inv.invoice_number} paid after receiving ₹${balanceDue.toFixed(2)}`}
                  title={`Record remaining ₹${balanceDue.toFixed(2)} as received`}
                  onClick={() => setInvoicePendingPayment(inv)}
                >
                  Mark paid
                </Button>
              )}
            </div>
          )
        })
      ) : (
        <div className="empty-state compact">
          <ReceiptIndianRupee size={25} />
          <h2>No invoices recorded</h2>
          <p>
            Create an itemized invoice for consultation, tests, or clinical
            procedures.
          </p>
          <Button variant="billing" icon={Plus} onClick={() => onStartBill?.(patient)}>
            Create first bill
          </Button>
        </div>
      )}
      {paymentError && (
        <p className="error-box mt-3" role="alert">
          {paymentError}
        </p>
      )}
      {invoicePendingPayment && (() => {
        const totalPaise = Math.max(0, Number(invoicePendingPayment.total_paise) || 0)
        const paidPaise = Math.min(
          totalPaise,
          Math.max(0, Number(invoicePendingPayment.amount_paid_paise) || 0),
        )
        const remainingRupees = (totalPaise - paidPaise) / 100
        const dialog = (
          <ConfirmDialog
            isOpen
            title="Mark invoice as paid?"
            description={`Confirm that the remaining ₹${remainingRupees.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} has been received for ${invoicePendingPayment.invoice_number}. This will mark the existing invoice as fully paid.`}
            confirmText="Yes, mark paid"
            cancelText="Cancel"
            isLoading={invoicePendingPayment?.id === updatingInvoiceId}
            onConfirm={() => {
              if (!invoicePendingPayment) return
              void markInvoicePaid(invoicePendingPayment).then(() =>
                setInvoicePendingPayment(null),
              )
            }}
            onCancel={() => setInvoicePendingPayment(null)}
          />
        )
        return typeof document !== "undefined"
          ? createPortal(dialog, document.body)
          : dialog
      })()}
    </section>
  )
}
