import type { LocalPrescriptionRecord, LocalConsultationRecord } from "../desktop/desktop-bridge"
import { reviseLocalPrescription, getLocalPrescriptions } from "../desktop/desktop-bridge"
import type { Page, Patient, Vitals, ConsultationData, Medicine } from "../types"
import { normalizeMedicineList } from "../types"

export type PrescriptionPreviewReturnPage = "consultation" | "settings" | "patient-profile"
export type BillPreviewReturnPage = "bill-form" | "settings" | "patient-profile"

export interface ViewingHistoricalPrescriptionState {
  record: LocalPrescriptionRecord
  consultationData: ConsultationData
  vitals: Vitals
  itemsError?: string | null
}

/**
 * Resolves returnPage and navigation side-effects when navigating to "preview".
 * Ensures patient-profile returnPage is preserved when viewing historical prescriptions.
 */
export function resolvePrescriptionPreviewNavigation(
  currentPage: Page,
  previousReturnPage: PrescriptionPreviewReturnPage,
  isFinalized = false,
): {
  returnPage: PrescriptionPreviewReturnPage
  clearHistorical: boolean
  settingsTab?: string
} {
  if (currentPage === "settings") {
    return {
      returnPage: "settings",
      clearHistorical: true,
      settingsTab: "Prescription layout",
    }
  }

  if (currentPage === "patient-profile") {
    return {
      returnPage: "patient-profile",
      clearHistorical: false,
    }
  }

  if (currentPage === "consultation") {
    if (isFinalized) {
      return {
        returnPage: "patient-profile",
        clearHistorical: true,
      }
    }
    return {
      returnPage: "consultation",
      clearHistorical: true,
    }
  }

  // Fallback for transitions from other pages
  const preservedReturn =
    previousReturnPage === "patient-profile" || previousReturnPage === "settings"
      ? previousReturnPage
      : "consultation"

  return {
    returnPage: preservedReturn,
    clearHistorical: preservedReturn !== "patient-profile",
  }
}

/**
 * Resolves returnPage when navigating to "bill-preview".
 */
export function resolveBillPreviewNavigation(
  currentPage: Page,
  previousReturnPage: BillPreviewReturnPage,
  isFinalized = false,
): {
  returnPage: BillPreviewReturnPage
  settingsTab?: string
} {
  if (currentPage === "settings") {
    return {
      returnPage: "settings",
      settingsTab: "Bill layout",
    }
  }

  if (currentPage === "patient-profile" || isFinalized) {
    return {
      returnPage: "patient-profile",
    }
  }

  return {
    returnPage: previousReturnPage === "patient-profile" ? "patient-profile" : "bill-form",
  }
}

/**
 * Determines whether viewingHistoricalPrescription state should be cleared on page transition.
 * State must be retained when switching between "preview" and "patient-profile".
 */
export function shouldClearHistoricalPrescriptionOnNavigation(nextPage: Page): boolean {
  return nextPage !== "preview" && nextPage !== "patient-profile"
}

/**
 * Reconstructs ConsultationData and Vitals from a saved LocalPrescriptionRecord and its
 * associated consultation snapshot.
 */
export function reconstructHistoricalPrescription(
  rx: LocalPrescriptionRecord,
  matchedConsultation?: LocalConsultationRecord | null,
): {
  consultationData: ConsultationData
  vitals: Vitals
  itemsError: string | null
} {
  let parsedMedicines: Medicine[] = []
  let itemsError: string | null = null

  // Verify relational identity when a matched consultation is provided
  let verifiedConsultation: LocalConsultationRecord | null | undefined = matchedConsultation
  if (matchedConsultation) {
    const clinicMatches = matchedConsultation.clinic_id === rx.clinic_id
    const consultMatches =
      matchedConsultation.id === rx.consultation_id ||
      (Boolean(matchedConsultation.server_id) &&
        matchedConsultation.server_id === rx.consultation_id)
    if (!clinicMatches || !consultMatches) {
      verifiedConsultation = null
      itemsError = `Consultation link mismatch for prescription ${rx.prescription_number || rx.id}: refusing to mix clinical records.`
    }
  }

  try {
    if (rx.items_json && rx.items_json.trim().length > 0) {
      const parsed = JSON.parse(rx.items_json)
      const list = normalizeMedicineList(parsed)
      if (list.length > 0) {
        parsedMedicines = list
      } else if (Array.isArray(parsed) && parsed.length === 0) {
        parsedMedicines = []
      } else if (Array.isArray(parsed)) {
        parsedMedicines = parsed
      } else {
        itemsError =
          itemsError ||
          `Prescription record ${rx.prescription_number || rx.id} contains invalid medicine structure (expected a list).`
      }
    } else {
      itemsError =
        itemsError ||
        `Prescription record ${rx.prescription_number || rx.id} has no medicine data recorded.`
    }
  } catch (e) {
    itemsError =
      itemsError ||
      `Failed to parse medicines for prescription ${rx.prescription_number || rx.id}: invalid JSON.`
  }

  let parsedVitals: Vitals = {
    systolic: "",
    diastolic: "",
    heartRate: "",
    spo2: "",
    temperature: "",
    height: "",
    weight: "",
  }
  let followUpDate = ""
  let followUpInstructions = ""
  let symptomDuration = ""
  let allergies: string[] = []
  let conditions: string[] = []
  let consultationDate = ""
  let consultationTime = ""
  let attendingDoctorId: string | undefined = undefined
  let attendingDoctorName: string | undefined = undefined
  let attendingDoctorQualification: string | undefined = undefined
  let attendingDoctorRegistration: string | undefined = undefined

  if (verifiedConsultation?.clinical_snapshot_json) {
    try {
      const snapshot = JSON.parse(verifiedConsultation.clinical_snapshot_json)
      if (snapshot.vitals) {
        parsedVitals = { ...parsedVitals, ...snapshot.vitals }
      }
      if (snapshot.followUpDate) followUpDate = snapshot.followUpDate
      if (snapshot.followUpInstructions) followUpInstructions = snapshot.followUpInstructions
      if (snapshot.symptomDuration) symptomDuration = snapshot.symptomDuration
      if (Array.isArray(snapshot.allergies)) allergies = snapshot.allergies
      if (Array.isArray(snapshot.conditions)) conditions = snapshot.conditions
      if (snapshot.consultationDate) consultationDate = snapshot.consultationDate
      if (snapshot.consultationTime || snapshot.time) {
        consultationTime = snapshot.consultationTime || snapshot.time
      }
      if (snapshot.attendingDoctorId) attendingDoctorId = snapshot.attendingDoctorId
      if (snapshot.attendingDoctorName) attendingDoctorName = snapshot.attendingDoctorName
      if (snapshot.attendingDoctorQualification) {
        attendingDoctorQualification = snapshot.attendingDoctorQualification
      }
      if (snapshot.attendingDoctorRegistration) {
        attendingDoctorRegistration = snapshot.attendingDoctorRegistration
      }
    } catch {}
  }

  const effectiveDate =
    consultationDate ||
    (verifiedConsultation?.consultation_date
      ? verifiedConsultation.consultation_date.split("T")[0]
      : rx.created_at
        ? rx.created_at.slice(0, 10)
        : new Date().toISOString().slice(0, 10))

  const effectiveTime =
    consultationTime ||
    (verifiedConsultation?.consultation_date &&
    verifiedConsultation.consultation_date.includes("T")
      ? verifiedConsultation.consultation_date.split("T")[1].slice(0, 5)
      : rx.created_at
        ? new Date(rx.created_at).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
          })
        : "")

  const reconstructedConsultation: ConsultationData = {
    date: effectiveDate,
    time: effectiveTime,
    chiefComplaint: verifiedConsultation?.chief_complaint || "",
    symptomDuration,
    diagnosis: verifiedConsultation?.diagnosis || "",
    medicines: parsedMedicines,
    followUpDate,
    followUpInstructions,
    allergies,
    conditions,
    attendingDoctorId,
    attendingDoctorName,
    attendingDoctorQualification,
    attendingDoctorRegistration,
  }

  return {
    consultationData: reconstructedConsultation,
    vitals: parsedVitals,
    itemsError,
  }
}

/**
 * Computes preview mode flags (sample vs historical vs live consultation).
 */
export function computePrescriptionPreviewState(
  returnPage: PrescriptionPreviewReturnPage,
  viewingHistorical: ViewingHistoricalPrescriptionState | null,
): {
  isSamplePreview: boolean
  isHistorical: boolean
} {
  const isSamplePreview = returnPage === "settings"
  const isHistorical = Boolean(viewingHistorical)
  return { isSamplePreview, isHistorical }
}

export function doesRecordBelongToPatient(
  recordPatientId: string | null | undefined,
  patient: Pick<Patient, "id" | "displayId" | "patientCode"> | null | undefined,
): boolean {
  if (!patient || !patient.id || patient.id === "PT-INIT") return false
  const recPid = typeof recordPatientId === "string" ? recordPatientId.trim() : ""
  if (!recPid || recPid === "PT-INIT" || recPid === "—") return false
  const candidateKeys = new Set(
    [patient.id, patient.displayId, patient.patientCode]
      .filter(
        (k): k is string =>
          typeof k === "string" &&
          k.trim().length > 0 &&
          k.trim() !== "PT-INIT" &&
          k.trim() !== "—",
      )
      .map((k) => k.trim()),
  )
  return candidateKeys.has(recPid)
}

export function generateConsultationUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  const ts = Date.now().toString(16).padStart(12, "0")
  const randA = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0")
  const randB = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0")
  return `${ts.slice(0, 8)}-${ts.slice(8, 12)}-4${randA.slice(1)}-8${randA.slice(1)}-${randB}${ts.slice(0, 4)}`
}

export function allocateNextBrowserRxNumber(clinicId?: string | null): string {
  const year = new Date().getFullYear()
  const safeClinic = (clinicId || "default").trim() || "default"
  const storageKey = `cliniqo_rx_seq_${safeClinic}_${year}`
  let nextSeq = 1
  try {
    const raw = window.localStorage.getItem(storageKey)
    const parsed = raw ? parseInt(raw, 10) : 0
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextSeq = parsed + 1
    }
    window.localStorage.setItem(storageKey, String(nextSeq))
  } catch {
    nextSeq = Math.floor(Date.now() % 1000000) + 1
  }
  return `RX-${year}-${String(nextSeq).padStart(4, "0")}`
}

/**
 * Executes a prescription revision via the Tauri desktop bridge.
 * Validates active record status, ownership isolation, performs SQLite mutation, and retrieves the new revision.
 */
export async function executePrescriptionRevision({
  currentRecord,
  clinicId,
  patientId,
  expectedPatientIds,
  expectedPatientId,
  medicines,
  reasonForRevision,
  newConsultationId,
  newConsultationSnapshot,
  reviseBridge = reviseLocalPrescription,
  fetchPrescriptionsBridge = getLocalPrescriptions,
}: {
  currentRecord: LocalPrescriptionRecord
  clinicId: string
  patientId: string
  expectedPatientIds?: string[]
  expectedPatientId?: string | null
  medicines: Medicine[]
  reasonForRevision?: string
  newConsultationId?: string | null
  newConsultationSnapshot?: {
    consultation_date: string
    chief_complaint: string
    diagnosis: string
    clinical_snapshot_json?: string | null
  }
  reviseBridge?: typeof reviseLocalPrescription
  fetchPrescriptionsBridge?: typeof getLocalPrescriptions
}): Promise<LocalPrescriptionRecord> {
  if (!currentRecord) {
    throw new Error("No active historical prescription selected.")
  }
  if (!clinicId) {
    throw new Error("Active clinic session is required to revise prescriptions.")
  }
  if (currentRecord.clinic_id && currentRecord.clinic_id !== clinicId) {
    throw new Error(
      `Ownership mismatch: Prescription '${currentRecord.id}' belongs to a different clinic.`,
    )
  }
  const allowedPatientIds = new Set(
    [patientId, ...(expectedPatientIds || [])]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim()),
  )
  if (
    currentRecord.patient_id &&
    allowedPatientIds.size > 0 &&
    !allowedPatientIds.has(currentRecord.patient_id.trim())
  ) {
    throw new Error(
      `Ownership mismatch: Prescription '${currentRecord.id}' belongs to a different patient.`,
    )
  }
  if (currentRecord.status !== "ACTIVE") {
    throw new Error(
      `Cannot revise prescription with status ${currentRecord.status}. Only ACTIVE prescriptions can be revised.`,
    )
  }

  const newPrescriptionId = await reviseBridge({
    clinic_id: clinicId,
    prescription_id: currentRecord.id,
    expected_revision_number: currentRecord.revision_number,
    items_json: JSON.stringify(medicines),
    reason_for_revision: reasonForRevision?.trim() || "Prescription revision",
    ...(expectedPatientId ? { patient_id: expectedPatientId } : {}),
    ...(newConsultationId ? { new_consultation_id: newConsultationId } : {}),
    ...(newConsultationSnapshot
      ? {
          new_consultation_date: newConsultationSnapshot.consultation_date,
          new_chief_complaint: newConsultationSnapshot.chief_complaint,
          new_diagnosis: newConsultationSnapshot.diagnosis,
          new_clinical_snapshot_json:
            newConsultationSnapshot.clinical_snapshot_json ?? null,
        }
      : {}),
  })

  if (!newPrescriptionId) {
    throw new Error("Failed to revise prescription: no revision ID returned.")
  }

  const updatedList = await fetchPrescriptionsBridge(clinicId, patientId)
  const newRecord =
    updatedList.find((r) => r.id === newPrescriptionId) ||
    ({
      ...currentRecord,
      id: newPrescriptionId,
      revision_number: currentRecord.revision_number + 1,
      status: "ACTIVE" as const,
      consultation_id: newConsultationId || currentRecord.consultation_id,
      items_json: JSON.stringify(medicines),
    } as LocalPrescriptionRecord)

  if (
    newRecord.patient_id &&
    currentRecord.patient_id &&
    newRecord.patient_id.trim() !== currentRecord.patient_id.trim()
  ) {
    throw new Error(
      `Ownership mismatch: Revised prescription '${newRecord.id}' belongs to a different patient.`,
    )
  }

  return newRecord
}
