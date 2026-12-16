import { useState, useEffect } from "react"
import {
  ArrowLeft,
  Printer,
  MessageCircle,
  AlertCircle,
  Edit3,
  FileText,
  Paperclip,
  RefreshCw,
  Check,
  X,
  UserRoundPlus,
} from "lucide-react"
import {
  formatDateDDMMYYYY,
  formatMedicineDose,
  formatPrescriptionDateWithTime,
  getPublicPatientId,
  type Page,
  type Patient,
  type Vitals,
  type ConsultationData,
  type Medicine,
  type ClinicalLibrary,
} from "../../types"
import { cn } from "../../utils/cn"
import { getGenuineAllergies } from "../../utils/allergy"
import {
  formatAvailablePatientAgeGender,
  formatDocumentPatientText,
} from "../../utils/documentFormat"
import { Button, IconButton, Modal, SavedBookmarkIcon } from "../common"
import { AppHeader } from "../layout"
import {
  getClinicProfile,
  getDoctorProfile,
  type ClinicProfile,
  type DoctorProfile,
  type DesktopSessionContext,
  type LocalPrescriptionRecord,
} from "../../desktop/desktop-bridge"
import { PrescriptionEditModal } from "./PrescriptionEditModal"
import { PrescriptionLetterhead } from "./PrescriptionLetterhead"
import { PrescriptionMedicinesTable } from "./PrescriptionMedicinesTable"
import { performPrescriptionPrintOnly } from "./prescriptionPrint"

export const BookmarkSuccessIcon = SavedBookmarkIcon

export interface PrescriptionPreviewProps {
  go: (page: Page) => void
  patient: Patient
  vitals: Vitals
  data: ConsultationData
  bannerVisible: boolean
  showDoctorName?: boolean
  bannerImage: { src: string; name: string } | null
  signatureImage: { src: string; name: string } | null
  showClinicLogo: boolean
  showClinicEmail: boolean
  showAllergyWarning: boolean
  returnPage: "consultation" | "settings" | "patient-profile"
  desktopSession?: DesktopSessionContext | null
  prescriptionRecord?: LocalPrescriptionRecord | null
  isHistorical?: boolean
  isNewlyFinalized?: boolean
  onRevisePrescription?: (
    medicinesOrData: any,
    reasonForRevision?: string,
  ) => Promise<void>
  itemsError?: string | null
  topSpacingMm?: number
  onAddPatient?: () => void
  clinicalLibrary?: ClinicalLibrary
  customChiefComplaints?: string[]
  customDiagnoses?: string[]
}

export function PrescriptionPreview({
  go,
  patient,
  vitals,
  data,
  bannerVisible,
  showDoctorName = true,
  bannerImage,
  signatureImage,
  showClinicLogo,
  showClinicEmail,
  showAllergyWarning,
  returnPage,
  desktopSession,
  prescriptionRecord,
  isHistorical,
  isNewlyFinalized,
  onRevisePrescription,
  itemsError,
  topSpacingMm = 0,
  onAddPatient,
  clinicalLibrary,
  customChiefComplaints,
  customDiagnoses,
}: PrescriptionPreviewProps) {
  const isViewingHistorical = Boolean(
    isHistorical ?? (!isNewlyFinalized && returnPage === "patient-profile"),
  )
  const [whatsapp, setWhatsapp] = useState(false)
  const [delivery, setDelivery] =
    useState<"confirm" | "sending" | "queued" | "failed">("confirm")
  const [showEditModal, setShowEditModal] = useState(false)

  const [clinicProfile, setClinicProfile] = useState<ClinicProfile | null>(null)
  const [doctorProfile, setDoctorProfile] = useState<DoctorProfile | null>(null)
  const [clinicLogo, setClinicLogo] = useState<string | null>(null)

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

  const handlePrint = (e?: React.MouseEvent) => {
    performPrescriptionPrintOnly(e)
  }

  useEffect(() => {
    const handleShortcut = (e: Event) => {
      const customEvent = e as CustomEvent<{ action?: string }>
      const { action } = customEvent.detail || {}
      if (action === "print" || action === "print-prescription") {
        handlePrint()
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "p" &&
        !e.shiftKey
      ) {
        if (e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        handlePrint()
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "f" &&
        !e.shiftKey
      ) {
        // Explicitly block Ctrl+F on Prescription Preview from triggering finalization
        e.preventDefault()
        e.stopPropagation()
      }
    }

    window.addEventListener("cliniqo-shortcut", handleShortcut)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("cliniqo-shortcut", handleShortcut)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [])

  const send = () => {
    setDelivery("sending")
    window.setTimeout(() => setDelivery("queued"), 1000)
  }

  return (
    <>
      <AppHeader
        title={
          returnPage === "settings"
            ? "Prescription layout preview"
            : prescriptionRecord
              ? `Prescription ${prescriptionRecord.prescription_number}`
              : "Prescription preview"
        }
        subtitle={
          returnPage === "settings"
            ? "Sample preview · Layout changes apply to all future prescriptions"
            : prescriptionRecord
              ? isViewingHistorical
                ? `${
                    prescriptionRecord.revision_number > 1
                      ? `Revision ${prescriptionRecord.revision_number}`
                      : "Original"
                  } · Finalized ${formatDateDDMMYYYY(prescriptionRecord.created_at)} · Read-only historical record`
                : `${prescriptionRecord.prescription_number} · Finalized ${formatDateDDMMYYYY(prescriptionRecord.created_at || new Date().toISOString())}`
              : "Local session preview · Not persisted"
        }
      >
        <IconButton
          className="topbar-back"
          label={
            returnPage === "settings"
              ? "Back to prescription settings"
              : returnPage === "patient-profile"
                ? "Back to patient profile"
                : "Back to consultation"
          }
          onClick={() => go(returnPage)}
        >
          <ArrowLeft size={18} />
        </IconButton>
        {prescriptionRecord &&
          prescriptionRecord.status === "ACTIVE" &&
          onRevisePrescription && (
            <Button
              type="button"
              variant="edit"
              icon={Edit3}
              onClick={() => setShowEditModal(true)}
            >
              Edit prescription
            </Button>
          )}
        <Button
          type="button"
          variant="secondary"
          icon={Printer}
          title="Print prescription (Ctrl+P)"
          onClick={handlePrint}
        >
          Print prescription
        </Button>
        <Button
          type="button"
          variant="secondary"
          icon={UserRoundPlus}
          title="Add patient (Ctrl+N)"
          onClick={() => {
            if (onAddPatient) {
              onAddPatient()
            } else {
              go("patient-form")
            }
          }}
        >
          Add Patient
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
        {itemsError && (
          <div
            className="no-print"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "12px 16px",
              marginBottom: "16px",
              backgroundColor: "#fef2f2",
              border: "1px solid #f87171",
              borderRadius: "8px",
              color: "#991b1b",
              fontSize: "0.875rem",
            }}
          >
            <AlertCircle
              size={18}
              style={{ flexShrink: 0, color: "#dc2626" }}
            />
            <div>
              <strong>Prescription Data Warning:</strong> {itemsError}
            </div>
          </div>
        )}
        {prescriptionRecord ? (
          <div className="preview-note">
            {!isViewingHistorical ? (
              <SavedBookmarkIcon className="preview-note-bookmark-icon shrink-0" />
            ) : (
              <AlertCircle size={17} />
            )}
            <span>
              {isViewingHistorical ? (
                <>
                  Viewing finalized historical prescription{" "}
                  <strong>{prescriptionRecord.prescription_number}</strong> (
                  {prescriptionRecord.revision_number > 1
                    ? `Revision ${prescriptionRecord.revision_number}`
                    : "Original"}
                  , {prescriptionRecord.status}).
                  {prescriptionRecord.status === "ACTIVE"
                    ? " Click 'Edit prescription' to append an immutable revision."
                    : " Historical revisions are read-only."}
                </>
              ) : (
                <>Prescription saved</>
              )}
            </span>
          </div>
        ) : (
          <div className="preview-note">
            <AlertCircle size={17} />
            <span>
              This is a browser preview using current consultation data. Backend
              storage is required for finalization and revision history.
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => go("consultation")}
              icon={Edit3}
            >
              Edit consultation
            </Button>
          </div>
        )}

        <article
          className="prescription-paper"
          id="printable-prescription"
          style={{
            paddingTop: topSpacingMm
              ? `calc(44px + ${topSpacingMm}mm)`
              : undefined,
            ["--rx-top-spacing" as any]: `${topSpacingMm || 0}mm`,
          }}
        >
          <PrescriptionLetterhead
            bannerVisible={bannerVisible}
            showDoctorName={showDoctorName}
            bannerImage={bannerImage}
            showClinicLogo={showClinicLogo}
            showClinicEmail={showClinicEmail}
            clinicLogo={clinicLogo}
            clinicProfile={clinicProfile}
            doctorProfile={doctorProfile}
            desktopSession={desktopSession}
          />

          {/* Patient and prescription metadata matching the reference layout. */}
          <section className="rx-patient">
            <div>
              <span>
                {formatAvailablePatientAgeGender(
                  patient.age,
                  patient.gender,
                  "yrs",
                  patient.ageMonths,
                )
                  ? "PATIENT NAME · AGE · GENDER"
                  : "PATIENT NAME"}
              </span>
              <strong className="rx-patient-info-val">
                <span className="rx-patient-name rx-patient-name-val">
                  {formatDocumentPatientText(patient.name)}
                </span>
                {formatAvailablePatientAgeGender(
                  patient.age,
                  patient.gender,
                  "yrs",
                  patient.ageMonths,
                ) && (
                  <span className="rx-patient-demographics rx-patient-age-gender">
                    {" "}
                    (
                    {formatAvailablePatientAgeGender(
                      patient.age,
                      patient.gender,
                      "yrs",
                      patient.ageMonths,
                    )}
                    )
                  </span>
                )}
              </strong>
              {formatDocumentPatientText(patient.address) && (
                <>
                  <small className="rx-patient-sub-label">ADDRESS</small>
                  <strong>{formatDocumentPatientText(patient.address)}</strong>
                </>
              )}
            </div>
            <div>
              {getPublicPatientId(patient) && (
                <>
                  <span>PATIENT ID</span>
                  <strong>{getPublicPatientId(patient)}</strong>
                </>
              )}
              {patient.phone?.trim() && (
                <>
                  <small className="rx-patient-sub-label">PHONE</small>
                  <strong className="whitespace-nowrap">
                    {patient.phone.trim()}
                  </strong>
                </>
              )}
            </div>
            <div>
              <span>RX NO.</span>
              <strong>
                {prescriptionRecord
                  ? prescriptionRecord.revision_number > 1
                    ? `${prescriptionRecord.prescription_number} (Rev ${prescriptionRecord.revision_number})`
                    : prescriptionRecord.prescription_number
                  : data.prescriptionNumber || "RX-PREVIEW"}
              </strong>
            </div>
            <div>
              {(data.date || data.time) && (
                <>
                  <span>DATE</span>
                  <strong>
                    {formatPrescriptionDateWithTime(
                      data.date,
                      data.time,
                    ).replace(/^—$/, "")}
                  </strong>
                </>
              )}
              {(data.attendingDoctorName?.trim() ||
                patient.attendingDoctorName?.trim()) && (
                <>
                  <small className="rx-patient-sub-label">INCHARGE DR.</small>
                  <strong>
                    {formatDocumentPatientText(
                      data.attendingDoctorName?.trim() ||
                        patient.attendingDoctorName?.trim(),
                    )}
                  </strong>
                </>
              )}
            </div>
          </section>

          {/* Vitals Row (no section heading; hidden completely if all empty) */}
          {Boolean(
            (vitals.systolic && vitals.diastolic) ||
              vitals.heartRate ||
              vitals.spo2 ||
              vitals.bsl ||
              vitals.temperature ||
              vitals.height ||
              vitals.weight,
          ) && (
            <section className="rx-vitals">
              {vitals.systolic && vitals.diastolic && (
                <div>
                  <span>BP</span>
                  <strong>{`${vitals.systolic}/${vitals.diastolic} mmHg`}</strong>
                </div>
              )}
              {vitals.heartRate && (
                <div>
                  <span>HEART RATE</span>
                  <strong>{`${vitals.heartRate} bpm`}</strong>
                </div>
              )}
              {vitals.spo2 && (
                <div>
                  <span className="rx-vital-spo2-label">SpO₂</span>
                  <strong>{`${vitals.spo2}%`}</strong>
                </div>
              )}
              {vitals.bsl && (
                <div>
                  <span>BSL</span>
                  <strong>{`${vitals.bsl} mg/dL`}</strong>
                </div>
              )}
              {vitals.temperature && (
                <div>
                  <span>TEMPERATURE</span>
                  <strong>{`${vitals.temperature} °F`}</strong>
                </div>
              )}
              {vitals.height && (
                <div>
                  <span>HEIGHT</span>
                  <strong>{`${vitals.height} cm`}</strong>
                </div>
              )}
              {vitals.weight && (
                <div>
                  <span>WEIGHT</span>
                  <strong>{`${vitals.weight} kg`}</strong>
                </div>
              )}
            </section>
          )}

          {/* Clinical Information Row (Chief Complaints, Medical History, Diagnosis; dynamic visibility) */}
          {(() => {
            const chiefComplaintText = data.chiefComplaint?.trim()
              ? `${data.chiefComplaint.trim()}${
                  data.symptomDuration?.trim()
                    ? ` · Duration: ${data.symptomDuration.trim()}`
                    : ""
                }`
              : null
            const medicalHistoryList = (data.conditions || []).filter(
              (c) => c && c.trim(),
            )
            const medicalHistoryText =
              medicalHistoryList.length > 0
                ? medicalHistoryList.join(", ")
                : isViewingHistorical || prescriptionRecord
                  ? null
                  : (patient as any).medical_conditions?.trim() || null
            const diagnosisText = data.diagnosis?.trim() || null

            if (!chiefComplaintText && !medicalHistoryText && !diagnosisText) {
              return null
            }

            return (
              <section className="rx-clinical-info">
                {chiefComplaintText && (
                  <div className="rx-clinical-item">
                    <span>CHIEF COMPLAINTS</span>
                    <p>{chiefComplaintText}</p>
                  </div>
                )}
                {medicalHistoryText && (
                  <div className="rx-clinical-item">
                    <span>MEDICAL HISTORY</span>
                    <p>{medicalHistoryText}</p>
                  </div>
                )}
                {diagnosisText && (
                  <div className="rx-clinical-item">
                    <span>DIAGNOSIS</span>
                    <p>{diagnosisText}</p>
                  </div>
                )}
              </section>
            )
          })()}

          {/* Medicines Table (℞ symbol, columns: SR. | MEDICINE | DOSE & FREQUENCY | INSTRUCTIONS | DURATION) */}
          <PrescriptionMedicinesTable
            medicines={data.medicines}
            showRxSymbol={true}
            itemsError={itemsError}
            showSerialNumber={false}
            showRoute={false}
          />

          {/* Footer: Allergy & Follow-up (left) | Doctor's signature & Page (right) */}
          <footer className="rx-footer">
            <div className="rx-footer-left">
              {showAllergyWarning &&
                (() => {
                  const allergySource =
                    data.allergies !== undefined
                      ? data.allergies
                      : isViewingHistorical
                        ? []
                        : patient.allergies
                  const genuine = getGenuineAllergies(allergySource)
                  if (genuine.length === 0) return null
                  return (
                    <div className="rx-allergy">
                      <span
                        className="rx-allergy-label"
                        aria-label="Allergy alert"
                      >
                        ALLERGY
                      </span>
                      <strong className="rx-allergy-val">
                        {genuine.join(", ")}
                      </strong>
                    </div>
                  )
                })()}
              {(data.followUpDate || data.followUpInstructions) && (
                <div className="rx-follow-up">
                  <strong className="rx-follow-up-label">follow up : </strong>
                  {data.followUpDate && (
                    <span className="rx-follow-up-val">
                      {formatDateDDMMYYYY(data.followUpDate)}
                    </span>
                  )}
                  {data.followUpDate && data.followUpInstructions && (
                    <span className="rx-follow-up-sep"> · </span>
                  )}
                  {data.followUpInstructions && (
                    <>
                      <strong className="rx-adv-label">adv : </strong>
                      <span className="rx-adv-val">
                        {data.followUpInstructions}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
            <div className="rx-footer-right">
              <div className="signature">
                {signatureImage && (
                  <img
                    src={signatureImage.src}
                    alt={`${doctorProfile?.full_name || desktopSession?.doctor_name || "Doctor"}’s signature`}
                  />
                )}
                <span>Doctor’s signature</span>
                <strong>
                  {doctorProfile?.full_name ||
                    desktopSession?.doctor_name ||
                    "Doctor"}
                </strong>
              </div>
              <div className="rx-page-number">1/1</div>
            </div>
          </footer>
        </article>
      </div>

      {whatsapp && (
        <Modal
          title="Send prescription on WhatsApp"
          description="Review the destination and delivery details before sending."
          onClose={() => setWhatsapp(false)}
        >
          {delivery === "confirm" && (
            <>
              <div className="send-summary">
                <span className="avatar">{patient.initials}</span>
                <div>
                  <small>Patient</small>
                  <strong>{patient.name}</strong>
                  <span>{patient.phone}</span>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => go("patient-form")}
                >
                  Edit number
                </Button>
              </div>
              <div className="document-row">
                <span>
                  <FileText size={20} />
                </span>
                <div>
                  <strong>
                    Prescription preview ·{" "}
                    {formatDateDDMMYYYY(data.date) || "No date"}
                  </strong>
                  <small>
                    No PDF or message will be generated in this frontend demo
                  </small>
                </div>
                <Paperclip size={16} />
              </div>
              <div className="delivery-disclaimer">
                <AlertCircle size={17} />
                <p>
                  <strong>Demo state only.</strong> No WhatsApp API request is
                  sent. Real queued, sent, delivered, and failure states require
                  provider responses.
                </p>
              </div>
              <div className="modal-actions">
                <Button variant="ghost" onClick={() => setWhatsapp(false)}>
                  Cancel
                </Button>
                <Button icon={MessageCircle} onClick={send}>
                  Preview delivery state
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
              <h3>Demo: queued</h3>
              <p>
                This illustrates a queued provider response; no message was
                sent.
              </p>
              <div className="status-track">
                <span className="done">Queued</span>
                <i />
                <span>Sent</span>
                <i />
                <span>Delivered</span>
              </div>
              <div className="modal-actions">
                <Button
                  variant="secondary"
                  onClick={() => setDelivery("failed")}
                >
                  Preview failure
                </Button>
                <Button onClick={() => setWhatsapp(false)}>Done</Button>
              </div>
            </div>
          )}
          {delivery === "failed" && (
            <div className="delivery-state">
              <span className="state-icon danger">
                <X size={25} />
              </span>
              <h3>Demo: delivery failure</h3>
              <p>
                This illustrates a provider error. No real delivery attempt
                occurred.
              </p>
              <div className="error-box">
                Example provider response: Destination temporarily unavailable.
              </div>
              <div className="modal-actions">
                <Button variant="ghost" onClick={() => setWhatsapp(false)}>
                  Close
                </Button>
                <Button icon={RefreshCw} onClick={send}>
                  Preview retry
                </Button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {prescriptionRecord && showEditModal && onRevisePrescription && (
        <PrescriptionEditModal
          isOpen={showEditModal}
          onClose={() => setShowEditModal(false)}
          prescriptionNumber={prescriptionRecord.prescription_number}
          currentRevisionNumber={prescriptionRecord.revision_number}
          isRevision={isViewingHistorical}
          initialMedicines={data.medicines}
          initialVitals={vitals}
          initialConsultationData={data}
          patient={patient}
          clinicalLibrary={clinicalLibrary}
          customChiefComplaints={customChiefComplaints}
          customDiagnoses={customDiagnoses}
          clinicId={desktopSession?.clinic_id}
          desktopSession={desktopSession}
          onSaveRevision={onRevisePrescription as any}
        />
      )}
    </>
  )
}

export default PrescriptionPreview
