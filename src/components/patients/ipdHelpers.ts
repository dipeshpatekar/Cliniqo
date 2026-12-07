import {
  getDoctorProfile,
  type DesktopSessionContext,
  type IpdAdmissionStatus,
  type LocalConsultationRecord,
  type LocalIpdAdmissionRecord,
} from "../../desktop/desktop-bridge"
import type { Patient } from "../../types"

export interface PatientCareStatusMeta {
  department: "OPD" | "IPD"
  label: "OPD" | "Admitted · Under Treatment" | "Discharged"
  shortStatusLabel: "OPD" | "Admitted" | "Discharged"
  tone: "neutral" | "warning" | "success"
  isIpdPatient: boolean
  hasActiveAdmission: boolean
}

export function isValidDoctorName(name?: string | null): boolean {
  const normalized = (name || "").trim().toLowerCase()
  const stripped = normalized.replace(/^dr\.?\s*/i, "").trim()
  return (
    Boolean(normalized) &&
    ![
      "",
      "na",
      "n/a",
      "n.a.",
      "none",
      "null",
      "-",
      "—",
      "unknown",
      "tbd",
      "doctor",
    ].includes(stripped)
  )
}

export function formatDoctorDisplayName(name?: string | null): string {
  const trimmed = (name || "").trim()
  if (!trimmed) return ""
  return /^dr\.\s*|^dr\s+/i.test(trimmed) ? trimmed : `Dr. ${trimmed}`
}

function normalizeDoctorNameKey(name?: string | null): string {
  return formatDoctorDisplayName(name)
    .toLowerCase()
    .replace(/^dr\.?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Returns formatted, deduplicated additional consultant names while excluding
 * invalid placeholders and any name matching the primary attending doctor.
 */
export function resolveAdditionalConsultantNames(
  additionalDoctors?: Array<{ name?: string | null }> | null,
  primaryDoctorName?: string | null,
): string[] {
  if (!Array.isArray(additionalDoctors) || additionalDoctors.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const primaryKey = isValidDoctorName(primaryDoctorName)
    ? normalizeDoctorNameKey(primaryDoctorName)
    : ""
  if (primaryKey) {
    seen.add(primaryKey)
  }
  const resolved: string[] = []
  for (const doc of additionalDoctors) {
    const rawName = doc?.name
    if (!isValidDoctorName(rawName)) continue
    const formatted = formatDoctorDisplayName(rawName)
    const key = normalizeDoctorNameKey(formatted)
    if (!key || seen.has(key)) continue
    seen.add(key)
    resolved.push(formatted)
  }
  return resolved
}

export interface InchargeDoctorEntry {
  heading: string
  name: string
}

/**
 * Builds ordered, deduplicated doctor entries using the standardized headings:
 * "Incharge Dr.", "Incharge Dr. 2", "Incharge Dr. 3", etc.
 */
export function buildInchargeDoctorEntries(
  primaryDoctorName?: string | null,
  additionalDoctors?: Array<{ name?: string | null }> | null,
): InchargeDoctorEntry[] {
  const orderedNames: string[] = []
  if (isValidDoctorName(primaryDoctorName)) {
    orderedNames.push(formatDoctorDisplayName(primaryDoctorName))
  }
  const extraNames = resolveAdditionalConsultantNames(
    additionalDoctors,
    primaryDoctorName,
  )
  orderedNames.push(...extraNames)
  return orderedNames.map((name, idx) => ({
    heading: idx === 0 ? "Incharge Dr." : `Incharge Dr. ${idx + 1}`,
    name,
  }))
}

export function extractConsultationAttendingDoctor(
  consultation?: LocalConsultationRecord | null,
): string {
  if (!consultation?.clinical_snapshot_json) return ""
  try {
    const parsed = JSON.parse(consultation.clinical_snapshot_json)
    const raw = parsed?.attendingDoctorName
    if (typeof raw === "string" && isValidDoctorName(raw)) {
      return formatDoctorDisplayName(raw)
    }
  } catch {
    // ignore malformed snapshot JSON
  }
  return ""
}

export function resolvePatientAttendingDoctor(
  patient: Patient,
  consultations: LocalConsultationRecord[] = [],
  admissions: LocalIpdAdmissionRecord[] = [],
): string {
  // Always keep the patient's OPD / primary doctor assignment independent from
  // IPD admissions so admitting an OPD patient never overwrites their OPD doctor.
  if (isValidDoctorName(patient.attendingDoctorName)) {
    return formatDoctorDisplayName(patient.attendingDoctorName)
  }
  for (const c of consultations) {
    const doc = extractConsultationAttendingDoctor(c)
    if (doc) return doc
  }
  const statusMeta = getPatientCareStatusMeta(patient, admissions)
  if (statusMeta.isIpdPatient) {
    const activeAdm = admissions.find(
      (a) => a.status === "ADMITTED" || a.status === "UNDER_TREATMENT",
    )
    const targetAdm = activeAdm || admissions[0]
    if (targetAdm && isValidDoctorName(targetAdm.attending_doctor_name)) {
      return formatDoctorDisplayName(targetAdm.attending_doctor_name)
    }
  }
  return ""
}

export async function resolveRegisteredDoctorProfile(
  desktopSession?: DesktopSessionContext | null,
): Promise<{
  id?: string
  name: string
  qualification: string
  registrationNumber: string
  coDoctorName?: string
  coDoctorQualification?: string
  coDoctorRegistrationNumber?: string
  coDoctors?: Array<{ id?: string; name: string; qualification: string }>
}> {
  let resolvedId = desktopSession?.doctor_id?.trim() || undefined
  let resolvedName = isValidDoctorName(desktopSession?.doctor_name)
    ? desktopSession!.doctor_name.trim()
    : ""
  let qualification = ""
  let registrationNumber = ""
  let coDoctorName = ""
  let coDoctorQualification = ""
  let coDoctorRegistrationNumber = ""
  let coDoctors: Array<{ id?: string; name: string; qualification: string }> = []

  try {
    const profile = await getDoctorProfile(desktopSession?.doctor_id)
    if (profile) {
      if (profile.doctor_id?.trim()) {
        resolvedId = profile.doctor_id.trim()
      }
      if (isValidDoctorName(profile.full_name)) {
        resolvedName = profile.full_name.trim()
      }
      if (profile.qualification?.trim()) {
        qualification = profile.qualification.trim()
      }
      if (profile.registration_number?.trim()) {
        registrationNumber = profile.registration_number.trim()
      }
      if (profile.co_doctors?.length) {
        coDoctors = profile.co_doctors.map((d) => ({
          id: d.id?.trim() || undefined,
          name: d.name.trim(),
          qualification: d.qualification.trim(),
        }))
        if (coDoctors[0]) {
          coDoctorName = coDoctors[0].name
          coDoctorQualification = coDoctors[0].qualification
        }
      }
      if (profile.co_doctor_name?.trim()) {
        coDoctorName = profile.co_doctor_name.trim()
      }
      if (profile.co_doctor_qualification?.trim()) {
        coDoctorQualification = profile.co_doctor_qualification.trim()
      }
      if (profile.co_doctor_registration_number?.trim()) {
        coDoctorRegistrationNumber = profile.co_doctor_registration_number.trim()
      }
    }
  } catch {}

  // Only inspect localStorage fallback if no authenticated doctor_id was provided,
  // so an authenticated doctor without a valid profile never inherits an arbitrary doctor.
  if (!resolvedName && !desktopSession?.doctor_id) {
    try {
      const storage =
        typeof window !== "undefined" && window.localStorage
          ? window.localStorage
          : typeof globalThis !== "undefined" && (globalThis as any).localStorage
            ? (globalThis as any).localStorage
            : null
      if (storage) {
        const raw = storage.getItem("cliniqo_doctor_profile_default")
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && isValidDoctorName(parsed.full_name)) {
            resolvedId = parsed.doctor_id?.trim() || resolvedId
            resolvedName = parsed.full_name.trim()
            qualification = parsed.qualification?.trim() || qualification
            registrationNumber =
              parsed.registration_number?.trim() || registrationNumber
            if (Array.isArray(parsed.co_doctors) && parsed.co_doctors.length) {
              coDoctors = parsed.co_doctors.map((d: any) => ({
                id: d.id ? String(d.id).trim() : undefined,
                name: String(d.name || "").trim(),
                qualification: String(d.qualification || "").trim(),
              }))
            }
            coDoctorName = parsed.co_doctor_name?.trim() || coDoctorName
            coDoctorQualification =
              parsed.co_doctor_qualification?.trim() || coDoctorQualification
            coDoctorRegistrationNumber =
              parsed.co_doctor_registration_number?.trim() ||
              coDoctorRegistrationNumber
          }
        }
      }
    } catch {}
  }

  return {
    id: resolvedId,
    name: resolvedName,
    qualification,
    registrationNumber,
    coDoctorName: coDoctorName || undefined,
    coDoctorQualification: coDoctorQualification || undefined,
    coDoctorRegistrationNumber: coDoctorRegistrationNumber || undefined,
    coDoctors: coDoctors.length > 0 ? coDoctors : undefined,
  }
}

export interface AttendingDoctorOption {
  id?: string
  name: string
  role?: string
  qualification?: string
  registrationNumber?: string
  isPrimary?: boolean
}

export async function getAvailableAttendingDoctors(
  desktopSession?: DesktopSessionContext | null,
): Promise<AttendingDoctorOption[]> {
  const profile = await resolveRegisteredDoctorProfile(desktopSession)
  const options: AttendingDoctorOption[] = []
  const seen = new Set<string>()

  const addOption = (opt: AttendingDoctorOption) => {
    const trimmed = (opt.name || "").trim()
    const key = trimmed.toLowerCase()
    if (!key || seen.has(key)) return
    seen.add(key)
    options.push({
      ...opt,
      name: trimmed,
    })
  }

  // 1. Primary Doctor (authenticated account / profile)
  if (profile.name && isValidDoctorName(profile.name)) {
    addOption({
      id: profile.id || desktopSession?.doctor_id || undefined,
      name: profile.name,
      role: "Primary Doctor (RMO)",
      qualification: profile.qualification || undefined,
      registrationNumber: profile.registrationNumber || undefined,
      isPrimary: true,
    })
  } else if (desktopSession?.doctor_name && isValidDoctorName(desktopSession.doctor_name)) {
    addOption({
      id: desktopSession.doctor_id || undefined,
      name: desktopSession.doctor_name,
      role: "Primary Doctor (RMO)",
      isPrimary: true,
    })
  }

  // 2. Co-Doctors / Consultants from profile
  if (Array.isArray(profile.coDoctors)) {
    for (const d of profile.coDoctors) {
      if (d.name && isValidDoctorName(d.name)) {
        addOption({
          id: d.id || undefined,
          name: d.name,
          role: "Co-Doctor / Consultant",
          qualification: d.qualification || undefined,
          isPrimary: false,
        })
      }
    }
  }

  // 3. Fallback single coDoctorName if any and not already added
  if (profile.coDoctorName && isValidDoctorName(profile.coDoctorName)) {
    addOption({
      name: profile.coDoctorName,
      role: "Co-Doctor / Consultant",
      qualification: profile.coDoctorQualification || undefined,
      registrationNumber: profile.coDoctorRegistrationNumber || undefined,
      isPrimary: false,
    })
  }

  return options
}

export function formatIpdStatusLabel(
  status?: IpdAdmissionStatus | string | null,
): "Admitted · Under Treatment" | "Discharged" | "OPD" {
  switch (status) {
    case "ADMITTED":
    case "UNDER_TREATMENT":
      return "Admitted · Under Treatment"
    case "DISCHARGED":
      return "Discharged"
    default:
      return "OPD"
  }
}

export function getPatientCareStatusMeta(
  patient: Patient,
  admissions: LocalIpdAdmissionRecord[] = [],
): PatientCareStatusMeta {
  const active = admissions.find(
    (a) => a.status === "ADMITTED" || a.status === "UNDER_TREATMENT",
  )
  if (active) {
    return {
      department: "IPD",
      label: "Admitted · Under Treatment",
      shortStatusLabel: "Admitted",
      tone: "warning",
      isIpdPatient: true,
      hasActiveAdmission: true,
    }
  }

  if (admissions.length > 0) {
    return {
      department: "IPD",
      label: "Discharged",
      shortStatusLabel: "Discharged",
      tone: "success",
      isIpdPatient: true,
      hasActiveAdmission: false,
    }
  }

  if (
    patient.ipdStatus === "UNDER_TREATMENT" ||
    patient.ipdStatus === "ADMITTED"
  ) {
    return {
      department: "IPD",
      label: "Admitted · Under Treatment",
      shortStatusLabel: "Admitted",
      tone: "warning",
      isIpdPatient: true,
      hasActiveAdmission: true,
    }
  }
  if (patient.ipdStatus === "DISCHARGED" || Boolean(patient.uhid)) {
    return {
      department: "IPD",
      label: "Discharged",
      shortStatusLabel: "Discharged",
      tone: "success",
      isIpdPatient: true,
      hasActiveAdmission: false,
    }
  }

  return {
    department: "OPD",
    label: "OPD",
    shortStatusLabel: "OPD",
    tone: "neutral",
    isIpdPatient: false,
    hasActiveAdmission: false,
  }
}

export const NATURE_OF_DISCHARGE_OPTIONS = [
  "Discharged",
  "Discharged on Request (DOR)",
  "Left Against Medical Advice (LAMA)",
  "Referred",
  "Transferred",
  "Other",
] as const

export const DISCHARGE_CONDITION_OPTIONS = [
  "Improved",
  "Recovered",
  "Stable",
  "Referred",
  "DAMA",
  "LAMA",
  "Expired",
] as const

export interface DischargeClinicConfig {
  emergencyContactNumber: string
  emergencyWarningMessage: string
  showEmergencyContact: boolean
  showEmergencyWarning: boolean
}

const DISCHARGE_CLINIC_CONFIG_KEY = "cliniqo_discharge_clinic_config_"

export function loadDischargeClinicConfig(
  clinicId?: string | null,
): DischargeClinicConfig {
  const safeClinic = (clinicId || "default").trim() || "default"
  const empty: DischargeClinicConfig = {
    emergencyContactNumber: "",
    emergencyWarningMessage: "",
    showEmergencyContact: true,
    showEmergencyWarning: true,
  }
  if (typeof window === "undefined" || !window.localStorage) return empty
  try {
    const raw = window.localStorage.getItem(
      `${DISCHARGE_CLINIC_CONFIG_KEY}${safeClinic}`,
    )
    if (!raw) return empty
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return empty
    return {
      emergencyContactNumber:
        typeof parsed.emergencyContactNumber === "string"
          ? parsed.emergencyContactNumber
          : "",
      emergencyWarningMessage:
        typeof parsed.emergencyWarningMessage === "string"
          ? parsed.emergencyWarningMessage
          : "",
      showEmergencyContact:
        typeof parsed.showEmergencyContact === "boolean"
          ? parsed.showEmergencyContact
          : true,
      showEmergencyWarning:
        typeof parsed.showEmergencyWarning === "boolean"
          ? parsed.showEmergencyWarning
          : true,
    }
  } catch {
    return empty
  }
}

export function saveDischargeClinicConfig(
  clinicId: string | null | undefined,
  config: DischargeClinicConfig,
): void {
  const safeClinic = (clinicId || "default").trim() || "default"
  if (typeof window === "undefined" || !window.localStorage) return
  try {
    window.localStorage.setItem(
      `${DISCHARGE_CLINIC_CONFIG_KEY}${safeClinic}`,
      JSON.stringify({
        emergencyContactNumber: config.emergencyContactNumber.trim(),
        emergencyWarningMessage: config.emergencyWarningMessage.trim(),
        showEmergencyContact: Boolean(config.showEmergencyContact),
        showEmergencyWarning: Boolean(config.showEmergencyWarning),
      }),
    )
    window.dispatchEvent(
      new CustomEvent("cliniqo:discharge-config-updated", {
        detail: { clinicId: safeClinic },
      }),
    )
  } catch {}
}
