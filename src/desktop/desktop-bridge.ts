/**
 * Cliniqo Desktop Bridge
 * Provides typed Tauri 2 IPC bindings when running inside the Tauri Windows desktop shell,
 * with graceful fallback for standard web browser environments and cryptographically verified sessions.
 */
import type { CatalogueItem, CatalogueSearchResult } from "../types"
import stockReportData from "../data/stock-report-18-10-26.json"

export interface DesktopInfo {
  os: string
  arch: string
  app_version: string
  is_desktop: boolean
  db_initialized: boolean
  db_path?: string
}

export interface DesktopSessionContext {
  doctor_id: string
  clinic_id: string
  clinic_name?: string
  doctor_email: string
  doctor_name: string
  role: string
  expires_at: number
  is_offline?: boolean
}

export interface ClinicAddressData {
  street?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
}

export interface ClinicItem {
  id: string
  name: string
  slug: string
  role: string
  status: string
  phone?: string
  email?: string
  address?: ClinicAddressData
  location_link?: string
}

export interface DesktopLoginResult {
  session: DesktopSessionContext
  clinics: ClinicItem[]
  active_clinic_id: string
}

export interface SyncStatusInfo {
  active_clinic_id: string | null
  status: "IDLE" | "SYNCING" | "OFFLINE" | "ERROR"
  is_running: boolean
  last_synced_at: string | null
  pending_mutations: number
  in_flight_mutations: number
  conflicts_count: number
  last_error: string | null
}

export interface SavePatientResult {
  id: string
  patient_code: string
  patient?: LocalPatientRecord | null
}

export interface PatientsPageQueryArgs {
  clinic_id: string
  query?: string | null
  gender?: string | null
  care_type?: string | null
  sort?: "newest" | "oldest" | "name_asc" | string | null
  start_date?: string | null
  end_date?: string | null
  limit?: number
  offset?: number
}

export interface PatientsPageResult {
  items: LocalPatientRecord[]
  total: number
  clinic_total: number
  limit: number
  offset: number
  has_more: boolean
}

export interface DashboardRecentConsultation {
  id: string
  patient_id: string
  consultation_date: string
  updated_at: string
  status: string
  chief_complaint: string
  diagnosis: string
  patient?: LocalPatientRecord | null
}

export interface DashboardSummaryRecord {
  total_patients: number
  seen_today: number
  opd_today: number
  allergy_records: number
  recorded_conditions: number
  active_ipd_admissions?: number
  recent_consultations: DashboardRecentConsultation[]
  recent_patients: LocalPatientRecord[]
}

export type DiagnosticCategory =
  | "SESSION_EXPIRED"
  | "CLINIC_MISMATCH"
  | "DATABASE_BUSY"
  | "DATABASE_CONSTRAINT"
  | "DATABASE_FULL"
  | "ENCRYPTION_FAILURE"
  | "PATIENT_ID_ALLOCATION_FAILURE"
  | "DATABASE_TRANSACTION_FAILURE"
  | "UNKNOWN_SAVE_FAILURE"

export interface PatientSaveDiagnostic {
  category: DiagnosticCategory
  stage: string
  command: string
  sqlite_error_code?: string | null
  message: string
  retryable: boolean
}

export class PatientSaveError extends Error {
  diagnostic: PatientSaveDiagnostic
  constructor(diagnostic: PatientSaveDiagnostic) {
    super(diagnostic.message)
    this.name = "PatientSaveError"
    this.diagnostic = diagnostic
  }
}

export interface LocalPatientArgs {
  id?: string | null
  clinic_id: string
  patient_code: string
  name: string
  phone: string
  gender: string
  date_of_birth?: string | null
  age: number
  age_months?: number | null
  allergies: string[]
  conditions: string[]
  sensitive_notes?: string | null
  client_mutation_id?: string | null
}

export interface LocalPatientRecord {
  id: string
  server_id: string | null
  clinic_id: string
  patient_code: string
  name: string
  phone: string
  gender: string
  date_of_birth: string | null
  age: number
  age_months?: number | null
  allergies: string[]
  conditions: string[]
  sensitive_notes?: string | null
  sync_status: "PENDING" | "SYNCED" | "CONFLICT"
  server_version: number
  local_version: number
  updated_at: string
  created_at?: string | null
  last_visit?: string | null
  uhid?: string | null
  ipd_status?: string | null
  active_admission_id?: string | null
}

export type IpdAdmissionStatus = "ADMITTED" | "UNDER_TREATMENT" | "DISCHARGED"
export type IpdReferralType = "SELF" | "REF"

export interface IpdAssignedDoctor {
  id?: string | null
  name: string
  qualification?: string | null
  registration?: string | null
}

export interface LocalIpdAdmissionRecord {
  id: string
  clinic_id: string
  patient_id: string
  uhid: string
  admission_number: string
  admission_date: string
  status: IpdAdmissionStatus
  discharged_at: string | null
  admission_reason: string
  diagnosis: string
  attending_doctor_id?: string | null
  attending_doctor_name: string
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[]
  department: string
  ward: string
  room: string
  bed: string
  clinical_notes?: string | null
  referral_type?: IpdReferralType
  referred_doctor_name?: string | null
  has_discharge_card: boolean
  discharge_card_id?: string | null
  sync_status: string
  local_version: number
  created_at: string
  updated_at: string
}

export interface IpdDischargeMedicine {
  name: string
  formulation: string
  strength: string
  dose: string
  frequency: string
  duration: string
  food: string
  directions: string
  route?: string | null
}

export interface IpdInvestigationEntry {
  date: string
  name: string
  findings: string
}

export interface LocalIpdVitals {
  systolic: string
  diastolic: string
  heart_rate: string
  spo2: string
  bsl?: string
  temperature: string
  height: string
  weight: string
}

export interface LocalIpdDischargeRecord {
  id: string
  clinic_id: string
  admission_id: string
  patient_id: string
  uhid: string
  admission_number: string
  discharge_number: string
  admission_date: string
  discharge_date: string
  final_diagnosis: string
  provisional_diagnosis?: string | null
  treatment_summary: string
  procedures: string[]
  discharge_medicines: IpdDischargeMedicine[]
  discharge_medicines_text?: string | null
  discharge_instructions: string
  follow_up_recommendations: string
  attending_doctor_name: string
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[]
  department: string
  ward: string
  room: string
  bed: string
  condition_at_discharge?: string | null
  clinical_notes?: string | null
  vitals?: LocalIpdVitals | null
  systemic_examination?: string | null
  investigations?: string | null
  further_plan?: string | null
  rmo_name?: string | null
  rmo_qualification?: string | null
  consultant_name?: string | null
  consultant_qualification?: string | null
  consultant_registration?: string | null
  nature_of_discharge?: string | null
  secondary_diagnosis?: string | null
  associated_conditions?: string | null
  chief_complaints?: string[]
  chief_complaints_text?: string | null
  general_examination_findings?: string | null
  systemic_cvs?: string | null
  systemic_cns?: string | null
  systemic_rs?: string | null
  systemic_pa?: string | null
  systemic_other?: string | null
  radiological_investigations?: IpdInvestigationEntry[]
  pathological_investigations?: IpdInvestigationEntry[]
  treatment_plan_medical?: string | null
  treatment_plan_surgical?: string | null
  treatment_plan_other?: string | null
  course_of_hospital?: string | null
  treatment_given_medicines?: IpdDischargeMedicine[]
  diet_instructions?: string | null
  activity_restrictions?: string | null
  wound_care?: string | null
  follow_up_date?: string | null
  emergency_contact_number?: string | null
  emergency_warning_message?: string | null
  emergency_warning_signs?: string[]
  referral_type?: IpdReferralType | null
  referred_doctor_name?: string | null
  sync_status: string
  local_version: number
  created_at: string
  updated_at: string
}

export interface RegisterIpdPatientArgs extends LocalPatientArgs {
  admission_date: string
  admission_reason: string
  diagnosis: string
  attending_doctor_id?: string | null
  attending_doctor_name: string
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[]
  department: string
  ward: string
  room: string
  bed: string
  clinical_notes?: string | null
  referral_type?: IpdReferralType | null
  referred_doctor_name?: string | null
}

export interface RegisterIpdPatientResult {
  patient: LocalPatientRecord
  admission: LocalIpdAdmissionRecord
}

export interface AdmitPatientToIpdArgs {
  clinic_id: string
  patient_id: string
  admission_date: string
  admission_reason: string
  diagnosis: string
  attending_doctor_id?: string | null
  attending_doctor_name: string
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[]
  department: string
  ward: string
  room: string
  bed: string
  clinical_notes?: string | null
  referral_type?: IpdReferralType | null
  referred_doctor_name?: string | null
}

export interface UpdateIpdAdmissionArgs {
  clinic_id: string
  admission_id: string
  status?: IpdAdmissionStatus | null
  admission_reason?: string | null
  diagnosis?: string | null
  attending_doctor_id?: string | null
  attending_doctor_name?: string | null
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[] | null
  department?: string | null
  ward?: string | null
  room?: string | null
  bed?: string | null
  clinical_notes?: string | null
  referral_type?: IpdReferralType | null
  referred_doctor_name?: string | null
}

export interface CreateIpdDischargeArgs {
  clinic_id: string
  admission_id: string
  discharge_date: string
  final_diagnosis: string
  provisional_diagnosis?: string | null
  treatment_summary: string
  procedures: string[]
  discharge_medicines: IpdDischargeMedicine[]
  discharge_medicines_text?: string | null
  discharge_instructions: string
  follow_up_recommendations: string
  attending_doctor_name?: string | null
  attending_doctor_qualification?: string | null
  attending_doctor_registration?: string | null
  additional_doctors?: IpdAssignedDoctor[] | null
  condition_at_discharge?: string | null
  clinical_notes?: string | null
  vitals?: LocalIpdVitals | null
  systemic_examination?: string | null
  investigations?: string | null
  further_plan?: string | null
  rmo_name?: string | null
  rmo_qualification?: string | null
  consultant_name?: string | null
  consultant_qualification?: string | null
  consultant_registration?: string | null
  nature_of_discharge?: string | null
  secondary_diagnosis?: string | null
  associated_conditions?: string | null
  chief_complaints?: string[]
  chief_complaints_text?: string | null
  general_examination_findings?: string | null
  systemic_cvs?: string | null
  systemic_cns?: string | null
  systemic_rs?: string | null
  systemic_pa?: string | null
  systemic_other?: string | null
  radiological_investigations?: IpdInvestigationEntry[]
  pathological_investigations?: IpdInvestigationEntry[]
  treatment_plan_medical?: string | null
  treatment_plan_surgical?: string | null
  treatment_plan_other?: string | null
  course_of_hospital?: string | null
  treatment_given_medicines?: IpdDischargeMedicine[]
  diet_instructions?: string | null
  activity_restrictions?: string | null
  wound_care?: string | null
  follow_up_date?: string | null
  emergency_contact_number?: string | null
  emergency_warning_message?: string | null
  emergency_warning_signs?: string[]
}

export interface LocalConsultationArgs {
  clinic_id: string
  patient_id: string
  consultation_date: string
  chief_complaint: string
  diagnosis: string
  clinical_snapshot_json?: string | null
}

export interface LocalConsultationRecord {
  id: string
  server_id: string | null
  clinic_id: string
  patient_id: string
  doctor_id: string
  consultation_date: string
  status: string
  chief_complaint: string
  diagnosis: string
  clinical_snapshot_json: string | null
  sync_status: "PENDING" | "SYNCED" | "CONFLICT"
  server_version: number
  local_version: number
  updated_at: string
}

export interface AdviceInstructionRecord {
  id: string
  clinic_id: string
  server_id: string | null
  text: string
  is_deleted: boolean
  sync_status: "PENDING" | "SYNCED" | "CONFLICT" | "FAILED" | "LOCAL_ONLY"
  server_version: number
  local_version: number
  created_at: string
  updated_at: string
}

export interface SaveAdviceInstructionArgs {
  clinic_id: string
  id?: string | null
  text: string
}

export interface LocalPrescriptionArgs {
  clinic_id: string
  consultation_id: string
  patient_id: string
  prescription_number: string
  items_json: string
}

export interface SaveConsultationDraftArgs {
  clinic_id: string
  consultation_id: string
  patient_id: string
  consultation_date: string
  chief_complaint: string
  diagnosis: string
  clinical_snapshot_json?: string | null
}

export interface UpdateConsultationArgs {
  clinic_id: string
  consultation_id: string
  consultation_date?: string | null
  chief_complaint?: string | null
  diagnosis?: string | null
  clinical_snapshot_json?: string | null
}

export interface UpdatePrescriptionArgs {
  clinic_id: string
  prescription_id: string
  items_json: string
  patient_id?: string | null
  consultation_id?: string | null
}

export interface ReviseLocalPrescriptionArgs {
  clinic_id: string
  prescription_id: string
  expected_revision_number: number
  items_json: string
  reason_for_revision?: string
  patient_id?: string | null
  new_consultation_id?: string | null
  new_consultation_date?: string | null
  new_chief_complaint?: string | null
  new_diagnosis?: string | null
  new_clinical_snapshot_json?: string | null
}

export interface PrescriptionIntegrityAuditEntry {
  id: string
  clinic_id: string
  prescription_id: string
  consultation_id: string | null
  prescription_patient_id: string | null
  consultation_patient_id: string | null
  issue_type: string
  details: string
  detected_at: string
  resolved: boolean
}

export interface FinalizeConsultationWithPrescriptionArgs {
  clinic_id: string
  patient_id: string
  draft_consultation_id?: string | null
  consultation_date: string
  chief_complaint: string
  diagnosis: string
  clinical_snapshot_json?: string | null
  prescription_number?: string | null
  items_json: string
  active_prescription_id?: string | null
  client_mutation_id?: string | null
}

export interface FinalizedConsultationPrescriptionResult {
  consultation: LocalConsultationRecord
  prescription: LocalPrescriptionRecord
}

export interface LocalPrescriptionRecord {
  id: string
  server_id: string | null
  clinic_id: string
  consultation_id: string
  patient_id: string
  doctor_id: string
  prescription_number: string
  revision_number: number
  status: string
  items_json: string | null
  sync_status: "PENDING" | "SYNCED" | "CONFLICT"
  server_version: number
  local_version: number
  created_at: string
  updated_at?: string | null
}

export interface SyncOutboxSummary {
  pending_count: number
  in_flight_count: number
  synced_count: number
  conflict_count: number
  failed_count: number
}

/**
 * Detects if the current application is running inside a Tauri desktop container.
 */
export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

/**
 * Production and development backend API URLs.
 * In production desktop and web builds, never points at localhost.
 */
export const PRODUCTION_API_URL = "https://cliniqo-backend-68x3.onrender.com"
export const DEFAULT_DEV_API_URL = "http://localhost:3000"

/**
 * Returns the configured API base URL, safely falling back to local backend in development.
 * Never leaks MongoDB credentials or administrative secrets to the frontend.
 * In production builds, never returns localhost to avoid targeting non-existent local servers.
 */
export function getApiBaseUrl(): string {
  if (
    typeof import.meta !== "undefined" &&
    import.meta.env?.VITE_API_BASE_URL
  ) {
    const customUrl = import.meta.env.VITE_API_BASE_URL.trim()
    if (customUrl) {
      return customUrl.replace(/\/+$/, "")
    }
  }

  // In production builds (packaged app or production deployment), never default to localhost
  if (typeof import.meta !== "undefined" && import.meta.env?.PROD) {
    return PRODUCTION_API_URL
  }

  return DEFAULT_DEV_API_URL
}

export const getBackendUrl = getApiBaseUrl

/**
 * Returns the trusted backend API URL from the native desktop environment if available.
 */
export async function getTrustedApiUrl(): Promise<string> {
  if (isTauriDesktop()) {
    try {
      const url = await invokeTauri<string>("get_trusted_api_url")
      if (url) return url
    } catch {
      // Fallback to getApiBaseUrl
    }
  }
  return getApiBaseUrl()
}

export interface RegisterDoctorInput {
  fullName: string
  email: string
  password: string
  phone?: string
}

export interface RegisterDoctorResult {
  accessToken: string
  refreshToken: string
  doctor: {
    id: string
    email: string
    fullName: string
    phone?: string
  }
  session?: DesktopSessionContext | null
}

export interface CreateClinicInput {
  name: string
  slug?: string
  phone: string
  email: string
  address: {
    street: string
    city: string
    state: string
    postalCode: string
    country: string
  }
  location_link?: string
}

export interface CreateClinicResult {
  clinic: {
    _id?: string
    id?: string
    name: string
    slug: string
    phone: string
    email: string
    address?: ClinicAddressData
    location_link?: string
  }
  membership: {
    _id?: string
    id?: string
    clinicId?: string
    doctorId?: string
    role: string
  }
}

/**
 * Safely invokes a Tauri command if running in desktop mode.
 */
async function invokeTauri<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauriDesktop()) {
    return null
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core")
    return await invoke<T>(cmd, args)
  } catch (err: any) {
    console.error(`[Tauri Bridge] Error invoking ${cmd}:`, err)
    if (typeof err === "string") {
      const normalized = new Error(err)
      const lower = err.toLowerCase()
      if (
        lower.includes("unreachable") ||
        lower.includes("dns error") ||
        lower.includes("failed to lookup") ||
        lower.includes("no such host") ||
        lower.includes("connection refused") ||
        lower.includes("connection timed out") ||
        lower.includes("network")
      ) {
        ;(normalized as any).isNetworkError = true
      }
      throw normalized
    }
    throw err
  }
}

export async function registerDoctor(
  input: RegisterDoctorInput,
): Promise<RegisterDoctorResult> {
  // If running in Tauri desktop environment, use native Rust command for DPAPI storage
  // and direct OS network stack request (bypassing WebView2 CORS and local loopback issues)
  if (isTauriDesktop()) {
    const desktopResult = await invokeTauri<RegisterDoctorResult>(
      "register_desktop",
      { input },
    )
    if (desktopResult) {
      return desktopResult
    }
  }

  const baseUrl = getApiBaseUrl()
  const url = `${baseUrl}/auth/register`
  let res: Response | null = null
  let lastNetErr: any = null

  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
      })
      break
    } catch (netErr: any) {
      lastNetErr = netErr
      const isFetchFail =
        netErr?.message === "Failed to fetch" ||
        netErr?.name === "TypeError" ||
        netErr?.code === "ECONNREFUSED"
      if (attempt < maxAttempts && isFetchFail) {
        await new Promise((r) => setTimeout(r, attempt * 1000))
        continue
      }
      break
    }
  }

  if (!res) {
    const isFetchFail =
      lastNetErr?.message === "Failed to fetch" ||
      lastNetErr?.name === "TypeError" ||
      lastNetErr?.code === "ECONNREFUSED"
    const message = isFetchFail
      ? `Unable to connect to the Cliniqo authentication server at ${baseUrl}. Please check your internet connection or verify the server is running.`
      : lastNetErr?.message || "Registration request failed"
    const err = new Error(message)
    ;(err as any).isNetworkError = true
    throw err
  }

  const data = await res.json().catch(() => ({}))

  if (!res.ok) {
    if (res.status === 409) {
      // Conflict recovery: verify if doctor was registered during an interrupted connection
      try {
        const loginRes = await fetch(`${baseUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: input.email,
            password: input.password,
          }),
        })
        if (loginRes.ok) {
          const loginData = await loginRes.json()
          if (loginData?.accessToken && loginData?.doctor) {
            return loginData as RegisterDoctorResult
          }
        }
      } catch {
        // Fall through to 409 error
      }
    }

    let message = data?.message
    if (Array.isArray(message)) {
      message = message.join(", ")
    }
    if (!message) {
      message =
        res.status === 409
          ? "An account with this email address already exists."
          : `Registration failed (${res.status})`
    }
    const err = new Error(message)
    ;(err as any).status = res.status
    throw err
  }

  return data as RegisterDoctorResult
}

export async function createClinic(
  token: string,
  input: CreateClinicInput,
): Promise<CreateClinicResult> {
  if (isTauriDesktop()) {
    const desktopResult = await invokeTauri<CreateClinicResult>(
      "create_clinic_desktop",
      { input },
    )
    if (desktopResult) {
      return desktopResult
    }
  }

  const baseUrl = getApiBaseUrl()
  const url = `${baseUrl}/clinics`
  let res: Response
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
    })
  } catch (netErr: any) {
    const isFetchFail =
      netErr?.message === "Failed to fetch" ||
      netErr?.name === "TypeError" ||
      netErr?.code === "ECONNREFUSED"
    const message = isFetchFail
      ? `Unable to connect to the Cliniqo server at ${baseUrl}. Please check your network connection.`
      : netErr?.message || "Failed to create clinic"
    const err = new Error(message)
    ;(err as any).isNetworkError = true
    throw err
  }

  const data = await res.json().catch(() => ({}))

  if (!res.ok) {
    let message = data?.message
    if (Array.isArray(message)) {
      message = message.join(", ")
    }
    if (!message) {
      message =
        res.status === 401
          ? "Unauthorized session. Token has expired."
          : `Failed to create clinic (${res.status})`
    }
    const err = new Error(message)
    ;(err as any).status = res.status
    throw err
  }

  return data as CreateClinicResult
}

export async function refreshAuthTokens(
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const baseUrl = getApiBaseUrl()
  const url = `${baseUrl}/auth/refresh`
  let res: Response
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refreshToken }),
    })
  } catch (netErr: any) {
    const isFetchFail =
      netErr?.message === "Failed to fetch" ||
      netErr?.name === "TypeError" ||
      netErr?.code === "ECONNREFUSED"
    const message = isFetchFail
      ? `Unable to connect to the Cliniqo server at ${baseUrl}. Please check your network connection.`
      : netErr?.message || "Failed to refresh authentication session"
    const err = new Error(message)
    ;(err as any).isNetworkError = true
    throw err
  }

  const data = await res.json().catch(() => ({}))

  if (!res.ok) {
    const err = new Error(
      data?.message || "Failed to refresh authentication session",
    )
    ;(err as any).status = res.status
    throw err
  }

  return data
}

export interface ForgotPasswordResult {
  message: string
}

export interface VerifyOtpResult {
  message: string
  resetToken: string
}

export interface ResetPasswordResult {
  message: string
}

export async function requestPasswordResetOtp(
  email: string,
): Promise<ForgotPasswordResult> {
  const baseUrl = getApiBaseUrl()
  const res = await fetch(`${baseUrl}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const errorMsg =
      data?.message || data?.error || "Failed to send verification code."
    const err = new Error(
      Array.isArray(errorMsg) ? errorMsg.join(" ") : errorMsg,
    )
    ;(err as any).status = res.status
    throw err
  }
  return data
}

export async function verifyPasswordResetOtp(
  email: string,
  otp: string,
): Promise<VerifyOtpResult> {
  const baseUrl = getApiBaseUrl()
  const res = await fetch(`${baseUrl}/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: email.trim().toLowerCase(),
      otp: otp.trim(),
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const errorMsg =
      data?.message ||
      data?.error ||
      "That code is not valid. Check all six digits and try again."
    const err = new Error(
      Array.isArray(errorMsg) ? errorMsg.join(" ") : errorMsg,
    )
    ;(err as any).status = res.status
    throw err
  }
  return data
}

export async function resetPasswordWithToken(
  token: string,
  newPassword: string,
): Promise<ResetPasswordResult> {
  const baseUrl = getApiBaseUrl()
  const res = await fetch(`${baseUrl}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, newPassword }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const errorMsg = data?.message || data?.error || "Failed to reset password."
    const err = new Error(
      Array.isArray(errorMsg) ? errorMsg.join(" ") : errorMsg,
    )
    ;(err as any).status = res.status
    throw err
  }
  return data
}

export async function getDesktopInfo(): Promise<DesktopInfo | null> {
  return invokeTauri<DesktopInfo>("get_desktop_info")
}

export async function loginDesktop(
  email: string,
  password: string,
): Promise<DesktopLoginResult | null> {
  return invokeTauri<DesktopLoginResult>("login_desktop", {
    email,
    password,
  })
}

export async function loginDesktopSession(
  token: string,
  clinicId: string,
  role: string,
  refreshToken?: string,
): Promise<DesktopSessionContext | null> {
  return invokeTauri<DesktopSessionContext>("login_desktop_session", {
    token,
    clinicId,
    role,
    refreshToken: refreshToken || null,
  })
}

export async function logoutDesktopSession(): Promise<void> {
  await invokeTauri<void>("logout_desktop_session")
}

export async function refreshDesktopSession(
  _clinicId?: string,
  _role?: string,
): Promise<DesktopLoginResult | null> {
  try {
    return await invokeTauri<DesktopLoginResult>("refresh_desktop_session")
  } catch (err) {
    console.warn("[Desktop Bridge] Refresh encountered error. Attempting offline fallback:", err)
    try {
      const offline = await invokeTauri<DesktopLoginResult | null>(
        "restore_offline_desktop_session",
      )
      if (offline) return offline
    } catch {}
    return null
  }
}

export async function restoreOfflineDesktopSession(): Promise<DesktopLoginResult | null> {
  try {
    return await invokeTauri<DesktopLoginResult | null>(
      "restore_offline_desktop_session",
    )
  } catch (err) {
    console.warn("[Desktop Bridge] Offline restoration failed:", err)
    return null
  }
}

export async function getSyncStatus(): Promise<SyncStatusInfo | null> {
  return invokeTauri<SyncStatusInfo>("get_sync_status")
}

export async function switchActiveClinic(
  clinicId: string,
  role: string,
): Promise<DesktopSessionContext | null> {
  return invokeTauri<DesktopSessionContext>("switch_active_clinic", {
    clinicId,
    role,
  })
}

export async function hasPersistedRefreshToken(): Promise<boolean> {
  const result = await invokeTauri<boolean>("has_persisted_refresh_token")
  return result ?? false
}

export async function getDesktopSession(): Promise<DesktopSessionContext | null> {
  return invokeTauri<DesktopSessionContext | null>("get_desktop_session")
}

export async function getNextPatientCode(
  clinicId: string,
): Promise<string | null> {
  if (!isTauriDesktop()) {
    return null
  }
  return invokeTauri<string>("get_next_patient_code", { clinicId })
}

function classifyDiagnosticError(err: any): PatientSaveDiagnostic {
  const errMsg =
    typeof err === "string"
      ? err
      : err?.message || String(err || "")
  const lower = errMsg.toLowerCase()

  let category: DiagnosticCategory = "UNKNOWN_SAVE_FAILURE"
  let retryable = true

  if (
    lower.includes("session expired") ||
    lower.includes("unauthenticated") ||
    lower.includes("session_expired")
  ) {
    category = "SESSION_EXPIRED"
    retryable = true
  } else if (
    lower.includes("clinic mismatch") ||
    lower.includes("crossclinic") ||
    lower.includes("clinic_mismatch")
  ) {
    category = "CLINIC_MISMATCH"
    retryable = false
  } else if (
    lower.includes("busy") ||
    lower.includes("locked") ||
    lower.includes("database_busy")
  ) {
    category = "DATABASE_BUSY"
    retryable = true
  } else if (
    lower.includes("disk") ||
    lower.includes("full") ||
    lower.includes("database_full")
  ) {
    category = "DATABASE_FULL"
    retryable = false
  } else if (
    lower.includes("constraint") ||
    lower.includes("unique") ||
    lower.includes("database_constraint")
  ) {
    category = "DATABASE_CONSTRAINT"
    retryable = false
  } else if (
    lower.includes("encryption") ||
    lower.includes("crypto") ||
    lower.includes("encryption_failure")
  ) {
    category = "ENCRYPTION_FAILURE"
    retryable = false
  } else if (
    lower.includes("allocation") ||
    lower.includes("patient_id_allocation")
  ) {
    category = "PATIENT_ID_ALLOCATION_FAILURE"
    retryable = true
  } else if (
    lower.includes("transaction") ||
    lower.includes("database_transaction")
  ) {
    category = "DATABASE_TRANSACTION_FAILURE"
    retryable = true
  }

  return {
    category,
    stage: "save_local_patient",
    command: "save_local_patient",
    sqlite_error_code: null,
    message: errMsg || "Failed to save patient.",
    retryable,
  }
}

export async function saveLocalPatient(
  args: LocalPatientArgs,
): Promise<SavePatientResult | null> {
  if (!isTauriDesktop()) {
    return null
  }

  try {
    const res = await invokeTauri<SavePatientResult>("save_local_patient", {
      args,
    })
    return res
  } catch (err: any) {
    let diag: PatientSaveDiagnostic
    try {
      const raw = typeof err === "string" ? err : err?.message
      const parsed = typeof raw === "string" ? JSON.parse(raw) : err
      if (parsed && typeof parsed.category === "string") {
        diag = {
          category: parsed.category as DiagnosticCategory,
          stage: parsed.stage || "save_local_patient",
          command: parsed.command || "save_local_patient",
          sqlite_error_code: parsed.sqlite_error_code || null,
          message: parsed.message || "Failed to save patient record.",
          retryable: parsed.retryable ?? true,
        }
      } else {
        diag = classifyDiagnosticError(err)
      }
    } catch {
      diag = classifyDiagnosticError(err)
    }

    // Diagnostic logging strictly avoiding any PII
    console.error("[PatientSaveDiagnostic]", {
      category: diag.category,
      stage: diag.stage,
      command: diag.command,
      sqlite_error_code: diag.sqlite_error_code,
      retryable: diag.retryable,
    })

    throw new PatientSaveError(diag)
  }
}

export async function deleteLocalPatient(
  clinicId: string,
  patientId: string,
): Promise<boolean> {
  if (!isTauriDesktop()) {
    return false
  }
  const result = await invokeTauri<void>("delete_local_patient", {
    clinicId,
    patientId,
  })
  return result !== null
}

export async function getLocalPatients(
  clinicId: string,
): Promise<LocalPatientRecord[]> {
  const result = await invokeTauri<LocalPatientRecord[]>("get_local_patients", {
    clinicId,
  })
  return result ?? []
}

export async function getLocalPatientsPage(
  args: PatientsPageQueryArgs,
): Promise<PatientsPageResult> {
  const limit = args.limit ?? 50
  const offset = args.offset ?? 0
  const result = await invokeTauri<PatientsPageResult>(
    "get_local_patients_page",
    { args },
  )
  return (
    result ?? {
      items: [],
      total: 0,
      clinic_total: 0,
      limit,
      offset,
      has_more: false,
    }
  )
}

export async function getLocalPatientById(
  clinicId: string,
  patientId: string,
): Promise<LocalPatientRecord | null> {
  return invokeTauri<LocalPatientRecord | null>("get_local_patient_by_id", {
    clinicId,
    patientId,
  })
}

export async function getDashboardSummary(
  clinicId: string,
  todayIso?: string | null,
): Promise<DashboardSummaryRecord | null> {
  return invokeTauri<DashboardSummaryRecord | null>("get_dashboard_summary", {
    clinicId,
    todayIso: todayIso || null,
  })
}

export async function saveLocalConsultation(
  args: LocalConsultationArgs,
): Promise<string | null> {
  return invokeTauri<string>("save_local_consultation", { args })
}

export async function saveLocalConsultationDraft(
  args: SaveConsultationDraftArgs,
): Promise<string | null> {
  return invokeTauri<string>("save_local_consultation_draft", { args })
}

export async function updateLocalConsultation(
  args: UpdateConsultationArgs,
): Promise<string | null> {
  return invokeTauri<string>("update_local_consultation", { args })
}

const BROWSER_CONSULTATIONS_STORAGE_KEY = "cliniqo_local_consultations_store_v1"
const BROWSER_PRESCRIPTIONS_STORAGE_KEY = "cliniqo_local_prescriptions_store_v1"
let memoryBrowserConsultations: LocalConsultationRecord[] = []
let memoryBrowserPrescriptions: LocalPrescriptionRecord[] = []

function readBrowserClinicalRecords<T>(key: string, memoryFallback: T[]): T[] {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(key)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) return parsed
      }
    }
  } catch {}
  return memoryFallback
}

function writeBrowserClinicalRecords<T>(
  key: string,
  records: T[],
  setMemory: (next: T[]) => void,
): void {
  setMemory(records)
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, JSON.stringify(records))
    }
  } catch {}
}

export function saveBrowserConsultationAndPrescription(
  consultation?: LocalConsultationRecord | null,
  prescription?: LocalPrescriptionRecord | null,
): void {
  if (consultation) {
    const current = readBrowserClinicalRecords<LocalConsultationRecord>(
      BROWSER_CONSULTATIONS_STORAGE_KEY,
      memoryBrowserConsultations,
    )
    const next = [
      consultation,
      ...current.filter((c) => c.id !== consultation.id),
    ]
    writeBrowserClinicalRecords(
      BROWSER_CONSULTATIONS_STORAGE_KEY,
      next,
      (v) => {
        memoryBrowserConsultations = v
      },
    )
  }
  if (prescription) {
    const current = readBrowserClinicalRecords<LocalPrescriptionRecord>(
      BROWSER_PRESCRIPTIONS_STORAGE_KEY,
      memoryBrowserPrescriptions,
    )
    const next = [
      prescription,
      ...current.filter((r) => r.id !== prescription.id),
    ]
    writeBrowserClinicalRecords(
      BROWSER_PRESCRIPTIONS_STORAGE_KEY,
      next,
      (v) => {
        memoryBrowserPrescriptions = v
      },
    )
  }
}

export async function getLocalConsultations(
  clinicId: string,
  patientId?: string | null,
): Promise<LocalConsultationRecord[]> {
  if (!isTauriDesktop()) {
    const all = readBrowserClinicalRecords<LocalConsultationRecord>(
      BROWSER_CONSULTATIONS_STORAGE_KEY,
      memoryBrowserConsultations,
    )
    return all
      .filter((c) => {
        const clinicMatches =
          !clinicId ||
          clinicId === "default" ||
          c.clinic_id === clinicId ||
          c.clinic_id === "browser-clinic" ||
          c.clinic_id === "default"
        const patientMatches = !patientId || c.patient_id === patientId
        return clinicMatches && patientMatches
      })
      .sort((a, b) =>
        (b.consultation_date || b.updated_at || "").localeCompare(
          a.consultation_date || a.updated_at || "",
        ),
      )
  }
  const result = await invokeTauri<LocalConsultationRecord[]>(
    "get_local_consultations",
    { clinicId, patientId: patientId || null },
  )
  return result ?? []
}

function getBrowserAdviceStorageKey(clinicId: string): string {
  return `cliniqo_advice_instructions_${clinicId || "default"}`
}

export async function getAdviceInstructions(
  clinicId: string,
): Promise<AdviceInstructionRecord[]> {
  if (!clinicId) return []
  if (isTauriDesktop()) {
    const result = await invokeTauri<AdviceInstructionRecord[]>(
      "get_advice_instructions",
      { clinicId },
    )
    return result ?? []
  }

  try {
    const raw = window.localStorage.getItem(getBrowserAdviceStorageKey(clinicId))
    const records = raw ? JSON.parse(raw) : []
    return Array.isArray(records)
      ? records.filter(
          (record): record is AdviceInstructionRecord =>
            Boolean(record) &&
            typeof record.id === "string" &&
            typeof record.text === "string" &&
            !record.is_deleted,
        )
      : []
  } catch {
    return []
  }
}

export async function saveAdviceInstruction(
  args: SaveAdviceInstructionArgs,
): Promise<AdviceInstructionRecord | null> {
  const text = args.text.trim()
  if (!args.clinic_id || !text) return null
  if (isTauriDesktop()) {
    return invokeTauri<AdviceInstructionRecord>("save_advice_instruction", {
      args: { ...args, text },
    })
  }

  const key = getBrowserAdviceStorageKey(args.clinic_id)
  let existing: AdviceInstructionRecord[] = []
  try {
    const raw = window.localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) {
      existing = parsed.filter(
        (record): record is AdviceInstructionRecord =>
          Boolean(record) &&
          typeof record.id === "string" &&
          typeof record.text === "string" &&
          !record.is_deleted,
      )
    }
  } catch {
    existing = []
  }
  const normalized = text.split(/\s+/).join(" ").toLowerCase()
  const duplicate = existing.find(
    (record) =>
      record.id !== args.id &&
      record.text.split(/\s+/).join(" ").toLowerCase() === normalized,
  )
  if (args.id && duplicate) {
    throw new Error("Another saved advice entry already contains this text.")
  }
  const match = args.id
    ? existing.find((record) => record.id === args.id)
    : existing.find(
        (record) =>
          record.text.split(/\s+/).join(" ").toLowerCase() === normalized,
      )
  const now = new Date().toISOString()
  const record: AdviceInstructionRecord = match
    ? { ...match, text, updated_at: now, local_version: match.local_version + 1 }
    : {
        id:
          args.id ||
          (typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `advice-${Date.now()}-${Math.random().toString(36).slice(2)}`),
        clinic_id: args.clinic_id,
        server_id: null,
        text,
        is_deleted: false,
        sync_status: "LOCAL_ONLY",
        server_version: 0,
        local_version: 1,
        created_at: now,
        updated_at: now,
      }
  const records = match
    ? existing.map((item) => (item.id === match.id ? record : item))
    : [record, ...existing]
  window.localStorage.setItem(key, JSON.stringify(records))
  return record
}

export async function deleteAdviceInstruction(
  clinicId: string,
  id: string,
): Promise<void> {
  if (!clinicId || !id) return
  if (isTauriDesktop()) {
    await invokeTauri<void>("delete_advice_instruction", { clinicId, id })
    return
  }

  const key = getBrowserAdviceStorageKey(clinicId)
  const records = await getAdviceInstructions(clinicId)
  window.localStorage.setItem(
    key,
    JSON.stringify(records.filter((record) => record.id !== id)),
  )
}

/**
 * Retrieves the medical history (conditions array) from the patient's most recent finalized consultation.
 * Strictly filters by patientId to prevent leakage across different patients.
 */
export async function getLatestPatientMedicalHistory(
  clinicId: string,
  patientId: string,
): Promise<string[]> {
  if (!patientId || !clinicId) return []
  try {
    const consultations = await getLocalConsultations(clinicId, patientId)
    if (!consultations || consultations.length === 0) return []

    const patientConsultations = consultations.filter(
      (c) => c.patient_id === patientId && c.status !== "DRAFT",
    )
    if (patientConsultations.length === 0) return []

    patientConsultations.sort((a, b) => {
      const dateA = new Date(a.consultation_date || a.updated_at).getTime()
      const dateB = new Date(b.consultation_date || b.updated_at).getTime()
      return dateB - dateA
    })

    const latest = patientConsultations[0]
    if (latest.clinical_snapshot_json) {
      try {
        const snapshot = JSON.parse(latest.clinical_snapshot_json)
        if (Array.isArray(snapshot.conditions) && snapshot.conditions.length > 0) {
          return snapshot.conditions.map((c: any) => String(c).trim()).filter(Boolean)
        }
      } catch {}
    }
  } catch (err) {
    console.warn("[Cliniqo Bridge] Failed to load latest patient medical history:", err)
  }
  return []
}

export async function saveLocalPrescription(
  args: LocalPrescriptionArgs,
): Promise<string | null> {
  return invokeTauri<string>("save_local_prescription", { args })
}

export async function getNextPrescriptionNumber(
  clinicId: string,
): Promise<string | null> {
  return invokeTauri<string>("get_next_prescription_number", { clinicId })
}

export async function finalizeConsultationWithPrescription(
  args: FinalizeConsultationWithPrescriptionArgs,
): Promise<FinalizedConsultationPrescriptionResult | null> {
  return invokeTauri<FinalizedConsultationPrescriptionResult>(
    "finalize_consultation_with_prescription",
    { args },
  )
}

export async function updateLocalPrescription(
  args: UpdatePrescriptionArgs,
): Promise<string | null> {
  return invokeTauri<string>("update_local_prescription", { args })
}

export async function reviseLocalPrescription(
  args: ReviseLocalPrescriptionArgs,
): Promise<string | null> {
  const sanitizedArgs = {
    ...args,
    reason_for_revision: args.reason_for_revision?.trim() || "Prescription revision",
  }
  return invokeTauri<string>("revise_local_prescription", { args: sanitizedArgs })
}

export async function getLocalPrescriptions(
  clinicId: string,
  patientId?: string | null,
): Promise<LocalPrescriptionRecord[]> {
  if (!isTauriDesktop()) {
    const all = readBrowserClinicalRecords<LocalPrescriptionRecord>(
      BROWSER_PRESCRIPTIONS_STORAGE_KEY,
      memoryBrowserPrescriptions,
    )
    return all
      .filter((r) => {
        const clinicMatches =
          !clinicId ||
          clinicId === "default" ||
          r.clinic_id === clinicId ||
          r.clinic_id === "browser-clinic" ||
          r.clinic_id === "default"
        const patientMatches = !patientId || r.patient_id === patientId
        return clinicMatches && patientMatches
      })
      .sort((a, b) => {
        const dateCmp = (b.created_at || b.updated_at || "").localeCompare(
          a.created_at || a.updated_at || "",
        )
        if (dateCmp !== 0) return dateCmp
        return (b.revision_number || 0) - (a.revision_number || 0)
      })
  }
  const result = await invokeTauri<LocalPrescriptionRecord[]>(
    "get_local_prescriptions",
    { clinicId, patientId: patientId || null },
  )
  return result ?? []
}

export async function getPrescriptionIntegrityAudit(
  clinicId: string,
): Promise<PrescriptionIntegrityAuditEntry[]> {
  if (!isTauriDesktop()) return []
  const result = await invokeTauri<PrescriptionIntegrityAuditEntry[]>(
    "get_prescription_integrity_audit",
    { clinicId },
  )
  return result ?? []
}

export async function getSyncOutboxSummary(
  clinicId: string,
): Promise<SyncOutboxSummary | null> {
  return invokeTauri<SyncOutboxSummary>("get_sync_outbox_summary", { clinicId })
}

export interface LocalSyncStateRecord {
  clinic_id: string
  last_pulled_seq: number
  last_pulled_at: string
  last_pushed_at: string | null
  in_sync: boolean
}

export async function getSyncState(
  clinicId: string,
): Promise<LocalSyncStateRecord | null> {
  return invokeTauri<LocalSyncStateRecord | null>("get_sync_state", {
    clinicId,
  })
}

export interface SyncConflictRecord {
  id: string
  outbox_id: string
  entity_type: "PATIENT" | "CONSULTATION" | "PRESCRIPTION" | string
  entity_id: string
  server_version: number
  client_version: number
  server_payload: string
  client_payload: string
  conflict_reason: string
  resolution_payload: string | null
  status: "OPEN" | "RESOLVED" | "DISMISSED" | string
  resolved_at: string | null
  resolution_strategy: "USE_SERVER" | "USE_LOCAL" | "MERGE_MANUAL" | "PRESERVE_BOTH" | string | null
  created_at: string
}

export async function getSyncConflicts(
  clinicId: string,
  statusFilter?: "OPEN" | "RESOLVED" | "DISMISSED" | null,
): Promise<SyncConflictRecord[]> {
  const result = await invokeTauri<SyncConflictRecord[]>("get_sync_conflicts", {
    clinicId,
    statusFilter: statusFilter ?? null,
  })
  return result ?? []
}

export async function resolveSyncConflict(
  clinicId: string,
  conflictId: string,
  strategy: "USE_SERVER" | "USE_LOCAL" | "MERGE_MANUAL" | "PRESERVE_BOTH",
  resolutionPayload?: string | null,
): Promise<SyncConflictRecord | null> {
  return invokeTauri<SyncConflictRecord>("resolve_sync_conflict", {
    clinicId,
    conflictId,
    strategy,
    resolutionPayload: resolutionPayload ?? null,
  })
}

export interface LocalInvoiceItem {
  category?: string
  description: string
  quantity: number
  unit_price_paise: number
  total_paise: number
  name?: string
  line_total_paise?: number
}

export interface SaveInvoiceArgs {
  id?: string | null
  clinic_id: string
  patient_id: string
  consultation_id?: string | null
  invoice_number: string
  invoice_date: string
  status?: string | null
  payment_status?: string | null
  amount_paid_paise?: number | null
  items: LocalInvoiceItem[]
  discount_paise?: number | null
  tax_rate_percent?: number | null
  notes?: string | null
  subtotal_paise?: number
  tax_paise?: number
  total_paise?: number
  payment_notes?: string | null
}

export interface LocalInvoiceRecord {
  id: string
  server_id: string | null
  clinic_id: string
  patient_id: string
  consultation_id: string | null
  invoice_number: string
  invoice_date: string
  status: "DRAFT" | "FINALIZED" | "CANCELLED" | string
  payment_status: "UNPAID" | "PAID" | string
  amount_paid_paise: number
  subtotal_paise: number
  discount_paise: number
  tax_rate_percent: number
  tax_paise: number
  total_paise: number
  items: LocalInvoiceItem[]
  notes: string | null
  payment_notes: string | null
  sync_status: "PENDING" | "SYNCED" | "CONFLICT" | string
  server_version: number
  local_version: number
  created_at: string
  updated_at: string
}

export interface LocalFormularyItemRecord {
  id: string
  server_id: string | null
  clinic_id: string
  name: string
  formulation: string
  strength: string | null
  active_ingredient: string | null
  default_dosage: string | null
  default_route: string | null
  default_frequency: string | null
  default_duration: string | null
  default_instructions: string | null
  is_active: boolean
  sync_status: string
  updated_at: string
}

export interface SaveFormularyArgs {
  id?: string | null
  clinic_id: string
  name: string
  formulation: string
  strength?: string | null
  active_ingredient?: string | null
  default_dosage?: string | null
  default_route?: string | null
  default_frequency?: string | null
  default_duration?: string | null
  default_instructions?: string | null
}

export async function saveLocalInvoice(
  args: SaveInvoiceArgs,
): Promise<string | null> {
  const normalizedItems: LocalInvoiceItem[] = (args.items || []).map((it) => {
    const desc = it.description || it.name || "Service"
    const qty = Math.max(1, Math.floor(Number(it.quantity) || 1))
    const unitPaise = Math.max(0, Math.round(Number(it.unit_price_paise) || 0))
    const totalPaise =
      typeof it.total_paise === "number"
        ? it.total_paise
        : typeof it.line_total_paise === "number"
          ? it.line_total_paise
          : qty * unitPaise
    return {
      category: it.category,
      description: desc,
      quantity: qty,
      unit_price_paise: unitPaise,
      total_paise: totalPaise,
      name: desc,
      line_total_paise: totalPaise,
    }
  })

  const payload: SaveInvoiceArgs = {
    id: args.id || null,
    clinic_id: args.clinic_id,
    patient_id: args.patient_id,
    consultation_id: args.consultation_id || null,
    invoice_number: args.invoice_number,
    invoice_date: args.invoice_date || new Date().toISOString().split("T")[0],
    status: args.status || null,
    payment_status: args.payment_status || null,
    amount_paid_paise: args.amount_paid_paise ?? null,
    items: normalizedItems,
    discount_paise: args.discount_paise ?? null,
    tax_rate_percent: args.tax_rate_percent ?? null,
    notes: args.notes || null,
  }

  if (isTauriDesktop() && args.clinic_id !== "web-clinic") {
    return invokeTauri<string>("save_local_invoice", { args: payload })
  }
  if (args.clinic_id !== "web-clinic") return null

  const records = readBrowserInvoices(args.clinic_id)
  const existing = records.find((invoice) => invoice.id === args.id)
  if (existing?.status === "FINALIZED" || existing?.status === "CANCELLED") {
    throw new Error(`Cannot edit invoice in ${existing.status} status.`)
  }
  const id = args.id || createBrowserInvoiceId()
  const subtotalPaise = normalizedItems.reduce(
    (sum, item) => sum + item.total_paise,
    0,
  )
  const discountPaise = Math.min(
    subtotalPaise,
    Math.max(0, Math.round(Number(args.discount_paise) || 0)),
  )
  const taxRatePercent = Math.min(
    100,
    Math.max(0, Number(args.tax_rate_percent) || 0),
  )
  const taxPaise = Math.round(
    ((subtotalPaise - discountPaise) * taxRatePercent) / 100,
  )
  const totalPaise = subtotalPaise - discountPaise + taxPaise
  const requestedPaidPaise =
    args.amount_paid_paise ??
    ((args.payment_status || "").toUpperCase() === "PAID" ? totalPaise : 0)
  const amountPaidPaise = Math.min(
    totalPaise,
    Math.max(0, Math.round(Number(requestedPaidPaise) || 0)),
  )
  const now = new Date().toISOString()
  const invoiceNumber = existing?.invoice_number || allocateBrowserInvoiceNumber(
    records,
    args.invoice_number,
  )
  const record: LocalInvoiceRecord = {
    id,
    server_id: existing?.server_id ?? null,
    clinic_id: args.clinic_id,
    patient_id: args.patient_id,
    consultation_id: args.consultation_id || null,
    invoice_number: invoiceNumber,
    invoice_date: args.invoice_date || new Date().toISOString().slice(0, 10),
    status: args.status || "DRAFT",
    payment_status: getInvoicePaymentStatus(amountPaidPaise, totalPaise),
    amount_paid_paise: amountPaidPaise,
    subtotal_paise: subtotalPaise,
    discount_paise: discountPaise,
    tax_rate_percent: taxRatePercent,
    tax_paise: taxPaise,
    total_paise: totalPaise,
    items: normalizedItems,
    notes: args.notes || null,
    payment_notes: null,
    sync_status: "PENDING",
    server_version: existing?.server_version ?? 0,
    local_version: (existing?.local_version ?? 0) + 1,
    created_at: existing?.created_at || now,
    updated_at: now,
  }
  writeBrowserInvoices(args.clinic_id, [
    record,
    ...records.filter((invoice) => invoice.id !== id),
  ])
  dispatchInvoiceUpdated(args.clinic_id, record)
  return id
}

function browserInvoiceStorageKey(clinicId: string) {
  return `cliniqo_local_invoices_${clinicId || "default"}`
}

function readBrowserInvoices(clinicId: string): LocalInvoiceRecord[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return []
    const value = window.localStorage.getItem(browserInvoiceStorageKey(clinicId))
    const parsed = value ? JSON.parse(value) : []
    if (!Array.isArray(parsed)) return []
    const records = (parsed.map((invoice: Partial<LocalInvoiceRecord>) => ({
          ...invoice,
          amount_paid_paise:
            Number(invoice.amount_paid_paise) ||
            (String(invoice.payment_status || "").toUpperCase() === "PAID"
              ? Math.max(0, Number(invoice.total_paise) || 0)
              : 0),
          items: Array.isArray(invoice.items) ? invoice.items : [],
        })) as LocalInvoiceRecord[])
    const { records: uniqueRecords, changed } = repairDuplicateBrowserInvoiceNumbers(records)
    if (changed) writeBrowserInvoices(clinicId, uniqueRecords)
    return uniqueRecords
  } catch {
    return []
  }
}

function repairDuplicateBrowserInvoiceNumbers(records: LocalInvoiceRecord[]) {
  const used = new Set<string>()
  const maxSequenceByYear = new Map<string, number>()
  for (const record of records) {
    const match = String(record.invoice_number || "").match(/^INV-(\d{4})-(\d+)$/i)
    if (!match) continue
    maxSequenceByYear.set(
      match[1],
      Math.max(maxSequenceByYear.get(match[1]) || 0, Number(match[2]) || 0),
    )
  }

  const ordered = records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.record.created_at || "") || 0
      const bTime = Date.parse(b.record.created_at || "") || 0
      return aTime - bTime || a.index - b.index
    })
  const repaired = [...records]
  let changed = false

  for (const { record, index } of ordered) {
    let invoiceNumber = String(record.invoice_number || "").trim()
    if (!invoiceNumber || used.has(invoiceNumber)) {
      const year =
        invoiceNumber.match(/^INV-(\d{4})-/i)?.[1] ||
        record.invoice_date?.slice(0, 4) ||
        new Date().getFullYear().toString()
      let nextSequence = (maxSequenceByYear.get(year) || 0) + 1
      invoiceNumber = `INV-${year}-${String(nextSequence).padStart(4, "0")}`
      while (used.has(invoiceNumber)) {
        nextSequence += 1
        invoiceNumber = `INV-${year}-${String(nextSequence).padStart(4, "0")}`
      }
      maxSequenceByYear.set(year, nextSequence)
      repaired[index] = { ...record, invoice_number: invoiceNumber }
      changed = true
    }
    used.add(invoiceNumber)
  }

  return { records: repaired, changed }
}

function allocateBrowserInvoiceNumber(
  records: LocalInvoiceRecord[],
  requestedNumber: string,
) {
  const candidate = (requestedNumber || "").trim()
  const candidateInUse = records.some(
    (invoice) => invoice.invoice_number === candidate,
  )
  const invalid =
    !candidate ||
    candidate === "INV-PREVIEW" ||
    candidate.startsWith("INV-SAMPLE") ||
    candidate.length > 25
  if (!invalid && !candidateInUse) return candidate

  const year = new Date().getFullYear().toString()
  const highestSequence = records.reduce((highest, invoice) => {
    const match = invoice.invoice_number.match(new RegExp(`^INV-${year}-(\\d+)$`, "i"))
    return match ? Math.max(highest, Number(match[1]) || 0) : highest
  }, 0)
  return `INV-${year}-${String(highestSequence + 1).padStart(4, "0")}`
}

function writeBrowserInvoices(clinicId: string, invoices: LocalInvoiceRecord[]) {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(
        browserInvoiceStorageKey(clinicId),
        JSON.stringify(invoices),
      )
    }
  } catch {}
}

function createBrowserInvoiceId() {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `invoice_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

function getInvoicePaymentStatus(amountPaidPaise: number, totalPaise: number) {
  if (amountPaidPaise <= 0 || totalPaise <= 0) return "UNPAID"
  return amountPaidPaise >= totalPaise ? "PAID" : "PARTIALLY_PAID"
}

function dispatchInvoiceUpdated(clinicId: string, invoice: LocalInvoiceRecord) {
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("cliniqo:invoice-updated", {
          detail: { clinicId, invoice },
        }),
      )
    }
  } catch {}
}

export async function getNextInvoiceNumber(clinicId: string): Promise<string> {
  if (isTauriDesktop()) {
    try {
      const res = await invokeTauri<string>("get_next_invoice_number", { clinicId })
      if (res && res.trim()) {
        return res.trim()
      }
    } catch (err) {
      console.warn("Failed to get next sequential invoice number from desktop bridge:", err)
    }
  }
  const currentYear = new Date().getFullYear()
  const highestSequence = readBrowserInvoices(clinicId).reduce((highest, item) => {
    const match = item.invoice_number.match(
      new RegExp(`^INV-${currentYear}-(\\d+)$`, "i"),
    )
    return match ? Math.max(highest, Number(match[1]) || 0) : highest
  }, 0)
  return `INV-${currentYear}-${String(highestSequence + 1).padStart(4, "0")}`
}

export async function getLocalInvoices(
  clinicId: string,
  patientId?: string | null,
): Promise<LocalInvoiceRecord[]> {
  if (isTauriDesktop() && clinicId !== "web-clinic") {
    const result = await invokeTauri<LocalInvoiceRecord[]>("get_local_invoices", {
      clinicId,
      patientId: patientId ?? null,
    })
    return result ?? []
  }
  return readBrowserInvoices(clinicId).filter(
    (invoice) => !patientId || invoice.patient_id === patientId,
  )
}

export async function getLocalInvoiceById(
  clinicId: string,
  invoiceId: string,
): Promise<LocalInvoiceRecord | null> {
  if (isTauriDesktop() && clinicId !== "web-clinic") {
    return invokeTauri<LocalInvoiceRecord | null>("get_local_invoice_by_id", {
      clinicId,
      invoiceId,
    })
  }
  return readBrowserInvoices(clinicId).find((invoice) => invoice.id === invoiceId) || null
}

export async function finalizeLocalInvoice(
  clinicId: string,
  invoiceId: string,
): Promise<LocalInvoiceRecord | null> {
  if (isTauriDesktop() && clinicId !== "web-clinic") {
    return invokeTauri<LocalInvoiceRecord>("finalize_local_invoice", {
      clinicId,
      invoiceId,
    })
  }
  const records = readBrowserInvoices(clinicId)
  const current = records.find((invoice) => invoice.id === invoiceId)
  if (!current) return null
  if (current.status === "CANCELLED") {
    throw new Error("Cannot finalize a cancelled invoice.")
  }
  const finalized = {
    ...current,
    status: "FINALIZED",
    local_version: current.local_version + 1,
    updated_at: new Date().toISOString(),
  }
  writeBrowserInvoices(
    clinicId,
    records.map((invoice) => (invoice.id === invoiceId ? finalized : invoice)),
  )
  dispatchInvoiceUpdated(clinicId, finalized)
  return finalized
}

export async function updateLocalInvoicePayment(
  clinicId: string,
  invoiceId: string,
  amountPaidPaise: number,
): Promise<LocalInvoiceRecord | null> {
  const clampedAmount = Math.max(0, Math.round(Number(amountPaidPaise) || 0))
  if (isTauriDesktop() && clinicId !== "web-clinic") {
    const updated = await invokeTauri<LocalInvoiceRecord>(
      "update_local_invoice_payment",
      { clinicId, invoiceId, amountPaidPaise: clampedAmount },
    )
    if (updated) dispatchInvoiceUpdated(clinicId, updated)
    return updated ?? null
  }

  const records = readBrowserInvoices(clinicId)
  const current = records.find((invoice) => invoice.id === invoiceId)
  if (!current || current.status === "CANCELLED") return null
  const amountPaid = Math.min(current.total_paise, clampedAmount)
  const updated = {
    ...current,
    amount_paid_paise: amountPaid,
    payment_status: getInvoicePaymentStatus(amountPaid, current.total_paise),
    local_version: current.local_version + 1,
    updated_at: new Date().toISOString(),
  }
  writeBrowserInvoices(
    clinicId,
    records.map((invoice) => (invoice.id === invoiceId ? updated : invoice)),
  )
  dispatchInvoiceUpdated(clinicId, updated)
  return updated
}

export async function saveLocalFormularyItem(
  args: SaveFormularyArgs,
): Promise<string | null> {
  return invokeTauri<string>("save_local_formulary_item", { args })
}

export async function getLocalFormulary(
  clinicId: string,
): Promise<LocalFormularyItemRecord[]> {
  const result = await invokeTauri<LocalFormularyItemRecord[]>(
    "get_local_formulary",
    { clinicId },
  )
  return result ?? []
}

export async function deleteLocalFormularyItem(
  clinicId: string,
  id: string,
): Promise<boolean> {
  const result = await invokeTauri<void>("delete_local_formulary_item", {
    clinicId,
    id,
  })
  return result !== null
}

export interface StockItemInput {
  product_name: string
  unit: string
  company: string
  quantity: number
  value?: number | null
  batch_number?: string | null
}

export interface StockItemRecord {
  id: string
  clinic_id: string
  product_name: string
  unit: string
  company: string
  quantity: number
  value: number | null
  batch_number: string | null
  source_report: string
  created_at: string
  updated_at: string
}

export interface StockImportSummary {
  total_records: number
  successful: number
  skipped: number
  failed: number
  total_quantity: number
  total_value: number
  errors: string[]
}

export interface StockSummaryRecord {
  total_products: number
  total_quantity: number
  total_value: number
}

export async function importInventoryStock(
  clinicId: string,
  items: StockItemInput[],
  overwrite = false,
  sourceReport?: string,
): Promise<StockImportSummary> {
  if (isTauriDesktop()) {
    const result = await invokeTauri<StockImportSummary>(
      "import_inventory_stock",
      {
        clinicId,
        items,
        overwrite,
        sourceReport: sourceReport || null,
      },
    )
    if (result) return result
  }

  // Safe Web / Mock fallback for tests and development
  let successful = 0
  let skipped = 0
  let failed = 0
  let total_quantity = 0
  let total_value = 0
  const errors: string[] = []

  const storageKey = `cliniqo-inventory-${clinicId}`
  const existing: StockItemRecord[] = JSON.parse(
    (typeof window !== "undefined" &&
      window.localStorage?.getItem(storageKey)) ||
      "[]",
  )

  for (const item of items) {
    if (!item.product_name || !item.product_name.trim()) {
      failed++
      errors.push("Skipped item with empty product name")
      continue
    }
    if (item.quantity < 0) {
      failed++
      errors.push(`Product '${item.product_name}' has negative quantity`)
      continue
    }

    const idx = existing.findIndex(
      (e) =>
        e.product_name.trim().toLowerCase() ===
          item.product_name.trim().toLowerCase() &&
        e.unit.trim().toLowerCase() === item.unit.trim().toLowerCase() &&
        e.company.trim().toLowerCase() === item.company.trim().toLowerCase(),
    )

    if (idx >= 0) {
      if (!overwrite) {
        skipped++
      } else {
        existing[idx].quantity = item.quantity
        existing[idx].value = item.value ?? null
        existing[idx].batch_number =
          item.batch_number ?? existing[idx].batch_number
        existing[idx].source_report =
          sourceReport || existing[idx].source_report
        existing[idx].updated_at = new Date().toISOString()
        successful++
        total_quantity += item.quantity
        if (item.value != null) total_value += item.value
      }
    } else {
      existing.push({
        id: `mock-inv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        clinic_id: clinicId,
        product_name: item.product_name.trim(),
        unit: item.unit.trim(),
        company: item.company.trim(),
        quantity: item.quantity,
        value: item.value ?? null,
        batch_number: item.batch_number ?? null,
        source_report: sourceReport || "STOCK REPORT (18-10-26)",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      successful++
      total_quantity += item.quantity
      if (item.value != null) total_value += item.value
    }
  }

  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.setItem(storageKey, JSON.stringify(existing))
  }

  return {
    total_records: successful + skipped + failed,
    successful,
    skipped,
    failed,
    total_quantity,
    total_value,
    errors,
  }
}

export async function getInventoryStock(
  clinicId: string,
  query?: string,
): Promise<StockItemRecord[]> {
  if (isTauriDesktop()) {
    const result = await invokeTauri<StockItemRecord[]>("get_inventory_stock", {
      clinicId,
      query: query || null,
    })
    if (result) return result
  }

  const storageKey = `cliniqo-inventory-${clinicId}`
  const list: StockItemRecord[] = JSON.parse(
    (typeof window !== "undefined" &&
      window.localStorage?.getItem(storageKey)) ||
      "[]",
  )
  if (!query || !query.trim()) return list
  const q = query.trim().toLowerCase()
  return list.filter(
    (item) =>
      item.product_name.toLowerCase().includes(q) ||
      item.company.toLowerCase().includes(q) ||
      item.unit.toLowerCase().includes(q),
  )
}

export async function getInventoryStockSummary(
  clinicId: string,
): Promise<StockSummaryRecord> {
  if (isTauriDesktop()) {
    const result = await invokeTauri<StockSummaryRecord>(
      "get_inventory_stock_summary",
      { clinicId },
    )
    if (result) return result
  }

  const storageKey = `cliniqo-inventory-${clinicId}`
  const list: StockItemRecord[] = JSON.parse(
    (typeof window !== "undefined" &&
      window.localStorage?.getItem(storageKey)) ||
      "[]",
  )
  const total_quantity = list.reduce(
    (sum, item) => sum + (item.quantity || 0),
    0,
  )
  const total_value = list.reduce((sum, item) => sum + (item.value || 0), 0)
  return {
    total_products: list.length,
    total_quantity,
    total_value,
  }
}

export interface LocalCatalogueCacheRecord {
  id: string
  item_type: string
  name: string
  brand_name?: string | null
  generic_name?: string | null
  product_name?: string | null
  dosage_form?: string | null
  route?: string | null
  active_ingredients_json?: string | null
  strengths_json: string
  raw_strength_summary: string
  is_combination: boolean
  is_verified: boolean
  source_provenance: string
  cached_at: string
}

export async function searchLocalCatalogueCache(
  query: string,
  limit = 20,
  formulation?: string,
  clinicId?: string | null,
): Promise<CatalogueItem[]> {
  const result = await invokeTauri<LocalCatalogueCacheRecord[]>(
    "search_catalogue_cache",
    {
      query,
      limit,
      formulation: formulation || null,
      clinicId: clinicId || null,
    },
  )
  if (!result) return []
  return result.map((r) => {
    let parsedStrengths = []
    try {
      parsedStrengths = JSON.parse(r.strengths_json)
    } catch {
      // ignore
    }
    let extraMeta: { releaseType?: string; manufacturer?: string } = {}
    if (r.active_ingredients_json) {
      try {
        extraMeta = JSON.parse(r.active_ingredients_json)
      } catch {
        // ignore
      }
    }
    return {
      id: r.id,
      sourceIdentifier: r.id,
      type: r.item_type as "BRAND" | "GENERIC",
      name: r.name,
      brandName: r.brand_name || undefined,
      genericName: r.generic_name || undefined,
      productName: r.product_name || undefined,
      dosageForm: r.dosage_form || undefined,
      route: r.route || undefined,
      strengths: parsedStrengths,
      rawStrengthSummary: r.raw_strength_summary,
      releaseType: extraMeta.releaseType,
      manufacturer: extraMeta.manufacturer,
      isCombination: r.is_combination,
      isStrengthVerified: r.is_verified,
      sourceProvenance: r.source_provenance,
      cachedAt: r.cached_at,
    }
  })
}

export async function getLocalCatalogueStrengthsCache(
  medicineName: string,
  formulation?: string,
  clinicId?: string | null,
): Promise<string[]> {
  const result = await invokeTauri<string[]>("get_catalogue_strengths_cache", {
    medicineName,
    formulation: formulation || null,
    clinicId: clinicId || null,
  })
  return result || []
}

export async function saveCatalogueCacheItems(
  items: CatalogueItem[],
): Promise<number> {
  const payload = items.map((it) => ({
    id: it.id || it.sourceIdentifier,
    item_type: it.type,
    name: it.name,
    brand_name: it.brandName || null,
    generic_name: it.genericName || null,
    product_name: it.productName || null,
    dosage_form: it.dosageForm || null,
    route: it.route || null,
    active_ingredients_json:
      it.releaseType || it.manufacturer
        ? JSON.stringify({
            releaseType: it.releaseType,
            manufacturer: it.manufacturer,
          })
        : null,
    strengths_json: JSON.stringify(it.strengths || []),
    raw_strength_summary: it.rawStrengthSummary || "",
    is_combination: Boolean(it.isCombination),
    is_verified: Boolean(it.isStrengthVerified),
    source_provenance: it.sourceProvenance || "CLINICAL_LIBRARY",
  }))
  const result = await invokeTauri<number>("save_catalogue_cache", {
    items: payload,
  })
  return result ?? 0
}

export async function seedCatalogueCache(): Promise<number> {
  if (!isTauriDesktop()) return 0
  try {
    const result = await invokeTauri<number>("seed_catalogue_cache")
    return result ?? 0
  } catch {
    return 0
  }
}

export function mapStockUnitToFormulation(unit?: string | null): string {
  const u = (unit || "").trim().toUpperCase()
  if (!u) return ""
  if (u.includes("TAB")) return "Tablet"
  if (u.includes("CAP")) return "Capsule"
  if (u.includes("SYP")) return "Syrup"
  if (u.includes("GEL") || u.includes("JELLY")) return "Gel"
  if (
    u.includes("INJ") ||
    u.includes("AMP") ||
    u.includes("VIAL") ||
    u.includes("VAIL") ||
    u.includes("IV")
  )
    return "Injection"
  if (u.includes("CREAM")) return "Cream"
  if (u.includes("LOTION")) return "Lotion"
  if (u.includes("EYE DROP") || u.includes("OPHTH")) return "Eye Drops"
  if (u.includes("EAR DROP") || u.includes("OTIC")) return "Ear Drops"
  if (u.includes("DROP")) return "Drops"
  if (u.includes("POW")) return "Powder"
  if (u.includes("MOUTHWASH") || u.includes("GARGLE")) return "Mouthwash"
  if (u.includes("SUPP")) return "Suppository"
  if (u.includes("SPRAY")) return "Spray"
  if (u.includes("SOLUTION")) return "Solution"
  if (u.includes("OINT") || u.includes("PASTE")) return "Ointment"
  if (u.includes("RESP") || u.includes("INHAL")) return "Inhaler"
  if (u.includes("SUSP")) return "Suspension"
  return unit || ""
}

export function searchBundledStockReport(
  query: string,
  limit = 20,
  formulation?: string,
): CatalogueItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const normForm = formulation ? formulation.trim().toLowerCase() : null

  const results: CatalogueItem[] = []
  for (const item of stockReportData as Array<{
    product_name: string
    unit: string
    company: string
    quantity: number
    value: number
  }>) {
    const prod = (item.product_name || "").toLowerCase()
    const comp = (item.company || "").toLowerCase()
    if (!prod.includes(q) && !comp.includes(q)) {
      continue
    }

    const mappedForm = mapStockUnitToFormulation(item.unit)
    if (normForm && mappedForm && mappedForm.toLowerCase() !== normForm) {
      // If specific formulation requested, keep matching if product/company explicitly matched
    }

    results.push({
      id: `stock_${item.product_name.replace(/\s+/g, "_")}`,
      sourceIdentifier: `stock_${item.product_name}`,
      type: "BRAND",
      name: `${item.product_name} (Stock: ${item.quantity} ${item.unit})`,
      brandName: item.product_name,
      genericName: item.company,
      productName: item.product_name,
      dosageForm: mappedForm || item.unit,
      strengths: [],
      rawStrengthSummary: item.unit,
      manufacturer: item.company,
      isCombination: false,
      isStrengthVerified: true,
      sourceProvenance: "LOCAL_INVENTORY",
      cachedAt: new Date().toISOString(),
    })

    if (results.length >= limit) break
  }
  return results
}

export async function searchCatalogue(
  query: string,
  token?: string,
  limit = 20,
  formulation?: string,
  releaseType?: string,
): Promise<CatalogueSearchResult> {
  const isDesktop = isTauriDesktop()

  // In desktop mode, SQLite cache is high-speed, local, encrypted, and offline-first
  if (isDesktop) {
    try {
      const localItems = await searchLocalCatalogueCache(
        query,
        limit,
        formulation,
      )
      if (localItems && localItems.length > 0) {
        return {
          items: localItems,
          total: localItems.length,
          page: 1,
          limit,
          totalPages: Math.ceil(localItems.length / limit) || 1,
          attribution:
            "Cliniqo Clinical Formulary & Stock — Local Offline Cache",
          isOfflineCache: true,
        }
      }
    } catch {
      // Local cache query failed, fallback to bundled stock dataset
    }
  }

  // Online search when valid token is provided (web mode or desktop cache miss)
  const backendUrl = getBackendUrl()
  const validToken =
    token && !token.startsWith("doc_") && token.length > 20 ? token : undefined
  if (validToken && typeof navigator !== "undefined" && navigator.onLine) {
    try {
      const url = new URL(`${backendUrl}/catalogue/search`)
      url.searchParams.set("q", query)
      url.searchParams.set("limit", String(limit))
      if (formulation) url.searchParams.set("formulation", formulation)
      if (releaseType) url.searchParams.set("releaseType", releaseType)

      const resp = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${validToken}`,
          "Content-Type": "application/json",
        },
      })
      if (resp.ok) {
        const data = await resp.json()
        if (data.items && data.items.length > 0) {
          if (isDesktop) {
            saveCatalogueCacheItems(data.items).catch(() => {})
          }
          return {
            ...data,
            isOfflineCache: false,
          }
        }
      }
    } catch {
      // Network failure, fallback to offline search
    }
  }

  // Fallback: search bundled pharmacy stock report (1,793 records)
  const stockItems = searchBundledStockReport(query, limit, formulation)
  return {
    items: stockItems,
    total: stockItems.length,
    page: 1,
    limit,
    totalPages: Math.ceil(stockItems.length / limit) || 1,
    attribution: "Cliniqo Pharmacy Stock Report (18-10-26)",
    isOfflineCache: stockItems.length > 0,
  }
}

export async function getCatalogueStrengths(
  medicineName: string,
  token?: string,
  formulation?: string,
): Promise<{
  strengths: string[]
  isSingleMatch: boolean
  isOfflineCache?: boolean
}> {
  const isDesktop = isTauriDesktop()

  if (isDesktop) {
    try {
      const localStrengths = await getLocalCatalogueStrengthsCache(
        medicineName,
        formulation,
      )
      return {
        strengths: localStrengths || [],
        isSingleMatch: (localStrengths?.length || 0) === 1,
        isOfflineCache: true,
      }
    } catch {
      return {
        strengths: [],
        isSingleMatch: false,
        isOfflineCache: true,
      }
    }
  }

  const backendUrl = getBackendUrl()
  const validToken =
    token && !token.startsWith("doc_") && token.length > 20 ? token : undefined
  if (validToken && typeof navigator !== "undefined" && navigator.onLine) {
    try {
      const url = new URL(`${backendUrl}/catalogue/strengths`)
      url.searchParams.set("name", medicineName)
      if (formulation) url.searchParams.set("formulation", formulation)

      const resp = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${validToken}`,
          "Content-Type": "application/json",
        },
      })
      if (resp.ok) {
        const data = await resp.json()
        return {
          ...data,
          isOfflineCache: false,
        }
      }
    } catch {
      // Fallback
    }
  }

  const localStrengths = await getLocalCatalogueStrengthsCache(
    medicineName,
    formulation,
  )
  return {
    strengths: localStrengths,
    isSingleMatch: localStrengths.length === 1,
    isOfflineCache: isDesktop && localStrengths.length > 0,
  }
}

export interface CatalogueCacheStats {
  totalItems: number
  brandCount: number
  genericCount: number
  verifiedCount: number
}

export interface CatalogueSyncStatus {
  status: "IDLE" | "SYNCING" | "COMPLETED" | "FAILED"
  downloadedCount: number
  totalCount: number
  lastCursor: string | null
  lastSyncedAt: string | null
  error: string | null
  isReady: boolean
}

export async function getCatalogueSyncStatus(): Promise<CatalogueSyncStatus | null> {
  if (!isTauriDesktop()) return null
  try {
    return await invokeTauri<CatalogueSyncStatus>("get_catalogue_sync_status")
  } catch {
    return null
  }
}

export async function startCatalogueSync(): Promise<CatalogueSyncStatus | null> {
  if (!isTauriDesktop()) return null
  try {
    const status = await getCatalogueSyncStatus()
    if (status && status.isReady && status.downloadedCount >= 104367) {
      return status
    }
    return await invokeTauri<CatalogueSyncStatus>("start_catalogue_sync")
  } catch {
    return null
  }
}

export async function getCatalogueCacheStats(): Promise<CatalogueCacheStats | null> {
  return invokeTauri<CatalogueCacheStats>("get_catalogue_cache_stats")
}

export async function syncCatalogueIncremental(
  token: string,
  onProgress?: (synced: number, total: number) => void,
): Promise<{ totalSynced: number }> {
  const backendUrl = getBackendUrl()
  let cursor: string | undefined = undefined
  let totalSynced = 0
  let isDone = false

  while (!isDone) {
    const url = new URL(`${backendUrl}/catalogue/feed`)
    url.searchParams.set("limit", "100")
    if (cursor) url.searchParams.set("cursor", cursor)

    const resp = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    })
    if (!resp.ok) break

    const data = await resp.json()
    if (!data.items || data.items.length === 0) break

    await saveCatalogueCacheItems(data.items)
    totalSynced += data.items.length
    if (onProgress) onProgress(totalSynced, data.total || 0)

    if (!data.nextCursor || data.items.length < 100) {
      isDone = true
    } else {
      cursor = data.nextCursor
    }
  }

  return { totalSynced }
}

export interface ClinicOwnerDoctor {
  clinic_id: string
  doctor_id?: string | null
  full_name: string
  qualification?: string | null
  registration_number?: string | null
  updated_at?: string | null
}

export interface ClinicProfile {
  clinic_id: string
  name: string
  slug: string
  phone: string
  email: string
  street: string
  city: string
  state: string
  postal_code: string
  country: string
  location_link: string
  owner_doctor_id?: string | null
  owner_doctor_name?: string | null
  owner_doctor_qualification?: string | null
  owner_doctor_registration_number?: string | null
  updated_at?: string | null
}

function getLocalStorageSafely(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage
    }
    if (
      typeof globalThis !== "undefined" &&
      (globalThis as { localStorage?: Storage }).localStorage
    ) {
      return (globalThis as { localStorage?: Storage }).localStorage || null
    }
  } catch {}
  return null
}

function mergeClinicOwnerFields(
  profile: ClinicProfile | null,
  clinicId: string,
): ClinicProfile | null {
  if (!profile) return null
  if (profile.owner_doctor_name?.trim()) return profile
  const storedOwner = getStoredClinicOwnerDoctor(clinicId)
  if (!storedOwner?.full_name?.trim()) return profile
  return {
    ...profile,
    owner_doctor_id: profile.owner_doctor_id || storedOwner.doctor_id || null,
    owner_doctor_name: storedOwner.full_name.trim(),
    owner_doctor_qualification:
      profile.owner_doctor_qualification || storedOwner.qualification || null,
    owner_doctor_registration_number:
      profile.owner_doctor_registration_number ||
      storedOwner.registration_number ||
      null,
  }
}

export function getStoredClinicOwnerDoctor(
  clinicId?: string | null,
): ClinicOwnerDoctor | null {
  const normalizedClinicId = clinicId?.trim()
  if (!normalizedClinicId) return null
  const storage = getLocalStorageSafely()
  if (!storage) return null

  try {
    const profileRaw = storage.getItem(
      `cliniqo_clinic_profile_${normalizedClinicId}`,
    )
    if (profileRaw) {
      const parsedClinic = JSON.parse(profileRaw) as Partial<ClinicProfile>
      if (parsedClinic?.owner_doctor_name?.trim()) {
        return {
          clinic_id: normalizedClinicId,
          doctor_id: parsedClinic.owner_doctor_id || null,
          full_name: parsedClinic.owner_doctor_name.trim(),
          qualification: parsedClinic.owner_doctor_qualification || null,
          registration_number:
            parsedClinic.owner_doctor_registration_number || null,
          updated_at: parsedClinic.updated_at || null,
        }
      }
    }

    const ownerRaw = storage.getItem(
      `cliniqo_clinic_owner_${normalizedClinicId}`,
    )
    if (ownerRaw) {
      const parsedOwner = JSON.parse(ownerRaw) as Partial<ClinicOwnerDoctor>
      if (parsedOwner?.full_name?.trim()) {
        return {
          clinic_id: normalizedClinicId,
          doctor_id: parsedOwner.doctor_id || null,
          full_name: parsedOwner.full_name.trim(),
          qualification: parsedOwner.qualification || null,
          registration_number: parsedOwner.registration_number || null,
          updated_at: parsedOwner.updated_at || null,
        }
      }
    }

    if (profileRaw) {
      const parsedClinic = JSON.parse(profileRaw) as Partial<ClinicProfile>
      const ownerDocId = parsedClinic?.owner_doctor_id?.trim()
      if (ownerDocId) {
        const docRaw = storage.getItem(`cliniqo_doctor_profile_${ownerDocId}`)
        if (docRaw) {
          const parsedDoc = JSON.parse(docRaw) as Partial<DoctorProfile>
          if (parsedDoc?.full_name?.trim()) {
            return {
              clinic_id: normalizedClinicId,
              doctor_id: parsedDoc.doctor_id || ownerDocId,
              full_name: parsedDoc.full_name.trim(),
              qualification: parsedDoc.qualification || null,
              registration_number: parsedDoc.registration_number || null,
              updated_at: parsedDoc.updated_at || null,
            }
          }
        }
      }
    }
  } catch {}
  return null
}

export function saveClinicOwnerDoctor(
  clinicId: string,
  owner: Omit<ClinicOwnerDoctor, "clinic_id" | "updated_at">,
): ClinicOwnerDoctor | null {
  const normalizedClinicId = clinicId.trim()
  const fullName = owner.full_name.trim()
  if (!normalizedClinicId || !fullName) return null

  const saved: ClinicOwnerDoctor = {
    clinic_id: normalizedClinicId,
    doctor_id: owner.doctor_id?.trim() || null,
    full_name: fullName,
    qualification: owner.qualification?.trim() || null,
    registration_number: owner.registration_number?.trim() || null,
    updated_at: new Date().toISOString(),
  }

  const storage = getLocalStorageSafely()
  if (storage) {
    try {
      storage.setItem(
        `cliniqo_clinic_owner_${normalizedClinicId}`,
        JSON.stringify(saved),
      )
      const clinicRaw = storage.getItem(
        `cliniqo_clinic_profile_${normalizedClinicId}`,
      )
      if (clinicRaw) {
        const parsedClinic = JSON.parse(clinicRaw) as ClinicProfile
        storage.setItem(
          `cliniqo_clinic_profile_${normalizedClinicId}`,
          JSON.stringify({
            ...parsedClinic,
            owner_doctor_id:
              saved.doctor_id || parsedClinic.owner_doctor_id || null,
            owner_doctor_name: saved.full_name,
            owner_doctor_qualification:
              saved.qualification ??
              parsedClinic.owner_doctor_qualification ??
              null,
            owner_doctor_registration_number:
              saved.registration_number ??
              parsedClinic.owner_doctor_registration_number ??
              null,
          }),
        )
      }
    } catch {}
  }

  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent("cliniqo:profile-updated", {
          detail: { type: "clinic-owner", profile: saved },
        }),
      )
    } catch {}
  }

  return saved
}

export function getStoredClinicProfile(
  clinicId?: string | null,
): ClinicProfile | null {
  const normalizedClinicId = clinicId?.trim()
  if (!normalizedClinicId) return null
  const storage = getLocalStorageSafely()
  if (!storage) return null
  try {
    const raw = storage.getItem(`cliniqo_clinic_profile_${normalizedClinicId}`)
    if (raw) {
      return mergeClinicOwnerFields(JSON.parse(raw), normalizedClinicId)
    }
  } catch {}
  return null
}

export async function getClinicProfile(
  clinicId: string,
): Promise<ClinicProfile | null> {
  if (!clinicId) return null
  if (isTauriDesktop()) {
    try {
      const profile = await invokeTauri<ClinicProfile | null>(
        "get_clinic_profile",
        {
          clinicId,
        },
      )
      return mergeClinicOwnerFields(profile, clinicId)
    } catch (e) {
      console.warn("Failed to retrieve clinic profile from desktop SQLite:", e)
      return null
    }
  }

  try {
    const storage = getLocalStorageSafely()
    if (storage) {
      const raw = storage.getItem(`cliniqo_clinic_profile_${clinicId}`)
      if (raw) return mergeClinicOwnerFields(JSON.parse(raw), clinicId)
    }
  } catch {}
  return null
}

export async function saveClinicProfile(
  args: Omit<ClinicProfile, "updated_at">,
): Promise<ClinicProfile | null> {
  const storage = getLocalStorageSafely()
  const existingOwner =
    args.owner_doctor_name === undefined
      ? getStoredClinicOwnerDoctor(args.clinic_id)
      : null

  const normalizedOwnerName =
    args.owner_doctor_name !== undefined
      ? args.owner_doctor_name?.trim() || null
      : existingOwner?.full_name || null

  const payload: Omit<ClinicProfile, "updated_at"> = {
    ...args,
    owner_doctor_id:
      args.owner_doctor_id !== undefined
        ? args.owner_doctor_id
        : existingOwner?.doctor_id || null,
    owner_doctor_name: normalizedOwnerName,
    owner_doctor_qualification:
      args.owner_doctor_qualification !== undefined
        ? args.owner_doctor_qualification
        : existingOwner?.qualification || null,
    owner_doctor_registration_number:
      args.owner_doctor_registration_number !== undefined
        ? args.owner_doctor_registration_number
        : existingOwner?.registration_number || null,
  }

  let saved: ClinicProfile | null = null
  if (isTauriDesktop()) {
    try {
      saved = await invokeTauri<ClinicProfile>("save_clinic_profile", {
        args: payload,
      })
      if (saved) {
        saved = {
          ...saved,
          owner_doctor_id: payload.owner_doctor_id ?? saved.owner_doctor_id ?? null,
          owner_doctor_name:
            payload.owner_doctor_name ?? saved.owner_doctor_name ?? null,
          owner_doctor_qualification:
            payload.owner_doctor_qualification ??
            saved.owner_doctor_qualification ??
            null,
          owner_doctor_registration_number:
            payload.owner_doctor_registration_number ??
            saved.owner_doctor_registration_number ??
            null,
        }
      }
    } catch (e) {
      console.warn("Failed to persist clinic profile to desktop SQLite:", e)
      return null
    }
  } else {
    saved = {
      ...payload,
      updated_at: new Date().toISOString(),
    }
    try {
      if (storage) {
        storage.setItem(
          `cliniqo_clinic_profile_${args.clinic_id}`,
          JSON.stringify(saved),
        )
      }
    } catch {}
  }

  if (saved && args.owner_doctor_name !== undefined) {
    if (normalizedOwnerName) {
      saveClinicOwnerDoctor(args.clinic_id, {
        doctor_id: payload.owner_doctor_id || null,
        full_name: normalizedOwnerName,
        qualification: payload.owner_doctor_qualification || null,
        registration_number: payload.owner_doctor_registration_number || null,
      })
    } else if (storage && args.clinic_id) {
      try {
        storage.removeItem(`cliniqo_clinic_owner_${args.clinic_id}`)
      } catch {}
    }
  }

  if (saved && typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent("cliniqo:profile-updated", {
          detail: { type: "clinic", profile: saved },
        }),
      )
    } catch {}
  }

  return saved
}

export async function resolveClinicOwnerDoctor(
  clinicId?: string | null,
  desktopSession?: DesktopSessionContext | null,
): Promise<ClinicOwnerDoctor | null> {
  const normalizedClinicId = clinicId?.trim() || desktopSession?.clinic_id?.trim() || ""
  const clinicProfile = normalizedClinicId
    ? await getClinicProfile(normalizedClinicId)
    : null

  if (clinicProfile?.owner_doctor_name?.trim()) {
    let qualification = clinicProfile.owner_doctor_qualification || null
    let registrationNumber =
      clinicProfile.owner_doctor_registration_number || null
    if (
      clinicProfile.owner_doctor_id?.trim() &&
      (!qualification || !registrationNumber)
    ) {
      const ownerProfile = await getDoctorProfile(
        clinicProfile.owner_doctor_id.trim(),
      )
      if (ownerProfile) {
        qualification = qualification || ownerProfile.qualification || null
        registrationNumber =
          registrationNumber || ownerProfile.registration_number || null
      }
    }
    return {
      clinic_id: normalizedClinicId,
      doctor_id: clinicProfile.owner_doctor_id || null,
      full_name: clinicProfile.owner_doctor_name.trim(),
      qualification,
      registration_number: registrationNumber,
      updated_at: clinicProfile.updated_at || null,
    }
  }

  if (clinicProfile?.owner_doctor_id?.trim()) {
    const ownerProfile = await getDoctorProfile(
      clinicProfile.owner_doctor_id.trim(),
    )
    if (ownerProfile?.full_name?.trim()) {
      return (
        saveClinicOwnerDoctor(normalizedClinicId, {
          doctor_id: ownerProfile.doctor_id,
          full_name: ownerProfile.full_name.trim(),
          qualification: ownerProfile.qualification || null,
          registration_number: ownerProfile.registration_number || null,
        }) || {
          clinic_id: normalizedClinicId,
          doctor_id: ownerProfile.doctor_id,
          full_name: ownerProfile.full_name.trim(),
          qualification: ownerProfile.qualification || null,
          registration_number: ownerProfile.registration_number || null,
        }
      )
    }
  }

  const stored = getStoredClinicOwnerDoctor(normalizedClinicId)
  if (stored?.full_name?.trim()) {
    return stored
  }

  const isOwnerSession =
    !desktopSession?.role || desktopSession.role.toUpperCase() === "OWNER"
  if (isOwnerSession && desktopSession?.doctor_id) {
    const doc = await getDoctorProfile(desktopSession.doctor_id)
    const ownerName =
      doc?.full_name?.trim() || desktopSession.doctor_name?.trim() || ""
    if (ownerName) {
      if (normalizedClinicId) {
        saveClinicOwnerDoctor(normalizedClinicId, {
          doctor_id: doc?.doctor_id || desktopSession.doctor_id,
          full_name: ownerName,
          qualification: doc?.qualification || null,
          registration_number: doc?.registration_number || null,
        })
      }
      return {
        clinic_id: normalizedClinicId,
        doctor_id: doc?.doctor_id || desktopSession.doctor_id,
        full_name: ownerName,
        qualification: doc?.qualification || null,
        registration_number: doc?.registration_number || null,
      }
    }
  }

  return null
}

export interface CoDoctorEntry {
  id?: string
  name: string
  qualification: string
}

export interface DoctorProfile {
  doctor_id: string
  full_name: string
  email: string
  phone: string
  qualification: string
  registration_number: string
  gender: string
  co_doctor_name?: string | null
  co_doctor_qualification?: string | null
  co_doctor_registration_number?: string | null
  co_doctors?: CoDoctorEntry[] | null
  co_doctors_json?: string | null
  updated_at?: string | null
}

function normalizeDoctorProfile(profile: DoctorProfile | null): DoctorProfile | null {
  if (!profile) return null
  if (!profile.co_doctors && profile.co_doctors_json) {
    try {
      const parsed = JSON.parse(profile.co_doctors_json)
      if (Array.isArray(parsed)) {
        profile.co_doctors = parsed
      }
    } catch {}
  }
  if ((!profile.co_doctors || profile.co_doctors.length === 0) && profile.co_doctor_name?.trim()) {
    profile.co_doctors = [
      {
        name: profile.co_doctor_name.trim(),
        qualification: profile.co_doctor_qualification?.trim() || "",
      },
    ]
  }
  return profile
}

export async function getDoctorProfile(
  doctorId?: string,
): Promise<DoctorProfile | null> {
  if (isTauriDesktop()) {
    try {
      const res = await invokeTauri<DoctorProfile | null>("get_doctor_profile", {
        doctorId: doctorId || null,
      })
      return normalizeDoctorProfile(res)
    } catch (e) {
      console.warn("Failed to retrieve doctor profile from desktop SQLite:", e)
      return null
    }
  }

  try {
    const storage =
      typeof window !== "undefined" && window.localStorage
        ? window.localStorage
        : typeof globalThis !== "undefined" && (globalThis as any).localStorage
          ? (globalThis as any).localStorage
          : null
    if (storage) {
      const raw = storage.getItem(
        `cliniqo_doctor_profile_${doctorId || "default"}`,
      )
      if (raw) return normalizeDoctorProfile(JSON.parse(raw))
    }
  } catch {}
  return null
}

export async function saveDoctorProfile(
  args: Omit<DoctorProfile, "updated_at">,
): Promise<DoctorProfile | null> {
  if (args.co_doctors && !args.co_doctors_json) {
    args = {
      ...args,
      co_doctors_json: JSON.stringify(args.co_doctors),
    }
  }

  let saved: DoctorProfile | null = null
  if (isTauriDesktop()) {
    try {
      saved = await invokeTauri<DoctorProfile>("save_doctor_profile", { args })
      saved = normalizeDoctorProfile(saved)
    } catch (e) {
      console.warn("Failed to persist doctor profile to desktop SQLite:", e)
      return null
    }
  } else {
    saved = normalizeDoctorProfile({
      ...args,
      updated_at: new Date().toISOString(),
    })
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(
          `cliniqo_doctor_profile_${args.doctor_id || "default"}`,
          JSON.stringify(saved),
        )
      }
    } catch {}
  }

  if (saved && typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent("cliniqo:profile-updated", {
          detail: { type: "doctor", profile: saved },
        }),
      )
    } catch {}
  }

  return saved
}

// ==========================================
// CLINICAL LIBRARY & EXCEL IMPORT BRIDGE
// ==========================================

export interface ClinicalImportItemInput {
  name: string
  generic_name?: string
  brand_name?: string
  composition?: string
  strength: string
  formulation: string
  dosage_form?: string
  route?: string
  manufacturer?: string
  category?: string
  pack_size?: string
  mrp?: number
  storage_instructions?: string
  default_dosage?: string
  default_frequency?: string
  default_duration?: string
  default_instructions?: string
}

export interface ClinicalImportBatchInput {
  clinic_id: string
  doctor_id?: string
  file_name: string
  items: ClinicalImportItemInput[]
  total_rows: number
  invalid_rows: number
  allow_update?: boolean
}

export interface ClinicalImportSummary {
  batch_id: string
  file_name: string
  total_rows: number
  valid_rows: number
  invalid_rows: number
  imported_rows: number
  skipped_rows: number
  status: string
  created_at: string
}

export interface ClinicalImportBatchRecord {
  id: string
  clinic_id: string
  doctor_id?: string
  file_name: string
  total_rows: number
  valid_rows: number
  invalid_rows: number
  imported_rows: number
  skipped_rows: number
  status: string
  created_at: string
  rolled_back_at?: string
}

export interface ClinicalMedicineRecord {
  id: string
  server_id?: string
  clinic_id: string
  batch_id?: string
  name: string
  generic_name?: string
  brand_name?: string
  composition?: string
  strength: string
  formulation: string
  dosage_form?: string
  route?: string
  manufacturer?: string
  category?: string
  pack_size?: string
  mrp?: number
  storage_instructions?: string
  default_dosage?: string
  default_frequency?: string
  default_duration?: string
  default_instructions?: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface SaveClinicalMedicineArgs {
  id?: string
  clinic_id: string
  name: string
  generic_name?: string
  brand_name?: string
  composition?: string
  strength: string
  formulation: string
  dosage_form?: string
  route?: string
  manufacturer?: string
  category?: string
  pack_size?: string
  mrp?: number
  storage_instructions?: string
  default_dosage?: string
  default_frequency?: string
  default_duration?: string
  default_instructions?: string
}

export async function importClinicalLibrary(
  batch: ClinicalImportBatchInput,
): Promise<ClinicalImportSummary> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<ClinicalImportSummary>(
      "import_clinical_library",
      {
        clinicId: batch.clinic_id,
        batch,
      },
    )
    if (res) return res
  }

  // Web fallback: localStorage simulation
  const batchId = `batch_${Date.now()}`
  const now = new Date().toISOString()
  const storageKey = `cliniqo_clinical_library_${batch.clinic_id}`
  const batchKey = `cliniqo_clinical_batches_${batch.clinic_id}`

  const existingRaw = localStorage.getItem(storageKey)
  const existing: ClinicalMedicineRecord[] = existingRaw
    ? JSON.parse(existingRaw)
    : []

  let importedRows = 0
  let skippedRows = 0

  for (const item of batch.items) {
    const isDup = existing.some(
      (e) =>
        e.is_active &&
        e.name.toLowerCase().trim() === item.name.toLowerCase().trim() &&
        e.formulation.toLowerCase().trim() ===
          item.formulation.toLowerCase().trim() &&
        e.strength.toLowerCase().trim() === item.strength.toLowerCase().trim(),
    )
    if (isDup && !batch.allow_update) {
      skippedRows++
    } else {
      importedRows++
      existing.push({
        id: `med_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        clinic_id: batch.clinic_id,
        batch_id: batchId,
        name: item.name,
        generic_name: item.generic_name,
        brand_name: item.brand_name,
        composition: item.composition,
        strength: item.strength,
        formulation: item.formulation,
        dosage_form: item.dosage_form,
        route: item.route,
        manufacturer: item.manufacturer,
        category: item.category,
        pack_size: item.pack_size,
        mrp: item.mrp,
        storage_instructions: item.storage_instructions,
        default_dosage: item.default_dosage,
        default_frequency: item.default_frequency,
        default_duration: item.default_duration,
        default_instructions: item.default_instructions,
        is_active: true,
        created_at: now,
        updated_at: now,
      })
    }
  }

  localStorage.setItem(storageKey, JSON.stringify(existing))

  const batchesRaw = localStorage.getItem(batchKey)
  const batches: ClinicalImportBatchRecord[] = batchesRaw
    ? JSON.parse(batchesRaw)
    : []
  const batchRecord: ClinicalImportBatchRecord = {
    id: batchId,
    clinic_id: batch.clinic_id,
    doctor_id: batch.doctor_id,
    file_name: batch.file_name,
    total_rows: batch.total_rows,
    valid_rows: batch.items.length,
    invalid_rows: batch.invalid_rows,
    imported_rows: importedRows,
    skipped_rows: skippedRows,
    status: "COMPLETED",
    created_at: now,
  }
  batches.unshift(batchRecord)
  localStorage.setItem(batchKey, JSON.stringify(batches))

  return {
    batch_id: batchId,
    file_name: batch.file_name,
    total_rows: batch.total_rows,
    valid_rows: batch.items.length,
    invalid_rows: batch.invalid_rows,
    imported_rows: importedRows,
    skipped_rows: skippedRows,
    status: "COMPLETED",
    created_at: now,
  }
}

export async function rollbackClinicalLibraryBatch(
  clinicId: string,
  batchId: string,
): Promise<number> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<number>("rollback_clinical_library_batch", {
      clinicId,
      batchId,
    })
    if (res !== null && res !== undefined) return res
  }

  const storageKey = `cliniqo_clinical_library_${clinicId}`
  const batchKey = `cliniqo_clinical_batches_${clinicId}`

  const existingRaw = localStorage.getItem(storageKey)
  let count = 0
  if (existingRaw) {
    const items: ClinicalMedicineRecord[] = JSON.parse(existingRaw)
    for (const item of items) {
      if (item.batch_id === batchId && item.is_active) {
        item.is_active = false
        count++
      }
    }
    localStorage.setItem(storageKey, JSON.stringify(items))
  }

  const batchesRaw = localStorage.getItem(batchKey)
  if (batchesRaw) {
    const batches: ClinicalImportBatchRecord[] = JSON.parse(batchesRaw)
    const b = batches.find((x) => x.id === batchId)
    if (b) {
      b.status = "ROLLED_BACK"
      b.rolled_back_at = new Date().toISOString()
      localStorage.setItem(batchKey, JSON.stringify(batches))
    }
  }

  return count
}

export async function getClinicalLibraryItems(
  clinicId: string,
  query?: string,
  limit = 50,
  offset = 0,
): Promise<ClinicalMedicineRecord[]> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<ClinicalMedicineRecord[]>(
      "get_clinical_library_items",
      {
        clinicId,
        query: query || null,
        limit,
        offset,
      },
    )
    if (res) return res
  }

  const storageKey = `cliniqo_clinical_library_${clinicId}`
  const raw = localStorage.getItem(storageKey)
  if (!raw) return []
  let items: ClinicalMedicineRecord[] = JSON.parse(raw)
  items = items.filter((i) => i.is_active)
  if (query && query.trim()) {
    const q = query.toLowerCase().trim()
    items = items.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        (i.generic_name && i.generic_name.toLowerCase().includes(q)) ||
        (i.brand_name && i.brand_name.toLowerCase().includes(q)) ||
        (i.composition && i.composition.toLowerCase().includes(q)),
    )
  }
  return items.slice(offset, offset + limit)
}

export async function getClinicalLibraryBatches(
  clinicId: string,
): Promise<ClinicalImportBatchRecord[]> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<ClinicalImportBatchRecord[]>(
      "get_clinical_library_batches",
      {
        clinicId,
      },
    )
    if (res) return res
  }

  const batchKey = `cliniqo_clinical_batches_${clinicId}`
  const raw = localStorage.getItem(batchKey)
  if (!raw) return []
  return JSON.parse(raw)
}

export async function saveClinicalLibraryItem(
  item: SaveClinicalMedicineArgs,
): Promise<string> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<string>("save_clinical_library_item", {
      clinicId: item.clinic_id,
      item,
    })
    if (res) return res
  }

  const storageKey = `cliniqo_clinical_library_${item.clinic_id}`
  const raw = localStorage.getItem(storageKey)
  const items: ClinicalMedicineRecord[] = raw ? JSON.parse(raw) : []
  const id = item.id || `med_${Date.now()}`
  const now = new Date().toISOString()

  const idx = items.findIndex((i) => i.id === id)
  const record: ClinicalMedicineRecord = {
    id,
    clinic_id: item.clinic_id,
    name: item.name,
    generic_name: item.generic_name,
    brand_name: item.brand_name,
    composition: item.composition,
    strength: item.strength,
    formulation: item.formulation,
    dosage_form: item.dosage_form,
    route: item.route,
    manufacturer: item.manufacturer,
    category: item.category,
    pack_size: item.pack_size,
    mrp: item.mrp,
    storage_instructions: item.storage_instructions,
    default_dosage: item.default_dosage,
    default_frequency: item.default_frequency,
    default_duration: item.default_duration,
    default_instructions: item.default_instructions,
    is_active: true,
    created_at: idx >= 0 ? items[idx].created_at : now,
    updated_at: now,
  }

  if (idx >= 0) {
    items[idx] = record
  } else {
    items.unshift(record)
  }
  localStorage.setItem(storageKey, JSON.stringify(items))
  return id
}

export async function archiveClinicalLibraryItem(
  clinicId: string,
  id: string,
): Promise<void> {
  if (isTauriDesktop()) {
    await invokeTauri<void>("archive_clinical_library_item", {
      clinicId,
      id,
    })
    return
  }

  const storageKey = `cliniqo_clinical_library_${clinicId}`
  const raw = localStorage.getItem(storageKey)
  if (!raw) return
  const items: ClinicalMedicineRecord[] = JSON.parse(raw)
  const item = items.find((i) => i.id === id)
  if (item) {
    item.is_active = false
    item.updated_at = new Date().toISOString()
    localStorage.setItem(storageKey, JSON.stringify(items))
  }
}

// ---------------------------------------------------------------------------
// Encrypted Backup & Restore Interfaces & Functions
// ---------------------------------------------------------------------------

export interface BackupManifest {
  magic: string
  version: number
  clinic_id: string
  created_at: string
  app_version: string
  schema_version: number
  patients_count: number
  consultations_count: number
  prescriptions_count: number
  invoices_count: number
  outbox_count: number
  db_sha256: string
}

export interface BackupExportResult {
  success: boolean
  backup_file_name: string
  backup_file_path: string | null
  backup_bytes_base64: string | null
  manifest: BackupManifest
  file_size_bytes: number
}

export interface BackupRestoreResult {
  success: boolean
  restored_at: string
  clinic_id: string
  manifest: BackupManifest
  patients_count: number
  consultations_count: number
  prescriptions_count: number
  invoices_count: number
}

export async function exportEncryptedBackup(
  clinicId: string,
  passphrase?: string,
  destinationPath?: string,
): Promise<BackupExportResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<BackupExportResult>("export_encrypted_backup", {
      clinicId,
      passphrase: passphrase || null,
      destinationPath: destinationPath || null,
    })
    if (res) return res
    throw new Error("Encrypted backup export failed: desktop invocation returned no result")
  }

  // Browser / Demo fallback
  const mockManifest: BackupManifest = {
    magic: "CLINIQO_BACKUP",
    version: 1,
    clinic_id: clinicId,
    created_at: new Date().toISOString(),
    app_version: "1.0.6",
    schema_version: 12,
    patients_count: 5,
    consultations_count: 8,
    prescriptions_count: 8,
    invoices_count: 4,
    outbox_count: 0,
    db_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  }

  const dummyData = "CLINIQO_BACKUP_V1\0" + JSON.stringify(mockManifest)
  const base64Data = btoa(dummyData)

  return {
    success: true,
    backup_file_name: `cliniqo_backup_${clinicId}_${new Date().toISOString().replace(/[:.]/g, "-")}.clxbk`,
    backup_file_path: null,
    backup_bytes_base64: base64Data,
    manifest: mockManifest,
    file_size_bytes: dummyData.length,
  }
}

export async function restoreEncryptedBackup(options: {
  clinicId?: string
  backupBytesBase64?: string
  backupFilePath?: string
  passphrase?: string
}): Promise<BackupRestoreResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<BackupRestoreResult>("restore_encrypted_backup", {
      clinicId: options.clinicId || null,
      backupBytesBase64: options.backupBytesBase64 || null,
      backupFilePath: options.backupFilePath || null,
      passphrase: options.passphrase || null,
    })
    if (res) return res
    throw new Error("Encrypted backup restore failed: desktop invocation returned no result")
  }

  // Browser / Demo validation
  if (!options.backupBytesBase64 && !options.backupFilePath) {
    throw new Error("No backup data or file provided")
  }

  return {
    success: true,
    restored_at: new Date().toISOString(),
    clinic_id: options.clinicId || "clinic_demo",
    manifest: {
      magic: "CLINIQO_BACKUP",
      version: 1,
      clinic_id: options.clinicId || "clinic_demo",
      created_at: new Date().toISOString(),
      app_version: "1.0.6",
      schema_version: 14,
      patients_count: 5,
      consultations_count: 8,
      prescriptions_count: 8,
      invoices_count: 4,
      outbox_count: 0,
      db_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    patients_count: 5,
    consultations_count: 8,
    prescriptions_count: 8,
    invoices_count: 4,
  }
}

export interface AutoBackupConfig {
  enabled: boolean
  interval_hours: number
  max_retained: number
}

export interface LocalBackupEntry {
  file_name: string
  file_path: string
  size_bytes: number
  created_at: string
  is_auto: boolean
}

export interface AutoBackupStatus {
  config: AutoBackupConfig
  is_running: boolean
  last_backup_at: string | null
  last_status: string
  last_error: string | null
  last_file_path: string | null
  retained_count: number
  manual_count: number
  backup_directory: string
  backups: LocalBackupEntry[]
}

export interface DatabaseDiagnosticsResult {
  health_status: "healthy" | "warning" | "corrupted" | string
  integrity_ok: boolean
  integrity_details: string
  foreign_key_violations: number
  schema_version: number
  wal_checkpoint_ok: boolean
  outbox_recovered_count: number
  encryption_key_compatible: boolean
  messages: string[]
}

export async function setConsultationActiveState(active: boolean): Promise<void> {
  if (!isTauriDesktop()) return
  await invokeTauri<void>("set_consultation_active_state", { active })
}

export async function getAutoBackupStatus(
  clinicId: string,
): Promise<AutoBackupStatus | null> {
  if (!isTauriDesktop()) return null
  return invokeTauri<AutoBackupStatus>("get_auto_backup_status", { clinicId })
}

export async function updateAutoBackupConfig(
  clinicId: string,
  config: AutoBackupConfig,
): Promise<AutoBackupStatus | null> {
  if (!isTauriDesktop()) return null
  return invokeTauri<AutoBackupStatus>("update_auto_backup_config", {
    clinicId,
    config,
  })
}

export async function runAutoBackupNow(
  clinicId: string,
): Promise<AutoBackupStatus | null> {
  if (!isTauriDesktop()) return null
  return invokeTauri<AutoBackupStatus>("run_auto_backup_now", { clinicId })
}

export async function runDatabaseDiagnostics(): Promise<DatabaseDiagnosticsResult | null> {
  if (!isTauriDesktop()) return null
  return invokeTauri<DatabaseDiagnosticsResult>("run_database_diagnostics")
}

// ---------------------------------------------------------------------------
// Application Auto-Updater Interfaces & Functions
// ---------------------------------------------------------------------------

export interface UpdateCheckResult {
  available: boolean
  current_version: string
  target_version: string | null
  release_notes: string | null
  pub_date: string | null
  download_url: string | null
  signature: string | null
  endpoint: string
  checked_at: string
}

export interface UpdateInstallResult {
  success: boolean
  target_version: string
  installer_path: string
  status_message: string
  install_initiated?: boolean
  requires_restart?: boolean
  cancelled?: boolean
}

export interface UpdateProgressEvent {
  stage: "downloading" | "verifying" | "installing" | "restarting" | "cancelled" | "error" | string
  target_version: string
  downloaded_bytes: number
  total_bytes: number | null
  percent: number | null
  message: string
}

export type UpdaterLifecycleStage =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "downloaded"
  | "verifying"
  | "verified"
  | "ready-to-install"
  | "installing"
  | "installed"
  | "relaunched"
  | "failed"
  | "cancelled"

export interface UpdateCompletionStatus {
  status: "none" | "completed" | "failed" | string
  from_version: string | null
  current_version: string
  target_version: string | null
  message: string | null
}

export interface UpdaterStateSnapshot {
  stage: UpdaterLifecycleStage
  current_version: string
  target_version: string | null
  download_url: string | null
  signature: string | null
  release_notes: string | null
  pub_date: string | null
  installer_path: string | null
  downloaded_bytes: number
  total_bytes: number | null
  percent: number | null
  message: string | null
  error: string | null
  completion_status: UpdateCompletionStatus | null
  install_in_progress: boolean
}

export async function getUpdaterState(): Promise<UpdaterStateSnapshot> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdaterStateSnapshot>("get_updater_state")
    if (res) return res
  }

  return {
    stage: "idle",
    current_version: "1.0.6",
    target_version: null,
    download_url: null,
    signature: null,
    release_notes: null,
    pub_date: null,
    installer_path: null,
    downloaded_bytes: 0,
    total_bytes: null,
    percent: null,
    message: null,
    error: null,
    completion_status: null,
    install_in_progress: false,
  }
}

export async function onUpdaterState(
  handler: (snapshot: UpdaterStateSnapshot) => void,
): Promise<() => void> {
  if (!isTauriDesktop()) {
    return () => {}
  }

  try {
    const { listen } = await import("@tauri-apps/api/event")
    const unlisten = await listen<UpdaterStateSnapshot>("updater://state", (event) => {
      if (event?.payload) {
        handler(event.payload)
      }
    })
    return unlisten
  } catch {
    return () => {}
  }
}

export async function checkAppUpdate(endpoint?: string): Promise<UpdateCheckResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdateCheckResult>("check_app_update", {
      endpoint: endpoint || null,
    })
    if (res) return res
    throw new Error("App update check failed: desktop invocation returned no result")
  }

  return {
    available: false,
    current_version: "1.0.6",
    target_version: null,
    release_notes: null,
    pub_date: null,
    download_url: null,
    signature: null,
    endpoint: "https://github.com/dipeshpatekar/Cliniqo/releases/latest/download/latest.json",
    checked_at: new Date().toISOString(),
  }
}

export async function getUpdateCompletionStatus(): Promise<UpdateCompletionStatus> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdateCompletionStatus>("get_update_completion_status")
    if (res) return res
  }

  return {
    status: "none",
    from_version: null,
    current_version: "1.0.6",
    target_version: null,
    message: null,
  }
}

export async function onUpdaterProgress(
  handler: (event: UpdateProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriDesktop()) {
    return () => {}
  }

  try {
    const { listen } = await import("@tauri-apps/api/event")
    const unlisten = await listen<UpdateProgressEvent>("updater://progress", (event) => {
      if (event?.payload) {
        handler(event.payload)
      }
    })
    return unlisten
  } catch {
    return () => {}
  }
}

export async function downloadAndVerifyUpdate(
  downloadUrl: string,
  targetVersion: string,
  signature?: string | null,
): Promise<UpdateInstallResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdateInstallResult>("download_and_verify_update", {
      downloadUrl,
      targetVersion,
      signature: signature ?? null,
    })
    if (res) return res
    throw new Error("Download and verification failed: desktop invocation returned no result")
  }

  return {
    success: true,
    target_version: targetVersion,
    installer_path: "/tmp/Cliniqo-Setup.exe",
    status_message: `Update v${targetVersion} verified in demo mode.`,
    install_initiated: false,
    requires_restart: false,
    cancelled: false,
  }
}

export async function installStagedUpdate(
  targetVersion: string,
): Promise<UpdateInstallResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdateInstallResult>("install_staged_update", {
      targetVersion,
    })
    if (res) return res
    throw new Error("Staged update installation failed: desktop invocation returned no result")
  }

  return {
    success: true,
    target_version: targetVersion,
    installer_path: "/tmp/Cliniqo-Setup.exe",
    status_message:
      "Demo mode: Update simulated. Existing local SQLite database and keys are preserved.",
    install_initiated: true,
    requires_restart: true,
    cancelled: false,
  }
}

export async function downloadAndLaunchUpdate(
  downloadUrl: string,
  targetVersion: string,
  signature?: string | null,
): Promise<UpdateInstallResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<UpdateInstallResult>("download_and_launch_update", {
      downloadUrl,
      targetVersion,
      signature: signature ?? null,
    })
    if (res) return res
    throw new Error("Download and install failed: desktop invocation returned no result")
  }

  return {
    success: true,
    target_version: targetVersion,
    installer_path: "/tmp/Cliniqo-Setup.exe",
    status_message:
      "Demo mode: Update simulated. Existing local SQLite database and keys are preserved.",
    install_initiated: true,
    requires_restart: true,
    cancelled: false,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// IPD (Inpatient Department) IPC + Local Browser Store Fallback
// Strictly local-only; never queued to cloud sync.
// ─────────────────────────────────────────────────────────────────────────────

const BROWSER_IPD_STORAGE_KEY = "cliniqo_local_ipd_store_v1"

interface BrowserIpdClinicStore {
  udiByPatientId: Record<string, string>
  counters: Record<string, number>
  admissions: LocalIpdAdmissionRecord[]
  discharges: LocalIpdDischargeRecord[]
}

const memoryIpdStore: Record<string, BrowserIpdClinicStore> = {}

function normalizeBrowserReferral(
  referralType?: string | null,
  referredDoctorName?: string | null,
): { referral_type: IpdReferralType; referred_doctor_name: string | null } {
  if (
    typeof referralType === "string" &&
    referralType.trim().toUpperCase() === "REF" &&
    typeof referredDoctorName === "string" &&
    referredDoctorName.trim().length > 0
  ) {
    return {
      referral_type: "REF",
      referred_doctor_name: referredDoctorName.trim(),
    }
  }
  return {
    referral_type: "SELF",
    referred_doctor_name: null,
  }
}

function normalizeBrowserAdmission(raw: any): LocalIpdAdmissionRecord {
  const uhid =
    typeof raw?.uhid === "string"
      ? raw.uhid
      : typeof raw?.udi_id === "string"
        ? raw.udi_id
        : ""
  const referral = normalizeBrowserReferral(
    raw?.referral_type,
    raw?.referred_doctor_name,
  )
  return {
    ...raw,
    uhid,
    status: raw?.status === "ADMITTED" ? "UNDER_TREATMENT" : raw?.status,
    referral_type: referral.referral_type,
    referred_doctor_name: referral.referred_doctor_name,
  }
}

function normalizeBrowserDischarge(raw: any): LocalIpdDischargeRecord {
  const uhid =
    typeof raw?.uhid === "string"
      ? raw.uhid
      : typeof raw?.udi_id === "string"
        ? raw.udi_id
        : ""
  return {
    ...raw,
    uhid,
  }
}

function loadBrowserIpdClinicStore(clinicId: string): BrowserIpdClinicStore {
  const key = clinicId || "default"
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BROWSER_IPD_STORAGE_KEY)
      if (raw) {
        const all = JSON.parse(raw) as Record<string, BrowserIpdClinicStore>
        if (all && all[key]) {
          return {
            udiByPatientId: all[key].udiByPatientId || {},
            counters: all[key].counters || {},
            admissions: Array.isArray(all[key].admissions)
              ? all[key].admissions.map(normalizeBrowserAdmission)
              : [],
            discharges: Array.isArray(all[key].discharges)
              ? all[key].discharges.map(normalizeBrowserDischarge)
              : [],
          }
        }
      }
    } catch {}
  }
  return (
    memoryIpdStore[key] || {
      udiByPatientId: {},
      counters: {},
      admissions: [],
      discharges: [],
    }
  )
}

function saveBrowserIpdClinicStore(
  clinicId: string,
  store: BrowserIpdClinicStore,
): void {
  const key = clinicId || "default"
  memoryIpdStore[key] = store
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BROWSER_IPD_STORAGE_KEY)
      const all = raw
        ? (JSON.parse(raw) as Record<string, BrowserIpdClinicStore>)
        : {}
      all[key] = store
      window.localStorage.setItem(BROWSER_IPD_STORAGE_KEY, JSON.stringify(all))
    } catch {}
  }
}

function isPlaceholderDoctorName(name?: string | null): boolean {
  const normalized = (name || "").trim().toLowerCase()
  const stripped = normalized
    .replace(/^dr\.?\s*/i, "")
    .trim()
  return (
    !normalized ||
    ["", "na", "n/a", "n.a.", "none", "null", "-", "—", "unknown", "tbd", "doctor"].includes(
      stripped,
    )
  )
}

function getClinicUhidPrefix(clinicName?: string | null): string {
  const ignoredWords = new Set(["and", "of", "the", "for"])
  const words = (clinicName || "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !ignoredWords.has(word.toLowerCase()))
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] || "")
    .join("")
    .toUpperCase()
  if (initials.length >= 2) return initials

  const singleWordPrefix = Array.from(words[0] || "")
    .slice(0, 2)
    .join("")
    .toUpperCase()
  return singleWordPrefix.length >= 2 ? singleWordPrefix : "HMS"
}

function allocateBrowserSeq(
  store: BrowserIpdClinicStore,
  seqName: string,
  prefix: string,
  digits: number,
  existingCodes: Array<string | null | undefined>,
  options?: {
    compact?: boolean
    legacySeqName?: string
    legacySeqNames?: string[]
    legacyPrefix?: string
    legacyCompactPrefixes?: string[]
  },
): string {
  const year = new Date().getFullYear()
  const scopedKey = `${seqName}_${year}`
  let maxSeq = store.counters[scopedKey] || 0
  if (options?.legacySeqName) {
    const legacyKey = `${options.legacySeqName}_${year}`
    maxSeq = Math.max(maxSeq, store.counters[legacyKey] || 0)
  }
  for (const legacySeqName of options?.legacySeqNames || []) {
    const legacyKey = `${legacySeqName}_${year}`
    maxSeq = Math.max(maxSeq, store.counters[legacyKey] || 0)
  }
  const compact = Boolean(options?.compact)
  const re = compact
    ? new RegExp(`^${prefix}${year}(\\d+)$`, "i")
    : new RegExp(`^${prefix}-${year}-(\\d+)$`, "i")
  const legacyRe = options?.legacyPrefix
    ? new RegExp(`^${options.legacyPrefix}-${year}-(\\d+)$`, "i")
    : null
  const validCodes = existingCodes.filter(
    (code): code is string => typeof code === "string" && code.trim().length > 0,
  )
  for (const code of validCodes) {
    const legacyCompactMatch = options?.legacyCompactPrefixes
      ?.map((legacyPrefix) =>
        code.match(new RegExp(`^${legacyPrefix}${year}(\\d+)$`, "i")),
      )
      .find(Boolean)
    const m =
      code.match(re) ||
      (legacyRe ? code.match(legacyRe) : null) ||
      legacyCompactMatch
    if (m) {
      const parsed = Number(m[1])
      if (parsed > maxSeq) maxSeq = parsed
    }
  }
  const existingSet = new Set(validCodes.map((c) => c.toUpperCase()))
  const formatCode = (seq: number) =>
    compact
      ? `${prefix}${year}${String(seq).padStart(digits, "0")}`
      : `${prefix}-${year}-${String(seq).padStart(digits, "0")}`
  let nextSeq = maxSeq + 1
  while (existingSet.has(formatCode(nextSeq).toUpperCase())) {
    nextSeq += 1
  }
  store.counters[scopedKey] = nextSeq
  return formatCode(nextSeq)
}

export function getBrowserPatientIpdSummary(
  clinicId: string,
  patientId: string,
): {
  uhid?: string
  ipdStatus?: IpdAdmissionStatus
  activeAdmissionId?: string
} {
  if (!clinicId || !patientId) return {}
  const store = loadBrowserIpdClinicStore(clinicId)
  const uhid = store.udiByPatientId[patientId]
  const patientAdmissions = store.admissions
    .filter((a) => a.patient_id === patientId)
    .sort((a, b) => {
      const aActive =
        a.status === "ADMITTED" || a.status === "UNDER_TREATMENT" ? 0 : 1
      const bActive =
        b.status === "ADMITTED" || b.status === "UNDER_TREATMENT" ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return (b.admission_date || "").localeCompare(a.admission_date || "")
    })
  const top = patientAdmissions[0]
  return {
    uhid: uhid || top?.uhid,
    ipdStatus: top?.status === "ADMITTED" ? "UNDER_TREATMENT" : top?.status,
    activeAdmissionId:
      top && (top.status === "ADMITTED" || top.status === "UNDER_TREATMENT")
        ? top.id
        : undefined,
  }
}

export function getBrowserActiveIpdCount(clinicId?: string): number {
  const store = loadBrowserIpdClinicStore(clinicId || "default")
  const activePatientIds = new Set(
    store.admissions
      .filter((a) => a.status === "ADMITTED" || a.status === "UNDER_TREATMENT")
      .map((a) => a.patient_id),
  )
  return activePatientIds.size
}

const BROWSER_PATIENTS_STORAGE_KEY = "cliniqo_local_patients_store_v1"

export function loadBrowserPatientsStore<
  T extends {
    id: string
    uhid?: string
    ipdStatus?: IpdAdmissionStatus | "OPD"
    activeAdmissionId?: string
  },
>(clinicId: string | undefined, fallback: T[]): T[] {
  const key = clinicId || "default"
  let records = fallback
  if (typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BROWSER_PATIENTS_STORAGE_KEY)
      if (raw) {
        const all = JSON.parse(raw) as Record<string, T[]>
        if (all && Array.isArray(all[key]) && all[key].length > 0) {
          records = all[key]
        }
      }
    } catch {}
  }
  return records.map((patient) => {
    const summary = getBrowserPatientIpdSummary(key, patient.id)
    if (!summary.uhid && !summary.ipdStatus && !summary.activeAdmissionId) {
      return patient
    }
    return {
      ...patient,
      uhid: summary.uhid || patient.uhid,
      ipdStatus: summary.ipdStatus || patient.ipdStatus,
      activeAdmissionId: summary.activeAdmissionId,
    }
  })
}

export function saveBrowserPatientsStore<T>(
  clinicId: string | undefined,
  patients: T[],
): void {
  if (typeof window === "undefined" || !window.localStorage) return
  const key = clinicId || "default"
  try {
    const raw = window.localStorage.getItem(BROWSER_PATIENTS_STORAGE_KEY)
    const all = raw ? (JSON.parse(raw) as Record<string, T[]>) : {}
    all[key] = patients
    window.localStorage.setItem(
      BROWSER_PATIENTS_STORAGE_KEY,
      JSON.stringify(all),
    )
  } catch {}
}

export async function registerIpdPatient(
  args: RegisterIpdPatientArgs,
): Promise<RegisterIpdPatientResult> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<RegisterIpdPatientResult>(
      "register_ipd_patient",
      { args },
    )
    if (!res) {
      throw new Error("Desktop IPC returned empty result during atomic IPD patient registration.")
    }
    return res
  }

  throw new Error("registerIpdPatient browser mode handled in App orchestrator")
}

function sanitizeBrowserAdditionalDoctors(
  primaryName: string,
  doctors?: IpdAssignedDoctor[] | null,
): IpdAssignedDoctor[] {
  const primaryKey = (primaryName || "").trim().toLowerCase()
  const seen = new Set<string>(primaryKey ? [primaryKey] : [])
  const out: IpdAssignedDoctor[] = []
  for (const doc of doctors || []) {
    const trimmed = (doc?.name || "").trim()
    if (!trimmed || isPlaceholderDoctorName(trimmed)) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: doc.id || null,
      name: trimmed,
      qualification: doc.qualification?.trim() || null,
      registration: doc.registration?.trim() || null,
    })
  }
  return out
}

export async function admitPatientToIpd(
  args: AdmitPatientToIpdArgs,
): Promise<LocalIpdAdmissionRecord> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdAdmissionRecord>(
      "admit_patient_to_ipd",
      { args },
    )
    if (!res) {
      throw new Error("Desktop IPC returned empty result while creating IPD admission.")
    }
    return res
  }

  if (isPlaceholderDoctorName(args.attending_doctor_name)) {
    throw new Error(
      "A valid Attending Doctor name is required (placeholders like 'na' are not allowed).",
    )
  }
  if (
    !args.admission_date?.trim() ||
    !args.admission_reason?.trim() ||
    !args.diagnosis?.trim() ||
    !args.department?.trim() ||
    !args.ward?.trim() ||
    !args.bed?.trim()
  ) {
    throw new Error("All required IPD admission details must be completed.")
  }

  const clinicId = (args.clinic_id || "default").trim()
  const patientId = args.patient_id.trim()
  const store = loadBrowserIpdClinicStore(clinicId)

  const existingActive = store.admissions.find(
    (a) =>
      a.patient_id === patientId &&
      (a.status === "ADMITTED" || a.status === "UNDER_TREATMENT"),
  )
  if (existingActive) {
    throw new Error(
      `Duplicate active IPD admission: Patient already has an active IPD admission (${existingActive.admission_number}).`,
    )
  }

  const existingUhid = store.udiByPatientId[patientId]
  const uhidPrefix = getClinicUhidPrefix(
    getStoredClinicProfile(clinicId)?.name,
  )
  const uhid =
    existingUhid && existingUhid.trim().length > 0
      ? existingUhid
      : allocateBrowserSeq(
          store,
          `uhid_${uhidPrefix.toLowerCase()}`,
          uhidPrefix,
          6,
          [
            ...Object.values(store.udiByPatientId),
            ...store.admissions.map((a) => a.uhid),
          ],
          {
            compact: true,
            legacySeqNames: ["uhid_hms", "uhid_hms_mum"],
            legacyPrefix: "HMS-MUM",
            legacyCompactPrefixes: ["HMS"],
          },
        )
  store.udiByPatientId[patientId] = uhid

  const admissionNumber = allocateBrowserSeq(
    store,
    "ipd_adm",
    "",
    6,
    store.admissions.map((a) => a.admission_number),
    {
      compact: true,
      legacySeqName: "ipd_adm_hms_mum",
      legacyPrefix: "ADM-HMS-MUM",
    },
  )

  const requestedRefMode =
    typeof args.referral_type === "string" &&
    args.referral_type.trim().toUpperCase() === "REF"
      ? "REF"
      : "SELF"
  const requestedRefDoctor = (args.referred_doctor_name || "").trim()
  if (requestedRefMode === "REF" && !requestedRefDoctor) {
    throw new Error("Referred doctor name is required when Ref is selected.")
  }

  const now = new Date().toISOString()
  const record: LocalIpdAdmissionRecord = {
    id: `adm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    clinic_id: clinicId,
    patient_id: patientId,
    uhid,
    admission_number: admissionNumber,
    admission_date: args.admission_date.trim(),
    status: "UNDER_TREATMENT",
    discharged_at: null,
    admission_reason: args.admission_reason.trim(),
    diagnosis: args.diagnosis.trim(),
    attending_doctor_id: args.attending_doctor_id || null,
    attending_doctor_name: args.attending_doctor_name.trim(),
    attending_doctor_qualification: args.attending_doctor_qualification || null,
    attending_doctor_registration: args.attending_doctor_registration || null,
    additional_doctors: sanitizeBrowserAdditionalDoctors(
      args.attending_doctor_name,
      args.additional_doctors,
    ),
    department: args.department.trim(),
    ward: args.ward.trim(),
    room: args.room.trim(),
    bed: args.bed.trim(),
    clinical_notes: args.clinical_notes || null,
    referral_type: requestedRefMode,
    referred_doctor_name: requestedRefMode === "REF" ? requestedRefDoctor : null,
    has_discharge_card: false,
    discharge_card_id: null,
    sync_status: "LOCAL_ONLY",
    local_version: 1,
    created_at: now,
    updated_at: now,
  }

  store.admissions = [record, ...store.admissions]
  saveBrowserIpdClinicStore(clinicId, store)
  return record
}

export async function getPatientIpdAdmissions(
  clinicId: string,
  patientId: string,
): Promise<LocalIpdAdmissionRecord[]> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdAdmissionRecord[]>(
      "get_patient_ipd_admissions",
      { clinicId, patientId },
    )
    return res ?? []
  }

  const store = loadBrowserIpdClinicStore(clinicId)
  return store.admissions
    .filter((a) => a.patient_id === patientId)
    .map((a) => {
      const dis = store.discharges.find((d) => d.admission_id === a.id)
      return {
        ...a,
        has_discharge_card: Boolean(dis),
        discharge_card_id: dis?.id || null,
      }
    })
    .sort((a, b) => {
      const aActive =
        a.status === "ADMITTED" || a.status === "UNDER_TREATMENT" ? 0 : 1
      const bActive =
        b.status === "ADMITTED" || b.status === "UNDER_TREATMENT" ? 0 : 1
      if (aActive !== bActive) return aActive - bActive
      return (b.admission_date || "").localeCompare(a.admission_date || "")
    })
}

export async function updateIpdAdmission(
  args: UpdateIpdAdmissionArgs,
): Promise<LocalIpdAdmissionRecord> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdAdmissionRecord>(
      "update_ipd_admission",
      { args },
    )
    if (!res) {
      throw new Error("Desktop IPC returned empty result while updating IPD admission.")
    }
    return res
  }

  const clinicId = (args.clinic_id || "default").trim()
  const store = loadBrowserIpdClinicStore(clinicId)
  const idx = store.admissions.findIndex(
    (a) =>
      a.id === args.admission_id || a.admission_number === args.admission_id,
  )
  if (idx === -1) {
    throw new Error(`Admission ${args.admission_id} not found.`)
  }
  const current = store.admissions[idx]
  if (current.status === "DISCHARGED") {
    throw new Error(
      "Discharged admission records are immutable and cannot be modified.",
    )
  }
  let nextStatus = current.status
  if (args.status) {
    if (args.status === "ADMITTED" && current.status === "UNDER_TREATMENT") {
      throw new Error(
        "Cannot revert an admission from Under Treatment back to Admitted.",
      )
    }
    if (args.status === "DISCHARGED") {
      throw new Error(
        "Use the explicit Discharge Patient workflow to finalize discharge.",
      )
    }
    nextStatus = args.status
  }

  let nextReferral = normalizeBrowserReferral(
    current.referral_type,
    current.referred_doctor_name,
  )
  if (args.referral_type !== undefined && args.referral_type !== null) {
    const mode = String(args.referral_type).trim().toUpperCase()
    if (mode === "REF") {
      const candidate =
        args.referred_doctor_name !== undefined
          ? (args.referred_doctor_name || "").trim()
          : (current.referred_doctor_name || "").trim()
      if (!candidate) {
        throw new Error("Referred doctor name is required when Ref is selected.")
      }
      nextReferral = { referral_type: "REF", referred_doctor_name: candidate }
    } else {
      nextReferral = { referral_type: "SELF", referred_doctor_name: null }
    }
  } else if (
    args.referred_doctor_name !== undefined &&
    nextReferral.referral_type === "REF"
  ) {
    const trimmed = (args.referred_doctor_name || "").trim()
    if (!trimmed) {
      throw new Error("Referred doctor name is required when Ref is selected.")
    }
    nextReferral = { referral_type: "REF", referred_doctor_name: trimmed }
  }

  const updated: LocalIpdAdmissionRecord = {
    ...current,
    status: nextStatus,
    admission_reason: args.admission_reason ?? current.admission_reason,
    diagnosis: args.diagnosis ?? current.diagnosis,
    attending_doctor_id:
      args.attending_doctor_id !== undefined
        ? args.attending_doctor_id
        : current.attending_doctor_id,
    attending_doctor_name:
      args.attending_doctor_name ?? current.attending_doctor_name,
    attending_doctor_qualification:
      args.attending_doctor_qualification !== undefined
        ? args.attending_doctor_qualification
        : current.attending_doctor_qualification,
    attending_doctor_registration:
      args.attending_doctor_registration !== undefined
        ? args.attending_doctor_registration
        : current.attending_doctor_registration,
    additional_doctors: sanitizeBrowserAdditionalDoctors(
      args.attending_doctor_name ?? current.attending_doctor_name,
      args.additional_doctors !== undefined
        ? args.additional_doctors
        : current.additional_doctors,
    ),
    department: args.department ?? current.department,
    ward: args.ward ?? current.ward,
    room: args.room ?? current.room,
    bed: args.bed ?? current.bed,
    clinical_notes:
      args.clinical_notes !== undefined
        ? args.clinical_notes
        : current.clinical_notes,
    referral_type: nextReferral.referral_type,
    referred_doctor_name: nextReferral.referred_doctor_name,
    local_version: current.local_version + 1,
    updated_at: new Date().toISOString(),
  }
  store.admissions[idx] = updated
  saveBrowserIpdClinicStore(clinicId, store)
  return updated
}

export async function dischargeIpdPatient(
  args: CreateIpdDischargeArgs,
): Promise<LocalIpdDischargeRecord> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdDischargeRecord>(
      "discharge_ipd_patient",
      { args },
    )
    if (!res) {
      throw new Error("Desktop IPC returned empty result while confirming IPD discharge.")
    }
    return res
  }

  const clinicId = (args.clinic_id || "default").trim()
  const store = loadBrowserIpdClinicStore(clinicId)
  const idx = store.admissions.findIndex(
    (a) =>
      a.id === args.admission_id || a.admission_number === args.admission_id,
  )
  if (idx === -1) {
    throw new Error(`Admission ${args.admission_id} not found.`)
  }
  const adm = store.admissions[idx]
  if (adm.status === "DISCHARGED") {
    throw new Error(
      "Admission is already discharged; historical discharge card cannot be overwritten.",
    )
  }

  const dischargeNumber = allocateBrowserSeq(
    store,
    "ipd_discharge",
    "DSC",
    4,
    store.discharges.map((d) => d.discharge_number),
  )
  const now = new Date().toISOString()
  const discharge: LocalIpdDischargeRecord = {
    id: `dsc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    clinic_id: clinicId,
    admission_id: adm.id,
    patient_id: adm.patient_id,
    uhid: adm.uhid,
    admission_number: adm.admission_number,
    discharge_number: dischargeNumber,
    admission_date: adm.admission_date,
    discharge_date: args.discharge_date.trim(),
    final_diagnosis: args.final_diagnosis.trim(),
    provisional_diagnosis: args.provisional_diagnosis?.trim() || null,
    treatment_summary: args.treatment_summary.trim(),
    procedures: args.procedures || [],
    discharge_medicines: args.discharge_medicines || [],
    discharge_medicines_text: args.discharge_medicines_text?.trim() || null,
    discharge_instructions: (args.discharge_instructions || "").trim(),
    follow_up_recommendations: (args.follow_up_recommendations || "").trim(),
    attending_doctor_name:
      args.attending_doctor_name?.trim() || adm.attending_doctor_name,
    attending_doctor_qualification:
      args.attending_doctor_qualification ?? adm.attending_doctor_qualification,
    attending_doctor_registration:
      args.attending_doctor_registration ?? adm.attending_doctor_registration,
    additional_doctors: sanitizeBrowserAdditionalDoctors(
      args.attending_doctor_name?.trim() || adm.attending_doctor_name,
      args.additional_doctors !== undefined
        ? args.additional_doctors
        : adm.additional_doctors,
    ),
    department: adm.department,
    ward: adm.ward,
    room: adm.room,
    bed: adm.bed,
    condition_at_discharge: args.condition_at_discharge || null,
    clinical_notes: args.clinical_notes?.trim() || null,
    vitals: args.vitals || null,
    systemic_examination: args.systemic_examination?.trim() || null,
    investigations: args.investigations?.trim() || null,
    further_plan: args.further_plan?.trim() || null,
    rmo_name: args.rmo_name?.trim() || null,
    rmo_qualification: args.rmo_qualification?.trim() || null,
    consultant_name: args.consultant_name?.trim() || null,
    consultant_qualification: args.consultant_qualification?.trim() || null,
    consultant_registration: args.consultant_registration?.trim() || null,
    nature_of_discharge: args.nature_of_discharge?.trim() || null,
    secondary_diagnosis: args.secondary_diagnosis?.trim() || null,
    associated_conditions: args.associated_conditions?.trim() || null,
    chief_complaints: (args.chief_complaints || []).map((s) => s.trim()).filter(Boolean),
    chief_complaints_text: args.chief_complaints_text?.trim() || null,
    general_examination_findings: args.general_examination_findings?.trim() || null,
    systemic_cvs: args.systemic_cvs?.trim() || null,
    systemic_cns: args.systemic_cns?.trim() || null,
    systemic_rs: args.systemic_rs?.trim() || null,
    systemic_pa: args.systemic_pa?.trim() || null,
    systemic_other: args.systemic_other?.trim() || null,
    radiological_investigations: (args.radiological_investigations || []).filter(
      (e) => e.name.trim() || e.findings.trim(),
    ),
    pathological_investigations: (args.pathological_investigations || []).filter(
      (e) => e.name.trim() || e.findings.trim(),
    ),
    treatment_plan_medical: args.treatment_plan_medical?.trim() || null,
    treatment_plan_surgical: args.treatment_plan_surgical?.trim() || null,
    treatment_plan_other: args.treatment_plan_other?.trim() || null,
    course_of_hospital: args.course_of_hospital?.trim() || null,
    treatment_given_medicines: args.treatment_given_medicines || [],
    diet_instructions: args.diet_instructions?.trim() || null,
    activity_restrictions: args.activity_restrictions?.trim() || null,
    wound_care: args.wound_care?.trim() || null,
    follow_up_date: args.follow_up_date?.trim() || null,
    emergency_contact_number: args.emergency_contact_number?.trim() || null,
    emergency_warning_message: args.emergency_warning_message?.trim() || null,
    emergency_warning_signs: (args.emergency_warning_signs || [])
      .map((s) => s.trim())
      .filter(Boolean),
    referral_type:
      adm.referral_type === "REF" && adm.referred_doctor_name?.trim()
        ? "REF"
        : "SELF",
    referred_doctor_name:
      adm.referral_type === "REF" && adm.referred_doctor_name?.trim()
        ? adm.referred_doctor_name.trim()
        : null,
    sync_status: "LOCAL_ONLY",
    local_version: 1,
    created_at: now,
    updated_at: now,
  }

  store.discharges = [discharge, ...store.discharges]
  store.admissions[idx] = {
    ...adm,
    status: "DISCHARGED",
    discharged_at: discharge.discharge_date,
    has_discharge_card: true,
    discharge_card_id: discharge.id,
    local_version: adm.local_version + 1,
    updated_at: now,
  }
  saveBrowserIpdClinicStore(clinicId, store)
  return discharge
}

export async function updateIpdDischargeCard(
  args: CreateIpdDischargeArgs,
): Promise<LocalIpdDischargeRecord> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdDischargeRecord>(
      "update_ipd_discharge_card",
      { args },
    )
    if (!res) {
      throw new Error("Desktop IPC returned empty result while updating IPD discharge card.")
    }
    return res
  }

  const clinicId = (args.clinic_id || "default").trim()
  const store = loadBrowserIpdClinicStore(clinicId)
  const dIdx = store.discharges.findIndex(
    (d) =>
      d.admission_id === args.admission_id ||
      d.id === args.admission_id ||
      d.admission_number === args.admission_id,
  )
  if (dIdx === -1) {
    throw new Error(`Discharge card for admission ${args.admission_id} not found.`)
  }
  const existing = store.discharges[dIdx]
  const now = new Date().toISOString()
  const updated: LocalIpdDischargeRecord = {
    ...existing,
    discharge_date: args.discharge_date.trim(),
    final_diagnosis: args.final_diagnosis.trim() || existing.final_diagnosis,
    provisional_diagnosis: args.provisional_diagnosis?.trim() || null,
    treatment_summary: args.treatment_summary.trim(),
    procedures: args.procedures || [],
    discharge_medicines: args.discharge_medicines || [],
    discharge_medicines_text: args.discharge_medicines_text?.trim() || null,
    discharge_instructions: (args.discharge_instructions || "").trim(),
    follow_up_recommendations: (args.follow_up_recommendations || "").trim(),
    attending_doctor_name:
      args.attending_doctor_name?.trim() || existing.attending_doctor_name,
    attending_doctor_qualification:
      args.attending_doctor_qualification ?? existing.attending_doctor_qualification,
    attending_doctor_registration:
      args.attending_doctor_registration ?? existing.attending_doctor_registration,
    condition_at_discharge: args.condition_at_discharge || null,
    clinical_notes: args.clinical_notes?.trim() || null,
    vitals: args.vitals || null,
    systemic_examination: args.systemic_examination?.trim() || null,
    investigations: args.investigations?.trim() || null,
    further_plan: args.further_plan?.trim() || null,
    rmo_name: args.rmo_name?.trim() || null,
    rmo_qualification: args.rmo_qualification?.trim() || null,
    consultant_name: args.consultant_name?.trim() || null,
    consultant_qualification: args.consultant_qualification?.trim() || null,
    consultant_registration: args.consultant_registration?.trim() || null,
    nature_of_discharge: args.nature_of_discharge?.trim() || null,
    secondary_diagnosis: args.secondary_diagnosis?.trim() || null,
    associated_conditions: args.associated_conditions?.trim() || null,
    chief_complaints: (args.chief_complaints || []).map((s) => s.trim()).filter(Boolean),
    chief_complaints_text: args.chief_complaints_text?.trim() || null,
    general_examination_findings: args.general_examination_findings?.trim() || null,
    systemic_cvs: args.systemic_cvs?.trim() || null,
    systemic_cns: args.systemic_cns?.trim() || null,
    systemic_rs: args.systemic_rs?.trim() || null,
    systemic_pa: args.systemic_pa?.trim() || null,
    systemic_other: args.systemic_other?.trim() || null,
    radiological_investigations: (args.radiological_investigations || []).filter(
      (e) => e.name.trim() || e.findings.trim(),
    ),
    pathological_investigations: (args.pathological_investigations || []).filter(
      (e) => e.name.trim() || e.findings.trim(),
    ),
    treatment_plan_medical: args.treatment_plan_medical?.trim() || null,
    treatment_plan_surgical: args.treatment_plan_surgical?.trim() || null,
    treatment_plan_other: args.treatment_plan_other?.trim() || null,
    course_of_hospital: args.course_of_hospital?.trim() || null,
    treatment_given_medicines: args.treatment_given_medicines || [],
    diet_instructions: args.diet_instructions?.trim() || null,
    activity_restrictions: args.activity_restrictions?.trim() || null,
    wound_care: args.wound_care?.trim() || null,
    follow_up_date: args.follow_up_date?.trim() || null,
    emergency_contact_number: args.emergency_contact_number?.trim() || null,
    emergency_warning_message: args.emergency_warning_message?.trim() || null,
    emergency_warning_signs: (args.emergency_warning_signs || [])
      .map((s) => s.trim())
      .filter(Boolean),
    local_version: existing.local_version + 1,
    updated_at: now,
  }
  store.discharges[dIdx] = updated
  const admIdx = store.admissions.findIndex((a) => a.id === existing.admission_id)
  if (admIdx !== -1) {
    store.admissions[admIdx] = {
      ...store.admissions[admIdx],
      discharged_at: updated.discharge_date,
      local_version: store.admissions[admIdx].local_version + 1,
      updated_at: now,
    }
  }
  saveBrowserIpdClinicStore(clinicId, store)
  return updated
}

export async function getIpdDischargeCard(
  clinicId: string,
  admissionId: string,
): Promise<LocalIpdDischargeRecord | null> {
  if (isTauriDesktop()) {
    return invokeTauri<LocalIpdDischargeRecord | null>("get_ipd_discharge_card", {
      clinicId,
      admissionId,
    })
  }
  const store = loadBrowserIpdClinicStore(clinicId)
  return (
    store.discharges.find(
      (d) =>
        d.admission_id === admissionId ||
        d.id === admissionId ||
        d.admission_number === admissionId,
    ) || null
  )
}

export async function getPatientIpdDischarges(
  clinicId: string,
  patientId: string,
): Promise<LocalIpdDischargeRecord[]> {
  if (isTauriDesktop()) {
    const res = await invokeTauri<LocalIpdDischargeRecord[]>(
      "get_patient_ipd_discharges",
      { clinicId, patientId },
    )
    return res ?? []
  }
  const store = loadBrowserIpdClinicStore(clinicId)
  return store.discharges
    .filter((d) => d.patient_id === patientId)
    .sort((a, b) =>
      (b.discharge_date || "").localeCompare(a.discharge_date || ""),
    )
}
