import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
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
  getPublicPatientId,
  type Page,
  type Patient,
} from "../../types"
import { cn } from "../../utils/cn"
import { getGenuineAllergies } from "../../utils/allergy"
import {
  formatAvailablePatientAgeGender,
  formatDocumentPatientText,
} from "../../utils/documentFormat"
import { Button, IconButton, SavedBookmarkIcon } from "../common"
import { PrescriptionLetterhead } from "../consultation/PrescriptionLetterhead"
import { PrescriptionMedicinesTable } from "../consultation/PrescriptionMedicinesTable"
import { AppHeader } from "../layout"
import {
  buildInchargeDoctorEntries,
  formatDoctorDisplayName,
  isValidDoctorName,
  loadDischargeClinicConfig,
  resolveRegisteredDoctorProfile,
  type DischargeClinicConfig,
} from "./ipdHelpers"

function hasDischargeDisplayValue(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  return Boolean(trimmed) && !/^(?:—|-|n\/a)$/i.test(trimmed)
}

function firstDischargeDisplayValue(...values: unknown[]): string {
  const value = values.find(hasDischargeDisplayValue)
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim()
    : ""
}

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
  showBannerOnSubsequentPages?: boolean
  bannerImage?: { src: string; name: string } | null
  signatureImage?: { src: string; name: string } | string | null
  showClinicLogo?: boolean
  showClinicEmail?: boolean
  showAllergyWarning?: boolean
  topSpacingMm?: number
  isNewlyFinalized?: boolean
  isDraftPreview?: boolean
  isSamplePreview?: boolean
  autoPrint?: boolean
  onAutoPrintComplete?: () => void
  returnPage?: "patient-profile" | "discharge" | "settings"
  onEditDischarge: () => void
  onAddPatient?: () => void
}

interface ClinicalSubItem {
  weight: number
  node: ReactNode
}

interface ClinicalSectionBlock {
  key: string
  weight: number
  node: ReactNode
  heading?: string
  headingWeight?: number
  items?: ClinicalSubItem[]
}

function estimateTextHeight(
  text?: string | null,
  charsPerLine = 86,
  lineHeight = 17.5,
): number {
  const s = (text || "").trim()
  if (!s) return 0
  const lines = s.split("\n")
  let totalLines = 0
  for (const line of lines) {
    totalLines += Math.max(1, Math.ceil(line.length / charsPerLine))
  }
  return totalLines * lineHeight
}

function splitParagraphItems(
  text: string,
  keyPrefix: string,
): ClinicalSubItem[] {
  const lines = text.split("\n")
  const items: ClinicalSubItem[] = []
  lines.forEach((line, idx) => {
    const trimmed = line.trim()
    if (!trimmed) {
      items.push({
        weight: 10,
        node: <div key={`${keyPrefix}-sp-${idx}`} style={{ height: "6px" }} />,
      })
    } else {
      items.push({
        weight: estimateTextHeight(trimmed) + 3,
        node: (
          <p key={`${keyPrefix}-${idx}`} style={{ whiteSpace: "pre-wrap" }}>
            {trimmed}
          </p>
        ),
      })
    }
  })
  return items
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
  const notes = [m.food?.trim(), m.directions?.trim()]
    .filter(Boolean)
    .join(" · ")
  return notes ? `${head} — ${notes}` : head
}

function renderSplitSectionBlock(
  key: string,
  heading: string | undefined,
  items: ClinicalSubItem[],
  weight: number,
): ClinicalSectionBlock {
  return {
    key,
    weight,
    node: (
      <section className="dsc-section-block" key={key}>
        {heading && <h3 className="dsc-section-heading">{heading}</h3>}
        <div className="dsc-section-content">{items.map((it) => it.node)}</div>
      </section>
    ),
  }
}

function paginateClinicalBlocks(
  blocks: ClinicalSectionBlock[],
  firstPageCapacity = 540,
  subsequentPageCapacity = 700,
): ClinicalSectionBlock[][] {
  if (blocks.length === 0) return [[]]
  const pages: ClinicalSectionBlock[][] = []
  let current: ClinicalSectionBlock[] = []
  let used = 0

  const getActiveCapacity = () =>
    pages.length === 0 ? firstPageCapacity : subsequentPageCapacity

  const pushBlockWithSplitting = (block: ClinicalSectionBlock) => {
    const items = block.items
    if (!items || items.length <= 1) {
      const activeCapacity = getActiveCapacity()
      if (current.length > 0 && used + block.weight > activeCapacity) {
        pages.push(current)
        current = [block]
        used = block.weight
      } else {
        current.push(block)
        used += block.weight
      }
      return
    }

    let remainingItems = [...items]
    let chunkIndex = 0
    while (remainingItems.length > 0) {
      const activeCapacity = getActiveCapacity()
      const showHeading = chunkIndex === 0 ? block.heading : undefined
      const headingWt = showHeading ? (block.headingWeight ?? 28) : 8
      const minNeeded = headingWt + remainingItems[0].weight
      const available = activeCapacity - used

      if (current.length > 0 && available < minNeeded) {
        pages.push(current)
        current = []
        used = 0
        continue
      }

      const fitted: ClinicalSubItem[] = []
      let chunkWeight = headingWt
      const effectiveLimit =
        current.length === 0
          ? Math.max(activeCapacity, minNeeded)
          : activeCapacity - used

      while (remainingItems.length > 0) {
        const nextItem = remainingItems[0]
        if (
          fitted.length > 0 &&
          chunkWeight + nextItem.weight > effectiveLimit
        ) {
          break
        }
        fitted.push(remainingItems.shift()!)
        chunkWeight += nextItem.weight
      }

      current.push(
        renderSplitSectionBlock(
          chunkIndex === 0 ? block.key : `${block.key}-part-${chunkIndex}`,
          showHeading,
          fitted,
          chunkWeight,
        ),
      )
      used += chunkWeight
      chunkIndex += 1

      if (remainingItems.length > 0) {
        pages.push(current)
        current = []
        used = 0
      }
    }
  }

  for (const block of blocks) {
    const activeCapacity = getActiveCapacity()
    if (current.length === 0 && block.weight <= activeCapacity) {
      current.push(block)
      used = block.weight
    } else if (used + block.weight <= activeCapacity) {
      current.push(block)
      used += block.weight
    } else {
      pushBlockWithSplitting(block)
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
  showBannerOnSubsequentPages = false,
  bannerImage = null,
  signatureImage = null,
  showClinicLogo = true,
  showClinicEmail = true,
  showAllergyWarning = true,
  topSpacingMm = 0,
  isNewlyFinalized = false,
  isDraftPreview = false,
  isSamplePreview = false,
  autoPrint = false,
  onAutoPrintComplete,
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
                : {
                    doctor_id: desktopSession?.doctor_id || "",
                    full_name: resolved.name,
                    email: desktopSession?.doctor_email || "",
                    phone: "",
                    qualification: resolved.qualification,
                    registration_number: resolved.registrationNumber,
                    gender: "Male",
                  } as DoctorProfile,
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

  const hasAutoPrintedRef = useRef(false)
  const onAutoPrintCompleteRef = useRef(onAutoPrintComplete)
  onAutoPrintCompleteRef.current = onAutoPrintComplete

  useEffect(() => {
    if (!autoPrint) {
      hasAutoPrintedRef.current = false
      return
    }
    if (isSamplePreview || !dischargeRecord || hasAutoPrintedRef.current) {
      return
    }
    const timer = window.setTimeout(() => {
      if (hasAutoPrintedRef.current) return
      hasAutoPrintedRef.current = true
      performDischargePrintOnly()
      onAutoPrintCompleteRef.current?.()
    }, 150)
    return () => window.clearTimeout(timer)
  }, [autoPrint, isSamplePreview, dischargeRecord])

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
  const ageMonths =
    typeof patient.ageMonths === "number" &&
    Number.isFinite(patient.ageMonths) &&
    patient.ageMonths > 0
      ? patient.ageMonths
      : undefined
  const hasPatientAge =
    (typeof patient.age === "number" &&
      Number.isFinite(patient.age) &&
      patient.age >= 0) ||
    ageMonths !== undefined
  const patientAgeText = hasPatientAge
    ? patient.age === 0 && ageMonths === undefined
      ? "0 yrs"
      : formatAvailablePatientAgeGender(patient.age, null, "yrs", ageMonths)
    : ""
  const patientGenderText = hasDischargeDisplayValue(patient.gender)
    ? String(patient.gender).trim()
    : ""
  const ageGenderText = [patientAgeText, patientGenderText]
    .filter(Boolean)
    .join(" · ")
  const patientNameText = firstDischargeDisplayValue(patient.name)
  const patientBioLabel = [
    patientNameText ? "PATIENT NAME" : "",
    patientAgeText ? "AGE" : "",
    patientGenderText ? "GENDER" : "",
  ]
    .filter(Boolean)
    .join(" · ")
  const paperSpacingStyle = {
    paddingTop: topSpacingMm ? `calc(40px + ${topSpacingMm}mm)` : undefined,
    ["--rx-top-spacing" as any]: `${topSpacingMm || 0}mm`,
  }

  const consultantName = isSamplePreview
    ? "Sample Consultant"
    : [
        ownedRecord?.consultant_name,
        ownedRecord?.attending_doctor_name,
        admission.attending_doctor_name,
      ]
        .find((val) => isValidDoctorName(val))
        ?.trim() || ""

  const inchargeDoctors = useMemo(() => {
    if (isSamplePreview) {
      return [{ heading: "Incharge Dr.", name: "Sample Consultant" }]
    }
    const rawDoctors =
      ownedRecord?.additional_doctors && ownedRecord.additional_doctors.length > 0
        ? ownedRecord.additional_doctors
        : admission.additional_doctors
    const entries = buildInchargeDoctorEntries(consultantName, rawDoctors)
    const effectiveReferralType =
      ownedRecord?.referral_type || admission.referral_type || "SELF"
    const referredRaw = firstDischargeDisplayValue(
      ownedRecord?.referred_doctor_name,
      admission.referred_doctor_name,
    )
    if (effectiveReferralType === "REF" && referredRaw) {
      entries.splice(entries.length > 0 ? 1 : 0, 0, {
        heading: "Referred Dr.",
        name: formatDoctorDisplayName(referredRaw),
      })
    }
    return entries
  }, [
    isSamplePreview,
    ownedRecord?.additional_doctors,
    ownedRecord?.referral_type,
    ownedRecord?.referred_doctor_name,
    admission.additional_doctors,
    admission.referral_type,
    admission.referred_doctor_name,
    consultantName,
  ])
  const footerInchargeDoctor =
    inchargeDoctors.find((entry) => entry.heading === "Incharge Dr.") || null
  const firstInchargeDoctor = inchargeDoctors[0] || null
  const secondInchargeDoctor = inchargeDoctors[1] || null
  const thirdInchargeDoctor = inchargeDoctors[2] || null
  const extraInchargeDoctors = inchargeDoctors.slice(3)

  const rmoDesignation = "RMO"
  const resolvedRmoName = isSamplePreview
    ? "Doctor"
    : firstDischargeDisplayValue(
        ownedRecord?.rmo_name,
        doctorProfile?.full_name,
        desktopSession?.doctor_name,
      )

  const natureOfDischarge = firstDischargeDisplayValue(
    ownedRecord?.nature_of_discharge,
    ownedRecord?.condition_at_discharge,
  )

  const vitals = ownedRecord?.vitals
  const radInvestigations = (
    ownedRecord?.radiological_investigations || []
  ).filter((e) => e.name.trim())
  const pathInvestigations = (
    ownedRecord?.pathological_investigations || []
  ).filter((e) => e.name.trim() || e.findings.trim())
  const treatmentGivenMeds = (
    ownedRecord?.treatment_given_medicines || []
  ).filter((m) => m.name && m.name.trim().length > 0)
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

    // 0. Provisional Diagnosis (when present)
    const provisionalDiag =
      (ownedRecord as any)?.provisional_diagnosis?.trim() || ""
    if (provisionalDiag) {
      blocks.push({
        key: "provisional-diagnosis",
        weight: 30 + estimateTextHeight(provisionalDiag),
        node: (
          <section className="dsc-section-block" key="provisional-diagnosis">
            <h3 className="dsc-section-heading">Provisional Diagnosis :</h3>
            <div className="dsc-section-content">
              <p>{provisionalDiag}</p>
            </div>
          </section>
        ),
      })
    }

    // 1. Diagnosis (Primary Diagnosis only)
    const primaryDiag =
      ownedRecord?.final_diagnosis?.trim() || admission.diagnosis?.trim() || ""
    if (primaryDiag) {
      blocks.push({
        key: "diagnosis",
        weight: 30 + estimateTextHeight(primaryDiag),
        node: (
          <section className="dsc-section-block" key="diagnosis">
            <h3 className="dsc-section-heading">Diagnosis :</h3>
            <div className="dsc-section-content">
              <p className="dsc-primary-line">{primaryDiag}</p>
            </div>
          </section>
        ),
      })
    }

    // 2. Chief Complaints on Admission
    const complaintsText =
      ownedRecord?.chief_complaints_text?.trim() ||
      (ownedRecord?.chief_complaints && ownedRecord.chief_complaints.length > 0
        ? ownedRecord.chief_complaints.join("\n")
        : admission.admission_reason?.trim() || "")
    if (complaintsText) {
      const complaintItems = splitParagraphItems(complaintsText, "complaints")
      const complaintsWeight =
        30 + complaintItems.reduce((sum, it) => sum + it.weight, 0)
      blocks.push({
        key: "complaints",
        weight: complaintsWeight,
        heading: "Chief Complaints on Admission :",
        headingWeight: 28,
        items: complaintItems,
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
        vitals?.bsl ||
        vitals?.temperature ||
        vitals?.height ||
        vitals?.weight,
    )
    const genOther = ownedRecord?.general_examination_findings?.trim() || ""
    if (hasVitals || genOther) {
      blocks.push({
        key: "general-exam",
        weight: 30 + (hasVitals ? 24 : 0) + estimateTextHeight(genOther),
        node: (
          <section className="dsc-section-block" key="general-exam">
            <h3 className="dsc-section-heading">General/Local Examination :</h3>
            <div className="dsc-section-content">
              {hasVitals && (
                <div className="dsc-kv-list">
                  {vitals?.systolic && vitals?.diastolic && (
                    <div className="dsc-kv-row">
                      <span>BP</span>
                      <span>:</span>
                      <strong>{`${vitals.systolic}/${vitals.diastolic} mmHg`}</strong>
                    </div>
                  )}
                  {vitals?.heart_rate && (
                    <div className="dsc-kv-row">
                      <span>Pulse</span>
                      <span>:</span>
                      <strong>{vitals.heart_rate} /min</strong>
                    </div>
                  )}
                  {vitals?.spo2 && (
                    <div className="dsc-kv-row">
                      <span>SpO₂</span>
                      <span>:</span>
                      <strong>{vitals.spo2}%</strong>
                    </div>
                  )}
                  {vitals?.bsl && (
                    <div className="dsc-kv-row">
                      <span>BSL</span>
                      <span>:</span>
                      <strong>{vitals.bsl} mg/dL</strong>
                    </div>
                  )}
                  {vitals?.temperature && (
                    <div className="dsc-kv-row">
                      <span>Temp</span>
                      <span>:</span>
                      <strong>{vitals.temperature} °F</strong>
                    </div>
                  )}
                  {vitals?.height && (
                    <div className="dsc-kv-row">
                      <span>Height</span>
                      <span>:</span>
                      <strong>{vitals.height} cm</strong>
                    </div>
                  )}
                  {vitals?.weight && (
                    <div className="dsc-kv-row">
                      <span>Weight</span>
                      <span>:</span>
                      <strong>{vitals.weight} kg</strong>
                    </div>
                  )}
                </div>
              )}
              {genOther && <p style={{ whiteSpace: "pre-wrap" }}>{genOther}</p>}
            </div>
          </section>
        ),
      })
    }

    // 4. Systemic Examination
    const sysKvRows = [
      ownedRecord?.systemic_cns?.trim()
        ? { label: "CNS", val: ownedRecord.systemic_cns.trim() }
        : null,
      ownedRecord?.systemic_rs?.trim()
        ? { label: "RS", val: ownedRecord.systemic_rs.trim() }
        : null,
      ownedRecord?.systemic_pa?.trim()
        ? { label: "P/A", val: ownedRecord.systemic_pa.trim() }
        : null,
      ownedRecord?.systemic_cvs?.trim()
        ? { label: "CVS", val: ownedRecord.systemic_cvs.trim() }
        : null,
      ownedRecord?.systemic_other?.trim()
        ? { label: "OTHER", val: ownedRecord.systemic_other.trim() }
        : null,
    ].filter((r): r is { label: string; val: string } => Boolean(r))
    const fallbackSys =
      sysKvRows.length === 0
        ? ownedRecord?.systemic_examination?.trim() || ""
        : ""
    if (sysKvRows.length > 0 || fallbackSys) {
      const sysItems: ClinicalSubItem[] =
        sysKvRows.length > 0
          ? sysKvRows.map((row, i) => ({
              weight: estimateTextHeight(`${row.label}: ${row.val}`) + 3,
              node: (
                <div key={`sys-${i}`} className="dsc-kv-row">
                  <span>{row.label}</span>
                  <span>:</span>
                  <strong>{row.val}</strong>
                </div>
              ),
            }))
          : splitParagraphItems(fallbackSys, "sys-fb")
      blocks.push({
        key: "systemic-exam",
        weight: 30 + sysItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Systemic Examination :",
        headingWeight: 28,
        items: sysItems,
        node: (
          <section className="dsc-section-block" key="systemic-exam">
            <h3 className="dsc-section-heading">Systemic Examination :</h3>
            <div className="dsc-section-content">
              {sysKvRows.length > 0 ? (
                <div className="dsc-kv-list">
                  {sysItems.map((it) => it.node)}
                </div>
              ) : (
                <p style={{ whiteSpace: "pre-wrap" }}>{fallbackSys}</p>
              )}
            </div>
          </section>
        ),
      })
    }

    // 5. Radiological Investigations (Date & Name only)
    if (radInvestigations.some((inv) => inv.name?.trim() || inv.date?.trim())) {
      const printableRadiology = radInvestigations.filter((inv) =>
        Boolean(inv.name?.trim() || inv.date?.trim()),
      )
      const radItems: ClinicalSubItem[] = printableRadiology.map((inv, idx) => {
        const dateStr = inv.date ? formatDateDDMMYYYY(inv.date) || inv.date : ""
        const text = [dateStr, inv.name].filter(Boolean).join(" - ")
        return {
          weight: estimateTextHeight(text) + 5,
          node: (
            <div key={`rad-${idx}`} className="dsc-inv-entry">
              <p style={{ whiteSpace: "pre-wrap" }}>
                <strong>{text}</strong>
              </p>
            </div>
          ),
        }
      })
      blocks.push({
        key: "radiological",
        weight: 30 + radItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Radiological Investigations :",
        headingWeight: 28,
        items: radItems,
        node: (
          <section className="dsc-section-block" key="radiological">
            <h3 className="dsc-section-heading">
              Radiological Investigations :
            </h3>
            <div className="dsc-section-content">
              {radItems.map((it) => it.node)}
            </div>
          </section>
        ),
      })
    }

    // 6. Pathological Investigations (single continuous 6-column fixed table)
    const legacyInv = ownedRecord?.investigations?.trim() || ""
    if (pathInvestigations.length > 0 || legacyInv) {
      const pathItems: ClinicalSubItem[] = []
      const printableInvestigations = pathInvestigations.filter((inv) =>
        Boolean(inv.name?.trim() || inv.findings?.trim()),
      )
      if (printableInvestigations.length > 0) {
        const colsPerRow = Math.min(5, printableInvestigations.length)
        const colWidthPct = `${(100 / colsPerRow).toFixed(4)}%`
        const chunks: typeof printableInvestigations[] = []
        for (let i = 0; i < printableInvestigations.length; i += colsPerRow) {
          chunks.push(printableInvestigations.slice(i, i + colsPerRow))
        }
        const totalEstWeight = chunks.reduce((sum, chunk) => {
          const maxEntryLen = chunk.reduce(
            (m, inv) =>
              Math.max(
                m,
                `${inv.name || ""} ${inv.findings || ""}`.trim().length,
              ),
            0,
          )
          const estLines = Math.max(1, Math.ceil(maxEntryLen / 16))
          return sum + 30 + estLines * 18
        }, 0)

        pathItems.push({
          weight: totalEstWeight,
          node: (
            <table
              key="path-table"
              className="dsc-path-table"
              aria-label="Pathological Investigations"
            >
              <colgroup>
                {Array.from({ length: colsPerRow }).map((_, colIdx) => (
                  <col key={`col-${colIdx}`} style={{ width: colWidthPct }} />
                ))}
              </colgroup>
              <tbody>
                {chunks.map((chunk, chunkIdx) => (
                  <Fragment key={`path-chunk-${chunkIdx}`}>
                    <tr className="dsc-path-date-row">
                      {chunk.map((inv, colIdx) => {
                        const dateStr = inv.date
                          ? formatDateDDMMYYYY(inv.date) || inv.date
                          : ""
                        return dateStr ? (
                          <th key={`d-${chunkIdx}-${colIdx}`}>{dateStr}</th>
                        ) : (
                          <th
                            key={`d-${chunkIdx}-${colIdx}`}
                            className="dsc-path-date-empty"
                            aria-hidden="true"
                          />
                        )
                      })}
                    </tr>
                    <tr className="dsc-path-val-row">
                      {chunk.map((inv, colIdx) => (
                        <td key={`v-${chunkIdx}-${colIdx}`}>
                          {inv.name?.trim() && <strong>{inv.name}</strong>}
                          {inv.findings ? (
                            <div className="dsc-path-findings">
                              {inv.findings}
                            </div>
                          ) : null}
                        </td>
                      ))}
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          ),
        })
      }
      if (legacyInv) {
        pathItems.push(...splitParagraphItems(legacyInv, "path-legacy"))
      }
      blocks.push({
        key: "pathological",
        weight: 30 + pathItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Pathological Investigations :",
        headingWeight: 28,
        items: pathItems,
        node: (
          <section className="dsc-section-block" key="pathological">
            <h3 className="dsc-section-heading">
              Pathological Investigations :
            </h3>
            <div className="dsc-section-content">
              {pathItems.map((it) => it.node)}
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
      const planItems: ClinicalSubItem[] = []
      if (planMedical) {
        planItems.push({
          weight: 21 + estimateTextHeight(planMedical),
          node: (
            <div key="plan-med">
              <p>
                <strong>Medical Management:</strong>
              </p>
              <p style={{ whiteSpace: "pre-wrap" }}>{planMedical}</p>
            </div>
          ),
        })
      }
      if (planSurgical) {
        planItems.push({
          weight: 21 + estimateTextHeight(planSurgical),
          node: (
            <div key="plan-surg">
              <p>
                <strong>Surgical Management:</strong>
              </p>
              <p style={{ whiteSpace: "pre-wrap" }}>{planSurgical}</p>
            </div>
          ),
        })
      }
      if (planOther) {
        planItems.push(...splitParagraphItems(planOther, "plan-other"))
      }
      blocks.push({
        key: "plan",
        weight: 30 + planItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Plan of Treatment :",
        headingWeight: 28,
        items: planItems,
        node: (
          <section className="dsc-section-block" key="plan">
            <h3 className="dsc-section-heading">Plan of Treatment :</h3>
            <div className="dsc-section-content">
              {planItems.map((it) => it.node)}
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
      const courseItems: ClinicalSubItem[] = []
      if (courseText) {
        courseItems.push(...splitParagraphItems(courseText, "course"))
      }
      if (condAtDischarge) {
        courseItems.push({
          weight:
            estimateTextHeight(`Condition at Discharge: ${condAtDischarge}`) +
            3,
          node: (
            <p key="course-cond">
              <strong>Condition at Discharge:</strong> {condAtDischarge}
            </p>
          ),
        })
      }
      blocks.push({
        key: "course",
        weight: 30 + courseItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Course of Hospital :",
        headingWeight: 28,
        items: courseItems,
        node: (
          <section className="dsc-section-block" key="course">
            <h3 className="dsc-section-heading">Course of Hospital :</h3>
            <div className="dsc-section-content">
              {courseItems.map((it) => it.node)}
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
      const tgItems = splitParagraphItems(treatmentGivenText, "tg")
      blocks.push({
        key: "treatment-given",
        weight: 30 + tgItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Treatment Given :",
        headingWeight: 28,
        items: tgItems,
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
    if (dischargeMedsText || diet || activity || fDate || fRec || dAdvice) {
      const adviceItems: ClinicalSubItem[] = []
      if (dischargeMedsText) {
        if (
          !ownedRecord?.discharge_medicines_text?.trim() &&
          dischargeAdviceMeds.length > 0
        ) {
          adviceItems.push({
            weight: 42 + dischargeAdviceMeds.length * 26,
            node: (
              <div key="adv-meds" className="dsc-med-table-wrap">
                <p>
                  <strong>MEDICINE ON DISCHARGE :</strong>
                </p>
                <PrescriptionMedicinesTable
                  medicines={dischargeAdviceMeds}
                  showRxSymbol={false}
                  compact={true}
                  showRoute={false}
                />
              </div>
            ),
          })
        } else {
          adviceItems.push({
            weight: 24 + estimateTextHeight(dischargeMedsText),
            node: (
              <div key="adv-meds" className="dsc-advice-meds">
                <p>
                  <strong>MEDICINE ON DISCHARGE :</strong>
                </p>
                <p style={{ whiteSpace: "pre-wrap", marginTop: "4px" }}>
                  {dischargeMedsText}
                </p>
              </div>
            ),
          })
        }
      }
      if (diet) {
        adviceItems.push({
          weight: estimateTextHeight(`Diet: ${diet}`) + 3,
          node: (
            <p key="adv-diet">
              <strong>Diet:</strong> {diet}
            </p>
          ),
        })
      }
      if (activity) {
        adviceItems.push({
          weight: estimateTextHeight(`Activity Restrictions: ${activity}`) + 3,
          node: (
            <p key="adv-activity">
              <strong>Activity Restrictions:</strong> {activity}
            </p>
          ),
        })
      }
      if (dAdvice) {
        adviceItems.push(...splitParagraphItems(dAdvice, "adv-note"))
      }
      if (fDate || fRec) {
        const followUpStr = [
          fDate ? formatDateDDMMYYYY(fDate) || fDate : "",
          fRec,
        ]
          .filter(Boolean)
          .join(" · ")
        adviceItems.push({
          weight: estimateTextHeight(`Follow-up: ${followUpStr}`) + 3,
          node: (
            <p key="adv-followup">
              <strong>Follow-up:</strong> {followUpStr}
            </p>
          ),
        })
      }
      blocks.push({
        key: "advice",
        weight: 30 + adviceItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Discharge Advice",
        headingWeight: 28,
        items: adviceItems,
        node: (
          <section className="dsc-section-block" key="advice">
            <h3 className="dsc-section-heading">Discharge Advice</h3>
            <div className="dsc-section-content">
              {adviceItems.map((it) => it.node)}
            </div>
          </section>
        ),
      })
    }

    // 11. Emergency Warning Instructions (Message & Phone only)
    if (emergencyPhone || emergencyMsg) {
      const emergencyText = emergencyMsg
        ? `${emergencyMsg}${emergencyPhone ? ` on ${emergencyPhone}` : ""}`
        : `Emergency Contact: ${emergencyPhone}`
      blocks.push({
        key: "emergency",
        weight: 32 + estimateTextHeight(emergencyText),
        node: (
          <section className="dsc-emergency-box" key="emergency">
            <p className="dsc-emergency-head">{emergencyText}</p>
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

  const publicPatientId = getPublicPatientId(patient)
  const patientIdDisplay = firstDischargeDisplayValue(
    patient.displayId,
    patient.patientCode,
    publicPatientId,
  )
  const patientPhoneText = firstDischargeDisplayValue(patient.phone)
  const patientAddressText = firstDischargeDisplayValue(patient.address)
  const ipdNumber = firstDischargeDisplayValue(
    admission.admission_number,
    ownedRecord?.admission_number,
  )
  const uhidDisplay = firstDischargeDisplayValue(
    ownedRecord?.uhid,
    admission.uhid,
  )
  const admissionDateValue = firstDischargeDisplayValue(
    ownedRecord?.admission_date,
    admission.admission_date,
  )
  const admissionDateText = admissionDateValue
    ? firstDischargeDisplayValue(
        formatDateTimeDDMMYYYY(admissionDateValue).replace(/^—$/, ""),
      )
    : ""
  const dischargeDateValue = firstDischargeDisplayValue(
    ownedRecord?.discharge_date,
  )
  const dischargeDateText = dischargeDateValue
    ? firstDischargeDisplayValue(
        formatDateTimeDDMMYYYY(dischargeDateValue).replace(/^—$/, ""),
      )
    : ""

  const headerHeightDeltaPx = !bannerVisible ? -80 : bannerImage ? 72 : 0
  const topSpacingPx = topSpacingMm > 0 ? Math.round(topSpacingMm * 3.78) : 0
  const extraInchargeRowsCount =
    (secondInchargeDoctor && !patientPhoneText && !admissionDateText ? 1 : 0) +
    (thirdInchargeDoctor && !patientAddressText && !dischargeDateText ? 1 : 0) +
    extraInchargeDoctors.length
  const wrappedDoctorLinesPx = inchargeDoctors.reduce((sum, entry) => {
    if (entry.name.length <= 26) return sum
    return sum + Math.min(36, Math.ceil((entry.name.length - 26) / 26) * 16)
  }, 0)
  const patientInfoExtraPx =
    extraInchargeRowsCount * 36 + wrappedDoctorLinesPx
  const subsequentHeaderDeltaPx = showBannerOnSubsequentPages
    ? headerHeightDeltaPx
    : -100
  const subsequentTopSpacingPx = showBannerOnSubsequentPages ? topSpacingPx : 0
  const firstPageCapacity = Math.max(
    300,
    540 - headerHeightDeltaPx - topSpacingPx - patientInfoExtraPx,
  )
  const subsequentPageCapacity = Math.max(
    400,
    700 - subsequentHeaderDeltaPx - subsequentTopSpacingPx,
  )

  const paginatedPages = useMemo(
    () =>
      paginateClinicalBlocks(
        clinicalBlocks,
        firstPageCapacity,
        subsequentPageCapacity,
      ),
    [clinicalBlocks, firstPageCapacity, subsequentPageCapacity],
  )
  const renderPageHeaderAndPatientBox = (pageNum: number) => {
    const showHeaderBanner = pageNum === 1 || showBannerOnSubsequentPages
    return (
      <>
        {showHeaderBanner && (
          <PrescriptionLetterhead
            bannerVisible={bannerVisible}
            bannerImage={bannerImage}
            showClinicLogo={showClinicLogo}
            showClinicEmail={showClinicEmail}
            clinicLogo={clinicLogo}
            clinicProfile={clinicProfile}
            doctorProfile={isSamplePreview ? null : doctorProfile}
            desktopSession={isSamplePreview ? null : desktopSession}
            doctorNameOverride={isSamplePreview ? "Doctor" : undefined}
            doctorQualificationOverride={
              isSamplePreview ? "Registered Medical Practitioner" : undefined
            }
            doctorRegistrationOverride={isSamplePreview ? "" : undefined}
            formatDoctorPrefix={!isSamplePreview}
            collapseHiddenElements
          />
        )}

        {/* Populated patient and admission fields flow through the three-column grid. */}
        {pageNum === 1 ? (
          <section className="dsc-patient-info">
            {(ipdNumber ||
              patientIdDisplay ||
              hasDischargeDisplayValue(natureOfDischarge)) && (
              <div className="dsc-patient-info-row">
                <div className="dsc-meta-row">
                  {ipdNumber && (
                    <>
                      <span>IPD NO.</span>
                      <strong>{formatDocumentPatientText(ipdNumber)}</strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {patientIdDisplay && (
                    <>
                      <span>PATIENT ID</span>
                      <strong>
                        {formatDocumentPatientText(patientIdDisplay)}
                      </strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {hasDischargeDisplayValue(natureOfDischarge) && (
                    <>
                      <span>DISCHARGE TYPE</span>
                      <strong>
                        {formatDocumentPatientText(natureOfDischarge)}
                      </strong>
                    </>
                  )}
                </div>
              </div>
            )}
            {(patientNameText ||
              ageGenderText ||
              uhidDisplay ||
              firstInchargeDoctor) && (
              <div className="dsc-patient-info-row">
                <div className="dsc-meta-row">
                  {(patientNameText || ageGenderText) && (
                    <>
                      <span>{patientBioLabel}</span>
                      <strong className="dsc-meta-patient-name">
                        {patientNameText
                          ? formatDocumentPatientText(patientNameText)
                          : ""}
                        {patientNameText && ageGenderText
                          ? ` (${formatDocumentPatientText(ageGenderText)})`
                          : !patientNameText
                            ? formatDocumentPatientText(ageGenderText)
                            : ""}
                      </strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {uhidDisplay && (
                    <>
                      <span>UHID</span>
                      <strong>{formatDocumentPatientText(uhidDisplay)}</strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {firstInchargeDoctor && (
                    <>
                      <span>
                        {formatDocumentPatientText(firstInchargeDoctor.heading)}
                      </span>
                      <strong>
                        {formatDocumentPatientText(firstInchargeDoctor.name)}
                      </strong>
                    </>
                  )}
                </div>
              </div>
            )}
            {(patientPhoneText || admissionDateText || secondInchargeDoctor) && (
              <div className="dsc-patient-info-row">
                <div className="dsc-meta-row">
                  {patientPhoneText && (
                    <>
                      <span>PHONE</span>
                      <strong>{patientPhoneText}</strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {admissionDateText && (
                    <>
                      <span>ADMISSION DATE</span>
                      <strong>{admissionDateText}</strong>
                    </>
                  )}
                </div>
                {secondInchargeDoctor ? (
                  <div className="dsc-meta-row">
                    <span>
                      {formatDocumentPatientText(secondInchargeDoctor.heading)}
                    </span>
                    <strong>
                      {formatDocumentPatientText(secondInchargeDoctor.name)}
                    </strong>
                  </div>
                ) : (
                  <div />
                )}
              </div>
            )}
            {(patientAddressText || dischargeDateText || thirdInchargeDoctor) && (
              <div className="dsc-patient-info-row">
                <div className="dsc-meta-row">
                  {patientAddressText && (
                    <>
                      <span>ADDRESS</span>
                      <strong>
                        {formatDocumentPatientText(patientAddressText)}
                      </strong>
                    </>
                  )}
                </div>
                <div className="dsc-meta-row">
                  {dischargeDateText && (
                    <>
                      <span>DISCHARGE DATE</span>
                      <strong>{dischargeDateText}</strong>
                    </>
                  )}
                </div>
                {thirdInchargeDoctor ? (
                  <div className="dsc-meta-row">
                    <span>
                      {formatDocumentPatientText(thirdInchargeDoctor.heading)}
                    </span>
                    <strong>
                      {formatDocumentPatientText(thirdInchargeDoctor.name)}
                    </strong>
                  </div>
                ) : (
                  <div />
                )}
              </div>
            )}
            {extraInchargeDoctors.map((docEntry) => (
              <div className="dsc-patient-info-row" key={docEntry.heading}>
                <div />
                <div />
                <div className="dsc-meta-row">
                  <span>{formatDocumentPatientText(docEntry.heading)}</span>
                  <strong>{formatDocumentPatientText(docEntry.name)}</strong>
                </div>
              </div>
            ))}
          </section>
        ) : null}
      </>
    )
  }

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
            style={
              pageNum === 1 || showBannerOnSubsequentPages
                ? paperSpacingStyle
                : undefined
            }
          >
            {renderPageHeaderAndPatientBox(pageNum)}

            <div className="dsc-clinical-flow">
              {pageBlocks.map((b) => b.node)}
            </div>

            {/* Page footer: Allergy & signature on last page */}
            <footer className="rx-footer discharge-print-footer-push">
              <div className="rx-footer-left">
                {showAllergyWarning && genuineAllergies.length > 0 && (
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
                      <small className="dsc-sig-designation">Incharge Dr.</small>
                    </div>
                  ) : (
                    <div className="signature discharge-print-sig-left">
                      <strong>
                        {footerInchargeDoctor
                          ? footerInchargeDoctor.name
                          : "Incharge Dr."}
                      </strong>
                      <small className="dsc-sig-designation">Incharge Dr.</small>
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
                            alt={`${resolvedRmoName || "RMO"}'s signature`}
                          />
                        )}
                        <strong>
                          {resolvedRmoName
                            ? formatDoctorDisplayName(resolvedRmoName)
                            : "Doctor"}
                        </strong>
                        <small className="dsc-sig-designation">
                          {rmoDesignation}
                        </small>
                      </div>
                    </div>
                  ))}
                <div className="rx-page-number">
                  Page {pageNum} of {totalPages}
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
            variant={isDraftPreview ? "secondary" : "edit"}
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
                Previewing unsaved draft. The patient has not been discharged
                yet — return to the editor to finalize & generate.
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
