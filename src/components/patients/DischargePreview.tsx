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
  type IpdInvestigationEntry,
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
  showDoctorName?: boolean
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
  groupKey?: string
  groupHeaderWeight?: number
  pathChunk?: IpdInvestigationEntry[]
  medRow?: IpdDischargeMedicine
  medIndex?: number
}

interface ClinicalSectionBlock {
  key: string
  weight: number
  node: ReactNode
  heading?: string
  continuationHeading?: string
  headingWeight?: number
  items?: ClinicalSubItem[]
  renderChunk?: (
    items: ClinicalSubItem[],
    chunkIndex: number,
    key: string,
    heading?: string,
  ) => ClinicalSectionBlock
}

function estimateTextHeight(
  text?: string | null,
  charsPerLine = 108,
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
  const trimmedLines = text.split("\n")
  while (trimmedLines.length > 0 && !trimmedLines[0].trim()) {
    trimmedLines.shift()
  }
  while (
    trimmedLines.length > 0 &&
    !trimmedLines[trimmedLines.length - 1].trim()
  ) {
    trimmedLines.pop()
  }
  const items: ClinicalSubItem[] = []
  let prevWasSpacer = false
  trimmedLines.forEach((line, idx) => {
    const trimmed = line.trim()
    if (!trimmed) {
      if (!prevWasSpacer) {
        items.push({
          weight: 8,
          node: <div key={`${keyPrefix}-sp-${idx}`} style={{ height: "5px" }} />,
        })
        prevWasSpacer = true
      }
    } else {
      prevWasSpacer = false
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

function estimateMedicineRowWeight(m: IpdDischargeMedicine): number {
  const nameLen = [m.formulation?.trim(), m.name?.trim()]
    .filter(Boolean)
    .join(" · ").length
  const nameLines =
    Math.max(1, Math.ceil(nameLen / 24)) + (m.strength?.trim() ? 1 : 0)
  const doseLabel = m.dose?.trim()
    ? formatMedicineDose(m.dose.trim(), m.formulation || "")
    : ""
  const doseFreqLen = [doseLabel, m.frequency?.trim()]
    .filter(Boolean)
    .join(" · ").length
  const doseFreqLines = Math.max(1, Math.ceil(doseFreqLen / 28))
  const instrLen = [m.food?.trim(), m.directions?.trim()]
    .filter(Boolean)
    .join(" · ").length
  const instrLines = Math.max(1, Math.ceil(instrLen / 19))
  const durLines = Math.max(1, Math.ceil((m.duration?.trim().length || 0) / 8))
  const maxLines = Math.max(nameLines, doseFreqLines, instrLines, durLines)
  return 16 + maxLines * 17
}

function estimatePathChunkWeight(chunk: IpdInvestigationEntry[]): number {
  const hasAnyDate = chunk.some((inv) => hasDischargeDisplayValue(inv.date))
  const maxContentHeight = chunk.reduce((maxH, inv) => {
    const nameLen = inv.name?.trim().length || 0
    const findingsLen = inv.findings?.trim().length || 0
    const nameLines = nameLen > 0 ? Math.max(1, Math.ceil(nameLen / 16)) : 0
    const findingsLines =
      findingsLen > 0 ? Math.max(1, Math.ceil(findingsLen / 19)) : 0
    const h = nameLines * 17 + findingsLines * 15.5 + 12
    return Math.max(maxH, h)
  }, 24)
  return (hasAnyDate ? 24 : 8) + maxContentHeight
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
  atomic = false,
): ClinicalSectionBlock {
  return {
    key,
    weight,
    node: (
      <section
        className={cn(
          "dsc-section-block",
          atomic && "dsc-section-block-atomic",
        )}
        key={key}
      >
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
      const showHeading =
        chunkIndex === 0
          ? block.heading
          : block.continuationHeading || undefined
      const headingWt = showHeading ? (block.headingWeight ?? 28) : 6
      const firstItem = remainingItems[0]
      const firstGroupExtra = firstItem.groupKey
        ? (firstItem.groupHeaderWeight ?? 0)
        : 0
      const minNeeded = headingWt + firstGroupExtra + firstItem.weight
      const available = activeCapacity - used

      if (current.length > 0 && available < minNeeded) {
        pages.push(current)
        current = []
        used = 0
        continue
      }

      const fitted: ClinicalSubItem[] = []
      const activeGroups = new Set<string>()
      let chunkWeight = headingWt
      const effectiveLimit =
        current.length === 0
          ? Math.max(activeCapacity, minNeeded)
          : activeCapacity - used

      while (remainingItems.length > 0) {
        const nextItem = remainingItems[0]
        const groupExtra =
          nextItem.groupKey && !activeGroups.has(nextItem.groupKey)
            ? (nextItem.groupHeaderWeight ?? 0)
            : 0
        const itemWeight = groupExtra + nextItem.weight
        if (fitted.length > 0 && chunkWeight + itemWeight > effectiveLimit) {
          break
        }
        remainingItems.shift()
        if (nextItem.groupKey) {
          activeGroups.add(nextItem.groupKey)
        }
        fitted.push(nextItem)
        chunkWeight += itemWeight
      }

      const chunkKey =
        chunkIndex === 0 ? block.key : `${block.key}-part-${chunkIndex}`
      current.push(
        block.renderChunk
          ? block.renderChunk(fitted, chunkIndex, chunkKey, showHeading)
          : renderSplitSectionBlock(chunkKey, showHeading, fitted, chunkWeight),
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
  showDoctorName = true,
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
      return [{ heading: "Incharge Dr.", name: "SAMPLE CONSULTANT" }]
    }
    const rawDoctors =
      ownedRecord?.additional_doctors && ownedRecord.additional_doctors.length > 0
        ? ownedRecord.additional_doctors
        : admission.additional_doctors
    const entries = buildInchargeDoctorEntries(consultantName, rawDoctors).map(
      (entry) => ({
        heading: entry.heading,
        name: entry.name.toUpperCase(),
      }),
    )
    const effectiveReferralType =
      ownedRecord?.referral_type || admission.referral_type || "SELF"
    const referredRaw = firstDischargeDisplayValue(
      ownedRecord?.referred_doctor_name,
      admission.referred_doctor_name,
    )
    if (effectiveReferralType === "REF" && referredRaw) {
      entries.splice(entries.length > 0 ? 1 : 0, 0, {
        heading: "Referred Dr.",
        name: formatDoctorDisplayName(referredRaw).toUpperCase(),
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
  const primaryInchargeDoctor =
    inchargeDoctors.find((entry) =>
      entry.heading.toLowerCase().startsWith("incharge dr."),
    ) || null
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
  ).filter(
    (e) =>
      hasDischargeDisplayValue(e.name) || hasDischargeDisplayValue(e.date),
  )
  const pathInvestigations = (
    ownedRecord?.pathological_investigations || []
  ).filter(
    (e) =>
      hasDischargeDisplayValue(e.name) || hasDischargeDisplayValue(e.findings),
  )
  const treatmentGivenMeds = (
    ownedRecord?.treatment_given_medicines || []
  ).filter((m) => m.name && hasDischargeDisplayValue(m.name))
  const dischargeAdviceMeds = (ownedRecord?.discharge_medicines || []).filter(
    (m) => m.name && hasDischargeDisplayValue(m.name),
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

  // Build Clinical Sections in Clinical Summary Order
  const clinicalBlocks = useMemo(() => {
    const blocks: ClinicalSectionBlock[] = []

    // 1. Diagnosis (Primary Diagnosis)
    const primaryDiag = firstDischargeDisplayValue(
      ownedRecord?.final_diagnosis,
      admission.diagnosis,
    )
    if (primaryDiag) {
      blocks.push({
        key: "diagnosis",
        weight: 30 + estimateTextHeight(primaryDiag),
        node: (
          <section
            className="dsc-section-block dsc-section-block-atomic"
            key="diagnosis"
          >
            <h3 className="dsc-section-heading">Diagnosis :</h3>
            <div className="dsc-section-content">
              <p className="dsc-primary-line" style={{ whiteSpace: "pre-wrap" }}>
                {primaryDiag}
              </p>
            </div>
          </section>
        ),
      })
    }

    // 1b. Provisional Diagnosis (directly below Diagnosis, only when populated)
    const provisionalDiag = firstDischargeDisplayValue(
      ownedRecord?.provisional_diagnosis,
    )
    if (provisionalDiag) {
      const provItems = splitParagraphItems(provisionalDiag, "prov-diag")
      blocks.push({
        key: "provisional-diagnosis",
        weight: 30 + provItems.reduce((sum, it) => sum + it.weight, 0),
        heading: "Provisional Diagnosis :",
        headingWeight: 28,
        items: provItems,
        node: (
          <section
            className="dsc-section-block dsc-section-block-atomic"
            key="provisional-diagnosis"
          >
            <h3 className="dsc-section-heading">Provisional Diagnosis :</h3>
            <div className="dsc-section-content">
              {provItems.map((it) => it.node)}
            </div>
          </section>
        ),
      })
    }

    // 2. Chief Complaints on Admission
    const rawChiefList = (ownedRecord?.chief_complaints || [])
      .map((c) => c.trim())
      .filter((c) => hasDischargeDisplayValue(c))
    const complaintsText =
      firstDischargeDisplayValue(ownedRecord?.chief_complaints_text) ||
      (rawChiefList.length > 0
        ? rawChiefList.join("\n")
        : firstDischargeDisplayValue(admission.admission_reason))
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
              {complaintItems.map((it) => it.node)}
            </div>
          </section>
        ),
      })
    }

    // 3. General / Local Examination
    const hasBp =
      hasDischargeDisplayValue(vitals?.systolic) &&
      hasDischargeDisplayValue(vitals?.diastolic)
    const hasPulse = hasDischargeDisplayValue(vitals?.heart_rate)
    const hasSpo2 = hasDischargeDisplayValue(vitals?.spo2)
    const hasBsl = hasDischargeDisplayValue(vitals?.bsl)
    const hasTemp = hasDischargeDisplayValue(vitals?.temperature)
    const hasHeight = hasDischargeDisplayValue(vitals?.height)
    const hasWeight = hasDischargeDisplayValue(vitals?.weight)
    const hasVitals = Boolean(
      hasBp ||
        hasPulse ||
        hasSpo2 ||
        hasBsl ||
        hasTemp ||
        hasHeight ||
        hasWeight,
    )
    const genOther = firstDischargeDisplayValue(
      ownedRecord?.general_examination_findings,
    )
    if (hasVitals || genOther) {
      const vitalsCount =
        (hasBp ? 1 : 0) +
        (hasPulse ? 1 : 0) +
        (hasSpo2 ? 1 : 0) +
        (hasBsl ? 1 : 0) +
        (hasTemp ? 1 : 0) +
        (hasHeight ? 1 : 0) +
        (hasWeight ? 1 : 0)
      blocks.push({
        key: "general-exam",
        weight: 30 + vitalsCount * 20 + estimateTextHeight(genOther),
        node: (
          <section
            className="dsc-section-block dsc-section-block-atomic"
            key="general-exam"
          >
            <h3 className="dsc-section-heading">General/Local Examination :</h3>
            <div className="dsc-section-content">
              {hasVitals && (
                <div className="dsc-kv-list">
                  {hasBp && (
                    <div className="dsc-kv-row">
                      <span>BP</span>
                      <span>:</span>
                      <strong>{`${vitals!.systolic.trim()}/${vitals!.diastolic.trim()} mmHg`}</strong>
                    </div>
                  )}
                  {hasPulse && (
                    <div className="dsc-kv-row">
                      <span>Pulse</span>
                      <span>:</span>
                      <strong>{vitals!.heart_rate.trim()} /min</strong>
                    </div>
                  )}
                  {hasSpo2 && (
                    <div className="dsc-kv-row">
                      <span>SpO₂</span>
                      <span>:</span>
                      <strong>{vitals!.spo2.trim()}%</strong>
                    </div>
                  )}
                  {hasBsl && (
                    <div className="dsc-kv-row">
                      <span>BSL</span>
                      <span>:</span>
                      <strong>{vitals!.bsl!.trim()} mg/dL</strong>
                    </div>
                  )}
                  {hasTemp && (
                    <div className="dsc-kv-row">
                      <span>Temp</span>
                      <span>:</span>
                      <strong>{vitals!.temperature.trim()} °F</strong>
                    </div>
                  )}
                  {hasHeight && (
                    <div className="dsc-kv-row">
                      <span>Height</span>
                      <span>:</span>
                      <strong>{vitals!.height.trim()} cm</strong>
                    </div>
                  )}
                  {hasWeight && (
                    <div className="dsc-kv-row">
                      <span>Weight</span>
                      <span>:</span>
                      <strong>{vitals!.weight.trim()} kg</strong>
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
      hasDischargeDisplayValue(ownedRecord?.systemic_cns)
        ? { label: "CNS", val: ownedRecord!.systemic_cns!.trim() }
        : null,
      hasDischargeDisplayValue(ownedRecord?.systemic_rs)
        ? { label: "RS", val: ownedRecord!.systemic_rs!.trim() }
        : null,
      hasDischargeDisplayValue(ownedRecord?.systemic_pa)
        ? { label: "P/A", val: ownedRecord!.systemic_pa!.trim() }
        : null,
      hasDischargeDisplayValue(ownedRecord?.systemic_cvs)
        ? { label: "CVS", val: ownedRecord!.systemic_cvs!.trim() }
        : null,
      hasDischargeDisplayValue(ownedRecord?.systemic_other)
        ? { label: "OTHER", val: ownedRecord!.systemic_other!.trim() }
        : null,
    ].filter((r): r is { label: string; val: string } => Boolean(r))
    const fallbackSys =
      sysKvRows.length === 0
        ? firstDischargeDisplayValue(ownedRecord?.systemic_examination)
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
                sysItems.map((it) => it.node)
              )}
            </div>
          </section>
        ),
      })
    }

    // 5. Radiological Investigations (Date & Name only)
    if (radInvestigations.length > 0) {
      const radItems: ClinicalSubItem[] = radInvestigations.map((inv, idx) => {
        const dateStr = hasDischargeDisplayValue(inv.date)
          ? formatDateDDMMYYYY(inv.date) || inv.date.trim()
          : ""
        const text = [dateStr, inv.name?.trim()].filter(Boolean).join(" - ")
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

    // 6. Pathological Investigations (row-by-row splittable fixed-column table)
    const legacyInv = firstDischargeDisplayValue(ownedRecord?.investigations)
    if (pathInvestigations.length > 0 || legacyInv) {
      const colsPerRow = Math.max(1, Math.min(5, pathInvestigations.length))
      const colWidthPct = `${(100 / colsPerRow).toFixed(4)}%`
      const chunks: IpdInvestigationEntry[][] = []
      for (let i = 0; i < pathInvestigations.length; i += colsPerRow) {
        chunks.push(pathInvestigations.slice(i, i + colsPerRow))
      }

      const pathItems: ClinicalSubItem[] = chunks.map((chunk, chunkIdx) => ({
        weight: estimatePathChunkWeight(chunk),
        pathChunk: chunk,
        node: null,
      }))

      if (legacyInv) {
        pathItems.push(...splitParagraphItems(legacyInv, "path-legacy"))
      }

      const renderPathSection = (
        itemsSlice: ClinicalSubItem[],
        _chunkIdx: number,
        blockKey: string,
        headingText?: string,
      ): ClinicalSectionBlock => {
        const chunkSlices = itemsSlice
          .map((it) => it.pathChunk)
          .filter((c): c is IpdInvestigationEntry[] => Boolean(c))
        const legacyNodes = itemsSlice
          .filter((it) => !it.pathChunk)
          .map((it) => it.node)
        const totalWeight =
          (headingText ? 28 : 6) +
          itemsSlice.reduce((sum, it) => sum + it.weight, 0)

        return {
          key: blockKey,
          weight: totalWeight,
          node: (
            <section className="dsc-section-block" key={blockKey}>
              {headingText && (
                <h3 className="dsc-section-heading">{headingText}</h3>
              )}
              <div className="dsc-section-content">
                {chunkSlices.length > 0 && (
                  <table
                    key={`${blockKey}-table`}
                    className="dsc-path-table"
                    aria-label="Pathological Investigations"
                  >
                    <colgroup>
                      {Array.from({ length: colsPerRow }).map((_, colIdx) => (
                        <col
                          key={`col-${colIdx}`}
                          style={{ width: colWidthPct }}
                        />
                      ))}
                    </colgroup>
                    {chunkSlices.map((chunk, sliceIdx) => {
                      const emptyTrailing = Math.max(
                        0,
                        colsPerRow - chunk.length,
                      )
                      return (
                        <tbody
                          key={`path-group-${blockKey}-${sliceIdx}`}
                          className="dsc-path-row-group"
                        >
                          <tr className="dsc-path-date-row">
                            {chunk.map((inv, colIdx) => {
                              const dateStr = hasDischargeDisplayValue(inv.date)
                                ? formatDateDDMMYYYY(inv.date) ||
                                  inv.date.trim()
                                : ""
                              return dateStr ? (
                                <th key={`d-${sliceIdx}-${colIdx}`}>
                                  {dateStr}
                                </th>
                              ) : (
                                <th
                                  key={`d-${sliceIdx}-${colIdx}`}
                                  className="dsc-path-date-empty"
                                  aria-hidden="true"
                                />
                              )
                            })}
                            {Array.from({ length: emptyTrailing }).map(
                              (_, emptyIdx) => (
                                <th
                                  key={`d-pad-${sliceIdx}-${emptyIdx}`}
                                  className="dsc-path-date-empty"
                                  aria-hidden="true"
                                />
                              ),
                            )}
                          </tr>
                          <tr className="dsc-path-val-row">
                            {chunk.map((inv, colIdx) => (
                              <td key={`v-${sliceIdx}-${colIdx}`}>
                                {inv.name?.trim() && <strong>{inv.name}</strong>}
                                {inv.findings?.trim() ? (
                                  <div className="dsc-path-findings">
                                    {inv.findings}
                                  </div>
                                ) : null}
                              </td>
                            ))}
                            {Array.from({ length: emptyTrailing }).map(
                              (_, emptyIdx) => (
                                <td
                                  key={`v-pad-${sliceIdx}-${emptyIdx}`}
                                  className="dsc-path-cell-empty"
                                  aria-hidden="true"
                                />
                              ),
                            )}
                          </tr>
                        </tbody>
                      )
                    })}
                  </table>
                )}
                {legacyNodes}
              </div>
            </section>
          ),
        }
      }

      const unsplitPathBlock = renderPathSection(
        pathItems,
        0,
        "pathological",
        "Pathological Investigations :",
      )
      blocks.push({
        key: "pathological",
        weight: unsplitPathBlock.weight,
        heading: "Pathological Investigations :",
        continuationHeading: "Pathological Investigations (Contd.) :",
        headingWeight: 28,
        items: pathItems,
        renderChunk: renderPathSection,
        node: unsplitPathBlock.node,
      })
    }

    // 7. Plan of Treatment (Medical Management, Surgical Management, Other)
    const planMedical = firstDischargeDisplayValue(
      ownedRecord?.treatment_plan_medical,
    )
    const planSurgical = firstDischargeDisplayValue(
      ownedRecord?.treatment_plan_surgical,
    )
    const planOther = firstDischargeDisplayValue(
      ownedRecord?.treatment_plan_other,
      ownedRecord?.further_plan,
    )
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
    const courseText = firstDischargeDisplayValue(
      ownedRecord?.course_of_hospital,
      ownedRecord?.clinical_notes,
      admission.clinical_notes,
    )
    const condAtDischarge = firstDischargeDisplayValue(
      ownedRecord?.condition_at_discharge,
    )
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
      firstDischargeDisplayValue(ownedRecord?.treatment_summary) ||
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
              {tgItems.map((it) => it.node)}
            </div>
          </section>
        ),
      })
    }

    // 10. Discharge Advice / Follow-up (Row-by-row splittable Medicine on Discharge + advice)
    const rawDischargeMedsText = firstDischargeDisplayValue(
      ownedRecord?.discharge_medicines_text,
    )
    const dischargeMedsText =
      rawDischargeMedsText ||
      (dischargeAdviceMeds.length > 0
        ? dischargeAdviceMeds.map((m) => formatMedicineLine(m)).join("\n")
        : "")
    const diet = firstDischargeDisplayValue(ownedRecord?.diet_instructions)
    const activity = firstDischargeDisplayValue(
      ownedRecord?.activity_restrictions,
    )
    const fDate = firstDischargeDisplayValue(ownedRecord?.follow_up_date)
    const fRec = firstDischargeDisplayValue(
      ownedRecord?.follow_up_recommendations,
    )
    const dAdvice = firstDischargeDisplayValue(
      ownedRecord?.discharge_instructions,
    )
    if (dischargeMedsText || diet || activity || fDate || fRec || dAdvice) {
      const adviceItems: ClinicalSubItem[] = []
      if (dischargeMedsText) {
        if (!rawDischargeMedsText && dischargeAdviceMeds.length > 0) {
          dischargeAdviceMeds.forEach((med, medIdx) => {
            adviceItems.push({
              weight: estimateMedicineRowWeight(med),
              groupKey: "med-table",
              groupHeaderWeight: 54,
              medRow: med,
              medIndex: medIdx,
              node: null,
            })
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

      const renderAdviceSection = (
        itemsSlice: ClinicalSubItem[],
        _chunkIdx: number,
        blockKey: string,
        headingText?: string,
      ): ClinicalSectionBlock => {
        const renderedChildren: ReactNode[] = []
        let medBuffer: IpdDischargeMedicine[] = []
        let medBufferFirstIndex = 0
        let medGroupCount = 0

        const flushMedBuffer = () => {
          if (medBuffer.length === 0) return
          const groupIdx = medGroupCount++
          const isContinuation = medBufferFirstIndex > 0
          renderedChildren.push(
            <div key={`${blockKey}-meds-${groupIdx}`} className="dsc-med-table-wrap">
              <p>
                <strong>
                  {isContinuation
                    ? "MEDICINE ON DISCHARGE (CONTD.) :"
                    : "MEDICINE ON DISCHARGE :"}
                </strong>
              </p>
              <PrescriptionMedicinesTable
                medicines={medBuffer}
                showRxSymbol={false}
                compact={true}
                showRoute={false}
              />
            </div>,
          )
          medBuffer = []
        }

        itemsSlice.forEach((it) => {
          if (it.medRow) {
            if (medBuffer.length === 0) {
              medBufferFirstIndex = it.medIndex ?? 0
            }
            medBuffer.push(it.medRow)
          } else {
            flushMedBuffer()
            renderedChildren.push(it.node)
          }
        })
        flushMedBuffer()

        const usedGroups = new Set<string>()
        const sliceWeight =
          (headingText ? 28 : 6) +
          itemsSlice.reduce((sum, it) => {
            const extra =
              it.groupKey && !usedGroups.has(it.groupKey)
                ? (it.groupHeaderWeight ?? 0)
                : 0
            if (it.groupKey) usedGroups.add(it.groupKey)
            return sum + extra + it.weight
          }, 0)

        return {
          key: blockKey,
          weight: sliceWeight,
          node: (
            <section className="dsc-section-block" key={blockKey}>
              {headingText && (
                <h3 className="dsc-section-heading">{headingText}</h3>
              )}
              <div className="dsc-section-content">{renderedChildren}</div>
            </section>
          ),
        }
      }

      const unsplitAdviceBlock = renderAdviceSection(
        adviceItems,
        0,
        "advice",
        "Discharge Advice",
      )
      blocks.push({
        key: "advice",
        weight: unsplitAdviceBlock.weight,
        heading: "Discharge Advice",
        continuationHeading: "Discharge Advice (Contd.)",
        headingWeight: 28,
        items: adviceItems,
        renderChunk: renderAdviceSection,
        node: unsplitAdviceBlock.node,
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

  const hasInfoRow1 = Boolean(
    ipdNumber || patientIdDisplay || hasDischargeDisplayValue(natureOfDischarge),
  )
  const hasInfoRow2 = Boolean(
    patientNameText || ageGenderText || uhidDisplay || firstInchargeDoctor,
  )
  const hasInfoRow3 = Boolean(
    patientPhoneText || admissionDateText || secondInchargeDoctor,
  )
  const hasInfoRow4 = Boolean(
    patientAddressText || dischargeDateText || thirdInchargeDoctor,
  )
  const hasAnyPatientInfoBox = Boolean(
    hasInfoRow1 ||
      hasInfoRow2 ||
      hasInfoRow3 ||
      hasInfoRow4 ||
      extraInchargeDoctors.length > 0,
  )
  const standardInfoRowsCount =
    (hasInfoRow1 ? 1 : 0) +
    (hasInfoRow2 ? 1 : 0) +
    (hasInfoRow3 ? 1 : 0) +
    (hasInfoRow4 ? 1 : 0)
  const emptyInfoRowsSavingsPx = (4 - standardInfoRowsCount) * 32

  const headerHeightDeltaPx = !bannerVisible ? -80 : bannerImage ? 72 : 0
  const topSpacingPx = topSpacingMm > 0 ? Math.round(topSpacingMm * 3.78) : 0
  const wrappedDoctorLinesPx = inchargeDoctors.reduce((sum, entry) => {
    if (entry.name.length <= 26) return sum
    return sum + Math.min(36, Math.ceil((entry.name.length - 26) / 26) * 16)
  }, 0)
  const patientInfoExtraPx =
    extraInchargeDoctors.length * 36 +
    wrappedDoctorLinesPx -
    emptyInfoRowsSavingsPx
  const subsequentHeaderDeltaPx = showBannerOnSubsequentPages
    ? headerHeightDeltaPx
    : -100
  const subsequentTopSpacingPx = showBannerOnSubsequentPages ? topSpacingPx : 0
  const firstPageCapacity = Math.max(
    300,
    595 - headerHeightDeltaPx - topSpacingPx - patientInfoExtraPx,
  )
  const subsequentPageCapacity = Math.max(
    400,
    780 - subsequentHeaderDeltaPx - subsequentTopSpacingPx,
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
            showDoctorName={showDoctorName}
            bannerImage={bannerImage}
            showClinicLogo={showClinicLogo}
            showClinicEmail={showClinicEmail}
            clinicLogo={clinicLogo}
            clinicProfile={clinicProfile}
            doctorProfile={isSamplePreview ? null : doctorProfile}
            desktopSession={isSamplePreview ? null : desktopSession}
            doctorNameOverride={
              isSamplePreview ? "Doctor" : resolvedRmoName || undefined
            }
            doctorQualificationOverride={
              isSamplePreview ? "Registered Medical Practitioner" : undefined
            }
            doctorRegistrationOverride={isSamplePreview ? "" : undefined}
            formatDoctorPrefix={!isSamplePreview}
            uppercaseDoctorName
            collapseHiddenElements
          />
        )}

        {/* Populated patient and admission fields flow through the three-column grid. */}
        {pageNum === 1 && hasAnyPatientInfoBox ? (
          <section className="dsc-patient-info">
            {hasInfoRow1 && (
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
            {hasInfoRow2 && (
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
            {hasInfoRow3 && (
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
            {hasInfoRow4 && (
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
                {isLastPage && primaryInchargeDoctor && (
                  <div className="signature discharge-print-sig-left">
                    <strong>
                      {formatDocumentPatientText(primaryInchargeDoctor.name)}
                    </strong>
                    <small className="dsc-sig-designation">
                      {formatDocumentPatientText(primaryInchargeDoctor.heading)}
                    </small>
                  </div>
                )}
              </div>
              <div className="rx-footer-right">
                {isLastPage &&
                  (isSamplePreview ? (
                    <div className="dsc-auth-sig-wrap">
                      <div className="signature">
                        <strong>DOCTOR</strong>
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
                          {resolvedRmoName &&
                          !/^doctor$/i.test(resolvedRmoName.trim())
                            ? formatDocumentPatientText(
                                formatDoctorDisplayName(resolvedRmoName),
                              )
                            : "DOCTOR"}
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
