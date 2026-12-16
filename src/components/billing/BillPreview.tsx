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
import {
  formatAvailablePatientAgeGender,
  formatDocumentPatientText,
} from "../../utils/documentFormat"
import { cn } from "../../utils/cn"
import { Button, IconButton, Modal } from "../common"
import { AppHeader } from "../layout"
import { PrescriptionLetterhead } from "../consultation/PrescriptionLetterhead"
import {
  getClinicProfile,
  getDoctorProfile,
  getStoredClinicProfile,
  getStoredClinicOwnerDoctor,
  resolveClinicOwnerDoctor,
  type ClinicOwnerDoctor,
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
  ownerDoctorName?: string | null
  ownerDoctorProfile?: DoctorProfile | null
  onBackToPatient?: (patientId?: string) => void
}

function formatInrAmount(amount: number): string {
  return `₹${amount.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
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
  ownerDoctorName: ownerDoctorNameProp,
  ownerDoctorProfile: ownerDoctorProfileProp,
  onBackToPatient,
}: BillPreviewProps) {
  const [whatsapp, setWhatsapp] = useState(false)
  const [delivery, setDelivery] = useState<"confirm" | "sending" | "queued">(
    "confirm",
  )

  const [clinicProfile, setClinicProfile] = useState<ClinicProfile | null>(() =>
    getStoredClinicProfile(desktopSession?.clinic_id),
  )
  const [doctorProfile, setDoctorProfile] = useState<DoctorProfile | null>(null)
  const [clinicOwnerDoctor, setClinicOwnerDoctor] =
    useState<ClinicOwnerDoctor | null>(() =>
      getStoredClinicOwnerDoctor(desktopSession?.clinic_id),
    )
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
    setClinicProfile(getStoredClinicProfile(desktopSession?.clinic_id))
    setClinicOwnerDoctor(getStoredClinicOwnerDoctor(desktopSession?.clinic_id))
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
    if (desktopSession?.clinic_id || desktopSession?.doctor_id) {
      resolveClinicOwnerDoctor(desktopSession?.clinic_id, desktopSession).then(
        (owner) => {
          if (owner) setClinicOwnerDoctor(owner)
        },
      )
    }
  }, [
    desktopSession?.clinic_id,
    desktopSession?.doctor_id,
    desktopSession?.doctor_name,
    desktopSession?.role,
  ])

  useEffect(() => {
    if (typeof window === "undefined") return
    const handleProfileUpdate = (e: Event) => {
      const customEvent = e as CustomEvent
      const detail = customEvent.detail
      if (!detail) return
      if (detail.type === "doctor") {
        setDoctorProfile(detail.profile)
        if (
          detail.profile?.full_name?.trim() &&
          (!desktopSession?.role ||
            desktopSession.role.toUpperCase() === "OWNER")
        ) {
          setClinicOwnerDoctor({
            clinic_id: desktopSession?.clinic_id || "",
            doctor_id: detail.profile.doctor_id || null,
            full_name: detail.profile.full_name.trim(),
            qualification: detail.profile.qualification || null,
            registration_number: detail.profile.registration_number || null,
          })
        }
      } else if (detail.type === "clinic") {
        setClinicProfile(detail.profile)
        if (detail.profile?.owner_doctor_name?.trim()) {
          setClinicOwnerDoctor({
            clinic_id: detail.profile.clinic_id || "",
            doctor_id: detail.profile.owner_doctor_id || null,
            full_name: detail.profile.owner_doctor_name.trim(),
            qualification: detail.profile.owner_doctor_qualification || null,
            registration_number:
              detail.profile.owner_doctor_registration_number || null,
          })
        }
      } else if (detail.type === "clinic-owner") {
        if (
          !desktopSession?.clinic_id ||
          !detail.profile?.clinic_id ||
          detail.profile.clinic_id === desktopSession.clinic_id
        ) {
          setClinicOwnerDoctor(detail.profile ?? null)
        }
      } else if (detail.type === "clinic-logo") {
        setClinicLogo(detail.logo ?? null)
      }
    }

    window.addEventListener("cliniqo:profile-updated", handleProfileUpdate)
    return () => {
      window.removeEventListener("cliniqo:profile-updated", handleProfileUpdate)
    }
  }, [desktopSession?.clinic_id, desktopSession?.role])

  const {
    subtotalRupees,
    discountRupees,
    taxRatePercent,
    taxRupees,
    totalRupees,
    sectionTotals,
  } = computeCategorizedBillTotals(
    bill.items,
    bill.discount,
    bill.taxRatePercent,
  )

  const validBillItems = bill.items.filter((item) => item.description.trim())
  const categorizedSections = BILL_CHARGE_CATEGORIES.map((category) => ({
    category,
    items: validBillItems.filter(
      (item) => normalizeBillItemCategory(item.category) === category,
    ),
    subtotalRupees: sectionTotals[category]?.subtotalRupees ?? 0,
  })).filter((sec) => sec.items.length > 0)

  const formattedDate = bill.date
    ? formatDateDDMMYYYY(bill.date).replace(/^—$/, "")
    : ""
  const patientDemographics = formatAvailablePatientAgeGender(
    patient.age,
    patient.gender,
    "yrs",
    patient.ageMonths,
  )

  const isFinalized = bill.status === "FINALIZED"
  const amountPaid = Math.min(
    totalRupees,
    Math.max(0, Number(bill.amountPaid ?? (bill.paymentStatus === "Paid" ? totalRupees : 0)) || 0),
  )
  const balanceDue = Math.max(0, totalRupees - amountPaid)
  // Always render the clinic's configured owner doctor on bills (never attending/consultant or non-owner staff)
  const isOwnerSession =
    !desktopSession?.role || desktopSession.role.toUpperCase() === "OWNER"
  const isStaffSession = desktopSession?.role?.toUpperCase() === "STAFF"

  const explicitOwnerName =
    ownerDoctorNameProp?.trim() ||
    ownerDoctorProfileProp?.full_name?.trim() ||
    clinicProfile?.owner_doctor_name?.trim() ||
    clinicOwnerDoctor?.full_name?.trim() ||
    ""

  const sessionOwnerFallback = isOwnerSession
    ? doctorProfile?.full_name?.trim() ||
      desktopSession?.doctor_name?.trim() ||
      ""
    : !isStaffSession && !explicitOwnerName
      ? doctorProfile?.full_name?.trim() ||
        desktopSession?.doctor_name?.trim() ||
        ""
      : ""

  const ownerDoctorName = explicitOwnerName || sessionOwnerFallback || "Doctor"

  const letterheadDoctorProfile: DoctorProfile | null =
    ownerDoctorProfileProp ||
    (explicitOwnerName
      ? isOwnerSession &&
        doctorProfile &&
        doctorProfile.full_name?.trim() === explicitOwnerName
        ? doctorProfile
        : {
            doctor_id:
              clinicOwnerDoctor?.doctor_id ||
              clinicProfile?.owner_doctor_id ||
              desktopSession?.doctor_id ||
              "owner",
            full_name: ownerDoctorName,
            email: clinicProfile?.email || "",
            phone: "",
            qualification:
              clinicOwnerDoctor?.qualification ||
              clinicProfile?.owner_doctor_qualification ||
              "",
            registration_number:
              clinicOwnerDoctor?.registration_number ||
              clinicProfile?.owner_doctor_registration_number ||
              "",
            gender: "Male",
          }
      : isOwnerSession || !isStaffSession
        ? doctorProfile
        : null)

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
        title={
          returnPage === "settings" ? "Bill layout preview" : "Bill preview"
        }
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
            showDoctorName={layout.showDoctorName !== false}
            bannerImage={bannerImage}
            showClinicLogo={layout.showClinicLogo}
            showClinicEmail={layout.showClinicEmail}
            clinicLogo={clinicLogo}
            clinicProfile={clinicProfile}
            doctorProfile={letterheadDoctorProfile}
            desktopSession={desktopSession}
            doctorNameOverride={ownerDoctorName}
          />
          <div className="bill-title-row">
            <h1 className="bill-document-title">INVOICE</h1>
          </div>
          <section className="rx-patient bill-patient-row">
            <div className="bill-patient-main">
              <span>Billed to</span>
              <strong className="bill-patient-name">
                <span className="rx-patient-name-val">
                  {formatDocumentPatientText(patient.name)}
                </span>
                {patientDemographics && (
                  <span className="bill-patient-demographics">
                    {" "}({patientDemographics})
                  </span>
                )}
              </strong>
            </div>
            <div>
              {getPublicPatientId(patient) && (
                <>
                  <span>Patient ID</span>
                  <strong>{getPublicPatientId(patient)}</strong>
                </>
              )}
            </div>
            {formattedDate && (
              <div>
                <span>Invoice date</span>
                <strong>{formattedDate}</strong>
              </div>
            )}
            <div>
              <span>Invoice no.</span>
              <strong>{bill.invoiceNumber}</strong>
            </div>
            {patient.phone?.trim() && (
              <div className="bill-patient-contact-row">
                <div className="bill-patient-contact-field">
                  <span>Phone</span>
                  <strong className="whitespace-nowrap">
                    {patient.phone.trim()}
                  </strong>
                </div>
              </div>
            )}
            {formatDocumentPatientText(patient.address) && (
              <div className="bill-patient-contact-row">
                <div className="bill-patient-contact-field">
                  <span>Address</span>
                  <strong>{formatDocumentPatientText(patient.address)}</strong>
                </div>
              </div>
            )}
          </section>

          <section className="bill-document">
            <table>
              <colgroup>
                <col className="bill-service-column" />
                <col className="bill-quantity-column" />
                <col className="bill-rate-column" />
                <col className="bill-amount-column" />
              </colgroup>
              <thead>
                <tr>
                  <th>Service</th>
                  <th>Qty</th>
                  <th>Rate</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {categorizedSections.map((section) => (
                  <Fragment key={section.category}>
                    <tr className="bill-category-row">
                      <td colSpan={4}>{section.category}</td>
                    </tr>
                    {section.items.map((item, itemIndex) => {
                      const isLastInSection = itemIndex === section.items.length - 1
                      return (
                        <tr
                          key={item.id}
                          className={
                            isLastInSection
                              ? "bill-document-item-row bill-document-item-row-last"
                              : "bill-document-item-row"
                          }
                        >
                          <td>
                            {item.description}
                          </td>
                          <td>{String(item.quantity ?? 1).padStart(2, "0")}</td>
                          <td>{formatInrAmount(item.rate ?? 0)}</td>
                          <td>
                            {formatInrAmount(
                              (item.quantity ?? 1) * (item.rate ?? 0),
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
              <div className="bill-document-totals">
                <div>
                  <span>SUBTOTAL</span>
                  <strong>{formatInrAmount(subtotalRupees)}</strong>
                </div>
                {discountRupees > 0 && (
                  <div>
                    <span>DISCOUNT</span>
                    <strong>− {formatInrAmount(discountRupees)}</strong>
                  </div>
                )}
                {taxRatePercent > 0 && (
                  <div>
                    <span>GST ({taxRatePercent}%)</span>
                    <strong>+ {formatInrAmount(taxRupees)}</strong>
                  </div>
                )}
                <div>
                  <span>PAYMENT STATUS</span>
                  <strong>{formatDocumentPatientText(bill.paymentStatus)}</strong>
                </div>
                <div className="grand-total">
                  <span>TOTAL AMOUNT</span>
                  <strong>{formatInrAmount(totalRupees)}</strong>
                </div>
                <div>
                  <span>AMOUNT PAID</span>
                  <strong>− {formatInrAmount(amountPaid)}</strong>
                </div>
                <div className="grand-total">
                  <span>BALANCE DUE</span>
                  <strong>{formatInrAmount(balanceDue)}</strong>
                </div>
              </div>
              <div className="bill-in-words">
                <span>Amount in words: </span>
                <strong>{numberToIndianWords(totalRupees)}</strong>
              </div>
            </div>
          </section>

          <footer className="rx-footer bill-footer">
            <div>
              <span>For {clinicProfile?.name || "Authorized Clinic"}</span>
              <strong>Authorized medical services bill</strong>
            </div>
            <div className="rx-footer-right">
              <div
                className={cn(
                  "signature",
                  !layout.showSignature && "rx-content-hidden",
                )}
              >
                {signatureImage && (
                  <img
                    src={signatureImage.src}
                    alt={`${ownerDoctorName}’s signature`}
                  />
                )}
                <span>Doctor’s signature</span>
                <strong>{ownerDoctorName}</strong>
              </div>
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
