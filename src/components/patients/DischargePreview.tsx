import { useEffect, useMemo, useState, type ReactNode } from "react"
import {
  AlertCircle,
  ArrowLeft,
  Edit3,
  Printer,
  UserRoundPlus,
} from "lucide-react"
import {
  getClinicProfile,
  getDoctorProfile,
  type ClinicProfile,
  type DesktopSessionContext,
  type DoctorProfile,
  type IpdDischargeMedicine,
  type LocalIpdAdmissionRecord,
  type LocalIpdDischargeRecord,
} from "../../desktop/desktop-bridge"
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatMedicineDose,
  formatPatientAgeGender,
  type Page,
  type Patient,
} from "../../types"
import { cn } from "../../utils/cn"
import { getGenuineAllergies } from "../../utils/allergy"
import { Button, IconButton, SavedBookmarkIcon } from "../common"
import { PrescriptionLetterhead } from "../consultation/PrescriptionLetterhead"
import { AppHeader } from "../layout"
import {
  formatDoctorDisplayName,
  loadDischargeClinicConfig,
  resolveRegisteredDoctorProfile,
  type DischargeClinicConfig,
} from "./ipdHelpers"

export function performDischargePrintOnly(e?: { preventDefault?: () => void }) {
  e?.preventDefault?.()
  if (typeof window !== "undefined" && window.print) {
    window.print()
  }
}

export interface DischargePreviewProps {
  go: (page: Page) => void
  patient: Patient
  admission: LocalIpdAdmissionRecord
  dischargeRecord: LocalIpdDischargeRecord | null
  clinicId: string
  desktopSession?: DesktopSessionContext | null
  bannerVisible?: boolean
  bannerImage?: { src: string; name: string } | null
  signatureImage?: { src: string; name: string } | string | null
  showClinicLogo?: boolean
  showClinicEmail?: boolean
  topSpacingMm?: number
  isNewlyFinalized?: boolean
  isDraftPreview?: boolean
  isSamplePreview?: boolean
  returnPage?: "patient-profile" | "discharge" | "settings"
  onEditDischarge: () => void
  onAddPatient?: () => void
}

interface ClinicalSectionBlock {
  key: string
  weight: number
  node: ReactNode
}

function estimateLinesWeight(text?: string | null, base = 38): number {
  const s = (text || "").trim()
  if (!s) return 0
  const explicitLines = s.split("\n").length
  const wrappedLines = Math.ceil(s.length / 78)
  return base + Math.max(explicitLines, wrappedLines) * 18
}

function formatMedicineLine(m: IpdDischargeMedicine): string {
  const doseText =
    m.dose?.trim() && m.formulation?.trim()
      ? formatMedicineDose(m.dose, m.formulation)
      : m.dose?.trim() || ""
  const head = [
    m.formulation?.trim(),
    m.name?.trim(),
    m.strength?.trim(),
    doseText,
    m.frequency?.trim(),
    m.route?.trim(),
    m.duration?.trim(),
  ]
    .filter(Boolean)
    .join(" ")
  const notes = [m.food?.trim(), m.directions?.trim()].filter(Boolean).join(" · ")
  return notes ? `${head} — ${notes}` : head
}

function paginateClinicalBlocks(
  blocks: ClinicalSectionBlock[],
  pageCapacity = 540,
): ClinicalSectionBlock[][] {
  if (blocks.length === 0) return [[]]
  const pages: ClinicalSectionBlock[][] = []
  let current: ClinicalSectionBlock[] = []
  let used = 0

  for (const block of blocks) {
    if (current.length > 0 && used + block.weight > pageCapacity) {
      pages.push(current)
      current = [block]
      used = block.weight
    } else {
      current.push(block)
      used += block.weight
    }
  }
  if (current.length > 0) {
    pages.push(current)
  }
  return pages
}

export function DischargePreview({
  go,
  patient,
  admission,
  dischargeRecord,
  clinicId,
  desktopSession,
  bannerVisible = true,
  bannerImage = null,
  signatureImage = null,
  showClinicLogo = true,
  showClinicEmail = true,
  topSpacingMm = 0,
  isNewlyFinalized = false,
  isDraftPreview = false,
  isSamplePreview = false,
  returnPage = "patient-profile",
  onEditDischarge,
  onAddPatient,
}: DischargePreviewProps) {
  const [clinicProfile, setClinicProfile] = useState<ClinicProfile | null>(null)
  const [doctorProfile, setDoctorProfile] = useState<DoctorProfile | null>(null)
  const [clinicLogo, setClinicLogo] = useState<string | null>(null)
  const effectiveClinicId = desktopSession?.clinic_id || clinicId
  const [clinicEmergencyConfig, setClinicEmergencyConfig] =
    useState<DischargeClinicConfig>(() =>
      loadDischargeClinicConfig(effectiveClinicId),
    )

  useEffect(() => {
    setClinicEmergencyConfig(loadDischargeClinicConfig(effectiveClinicId))
    const handleConfigUpdated = () => {
      setClinicEmergencyConfig(loadDischargeClinicConfig(effectiveClinicId))
    }
    if (typeof window !== "undefined") {
      window.addEventListener(
        "cliniqo:discharge-config-updated",
        handleConfigUpdated,
      )
    }
    if (effectiveClinicId) {
      getClinicProfile(effectiveClinicId)
        .then((p) => {
          if (p) setClinicProfile(p)
        })
        .catch(() => {})
      if (typeof window !== "undefined" && window.localStorage) {
        const storedLogo =
          window.localStorage.getItem(
            `cliniqo_clinic_logo_${effectiveClinicId}`,
          ) || window.localStorage.getItem("cliniqo_clinic_logo")
        if (storedLogo) setClinicLogo(storedLogo)
      }
    }
    if (!isSamplePreview && desktopSession?.doctor_id) {
      getDoctorProfile(desktopSession.doctor_id)
        .then((doc) => {
          if (doc) setDoctorProfile(doc)
        })
        .catch(() => {})
    }
    if (!isSamplePreview) {
      resolveRegisteredDoctorProfile(desktopSession)
        .then((resolved) => {
          if (resolved.name) {
            setDoctorProfile((curr) =>
              curr
                ? { ...curr, full_name: curr.full_name || resolved.name }
                : ({
                    doctor_id: desktopSession?.doctor_id || "",
                    full_name: resolved.name,
                    email: desktopSession?.doctor_email || "",
                    phone: "",
                    qualification: resolved.qualification,
                    registration_number: resolved.registrationNumber,
                    gender: "Male",
                  } as DoctorProfile),
            )
          }
        })
        .catch(() => {})
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener(
          "cliniqo:discharge-config-updated",
          handleConfigUpdated,
        )
      }
    }
  }, [effectiveClinicId, desktopSession?.doctor_id, isSamplePreview])

  useEffect(() => {
    if (typeof window === "undefined" || !window.addEventListener) return
    const handleProfileUpdate = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (!detail) return
      if (detail.type === "doctor") {
        setDoctorProfile(detail.profile)
      } else if (detail.type === "clinic") {
        setClinicProfile(detail.profile)
      } else if (detail.type === "clinic-logo") {
        setClinicLogo(detail.logo ?? null)
      }
    }
    const handleShortcut = (e: Event) => {
      const ce = e as CustomEvent<{ id?: string }>
      if (ce.detail?.id === "print-prescription") {
        e.preventDefault()
        performDischargePrintOnly()
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "p" &&
        !e.shiftKey
      ) {
        e.preventDefault()
        performDischargePrintOnly()
      }
    }

    window.addEventListener("cliniqo:profile-updated", handleProfileUpdate)
    window.addEventListener("cliniqo-shortcut", handleShortcut)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("cliniqo:profile-updated", handleProfileUpdate)
      window.removeEventListener("cliniqo-shortcut", handleShortcut)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [])

  const ownedRecord =
    dischargeRecord &&
    dischargeRecord.admission_id === admission.id &&
    (!dischargeRecord.patient_id ||
      !patient.id ||
      dischargeRecord.patient_id === patient.id ||
      dischargeRecord.patient_id === admission.patient_id)
      ? dischargeRecord
      : null

  const resolvedSignatureSrc =
    typeof signatureImage === "string"
      ? signatureImage
      : signatureImage?.src || null
  const genuineAllergies = getGenuineAllergies(patient.allergies)
  const ageGenderText = formatPatientAgeGender(
    patient.age,
    patient.gender,
    "yrs",
    patient.ageMonths,
  )
  const paperSpacingStyle = {
    paddingTop: topSpacingMm ? `calc(40px + ${topSpacingMm}mm)` : undefined,
    ["--rx-top-spacing" as any]: `${topSpacingMm || 0}mm`,
  }

  const consultantName = isSamplePreview
    ? "Sample Consultant"
    : ownedRecord?.consultant_name ||
      ownedRecord?.attending_doctor_name ||
      admission.attending_doctor_name ||
      doctorProfile?.co_doctor_name ||
      doctorProfile?.full_name ||
      desktopSession?.doctor_name ||
      ""

  const rmoDesignation = "RMO"
  const resolvedRmoName = isSamplePreview
    ? "Doctor"
    : ownedRecord?.rmo_name?.trim() ||
      doctorProfile?.full_name?.trim() ||
      desktopSession?.doctor_name?.trim() ||
      ""

  const natureOfDischarge =
    ownedRecord?.nature_of_discharge?.trim() ||
    ownedRecord?.condition_at_discharge?.trim() ||
    (isDraftPreview || !ownedRecord ? "Under Treatment (Draft)" : "Discharged")

  const vitals = ownedRecord?.vitals
  const radInvestigations = (ownedRecord?.radiological_investigations || []).filter(
    (e) => e.name.trim(),
  )
  const pathInvestigations = (ownedRecord?.pathological_investigations || []).filter(
    (e) => e.name.trim() || e.findings.trim(),
  )
  const treatmentGivenMeds = (ownedRecord?.treatment_given_medicines || []).filter(
    (m) => m.name && m.name.trim().length > 0,
  )
  const dischargeAdviceMeds = (ownedRecord?.discharge_medicines || []).filter(
    (m) => m.name && m.name.trim().length > 0,
  )

  const emergencyPhone = clinicEmergencyConfig.showEmergencyContact
    ? clinicEmergencyConfig.emergencyContactNumber.trim() ||
      ownedRecord?.emergency_contact_number?.trim() ||
      (isSamplePreview ? "+91 98765 43210" : "")
    : ""
  const emergencyMsg = clinicEmergencyConfig.showEmergencyWarning
    ? clinicEmergencyConfig.emergencyWarningMessage.trim() ||
      ownedRecord?.emergency_warning_message?.trim() ||
      (isSamplePreview
        ? "If you experience high fever, breathlessness, or chest pain, contact the hospital emergency desk immediately"
        : "")
    : ""

  // Build Clinical Sections in Sushrut Hospital Order
  const clinicalBlocks = useMemo(() => {
    const blocks: ClinicalSectionBlock[] = []

    // 1. Diagnosis (Primary Diagnosis only)
    const primaryDiag =
      ownedRecord?.final_diagnosis?.trim() || admission.diagnosis?.trim() || ""
    blocks.push({
      key: "diagnosis",
      weight: 40 + estimateLinesWeight(primaryDiag, 12),
      node: (
        <section className="dsc-section-block" key="diagnosis">
          <h3 className="dsc-section-heading">Diagnosis :</h3>
          <div className="dsc-section-content">
            <p className="dsc-primary-line">{primaryDiag || "—"}</p>
          </div>
        </section>
      ),
    })

    // 2. Chief Complaints on Admission
    const complaintsText =
      ownedRecord?.chief_complaints_text?.trim() ||
      (ownedRecord?.chief_complaints && ownedRecord.chief_complaints.length > 0
        ? ownedRecord.chief_complaints.join("\n")
        : admission.admission_reason?.trim() || "")
    if (complaintsText) {
      blocks.push({
        key: "complaints",
        weight: 36 + estimateLinesWeight(complaintsText, 14),
        node: (
          <section className="dsc-section-block" key="complaints">
            <h3 className="dsc-section-heading">
              Chief Complaints on Admission :
            </h3>
            <div className="dsc-section-content">
              <p style={{ whiteSpace: "pre-wrap" }}>{complaintsText}</p>
            </div>
          </section>
        ),
      })
    }

    // 3. General / Local Examination
    const hasVitals = Boolean(
      (vitals?.systolic && vitals?.diastolic) ||
        vitals?.heart_rate ||
        vitals?.spo2 ||
        vitals?.temperature ||
        vitals?.height ||
        vitals?.weight,
    )
    const genOther = ownedRecord?.general_examination_findings?.trim() || ""
    if (hasVitals || genOther) {
      blocks.push({
        key: "general-exam",
        weight: 44 + (hasVitals ? 36 : 0) + estimateLinesWeight(genOther, 0),
        node: (
          <section className="dsc-section-block" key="general-exam">
            <h3 className="dsc-section-heading">General/Local Examination :</h3>
            <div className="dsc-section-content">
              {hasVitals && (
                <div className="dsc-vitals-inline">
                  {(vitals?.systolic || vitals?.diastolic) && (
                    <p>
                      <strong>BP:</strong>{" "}
                      {`${vitals?.systolic || "—"}/${vitals?.diastolic || "—"} mmHg`}
                    </p>
                  )}
                  <p>
                    {vitals?.heart_rate && (
                      <span>
                        <strong>Pulse:</strong> {vitals.heart_rate} /min
                      </span>
                    )}
                    {vitals?.spo2 && (
                      <span>
                        {vitals?.heart_rate ? " · " : ""}
                        <strong>SpO₂:</strong> {vitals.spo2}%
                      </span>
                    )}
                    {vitals?.temperature && (
                      <span>
                        {vitals?.heart_rate || vitals?.spo2 ? " · " : ""}
                        <strong>Temp:</strong> {vitals.temperature} °F
                      </span>
                    )}
                    {vitals?.height && (
                      <span> · Height: {vitals.height} cm</span>
                    )}
                    {vitals?.weight && (
                      <span> · Weight: {vitals.weight} kg</span>
                    )}
                  </p>
                </div>
              )}
              {genOther && <p style={{ whiteSpace: "pre-wrap" }}>{genOther}</p>}
            </div>
          </section>
        ),
      })
    }

    // 4. Systemic Examination
    const sysLines = [
      ownedRecord?.systemic_cvs?.trim()
        ? `CVS - ${ownedRecord.systemic_cvs.trim()}`
        : "",
      ownedRecord?.systemic_cns?.trim()
        ? `CNS - ${ownedRecord.systemic_cns.trim()}`
        : "",
      ownedRecord?.systemic_rs?.trim()
        ? `RS - ${ownedRecord.systemic_rs.trim()}`
        : "",
      ownedRecord?.systemic_pa?.trim()
        ? `P/A - ${ownedRecord.systemic_pa.trim()}`
        : "",
      ownedRecord?.systemic_other?.trim() || "",
    ].filter(Boolean)
    const fallbackSys =
      sysLines.length === 0 ? ownedRecord?.systemic_examination?.trim() || "" : ""
    if (sysLines.length > 0 || fallbackSys) {
      blocks.push({
        key: "systemic-exam",
        weight:
          36 +
          sysLines.length * 18 +
          estimateLinesWeight(fallbackSys, 0),
        node: (
          <section className="dsc-section-block" key="systemic-exam">
            <h3 className="dsc-section-heading">Systemic Examination :</h3>
            <div className="dsc-section-content">
              {sysLines.length > 0 ? (
                sysLines.map((line, i) => <p key={i}>{line}</p>)
              ) : (
                <p style={{ whiteSpace: "pre-wrap" }}>{fallbackSys}</p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 5. Radiological Investigations (Date & Name only)
    if (radInvestigations.length > 0) {
      blocks.push({
        key: "radiological",
        weight: 42 + radInvestigations.length * 24,
        node: (
          <section className="dsc-section-block" key="radiological">
            <h3 className="dsc-section-heading">
              Radiological Investigations :
            </h3>
            <div className="dsc-section-content">
              {radInvestigations.map((inv, idx) => (
                <div key={idx} className="dsc-inv-entry">
                  {inv.date && (
                    <div className="dsc-inv-date">
                      {formatDateDDMMYYYY(inv.date) || inv.date}
                    </div>
                  )}
                  <p>{inv.name ? <strong>{inv.name}</strong> : null}</p>
                </div>
              ))}
            </div>
          </section>
        ),
      })
    }

    // 6. Pathological Investigations
    const legacyInv = ownedRecord?.investigations?.trim() || ""
    if (pathInvestigations.length > 0 || legacyInv) {
      blocks.push({
        key: "pathological",
        weight:
          42 +
          pathInvestigations.length * 30 +
          estimateLinesWeight(legacyInv, 0),
        node: (
          <section className="dsc-section-block" key="pathological">
            <h3 className="dsc-section-heading">
              Pathological Investigations :
            </h3>
            <div className="dsc-section-content">
              {pathInvestigations.map((inv, idx) => (
                <div key={idx} className="dsc-inv-entry">
                  {inv.date && (
                    <div className="dsc-inv-date">
                      {formatDateDDMMYYYY(inv.date) || inv.date}
                    </div>
                  )}
                  <p>
                    {inv.name ? <strong>{inv.name}</strong> : null}
                    {inv.name && inv.findings ? " — " : ""}
                    {inv.findings}
                  </p>
                </div>
              ))}
              {legacyInv && (
                <p style={{ whiteSpace: "pre-wrap" }}>{legacyInv}</p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 7. Plan of Treatment (Medical Management, Surgical Management, Other)
    const planMedical = ownedRecord?.treatment_plan_medical?.trim() || ""
    const planSurgical = ownedRecord?.treatment_plan_surgical?.trim() || ""
    const planOther =
      ownedRecord?.treatment_plan_other?.trim() ||
      ownedRecord?.further_plan?.trim() ||
      ""
    if (planMedical || planSurgical || planOther) {
      blocks.push({
        key: "plan",
        weight:
          36 +
          estimateLinesWeight(planMedical, 4) +
          estimateLinesWeight(planSurgical, 4) +
          estimateLinesWeight(planOther, 4),
        node: (
          <section className="dsc-section-block" key="plan">
            <h3 className="dsc-section-heading">Plan of Treatment :</h3>
            <div className="dsc-section-content">
              {planMedical && (
                <p>
                  <strong>Medical Management:</strong> {planMedical}
                </p>
              )}
              {planSurgical && (
                <p>
                  <strong>Surgical Management:</strong> {planSurgical}
                </p>
              )}
              {planOther && (
                <p style={{ whiteSpace: "pre-wrap" }}>{planOther}</p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 8. Course of Hospital
    const courseText =
      ownedRecord?.course_of_hospital?.trim() ||
      ownedRecord?.clinical_notes?.trim() ||
      admission.clinical_notes?.trim() ||
      ""
    const condAtDischarge = ownedRecord?.condition_at_discharge?.trim() || ""
    if (courseText || condAtDischarge) {
      blocks.push({
        key: "course",
        weight: estimateLinesWeight(courseText, 44),
        node: (
          <section className="dsc-section-block" key="course">
            <h3 className="dsc-section-heading">Course of Hospital :</h3>
            <div className="dsc-section-content">
              {courseText && (
                <p style={{ whiteSpace: "pre-wrap" }}>{courseText}</p>
              )}
              {condAtDischarge && (
                <p>
                  <strong>Condition at Discharge:</strong> {condAtDischarge}
                </p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 9. Treatment Given (Doctor-typed narrative text)
    const treatmentGivenText =
      ownedRecord?.treatment_summary?.trim() ||
      (treatmentGivenMeds.length > 0
        ? treatmentGivenMeds.map((m) => formatMedicineLine(m)).join("\n")
        : "")
    if (treatmentGivenText) {
      blocks.push({
        key: "treatment-given",
        weight: 42 + estimateLinesWeight(treatmentGivenText, 18),
        node: (
          <section className="dsc-section-block" key="treatment-given">
            <h3 className="dsc-section-heading">Treatment Given :</h3>
            <div className="dsc-section-content">
              <p style={{ whiteSpace: "pre-wrap" }}>{treatmentGivenText}</p>
            </div>
          </section>
        ),
      })
    }

    // 10. Discharge Advice / Follow-up (Discharge Medications as text, diet, activity, advice, follow-up)
    const dischargeMedsText =
      ownedRecord?.discharge_medicines_text?.trim() ||
      (dischargeAdviceMeds.length > 0
        ? dischargeAdviceMeds.map((m) => formatMedicineLine(m)).join("\n")
        : "")
    const diet = ownedRecord?.diet_instructions?.trim() || ""
    const activity = ownedRecord?.activity_restrictions?.trim() || ""
    const fDate = ownedRecord?.follow_up_date?.trim() || ""
    const fRec = ownedRecord?.follow_up_recommendations?.trim() || ""
    const dAdvice = ownedRecord?.discharge_instructions?.trim() || ""
    if (
      dischargeMedsText ||
      diet ||
      activity ||
      fDate ||
      fRec ||
      dAdvice
    ) {
      blocks.push({
        key: "advice",
        weight:
          48 +
          estimateLinesWeight(dischargeMedsText, 18) +
          estimateLinesWeight(diet, 0) +
          estimateLinesWeight(activity, 0) +
          estimateLinesWeight(fRec, 0) +
          estimateLinesWeight(dAdvice, 0),
        node: (
          <section className="dsc-section-block" key="advice">
            <h3 className="dsc-section-heading">
              Discharge Advice / Follow-up :
            </h3>
            <div className="dsc-section-content">
              {dischargeMedsText && (
                <div className="dsc-advice-meds">
                  <strong>Discharge Medications:</strong>
                  <p style={{ whiteSpace: "pre-wrap", marginTop: "4px" }}>
                    {dischargeMedsText}
                  </p>
                </div>
              )}
              {diet && (
                <p>
                  <strong>Diet:</strong> {diet}
                </p>
              )}
              {activity && (
                <p>
                  <strong>Activity Restrictions:</strong> {activity}
                </p>
              )}
              {dAdvice && <p style={{ whiteSpace: "pre-wrap" }}>{dAdvice}</p>}
              {(fDate || fRec) && (
                <p>
                  <strong>Follow-up:</strong>{" "}
                  {[fDate ? formatDateDDMMYYYY(fDate) || fDate : "", fRec]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 11. Emergency Warning Instructions (Message & Phone only)
    if (emergencyPhone || emergencyMsg) {
      blocks.push({
        key: "emergency",
        weight: 48,
        node: (
          <section className="dsc-emergency-box" key="emergency">
            <p className="dsc-emergency-head">
              {emergencyMsg
                ? `${emergencyMsg}${emergencyPhone ? ` on ${emergencyPhone}` : ""}`
                : `Emergency Contact: ${emergencyPhone}`}
            </p>
          </section>
        ),
      })
    }

    return blocks
  }, [
    ownedRecord,
    admission,
    vitals,
    radInvestigations,
    pathInvestigations,
    treatmentGivenMeds,
    dischargeAdviceMeds,
    emergencyPhone,
    emergencyMsg,
  ])

  const paginatedPages = useMemo(
    () => paginateClinicalBlocks(clinicalBlocks, 560),
    [clinicalBlocks],
  )

  const renderPageHeaderAndPatientBox = (pageNum: number) => (
    <>
      <PrescriptionLetterhead
        bannerVisible={bannerVisible}
        bannerImage={bannerImage}
        showClinicLogo={showClinicLogo}
        showClinicEmail={showClinicEmail}
        clinicLogo={clinicLogo}
        clinicProfile={clinicProfile}
        doctorProfile={isSamplePreview ? null : doctorProfile}
        desktopSession={isSamplePreview ? null : desktopSession}
        doctorNameOverride={isSamplePreview ? "Doctor" : consultantName}
        doctorQualificationOverride={
          isSamplePreview ? "Registered Medical Practitioner" : undefined
        }
        doctorRegistrationOverride={isSamplePreview ? "" : undefined}
        formatDoctorPrefix={!isSamplePreview}
      />

      {/* Patient Information matching Cliniqo Prescription Print Page layout (Page 1 only) */}
      {pageNum === 1 && (
        <>
          <section className="rx-patient">
            <div>
              <span>
                PATIENT NAME · AGE · GENDER
                {isSamplePreview && (
                  <span style={{ color: "#0d9488", marginLeft: 6 }}>
                    · SAMPLE PATIENT
                  </span>
                )}
              </span>
              <strong className="rx-patient-info-val">
                <span className="rx-patient-name rx-patient-name-val">
                  {patient.name ? patient.name.toUpperCase() : "—"}
                </span>
                {ageGenderText && ageGenderText !== "— · —" && (
                  <span className="rx-patient-demographics rx-patient-age-gender">
                    {" "}
                    ({ageGenderText})
                  </span>
                )}
              </strong>
            </div>
            <div>
              <span>{isSamplePreview ? "PATIENT ID · UHID NO." : "UHID NO."}</span>
              <strong>
                {isSamplePreview
                  ? `${patient.displayId || patient.patientCode || "SAMPLE 0001"} · ${ownedRecord?.uhid || admission.uhid}`
                  : ownedRecord?.uhid || admission.uhid}
              </strong>
            </div>
            <div>
              <span>IPD / ADMISSION NO.</span>
              <strong>{admission.admission_number}</strong>
            </div>
            <div>
              <span>PATIENT ADDRESS</span>
              <strong>{patient.address?.trim() || "—"}</strong>
            </div>
          </section>

          <section className="rx-patient">
            <div>
              <span>
                CONSULTANT
                {isSamplePreview && (
                  <span style={{ color: "#0d9488", marginLeft: 6 }}>
                    · SAMPLE DOCTOR
                  </span>
                )}
              </span>
              <strong>
                {isSamplePreview
                  ? "Sample Consultant"
                  : consultantName
                    ? formatDoctorDisplayName(consultantName)
                    : "—"}
              </strong>
            </div>
            <div>
              <span>ADMITTED ON</span>
              <strong>
                {formatDateTimeDDMMYYYY(
                  ownedRecord?.admission_date || admission.admission_date,
                ) || "—"}
              </strong>
            </div>
            <div>
              <span>DISCHARGED ON</span>
              <strong>
                {ownedRecord?.discharge_date
                  ? formatDateTimeDDMMYYYY(ownedRecord.discharge_date)
                  : "—"}
              </strong>
            </div>
            <div>
              <span>NATURE OF DISCHARGE</span>
              <strong>{natureOfDischarge}</strong>
            </div>
          </section>
        </>
      )}
    </>
  )

  const sheetsNode = (
    <div
      className="discharge-print-sheets is-preview"
      aria-label="Printable Discharge Summary"
    >
      {paginatedPages.map((pageBlocks, pageIndex) => {
        const pageNum = pageIndex + 1
        const totalPages = paginatedPages.length
        const isLastPage = pageNum === totalPages
        return (
          <article
            key={`dsc-page-${pageNum}`}
            className={cn(
              "prescription-paper discharge-print-paper",
              pageIndex > 0 && "discharge-print-page-break",
            )}
            id={`printable-discharge-page-${pageNum}`}
            style={paperSpacingStyle}
          >
            {renderPageHeaderAndPatientBox(pageNum)}

            <div className="dsc-clinical-flow">
              {pageBlocks.map((b) => b.node)}
            </div>

            {/* Page footer: Allergy & signature on last page */}
            <footer className="rx-footer discharge-print-footer-push">
              <div className="rx-footer-left">
                {genuineAllergies.length > 0 && (
                  <div className="rx-allergy">
                    <span className="rx-allergy-label">ALLERGY</span>{" "}
                    <strong className="rx-allergy-val">
                      {genuineAllergies.join(", ")}
                    </strong>
                  </div>
                )}
                {isLastPage &&
                  (isSamplePreview ? (
                    <div className="signature discharge-print-sig-left">
                      <strong>Sample Consultant</strong>
                      <small className="dsc-sig-designation">Consultant</small>
                    </div>
                  ) : (
                    <div className="signature discharge-print-sig-left">
                      <span>RMO Signature</span>
                      <strong>
                        {resolvedRmoName
                          ? formatDoctorDisplayName(resolvedRmoName)
                          : "Doctor"}
                      </strong>
                      <small className="dsc-sig-designation">{rmoDesignation}</small>
                    </div>
                  ))}
              </div>
              <div className="rx-footer-right">
                {isLastPage &&
                  (isSamplePreview ? (
                    <div className="dsc-auth-sig-wrap">
                      <div className="signature">
                        <strong>Doctor</strong>
                        <small className="dsc-sig-designation">RMO</small>
                      </div>
                    </div>
                  ) : (
                    <div className="dsc-auth-sig-wrap">
                      <div className="signature">
                        {resolvedSignatureSrc && (
                          <img
                            src={resolvedSignatureSrc}
                            alt={`${consultantName || "Consultant"}'s signature`}
                          />
                        )}
                        <span>Authorised Signatory</span>
                        <strong>
                          {consultantName
                            ? formatDoctorDisplayName(consultantName)
                            : "Consultant"}
                        </strong>
                      </div>
                    </div>
                  ))}
                <div className="rx-page-number">
                  {pageNum}/{totalPages}
                </div>
              </div>
            </footer>
          </article>
        )
      })}
    </div>
  )

  return (
    <>
      <AppHeader
        title={
          isSamplePreview
            ? "Discharge Card Sample Preview"
            : ownedRecord && !isDraftPreview
              ? `Discharge ${ownedRecord.discharge_number}`
              : "Discharge Card Preview"
        }
        subtitle={
          isSamplePreview
            ? "Sample A4 discharge card · Layout preview"
            : `${admission.admission_number} · UHID ${ownedRecord?.uhid || admission.uhid}${
                isDraftPreview
                  ? " · Draft Preview (Patient still Under Treatment)"
                  : ownedRecord
                    ? ` · Finalized ${formatDateDDMMYYYY(
                        ownedRecord.updated_at ||
                          ownedRecord.created_at ||
                          new Date().toISOString(),
                      )}`
                    : ""
              }`
        }
      >
        <IconButton
          className="topbar-back"
          label={
            returnPage === "settings"
              ? "Back to settings"
              : returnPage === "discharge" || isDraftPreview
                ? "Back to discharge editor"
                : "Back to patient profile"
          }
          onClick={() =>
            go(
              returnPage === "settings"
                ? "settings"
                : isDraftPreview
                  ? "discharge"
                  : returnPage,
            )
          }
        >
          <ArrowLeft size={18} />
        </IconButton>
        {!isSamplePreview && (
          <Button
            type="button"
            variant="primary"
            icon={Edit3}
            onClick={onEditDischarge}
            data-testid="edit-discharge-btn"
          >
            {isDraftPreview ? "Back to Editor" : "Edit discharge"}
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          icon={Printer}
          title="Print discharge (Ctrl+P)"
          onClick={performDischargePrintOnly}
          data-testid="print-discharge-btn"
        >
          Print discharge
        </Button>
        {!isSamplePreview && (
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
        )}
      </AppHeader>

      <div className="preview-page">
        <div className="preview-note">
          {isNewlyFinalized ? (
            <SavedBookmarkIcon className="preview-note-bookmark-icon shrink-0" />
          ) : (
            <AlertCircle size={17} />
          )}
          <span>
            {isSamplePreview ? (
              <>
                Sample preview using dummy patient and clinical data. Changes in
                Discharge Card settings apply immediately.
              </>
            ) : isNewlyFinalized ? (
              <>Discharge summary saved</>
            ) : isDraftPreview ? (
              <>
                Previewing unsaved draft. The patient has not been discharged yet
                — return to the editor to finalize & generate.
              </>
            ) : ownedRecord ? (
              <>
                Viewing finalized discharge card{" "}
                <strong>{ownedRecord.discharge_number}</strong>. Click
                &ldquo;Edit discharge&rdquo; to update details or print.
              </>
            ) : (
              <>No finalized discharge card found yet for this admission.</>
            )}
          </span>
        </div>

        {sheetsNode}
      </div>
    </>
  )
}

export default DischargePreview
