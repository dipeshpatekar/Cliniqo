import { Fragment, useState, useEffect } from "react"
import {
  ArrowLeft,
  Printer,
  MessageCircle,
  ReceiptIndianRupee,
  Edit3,
  Paperclip,
  AlertCircle,
  RefreshCw,
  Check,
} from "lucide-react"
import {
  BILL_CHARGE_CATEGORIES,
  formatDateDDMMYYYY,
  formatPatientAgeGender,
  getPublicPatientId,
  type Page,
  type Patient,
  type BillData,
  type BillLayoutPreferences,
} from "../../types"
import {
  computeCategorizedBillTotals,
  normalizeBillItemCategory,
  numberToIndianWords,
} from "../../utils/billing"
import { formatDocumentPatientText } from "../../utils/documentFormat"
import { cn } from "../../utils/cn"
import { Button, IconButton, Modal } from "../common"
import { AppHeader } from "../layout"
import { PrescriptionLetterhead } from "../consultation/PrescriptionLetterhead"
import {
  getClinicProfile,
  getDoctorProfile,
  type ClinicProfile,
  type DoctorProfile,
  type DesktopSessionContext,
} from "../../desktop/desktop-bridge"

export interface BillPreviewProps {
  go: (page: Page) => void
  patient: Patient
  bill: BillData
  bannerImage: { src: string; name: string } | null
  signatureImage: { src: string; name: string } | null
  layout: BillLayoutPreferences
  returnPage: "bill-form" | "settings" | "patient-profile"
  desktopSession?: DesktopSessionContext | null
  onBackToPatient?: (patientId?: string) => void
}

export function BillPreview({
  go,
  patient,
  bill,
  bannerImage,
  signatureImage,
  layout,
  returnPage,
  desktopSession,
  onBackToPatient,
}: BillPreviewProps) {
  const [whatsapp, setWhatsapp] = useState(false)
  const [delivery, setDelivery] = useState<"confirm" | "sending" | "queued">(
    "confirm",
  )

  const [clinicProfile, setClinicProfile] = useState<ClinicProfile | null>(null)
  const [doctorProfile, setDoctorProfile] = useState<DoctorProfile | null>(null)
  const [clinicLogo, setClinicLogo] = useState<string | null>(null)

  const handleBack = (e?: React.MouseEvent) => {
    e?.preventDefault()
    if (returnPage === "settings") {
      go("settings")
      return
    }
    if (onBackToPatient) {
      onBackToPatient(bill.patientId || patient.id)
      return
    }
    go("patient-profile")
  }

  useEffect(() => {
    if (desktopSession?.clinic_id) {
      getClinicProfile(desktopSession.clinic_id).then((p) => {
        if (p) setClinicProfile(p)
      })
      if (typeof window !== "undefined" && window.localStorage) {
        const storedLogo =
          window.localStorage.getItem(
            `cliniqo_clinic_logo_${desktopSession.clinic_id}`,
          ) || window.localStorage.getItem("cliniqo_clinic_logo")
        if (storedLogo) setClinicLogo(storedLogo)
      }
    }
    if (desktopSession?.doctor_id) {
      getDoctorProfile(desktopSession.doctor_id).then((doc) => {
        if (doc) setDoctorProfile(doc)
      })
    }
  }, [desktopSession?.clinic_id, desktopSession?.doctor_id])

  useEffect(() => {
    if (typeof window === "undefined") return
    const handleProfileUpdate = (e: Event) => {
      const customEvent = e as CustomEvent
      const detail = customEvent.detail
      if (!detail) return
      if (detail.type === "doctor") {
        setDoctorProfile(detail.profile)
      } else if (detail.type === "clinic") {
        setClinicProfile(detail.profile)
      } else if (detail.type === "clinic-logo") {
        setClinicLogo(detail.logo ?? null)
      }
    }

    window.addEventListener("cliniqo:profile-updated", handleProfileUpdate)
    return () => {
      window.removeEventListener("cliniqo:profile-updated", handleProfileUpdate)
    }
  }, [])

  const {
    subtotalRupees,
    discountRupees,
    taxRatePercent,
    taxRupees,
    totalRupees,
    sectionTotals,
  } = computeCategorizedBillTotals(bill.items, bill.discount, bill.taxRatePercent)

  const validBillItems = bill.items.filter((item) => item.description.trim())
  let runningSr = 0
  const categorizedSections = BILL_CHARGE_CATEGORIES.map((category) => ({
    category,
    items: validBillItems.filter(
      (item) => normalizeBillItemCategory(item.category) === category,
    ),
    subtotalRupees: sectionTotals[category]?.subtotalRupees ?? 0,
  })).filter((sec) => sec.items.length > 0)

  const formattedDate = bill.date ? formatDateDDMMYYYY(bill.date) : "—"

  const isFinalized = bill.status === "FINALIZED"
  const doctorName =
    patient.attendingDoctorName?.trim() ||
    doctorProfile?.full_name ||
    desktopSession?.doctor_name ||
    "Doctor"

  const handlePrint = (e?: React.MouseEvent) => {
    e?.preventDefault()
    if (typeof window !== "undefined") {
      window.print()
    }
  }

  const sendBill = () => {
    setDelivery("sending")
    window.setTimeout(() => setDelivery("queued"), 900)
  }

  return (
    <>
      <AppHeader
        title={returnPage === "settings" ? "Bill layout preview" : "Bill preview"}
        subtitle={
          returnPage === "settings"
            ? "Sample preview · Layout changes apply to all future bills"
            : `${bill.invoiceNumber} · ${bill.paymentStatus} · ${
                isFinalized ? "Finalized" : "Draft"
              }`
        }
      >
        <IconButton
          className="topbar-back"
          label={
            returnPage === "settings"
              ? "Back to bill settings"
              : returnPage === "patient-profile" || isFinalized
                ? "Back to patient profile"
                : "Back to bill"
          }
          onClick={handleBack}
        >
          <ArrowLeft size={18} />
        </IconButton>
        <Button
          type="button"
          variant="secondary"
          icon={Printer}
          onClick={handlePrint}
        >
          Print bill
        </Button>
        <Button
          icon={MessageCircle}
          disabled
          className="opacity-50 cursor-not-allowed"
        >
          Send on WhatsApp
        </Button>
      </AppHeader>

      <div className="preview-page">
        <div className="preview-note bill-preview-note">
          <ReceiptIndianRupee size={17} />
          <span>
            {isFinalized
              ? "Finalized tax invoice. Ready for patient delivery and printing."
              : "Review the bill draft details before finalizing or printing."}
          </span>
          {!isFinalized && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => go("bill-form")}
              icon={Edit3}
            >
              Edit bill
            </Button>
          )}
        </div>

        <article
          className="prescription-paper bill-paper"
          id="printable-bill"
          style={{
            paddingTop: layout.topSpacingMm
              ? `calc(44px + ${layout.topSpacingMm}mm)`
              : undefined,
            ["--bill-top-spacing" as any]: `${layout.topSpacingMm || 0}mm`,
          }}
        >
          <PrescriptionLetterhead
            bannerVisible={layout.showBanner}
            bannerImage={bannerImage}
            showClinicLogo={layout.showClinicLogo}
            showClinicEmail={layout.showClinicEmail}
            clinicLogo={clinicLogo}
            clinicProfile={clinicProfile}
            doctorProfile={doctorProfile}
            desktopSession={desktopSession}
            doctorNameOverride={patient.attendingDoctorName}
            doctorQualificationOverride={patient.attendingDoctorQualification}
            doctorRegistrationOverride={patient.attendingDoctorRegistration}
          />

          <div className="doc-title-bar">
            <h2>BILL / INVOICE</h2>
          </div>

          <section className="rx-patient doc-meta-grid">
            <div className="doc-meta-col">
              <div className="doc-meta-row">
                <span>PATIENT NAME</span>
                <span className="doc-meta-colon">:</span>
                <strong className="bill-patient-name">
                  <span className="rx-patient-name-val">
                    {formatDocumentPatientText(patient.name) || "—"}
                  </span>
                </strong>
              </div>
              <div className="doc-meta-row">
                <span>AGE / SEX</span>
                <span className="doc-meta-colon">:</span>
                <strong>
                  {formatDocumentPatientText(
                    formatPatientAgeGender(
                      patient.age,
                      patient.gender,
                      "yrs",
                      patient.ageMonths,
                    ),
                  ) || "—"}
                </strong>
              </div>
              <div className="doc-meta-row">
                <span>ADDRESS</span>
                <span className="doc-meta-colon">:</span>
                <strong>
                  {formatDocumentPatientText(patient.address) || "—"}
                </strong>
              </div>
              <div className="doc-meta-row">
                <span>PHONE</span>
                <span className="doc-meta-colon">:</span>
                <strong>{patient.phone?.trim() || "—"}</strong>
              </div>
            </div>
            <div className="doc-meta-col">
              <div className="doc-meta-row">
                <span>PATIENT ID</span>
                <span className="doc-meta-colon">:</span>
                <strong>{getPublicPatientId(patient)}</strong>
              </div>
              <div className="doc-meta-row bill-number">
                <span>BILL NO.</span>
                <span className="doc-meta-colon">:</span>
                <strong>{bill.invoiceNumber}</strong>
              </div>
              <div className="doc-meta-row">
                <span>BILL DATE</span>
                <span className="doc-meta-colon">:</span>
                <strong>{formattedDate}</strong>
              </div>
              <div className="doc-meta-row">
                <span>INCHARGE DR.</span>
                <span className="doc-meta-colon">:</span>
                <strong>{formatDocumentPatientText(doctorName)}</strong>
              </div>
              <div className="doc-meta-row">
                <span>PAYMENT STATUS</span>
                <span className="doc-meta-colon">:</span>
                <strong>{formatDocumentPatientText(bill.paymentStatus)}</strong>
              </div>
            </div>
          </section>

          <section className="bill-document">
            <table>
              <thead>
                <tr>
                  <th style={{ width: "42px" }}>SR.</th>
                  <th>PARTICULAR NAME</th>
                  <th style={{ width: "70px" }}>QTY</th>
                  <th style={{ width: "110px" }}>CHARGE</th>
                  <th style={{ width: "120px" }}>AMOUNT</th>
                </tr>
              </thead>
              <tbody>
                {categorizedSections.map((section) => (
                  <Fragment key={section.category}>
                    <tr className="bill-category-row">
                      <td colSpan={5}>
                        <strong>{section.category.toUpperCase()}</strong>
                      </td>
                    </tr>
                    {section.items.map((item) => {
                      runningSr += 1
                      return (
                        <tr key={item.id}>
                          <td>{runningSr})</td>
                          <td>{item.description}</td>
                          <td>{item.quantity}</td>
                          <td>
                            ₹
                            {(item.rate ?? 0).toLocaleString("en-IN", {
                              minimumFractionDigits: 2,
                            })}
                          </td>
                          <td>
                            ₹
                            {((item.quantity ?? 1) * (item.rate ?? 0)).toLocaleString(
                              "en-IN",
                              {
                                minimumFractionDigits: 2,
                              },
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
            <div className="bill-summary-grid">
              <div className="bill-in-words">
                <span>IN WORDS :</span>{" "}
                <strong>{numberToIndianWords(totalRupees)}</strong>
              </div>
              <div className="bill-document-totals">
                <div>
                  <span>SUBTOTAL</span>
                  <strong>
                    ₹
                    {subtotalRupees.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                </div>
                {discountRupees > 0 && (
                  <div>
                    <span>DISCOUNT</span>
                    <strong>
                      − ₹
                      {discountRupees.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </strong>
                  </div>
                )}
                {taxRatePercent > 0 && (
                  <div>
                    <span>GST ({taxRatePercent}%)</span>
                    <strong>
                      + ₹
                      {taxRupees.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                      })}
                    </strong>
                  </div>
                )}
                <div className="grand-total">
                  <span>TOTAL AMOUNT</span>
                  <strong>
                    ₹
                    {totalRupees.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                </div>
                <div>
                  <span>PAID AMOUNT</span>
                  <strong>
                    ₹
                    {(bill.paymentStatus === "Paid" ? totalRupees : 0).toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                </div>
                <div>
                  <span>BALANCE AMOUNT</span>
                  <strong>
                    ₹
                    {(bill.paymentStatus === "Paid" ? 0 : totalRupees).toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}
                  </strong>
                </div>
              </div>
            </div>
          </section>

          <footer className="rx-footer bill-footer">
            <div>
              <span>For {clinicProfile?.name || "Authorized Clinic"}</span>
              <strong>Authorized medical services bill</strong>
            </div>
            <div
              className={cn(
                "signature",
                !layout.showSignature && "rx-content-hidden",
              )}
            >
              {signatureImage && (
                <img
                  src={signatureImage.src}
                  alt={`${doctorName}’s signature`}
                />
              )}
              <span>Doctor’s signature</span>
              <strong>{doctorName}</strong>
            </div>
          </footer>
        </article>
      </div>

      {whatsapp && (
        <Modal
          title="Bill WhatsApp flow preview"
          description="Frontend-only illustration; no message or PDF will be created."
          onClose={() => setWhatsapp(false)}
        >
          {delivery === "confirm" && (
            <>
              <div className="send-summary">
                <span className="avatar">{patient.initials}</span>
                <div>
                  <small>Patient</small>
                  <strong className="bill-patient-name">
                <span className="rx-patient-name-val">{patient.name}</span>
              </strong>
                  <span>{patient.phone}</span>
                </div>
              </div>
              <div className="document-row">
                <span>
                  <ReceiptIndianRupee size={20} />
                </span>
                <div>
                  <strong>Bill · {bill.invoiceNumber}</strong>
                  <small>
                    ₹
                    {totalRupees.toLocaleString("en-IN", {
                      minimumFractionDigits: 2,
                    })}{" "}
                    · Local preview only
                  </small>
                </div>
                <Paperclip size={16} />
              </div>
              <div className="delivery-disclaimer">
                <AlertCircle size={17} />
                <p>
                  No API request is sent. Real queued and delivery states
                  require a WhatsApp provider response.
                </p>
              </div>
              <div className="modal-actions">
                <Button variant="ghost" onClick={() => setWhatsapp(false)}>
                  Cancel
                </Button>
                <Button icon={MessageCircle} onClick={sendBill}>
                  Preview queued state
                </Button>
              </div>
            </>
          )}
          {delivery === "sending" && (
            <div className="delivery-state">
              <span className="state-icon loading">
                <RefreshCw className="spin" size={25} />
              </span>
              <h3>Preparing demo state…</h3>
              <p>No external service is being contacted.</p>
            </div>
          )}
          {delivery === "queued" && (
            <div className="delivery-state">
              <span className="state-icon success">
                <Check size={25} />
              </span>
              <h3>Demo: bill queued</h3>
              <p>This illustrates provider acceptance; no bill was sent.</p>
              <div className="modal-actions">
                <Button onClick={() => setWhatsapp(false)}>Done</Button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  )
}

export default BillPreview
