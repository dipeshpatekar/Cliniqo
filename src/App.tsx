import {
  useState,
  useEffect,
  useRef,
  useCallback,
  lazy,
  Suspense,
  type ReactNode,
} from "react"
import { Menu, AlertCircle, Download, X } from "lucide-react"

// Re-export utility functions for backward compatibility with existing tests
export { computeBillTotals, validateMedicineFormulation } from "./utils/billing"
import { normalizeBillItemCategory } from "./utils/billing"
export {
  emptyMedicine,
  createEmptyConsultationData,
  formatMedicineDose,
  getDoseConfig,
  mapLocalRecordToPatient,
  initialPatients,
} from "./types"

import type {
  Page,
  Patient,
  Vitals,
  ConsultationData,
  ClinicalLibrary,
  ClinicalLibraryCategory,
  ClinicalMedicineDefinition,
  BillData,
  BillItem,
  BillLayoutPreferences,
  IpdAdmissionInput,
  PatientCareType,
  PatientFormFieldPreferences,
  PrescriptionRevisionData,
  Medicine,
} from "./types"
import {
  createEmptyConsultationData,
  loadClinicalLibrary,
  saveClinicalLibrary,
  addClinicalLibraryItem,
  loadPatientFormFieldPreferences,
  savePatientFormFieldPreferences,
  loadPrescriptionLayoutPreferences,
  savePrescriptionLayoutPreferences,
  loadDischargeLayoutPreferences,
  saveDischargeLayoutPreferences,
  type DischargeLayoutPreferences,
  loadBillLayoutPreferences,
  saveBillLayoutPreferences,
  mapLocalRecordToPatient,
  initialPatients,
  formatSequentialPatientId,
  parseSequentialPatientId,
  loadCustomChiefComplaints,
  saveCustomChiefComplaints,
  addCustomChiefComplaint,
  loadCustomDiagnoses,
  saveCustomDiagnoses,
  addCustomDiagnosis,
  complaintOptions,
  getIndiaDateTimeLocalString,
  normalizeMedicineList,
} from "./types"
import { cn } from "./utils/cn"

// Components
import {
  Button,
  IconButton,
  SavedBookmarkIcon,
  ShortcutGuideModal,
  StartupSplash,
} from "./components/common"
import { Sidebar, Logo } from "./components/layout"
import { Login, Register, Setup } from "./components/auth"
import { Dashboard } from "./components/dashboard"
import { PatientProfile } from "./components/patients/PatientProfile"
import { PrescriptionPreview } from "./components/consultation/PrescriptionPreview"
import { BillPreview } from "./components/billing/BillPreview"
import { dispatchShortcutEvent } from "./utils/keyboardShortcuts"

const PatientsPage = lazy(() => import("./components/patients/PatientsPage"))
const PatientForm = lazy(() =>
  import("./components/patients/PatientForm").then((m) => ({
    default: m.PatientForm,
  })),
)
const DischargePage = lazy(
  () => import("./components/patients/DischargePage"),
)
const DischargePreview = lazy(
  () => import("./components/patients/DischargePreview"),
)
const Consultation = lazy(() => import("./components/consultation/Consultation"))
const BillForm = lazy(() => import("./components/billing/BillForm"))
const SettingsPage = lazy(() => import("./components/settings/SettingsPage"))
const ConflictResolutionModal = lazy(
  () => import("./components/ConflictResolutionModal"),
)

// Native Desktop Bridge
import {
  isTauriDesktop,
  getDesktopSession,
  hasPersistedRefreshToken,
  refreshDesktopSession,
  restoreOfflineDesktopSession,
  logoutDesktopSession,
  getLocalPatientsPage,
  getLocalPatientById,
  getNextPatientCode,
  saveLocalPatient,
  deleteLocalPatient,
  registerIpdPatient,
  admitPatientToIpd,
  getIpdDischargeCard,
  getBrowserPatientIpdSummary,
  loadBrowserPatientsStore,
  saveBrowserPatientsStore,
  getLocalFormulary,
  saveLocalFormularyItem,
  getSyncStatus,
  startCatalogueSync,
  getInventoryStockSummary,
  importInventoryStock,
  getLocalConsultations,
  saveBrowserConsultationAndPrescription,
  finalizeConsultationWithPrescription,
  updateLocalPrescription,
  reviseLocalPrescription,
  getLatestPatientMedicalHistory,
  getNextInvoiceNumber,
  checkAppUpdate,
  downloadAndVerifyUpdate,
  installStagedUpdate,
  getUpdateCompletionStatus,
  getUpdaterState,
  onUpdaterProgress,
  onUpdaterState,
  setConsultationActiveState,
  resolveClinicOwnerDoctor,
  type DesktopSessionContext,
  type LocalInvoiceRecord,
  type LocalIpdAdmissionRecord,
  type LocalIpdDischargeRecord,
  type LocalPrescriptionRecord,
  PatientSaveError,
  type LocalConsultationRecord,
  type UpdateCheckResult,
  type UpdateProgressEvent,
  type UpdateCompletionStatus,
  type UpdaterStateSnapshot,
} from "./desktop/desktop-bridge"
import {
  resolvePrescriptionPreviewNavigation,
  resolveBillPreviewNavigation,
  shouldClearHistoricalPrescriptionOnNavigation,
  reconstructHistoricalPrescription,
  computePrescriptionPreviewState,
  executePrescriptionRevision,
  doesRecordBelongToPatient,
  type PrescriptionPreviewReturnPage,
  type BillPreviewReturnPage,
  type ViewingHistoricalPrescriptionState,
} from "./routing/prescriptionRouting"

export type {
  PrescriptionPreviewReturnPage,
  BillPreviewReturnPage,
  ViewingHistoricalPrescriptionState,
}

export interface AppProps {
  initialPage?: Page
  initialDesktopSession?: DesktopSessionContext | null
  initialSelectedPatient?: Patient
  initialViewingHistoricalPrescription?: ViewingHistoricalPrescriptionState | null
  initialPrescriptionPreviewReturnPage?: PrescriptionPreviewReturnPage
  initialPatientProfileTab?: string
  initialBillPreviewReturnPage?: BillPreviewReturnPage
}

const SAMPLE_PREVIEW_PATIENT: Patient = {
  id: "sample-patient-preview",
  displayId: "SAMPLE-001",
  patientCode: "SAMPLE-001",
  name: "Sample Patient",
  initials: "SP",
  age: 35,
  gender: "Female",
  phone: "+91 98765 43210",
  lastVisit: "Today",
  allergies: ["Penicillin", "Sulfa drugs"],
  conditions: ["Hypertension (Mild)"],
  address: "123 Healthcare Boulevard, Medical District",
  registeredAt: "2026-01-15T09:00:00Z",
}

const SAMPLE_PREVIEW_VITALS: Vitals = {
  systolic: "120",
  diastolic: "80",
  heartRate: "72",
  spo2: "99",
  bsl: "",
  temperature: "98.4",
  height: "165",
  weight: "62",
}

const SAMPLE_PREVIEW_CONSULTATION: ConsultationData = {
  date: "09/11/2026",
  time: "10:30 AM",
  chiefComplaint: "Mild headache and seasonal throat irritation for 2 days",
  symptomDuration: "2 days",
  diagnosis: "Acute Upper Respiratory Tract Irritation / Tension Headache",
  followUpDate: "In 5 days",
  followUpInstructions:
    "Stay hydrated, take plenty of rest, and follow up if symptoms persist.",
  allergies: ["Penicillin", "Sulfa drugs"],
  conditions: ["Hypertension (Mild)"],
  medicines: [
    {
      id: 101,
      name: "Paracetamol 650mg",
      formulation: "Tablet",
      strength: "650mg",
      dose: "1 Tab",
      route: "Oral",
      frequency: "1-0-1",
      duration: "3 Days",
      food: "After Food",
      directions: "Take after meals with water",
    },
    {
      id: 102,
      name: "Cetirizine 10mg",
      formulation: "Tablet",
      strength: "10mg",
      dose: "1 Tab",
      route: "Oral",
      frequency: "0-0-1",
      duration: "5 Days",
      food: "At Bedtime",
      directions: "Take at night before sleep",
    },
  ],
}

const SAMPLE_PREVIEW_BILL: BillData = {
  id: "sample-bill-preview",
  invoiceNumber: "INV-SAMPLE-001",
  date: "2026-11-09",
  status: "FINALIZED",
  paymentStatus: "Paid",
  discount: 10,
  taxRatePercent: 0,
  notes: "Sample preview invoice. Thank you for your consultation!",
  items: [
    {
      id: 1,
      category: "Professional Charges",
      description: "General Consultation & Clinical Review",
      quantity: 1,
      rate: 500,
    },
    {
      id: 2,
      category: "Medical Charges",
      description: "Diagnostic Vitals Assessment",
      quantity: 1,
      rate: 150,
    },
  ],
}

const SAMPLE_PREVIEW_DISCHARGE_PATIENT: Patient = {
  id: "sample-discharge-patient",
  displayId: "SAMPLE 0001",
  patientCode: "SAMPLE 0001",
  uhid: "SAM2026000001",
  name: "Sample Patient",
  initials: "SP",
  age: 42,
  gender: "Male",
  phone: "+91 98201 11223",
  lastVisit: "30/11/2026",
  address: "B-402, Neelkanth Residency, Dadar West, Mumbai - 400028",
  allergies: [],
  conditions: ["Type 2 Diabetes Mellitus (Controlled)"],
}

const SAMPLE_PREVIEW_DISCHARGE_ADMISSION: LocalIpdAdmissionRecord = {
  id: "sample-discharge-admission",
  clinic_id: "sample-clinic",
  patient_id: "sample-discharge-patient",
  uhid: "SAM2026000001",
  admission_number: "202600001",
  admission_date: "2026-11-28T10:15",
  status: "DISCHARGED",
  discharged_at: "2026-11-30T16:30",
  admission_reason: "High-grade fever with productive cough and breathlessness",
  diagnosis: "Community-Acquired Pneumonia (Right Lower Lobe)",
  attending_doctor_name: "Sample Consultant",
  department: "General Medicine",
  ward: "General Ward",
  room: "204",
  bed: "B-02",
  has_discharge_card: true,
  sync_status: "SYNCED",
  local_version: 1,
  created_at: "2026-11-28T10:15:00.000Z",
  updated_at: "2026-11-30T16:30:00.000Z",
}

const SAMPLE_PREVIEW_DISCHARGE_RECORD: LocalIpdDischargeRecord = {
  id: "sample-discharge-record",
  clinic_id: "sample-clinic",
  patient_id: "sample-discharge-patient",
  admission_id: "sample-discharge-admission",
  uhid: "SAM2026000001",
  admission_number: "202600001",
  discharge_number: "DSC-2026-0104",
  admission_date: "2026-11-28T10:15",
  discharge_date: "2026-11-30T16:30",
  attending_doctor_name: "Sample Consultant",
  department: "General Medicine",
  ward: "General Ward",
  room: "204",
  bed: "B-02",
  consultant_name: "Sample Consultant",
  rmo_name: "Doctor",
  nature_of_discharge: "Discharged",
  condition_at_discharge: "Improved",
  final_diagnosis: "Community-Acquired Pneumonia (Right Lower Lobe)",
  treatment_summary:
    "Inj. Ceftriaxone 1g IV BD x 3 days; Neb. Duolin + Budecort TDS; Tab. Paracetamol 650mg SOS",
  procedures: [],
  discharge_medicines: [
    {
      name: "Cefuroxime",
      formulation: "Tablet",
      strength: "500mg",
      dose: "1 Tab",
      route: "Oral",
      frequency: "1-0-1",
      duration: "5 Days",
      food: "After Food",
      directions: "Take after meals",
    },
    {
      name: "Montelukast + Levocetirizine",
      formulation: "Tablet",
      strength: "10mg / 5mg",
      dose: "1 Tab",
      route: "Oral",
      frequency: "0-0-1",
      duration: "7 Days",
      food: "After Food",
      directions: "Take at bedtime",
    },
    {
      name: "Ambroxol",
      formulation: "Syrup",
      strength: "30mg/5ml",
      dose: "10 ml",
      route: "Oral",
      frequency: "1-1-1",
      duration: "5 Days",
      food: "After Food",
      directions: "",
    },
  ],
  chief_complaints: [
    "High-grade fever with chills for 4 days",
    "Productive cough with yellowish expectoration",
    "Mild breathlessness on exertion",
  ],
  general_examination_findings:
    "Conscious, well oriented to time, place, and person. Afebrile at discharge. No pallor, icterus, cyanosis, clubbing, or pedal edema.",
  vitals: {
    systolic: "120",
    diastolic: "78",
    heart_rate: "78",
    spo2: "98",
    temperature: "98.4",
    height: "170",
    weight: "68",
  },
  systemic_cvs: "S1 S2 heard, no murmur",
  systemic_cns: "Conscious, well oriented, no focal neurological deficit",
  systemic_rs: "B/L air entry equal, scattered crepitations resolved",
  systemic_pa: "Soft, non-tender, no organomegaly",
  radiological_investigations: [
    {
      date: "2026-11-28",
      name: "Chest X-Ray PA View",
      findings: "",
    },
    {
      date: "2026-11-29",
      name: "USG Thorax (Screening)",
      findings: "",
    },
  ],
  pathological_investigations: [
    {
      date: "2026-11-28",
      name: "CBC, CRP, ESR, Serum Electrolytes",
      findings: "",
    },
    {
      date: "2026-11-29",
      name: "Renal Function Test & Liver Function Test",
      findings: "",
    },
  ],
  treatment_plan_medical:
    "IV empirical broad-spectrum antibiotics followed by oral step-down therapy, bronchodilator nebulisation, and adequate hydration.",
  treatment_plan_other:
    "Chest physiotherapy, incentive spirometry, and SpO2 monitoring.",
  course_of_hospital:
    "Patient was admitted with high-grade fever, cough, and mild breathlessness. Initial evaluation revealed right lower lobe consolidation. Managed with IV Ceftriaxone, nebulisation, antipyretics, and supportive care. Fever subsided within 48 hours, inflammatory markers trended down, and oxygen saturation remained stable on room air. Patient is hemodynamically stable and fit for discharge.",
  discharge_medicines_text: "",
  diet_instructions: "Soft nutritious diet with adequate oral hydration.",
  activity_restrictions:
    "Avoid cold exposure, dust, and strenuous physical exertion for 5 days.",
  follow_up_date: "2026-12-07",
  follow_up_recommendations:
    "Review in General Medicine OPD at 10:30 AM with repeat Chest X-Ray.",
  discharge_instructions:
    "Complete the prescribed antibiotic course and continue incentive spirometry.",
  sync_status: "SYNCED",
  created_at: "2026-11-30T16:30:00.000Z",
  updated_at: "2026-11-30T16:30:00.000Z",
  local_version: 1,
}

export default function App({
  initialPage = "login",
  initialDesktopSession = null,
  initialSelectedPatient,
  initialViewingHistoricalPrescription = null,
  initialPrescriptionPreviewReturnPage = "consultation",
  initialPatientProfileTab = "Overview",
  initialBillPreviewReturnPage = "bill-form",
}: AppProps = {}) {
  const [page, setPage] = useState<Page>(initialPage)
  const [desktopSession, setDesktopSession] =
    useState<DesktopSessionContext | null>(initialDesktopSession)
  const desktopSessionRef = useRef<DesktopSessionContext | null>(
    initialDesktopSession,
  )
  const [onboardingDoctor, setOnboardingDoctor] = useState<{
    id: string
    email: string
    fullName: string
    phone?: string
    accessToken: string
    refreshToken?: string
  } | null>(null)
  const onboardingDoctorRef = useRef<{
    id: string
    email: string
    fullName: string
    phone?: string
    accessToken: string
    refreshToken?: string
  } | null>(null)
  const isStartingConsultationRef = useRef(false)
  const isSavingPatientRef = useRef(false)
  const [isRestoringSession, setIsRestoringSession] =
    useState<boolean>(isTauriDesktop)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0)
  const [updaterState, setUpdaterState] =
    useState<UpdaterStateSnapshot | null>(null)
  const [availableUpdate, setAvailableUpdate] =
    useState<UpdateCheckResult | null>(null)
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false)
  const [isDownloadingAppUpdate, setIsDownloadingAppUpdate] = useState(false)
  const [isInstallingAppUpdate, setIsInstallingAppUpdate] = useState(false)
  const [appUpdateProgress, setAppUpdateProgress] =
    useState<UpdateProgressEvent | null>(null)
  const [appUpdateError, setAppUpdateError] = useState<string | null>(null)
  const [updateCompletionNotice, setUpdateCompletionNotice] =
    useState<UpdateCompletionStatus | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true)
  const [patientRecords, setPatientRecords] = useState<Patient[]>(() => {
    if (isTauriDesktop()) return []
    return loadBrowserPatientsStore(
      initialDesktopSession?.clinic_id || "default",
      initialPatients,
    )
  })
  const [selectedPatient, setSelectedPatient] = useState<Patient>(() => {
    if (initialSelectedPatient) return initialSelectedPatient
    if (isTauriDesktop()) {
      return {
        id: "PT-INIT",
        name: "No patient selected",
        initials: "--",
        age: 0,
        gender: "Other",
        phone: "",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }
    }
    const hydrated = loadBrowserPatientsStore(
      initialDesktopSession?.clinic_id || "default",
      initialPatients,
    )
    return hydrated[0] || initialPatients[0]
  })
  const [editingPatient, setEditingPatient] = useState<Patient | null>(null)
  const [dischargeTargetAdmission, setDischargeTargetAdmission] =
    useState<LocalIpdAdmissionRecord | null>(null)
  const [activeDischargeRecord, setActiveDischargeRecord] =
    useState<LocalIpdDischargeRecord | null>(null)
  const [isDischargeNewlyFinalized, setIsDischargeNewlyFinalized] =
    useState(false)
  const [isDischargeDraftPreview, setIsDischargeDraftPreview] =
    useState(false)
  const [autoPrintDischarge, setAutoPrintDischarge] = useState(false)
  const [dischargePreviewReturnPage, setDischargePreviewReturnPage] = useState<
    "patient-profile" | "discharge" | "settings"
  >("patient-profile")
  const [newPatientFormKey, setNewPatientFormKey] = useState(0)
  const [newPatientCareType, setNewPatientCareType] =
    useState<PatientCareType>("OPD")
  const [patientSaveFeedback, setPatientSaveFeedback] =
    useState<"added" | "updated" | null>(null)
  const [patientDeleteFeedback, setPatientDeleteFeedback] =
    useState<string | null>(null)

  useEffect(() => {
    if (!patientSaveFeedback) return
    const timer = window.setTimeout(() => {
      setPatientSaveFeedback(null)
    }, 3100)
    return () => window.clearTimeout(timer)
  }, [patientSaveFeedback])

  useEffect(() => {
    if (!patientDeleteFeedback) return
    const timer = window.setTimeout(() => {
      setPatientDeleteFeedback(null)
    }, 3600)
    return () => window.clearTimeout(timer)
  }, [patientDeleteFeedback])
  const [settingsKey, setSettingsKey] = useState(0)
  const [settingsInitialTab, setSettingsInitialTab] = useState("Doctor profile")
  const [activeDraftConsultationId, setActiveDraftConsultationId] =
    useState<string | null>(null)
  const navigationInterceptorRef = useRef<
    ((next: Page) => Promise<boolean | void> | boolean | void) | null
  >(null)

  const registerNavigationInterceptor = useCallback(
    (
      interceptor:
        | ((next: Page) => Promise<boolean | void> | boolean | void)
        | null,
    ) => {
      navigationInterceptorRef.current = interceptor
      return () => {
        if (navigationInterceptorRef.current === interceptor) {
          navigationInterceptorRef.current = null
        }
      }
    },
    [],
  )

  const [prescriptionPreviewReturnPage, setPrescriptionPreviewReturnPage] =
    useState<PrescriptionPreviewReturnPage>(
      initialPrescriptionPreviewReturnPage,
    )
  const hasFinalizedActiveConsultationRef = useRef<boolean>(false)
  const hasFinalizedBillRef = useRef<boolean>(false)
  const [viewingHistoricalPrescription, setViewingHistoricalPrescription] =
    useState<ViewingHistoricalPrescriptionState | null>(
      initialViewingHistoricalPrescription,
    )
  const [committedFinalizedPreview, setCommittedFinalizedPreview] =
    useState<ViewingHistoricalPrescriptionState | null>(null)
  const [patientProfileTab, setPatientProfileTab] = useState(
    initialPatientProfileTab,
  )
  const [
    activeConsultationPrescriptionRecord,
    setActiveConsultationPrescriptionRecord,
  ] = useState<LocalPrescriptionRecord | null>(null)
  useEffect(() => {
    if (
      activeConsultationPrescriptionRecord &&
      !doesRecordBelongToPatient(
        activeConsultationPrescriptionRecord.patient_id,
        selectedPatient,
      )
    ) {
      setActiveConsultationPrescriptionRecord(null)
      setCommittedFinalizedPreview(null)
      setActiveDraftConsultationId(null)
    }
    if (
      viewingHistoricalPrescription &&
      !doesRecordBelongToPatient(
        viewingHistoricalPrescription.record.patient_id,
        selectedPatient,
      )
    ) {
      setViewingHistoricalPrescription(null)
    }
  }, [
    selectedPatient?.id,
    selectedPatient?.displayId,
    selectedPatient?.patientCode,
    activeConsultationPrescriptionRecord,
    viewingHistoricalPrescription,
  ])
  const [billPreviewReturnPage, setBillPreviewReturnPage] =
    useState<"bill-form" | "settings" | "patient-profile">(
      initialBillPreviewReturnPage,
    )
  const [vitals, setVitals] = useState<Vitals>({
    systolic: "",
    diastolic: "",
    heartRate: "",
    spo2: "",
    bsl: "",
    temperature: "",
    height: "",
    weight: "",
  })
  const [consultationData, setConsultationData] = useState<ConsultationData>(
    createEmptyConsultationData,
  )
  const [darkMode, setDarkMode] = useState(
    () => window.localStorage.getItem("cliniqo-theme") === "dark",
  )
  const themeTransitionTimeoutRef = useRef<number | null>(null)
  const changeDarkMode = (enabled: boolean) => {
    const root = document.documentElement
    root.classList.add("theme-transitioning")
    if (themeTransitionTimeoutRef.current !== null) {
      window.clearTimeout(themeTransitionTimeoutRef.current)
    }
    setDarkMode(enabled)
    themeTransitionTimeoutRef.current = window.setTimeout(() => {
      root.classList.remove("theme-transitioning")
      themeTransitionTimeoutRef.current = null
    }, 320)
  }
  const [clinicalLibrary, setClinicalLibrary] =
    useState<ClinicalLibrary>(loadClinicalLibrary)
  const initialRxPrefs = loadPrescriptionLayoutPreferences()
  const [prescriptionBannerVisible, setPrescriptionBannerVisible] = useState(
    initialRxPrefs.bannerVisible,
  )
  const [showPrescriptionDoctorName, setShowPrescriptionDoctorName] =
    useState(initialRxPrefs.showDoctorName ?? true)
  const [prescriptionBannerImage, setPrescriptionBannerImage] = useState<{
    src: string
    name: string
  } | null>(initialRxPrefs.bannerImage)
  const [doctorSignatureImage, setDoctorSignatureImage] = useState<{
    src: string
    name: string
  } | null>(initialRxPrefs.signatureImage)
  const [showClinicLogo, setShowClinicLogo] = useState(
    initialRxPrefs.showClinicLogo,
  )
  const [showClinicEmail, setShowClinicEmail] = useState(
    initialRxPrefs.showClinicEmail,
  )
  const [showAllergyWarning, setShowAllergyWarning] = useState(
    initialRxPrefs.showAllergyWarning,
  )
  const [prescriptionTopSpacingMm, setPrescriptionTopSpacingMm] =
    useState<number>(() => initialRxPrefs.topSpacingMm || 0)
  const [dischargeLayout, setDischargeLayout] =
    useState<DischargeLayoutPreferences>(() =>
      loadDischargeLayoutPreferences(),
    )
  const [billLayout, setBillLayout] = useState<BillLayoutPreferences>(() =>
    loadBillLayoutPreferences(),
  )
  const [billData, setBillData] = useState<BillData>({
    invoiceNumber: "INV-2025-1048",
    date: "2025-07-01",
    status: "DRAFT",
    paymentStatus: "Unpaid",
    discount: 0,
    taxRatePercent: 0,
    items: [{ id: 1, description: "Consultation fee", quantity: 1, rate: 800 }],
  })
  const [patientFormFieldPreferences, setPatientFormFieldPreferences] =
    useState<PatientFormFieldPreferences>(() =>
      loadPatientFormFieldPreferences(),
    )
  const [customChiefComplaints, setCustomChiefComplaints] = useState<string[]>(
    () => loadCustomChiefComplaints(desktopSession?.clinic_id),
  )
  const [customDiagnoses, setCustomDiagnoses] = useState<string[]>(() =>
    loadCustomDiagnoses(desktopSession?.clinic_id),
  )

  const handleAddCustomChiefComplaint = (complaint: string) => {
    const updated = addCustomChiefComplaint(
      complaint,
      desktopSession?.clinic_id,
    )
    setCustomChiefComplaints(updated)
  }

  const handleAddCustomDiagnosis = (diagnosis: string) => {
    const updated = addCustomDiagnosis(diagnosis, desktopSession?.clinic_id)
    setCustomDiagnoses(updated)
  }

  useEffect(() => {
    if (!desktopSession?.clinic_id) return
    const clinicId = desktopSession.clinic_id
    const clinicRxPrefs = loadPrescriptionLayoutPreferences(clinicId)
    setPrescriptionBannerVisible(clinicRxPrefs.bannerVisible)
    setShowPrescriptionDoctorName(clinicRxPrefs.showDoctorName ?? true)
    if (clinicRxPrefs.bannerImage)
      setPrescriptionBannerImage(clinicRxPrefs.bannerImage)
    if (clinicRxPrefs.signatureImage)
      setDoctorSignatureImage(clinicRxPrefs.signatureImage)
    setShowClinicLogo(clinicRxPrefs.showClinicLogo)
    setShowClinicEmail(clinicRxPrefs.showClinicEmail)
    setShowAllergyWarning(clinicRxPrefs.showAllergyWarning)
    setPrescriptionTopSpacingMm(clinicRxPrefs.topSpacingMm || 0)

    const clinicBillPrefs = loadBillLayoutPreferences(clinicId)
    setBillLayout(clinicBillPrefs)

    const clinicDischargePrefs = loadDischargeLayoutPreferences(clinicId)
    setDischargeLayout(clinicDischargePrefs)

    const clinicPatientFormPrefs = loadPatientFormFieldPreferences(clinicId)
    setPatientFormFieldPreferences(clinicPatientFormPrefs)

    setCustomChiefComplaints(loadCustomChiefComplaints(clinicId))
    setCustomDiagnoses(loadCustomDiagnoses(clinicId))
    setClinicalLibrary(loadClinicalLibrary(clinicId))
    if (
      !desktopSession.role ||
      desktopSession.role.toUpperCase() === "OWNER"
    ) {
      void resolveClinicOwnerDoctor(clinicId, desktopSession)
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
      if (detail.type === "doctor" && detail.profile?.full_name) {
        setDesktopSession((prev) =>
          prev ? { ...prev, doctor_name: detail.profile.full_name } : prev,
        )
        if (desktopSessionRef.current) {
          desktopSessionRef.current = {
            ...desktopSessionRef.current,
            doctor_name: detail.profile.full_name,
          }
        }
      }
      if (detail.type === "clinic" && detail.profile?.name) {
        setDesktopSession((prev) =>
          prev ? { ...prev, clinic_name: detail.profile.name } : prev,
        )
        if (desktopSessionRef.current) {
          desktopSessionRef.current = {
            ...desktopSessionRef.current,
            clinic_name: detail.profile.name,
          }
        }
      }
    }

    window.addEventListener("cliniqo:profile-updated", handleProfileUpdate)
    return () => {
      window.removeEventListener("cliniqo:profile-updated", handleProfileUpdate)
    }
  }, [])

  const updatePrescriptionBannerVisible = (visible: boolean) => {
    setPrescriptionBannerVisible(visible)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: visible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updatePrescriptionBannerImage = (
    image: { src: string; name: string } | null,
  ) => {
    setPrescriptionBannerImage(image)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: image,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateDoctorSignatureImage = (
    image: { src: string; name: string } | null,
  ) => {
    setDoctorSignatureImage(image)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: image,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateShowClinicLogo = (visible: boolean) => {
    setShowClinicLogo(visible)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo: visible,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateShowClinicEmail = (visible: boolean) => {
    setShowClinicEmail(visible)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail: visible,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateShowAllergyWarning = (visible: boolean) => {
    setShowAllergyWarning(visible)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning: visible,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateShowPrescriptionDoctorName = (visible: boolean) => {
    setShowPrescriptionDoctorName(visible)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: visible,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: prescriptionTopSpacingMm,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updatePrescriptionTopSpacingMm = (spacing: number) => {
    const clamped = Math.max(0, Math.min(60, spacing))
    setPrescriptionTopSpacingMm(clamped)
    savePrescriptionLayoutPreferences(
      {
        bannerVisible: prescriptionBannerVisible,
        showDoctorName: showPrescriptionDoctorName,
        showClinicLogo,
        showClinicEmail,
        showAllergyWarning,
        topSpacingMm: clamped,
        bannerImage: prescriptionBannerImage,
        signatureImage: doctorSignatureImage,
      },
      desktopSession?.clinic_id,
    )
  }

  const updateBillLayout = (layout: BillLayoutPreferences) => {
    setBillLayout(layout)
    saveBillLayoutPreferences(layout, desktopSession?.clinic_id)
  }

  const updateDischargeLayout = (
    patch: Partial<DischargeLayoutPreferences>,
  ) => {
    setDischargeLayout((prev) => {
      const next: DischargeLayoutPreferences = {
        ...prev,
        ...patch,
        topSpacingMm:
          typeof patch.topSpacingMm === "number"
            ? Math.max(0, Math.min(60, patch.topSpacingMm))
            : prev.topSpacingMm,
      }
      saveDischargeLayoutPreferences(next, desktopSession?.clinic_id)
      return next
    })
  }

  const updatePatientFormFieldPreferences = (
    prefs: PatientFormFieldPreferences,
  ) => {
    setPatientFormFieldPreferences(prefs)
    savePatientFormFieldPreferences(prefs, desktopSession?.clinic_id)
  }

  const updatePatientMedicalInfo = (
    allergies: string[],
    conditions: string[],
  ) => {
    setSelectedPatient((prev) => ({ ...prev, allergies, conditions }))
    setPatientRecords((prev) =>
      prev.map((p) =>
        p.id === selectedPatient.id ? { ...p, allergies, conditions } : p,
      ),
    )
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      saveLocalPatient({
        id: selectedPatient.id,
        clinic_id: desktopSession.clinic_id,
        patient_code: selectedPatient.displayId || selectedPatient.id,
        name: selectedPatient.name,
        phone: selectedPatient.phone,
        gender: selectedPatient.gender,
        date_of_birth: selectedPatient.dateOfBirth || null,
        age: selectedPatient.age,
        allergies,
        conditions,
      }).catch(console.error)
    }
  }

  const [maxAllocatedSeq, setMaxAllocatedSeq] = useState<number>(() => {
    if (typeof window !== "undefined" && window.localStorage) {
      const stored =
        window.localStorage.getItem(
          `cliniqo_last_patient_seq_${desktopSession?.clinic_id || "default"}`,
        ) || window.localStorage.getItem("cliniqo_last_patient_seq")
      if (stored) {
        const parsed = parseInt(stored, 10)
        if (!isNaN(parsed) && parsed > 0) return parsed
      }
    }
    return 0
  })

  // Determine highest sequential number among existing patient records
  const highestSeqInRecords = Math.max(
    0,
    ...patientRecords.map((p) => {
      const raw = p.displayId || p.patientCode || p.id || ""
      return parseSequentialPatientId(raw) || 0
    }),
  )

  const effectiveMaxSeq = Math.max(maxAllocatedSeq, highestSeqInRecords)

  useEffect(() => {
    if (effectiveMaxSeq > maxAllocatedSeq) {
      setMaxAllocatedSeq(effectiveMaxSeq)
      if (typeof window !== "undefined" && window.localStorage) {
        const key = `cliniqo_last_patient_seq_${desktopSession?.clinic_id || "default"}`
        window.localStorage.setItem(key, String(effectiveMaxSeq))
        window.localStorage.setItem(
          "cliniqo_last_patient_seq",
          String(effectiveMaxSeq),
        )
      }
    }
  }, [effectiveMaxSeq, maxAllocatedSeq, desktopSession?.clinic_id])

  const nextPatientId = formatSequentialPatientId(effectiveMaxSeq + 1)

  useEffect(() => {
    if (!isTauriDesktop() || !desktopSession?.clinic_id) return
    getNextPatientCode(desktopSession.clinic_id)
      .then((code) => {
        if (code) {
          const seq = parseSequentialPatientId(code)
          if (seq && seq > 1) {
            setMaxAllocatedSeq((prev) => Math.max(prev, seq - 1))
          }
        }
      })
      .catch(() => {})
  }, [desktopSession?.clinic_id])
  const [showConflictModal, setShowConflictModal] = useState(false)
  const [showShortcutsModal, setShowShortcutsModal] = useState(false)
  const [targetConflictId, setTargetConflictId] = useState<string | null>(null)
  const [conflictsCount, setConflictsCount] = useState(0)
  const [patientsRefreshTrigger, setPatientsRefreshTrigger] = useState(0)
  const isDeletingPatientRef = useRef(false)

  const refreshInitialPatientSlice = useCallback(
    async (clinicId: string, selectFirst = false) => {
      const pageRes = await getLocalPatientsPage({
        clinic_id: clinicId,
        sort: "Created Date (newest first)",
        limit: 50,
        offset: 0,
      })
      if (pageRes.items.length > 0) {
        const mapped = pageRes.items.map(mapLocalRecordToPatient)
        setPatientRecords(mapped)
        if (selectFirst) {
          setSelectedPatient(mapped[0])
        }
        return mapped
      }
      setPatientRecords([])
      return []
    },
    [],
  )

  // Poll sync status to keep conflict count updated in desktop mode
  useEffect(() => {
    if (!isTauriDesktop() || !desktopSession?.clinic_id) return
    let mounted = true
    const updateConflictCount = async () => {
      try {
        const st = await getSyncStatus()
        if (mounted && st) {
          setConflictsCount(st.conflicts_count)
        }
      } catch {
        // Safe closed
      }
    }
    updateConflictCount()
    const interval = setInterval(updateConflictCount, 3000)
    return () => {
      mounted = false
      clearInterval(interval)
    }
  }, [desktopSession?.clinic_id])

  const handleOpenConflicts = (conflictId?: string) => {
    setTargetConflictId(conflictId || null)
    setShowConflictModal(true)
  }

  const handleConflictResolved = async () => {
    if (desktopSession?.clinic_id) {
      try {
        await refreshInitialPatientSlice(desktopSession.clinic_id, false)
        setPatientsRefreshTrigger((v) => v + 1)
        if (selectedPatient?.id && selectedPatient.id !== "PT-INIT") {
          const freshSelected = await getLocalPatientById(
            desktopSession.clinic_id,
            selectedPatient.id,
          )
          if (freshSelected) {
            setSelectedPatient(mapLocalRecordToPatient(freshSelected))
          }
        }
        const st = await getSyncStatus()
        if (st) {
          setConflictsCount(st.conflicts_count)
        }
      } catch (err) {
        console.warn(
          "[Cliniqo Desktop] Failed to refresh local state after conflict resolution:",
          err,
        )
      }
    }
  }

  const loadAndMergeLocalFormulary = async (clinicId: string) => {
    try {
      if (isTauriDesktop()) {
        try {
          const summary = await getInventoryStockSummary(clinicId)
          if (!summary || summary.total_products === 0) {
            const { default: stockReportData } = await import(
              "./data/stock-report-18-10-26.json"
            )
            await importInventoryStock(clinicId, stockReportData as any, false)
          }
        } catch {}
      }
      const items = await getLocalFormulary(clinicId)
      if (items && items.length > 0) {
        setClinicalLibrary((prevLibrary) => {
          let updated = false
          const defs = [...prevLibrary.MedicineDefinitions]
          const meds = [...prevLibrary.Medicines]

          for (const item of items) {
            const trimmedName = item.name.trim()
            const trimmedFormulation = item.formulation.trim()
            const trimmedStrength = (item.strength || "").trim()

            const idx = defs.findIndex(
              (d) =>
                d.name.trim().toLowerCase() === trimmedName.toLowerCase() &&
                d.formulation.trim().toLowerCase() ===
                  trimmedFormulation.toLowerCase() &&
                (d.strength || "").trim().toLowerCase() ===
                  trimmedStrength.toLowerCase(),
            )

            if (idx === -1) {
              defs.push({
                id: item.id,
                name: trimmedName,
                formulation: trimmedFormulation,
                strength: trimmedStrength,
                activeIngredient: item.active_ingredient || undefined,
                defaultDosage: item.default_dosage || undefined,
                defaultRoute: item.default_route || undefined,
                defaultFrequency: item.default_frequency || undefined,
                defaultDuration: item.default_duration || undefined,
                defaultInstructions: item.default_instructions || undefined,
              })
              if (
                !meds.some(
                  (m) => m.trim().toLowerCase() === trimmedName.toLowerCase(),
                )
              ) {
                meds.push(trimmedName)
              }
              updated = true
            } else if (item.active_ingredient && !defs[idx].activeIngredient) {
              defs[idx] = {
                ...defs[idx],
                activeIngredient: item.active_ingredient,
              }
              updated = true
            }
          }

          if (!updated) return prevLibrary
          return {
            ...prevLibrary,
            Medicines: meds,
            MedicineDefinitions: defs,
          }
        })
      }
    } catch (err) {
      console.warn("[Cliniqo Desktop] Failed to load local formulary:", err)
    }
  }

  const loadAndMergeChiefComplaints = async (_clinicId: string) => {
    // Custom chief complaints are persisted incrementally on consultation finalization;
    // avoid decrypting all clinic consultations eagerly during session startup.
    return
  }

  // Desktop session bootstrap: check active in-memory session or restore via DPAPI refresh token
  useEffect(() => {
    if (!isTauriDesktop()) return

    let mounted = true

    const applyRestoredSession = async (restored: {
      session: DesktopSessionContext
      clinics: any[]
      active_clinic_id: string
    }) => {
      desktopSessionRef.current = restored.session
      setDesktopSession(restored.session)
      if (restored.clinics.length > 0 && restored.session.clinic_id) {
        try {
          await refreshInitialPatientSlice(restored.session.clinic_id, true)
        } catch (err) {
          console.warn("[Cliniqo Desktop] Failed to load local patients:", err)
        }
        setPage((curr) =>
          curr === "login" || curr === "register" ? "dashboard" : curr,
        )
        loadAndMergeLocalFormulary(restored.session.clinic_id).catch(() => {})
        startCatalogueSync().catch(() => {})
      } else {
        // Incomplete onboarding: restored refresh token valid, but 0 clinics -> resume setup!
        const doctorData = {
          id: restored.session.doctor_id,
          email: restored.session.doctor_email,
          fullName: restored.session.doctor_name,
          accessToken: "",
        }
        onboardingDoctorRef.current = doctorData
        setOnboardingDoctor(doctorData)
        setPage("setup")
      }
      setIsRestoringSession(false)
    }

    async function bootstrapDesktopSession() {
      if (mounted) {
        setStartupError(null)
        setIsRestoringSession(true)
      }
      try {
        const active = await getDesktopSession()
        const nowSec = Math.floor(Date.now() / 1000)
        if (active && (active.is_offline || active.expires_at > nowSec)) {
          if (mounted) {
            desktopSessionRef.current = active
            setDesktopSession(active)
            if (active.clinic_id) {
              try {
                await refreshInitialPatientSlice(active.clinic_id, true)
              } catch (err) {
                console.warn(
                  "[Cliniqo Desktop] Failed to load local patients:",
                  err,
                )
              }
              setPage((curr) =>
                curr === "login" || curr === "register" ? "dashboard" : curr,
              )
              loadAndMergeLocalFormulary(active.clinic_id).catch(() => {})
              startCatalogueSync().catch(() => {})
            } else {
              // Incomplete onboarding: session established but clinic not created yet
              const doctorData = {
                id: active.doctor_id,
                email: active.doctor_email,
                fullName: active.doctor_name,
                accessToken: "",
              }
              onboardingDoctorRef.current = doctorData
              setOnboardingDoctor(doctorData)
              setPage("setup")
            }
            setIsRestoringSession(false)
          }
          return
        }

        const hasToken = await hasPersistedRefreshToken()
        if (hasToken) {
          const restored = await refreshDesktopSession()
          if (restored && mounted) {
            await applyRestoredSession(restored)
            return
          }

          // Fallback to offline session restoration if online refresh couldn't proceed
          const offlineRestored = await restoreOfflineDesktopSession()
          if (offlineRestored && mounted) {
            await applyRestoredSession(offlineRestored)
            return
          }
        }

        if (mounted) {
          desktopSessionRef.current = null
          setDesktopSession(null)
          onboardingDoctorRef.current = null
          setOnboardingDoctor(null)
          setPage("login")
          setIsRestoringSession(false)
        }
      } catch (err) {
        console.warn("[Cliniqo Desktop] Session bootstrap error:", err)
        if (mounted) {
          try {
            const offlineRestored = await restoreOfflineDesktopSession()
            if (offlineRestored) {
              await applyRestoredSession(offlineRestored)
              return
            }
          } catch {}

          const hasToken = await hasPersistedRefreshToken().catch(() => false)
          if (!hasToken) {
            desktopSessionRef.current = null
            setDesktopSession(null)
            onboardingDoctorRef.current = null
            setOnboardingDoctor(null)
            setPage("login")
            setIsRestoringSession(false)
            return
          }

          setStartupError(
            err instanceof Error && err.message
              ? err.message
              : "Could not unlock your local encrypted workspace. You can retry or sign in again.",
          )
        }
      }
    }

    bootstrapDesktopSession()
    return () => {
      mounted = false
    }
  }, [bootstrapAttempt])

  const applyAuthoritativeUpdaterState = useCallback(
    (snap: UpdaterStateSnapshot) => {
      setUpdaterState(snap)
      if (snap.completion_status && snap.completion_status.status !== "none") {
        setUpdateCompletionNotice(snap.completion_status)
      }

      const busyDownload =
        snap.stage === "downloading" ||
        snap.stage === "downloaded" ||
        snap.stage === "verifying" ||
        snap.stage === "verified"
      setIsDownloadingAppUpdate(busyDownload)
      setIsInstallingAppUpdate(
        snap.stage === "installing" || snap.stage === "installed",
      )

      if (
        snap.target_version &&
        snap.download_url &&
        snap.stage !== "up-to-date" &&
        snap.stage !== "relaunched" &&
        snap.stage !== "idle"
      ) {
        setAvailableUpdate((prev) => ({
          available: true,
          current_version: snap.current_version,
          target_version: snap.target_version,
          release_notes: snap.release_notes,
          pub_date: snap.pub_date,
          download_url: snap.download_url,
          signature: snap.signature,
          endpoint: prev?.endpoint || "",
          checked_at: prev?.checked_at || new Date().toISOString(),
        }))
      } else if (snap.stage === "up-to-date" || snap.stage === "relaunched") {
        setAvailableUpdate(null)
      }

      if (snap.error) {
        setAppUpdateError(snap.error)
      } else if (
        snap.stage === "downloading" ||
        snap.stage === "ready-to-install" ||
        snap.stage === "installing" ||
        snap.stage === "up-to-date" ||
        snap.stage === "relaunched"
      ) {
        setAppUpdateError(null)
      }
    },
    [],
  )

  // Startup auto-update check and post-update completion/recovery detection (desktop only)
  useEffect(() => {
    if (!isTauriDesktop()) return
    let mounted = true
    let unlistenProgress: (() => void) | null = null
    let unlistenState: (() => void) | null = null

    onUpdaterProgress((evt) => {
      if (!mounted) return
      setAppUpdateProgress(evt)
      if (evt.stage === "ready-to-install" || evt.stage === "verified") {
        setIsDownloadingAppUpdate(false)
      }
      if (evt.stage === "error" || evt.stage === "cancelled") {
        setIsDownloadingAppUpdate(false)
        setIsInstallingAppUpdate(false)
      }
    }).then((fn) => {
      if (mounted) {
        unlistenProgress = fn
      } else {
        fn()
      }
    })

    onUpdaterState((snap) => {
      if (!mounted) return
      applyAuthoritativeUpdaterState(snap)
    }).then((fn) => {
      if (mounted) {
        unlistenState = fn
      } else {
        fn()
      }
    })

    const runStartupUpdateChecks = async () => {
      let currentStage: string | undefined
      try {
        const initialSnap = await getUpdaterState()
        if (mounted && initialSnap) {
          currentStage = initialSnap.stage
          applyAuthoritativeUpdaterState(initialSnap)
        }
      } catch {}

      try {
        const completion = await getUpdateCompletionStatus()
        if (mounted && completion && completion.status !== "none") {
          setUpdateCompletionNotice(completion)
        }
      } catch {}

      // Do not interrupt an already active/staged update flow
      if (
        currentStage === "downloading" ||
        currentStage === "downloaded" ||
        currentStage === "verifying" ||
        currentStage === "verified" ||
        currentStage === "ready-to-install" ||
        currentStage === "installing"
      ) {
        return
      }

      try {
        const update = await checkAppUpdate()
        if (mounted && update?.available && update.download_url && update.target_version) {
          setAvailableUpdate(update)
        }
      } catch {
        // Silent ignore on startup when offline
      }
    }

    const timer = setTimeout(runStartupUpdateChecks, 1500)
    return () => {
      mounted = false
      clearTimeout(timer)
      if (unlistenProgress) unlistenProgress()
      if (unlistenState) unlistenState()
    }
  }, [applyAuthoritativeUpdaterState])

  const handleDownloadAppUpdate = useCallback(async () => {
    const dlUrl = updaterState?.download_url || availableUpdate?.download_url
    const targetVer = updaterState?.target_version || availableUpdate?.target_version
    const sig = updaterState?.signature ?? availableUpdate?.signature
    if (!dlUrl || !targetVer || isDownloadingAppUpdate || isInstallingAppUpdate) return

    setIsDownloadingAppUpdate(true)
    setAppUpdateError(null)
    setAppUpdateProgress({
      stage: "downloading",
      target_version: targetVer,
      downloaded_bytes: 0,
      total_bytes: null,
      percent: 0,
      message: `Downloading Cliniqo v${targetVer}...`,
    })
    try {
      await downloadAndVerifyUpdate(dlUrl, targetVer, sig)
    } catch (err: unknown) {
      setAppUpdateError(err instanceof Error ? err.message : String(err))
      setAppUpdateProgress(null)
    } finally {
      setIsDownloadingAppUpdate(false)
    }
  }, [
    availableUpdate,
    updaterState,
    isDownloadingAppUpdate,
    isInstallingAppUpdate,
  ])

  const handleTriggerStartupUpdate = useCallback(async () => {
    const targetVer = updaterState?.target_version || availableUpdate?.target_version
    if (!targetVer || isDownloadingAppUpdate || isInstallingAppUpdate) return
    setIsInstallingAppUpdate(true)
    setAppUpdateError(null)
    setAppUpdateProgress({
      stage: "installing",
      target_version: targetVer,
      downloaded_bytes: 0,
      total_bytes: null,
      percent: 100,
      message: `Stopping background sync and installing Cliniqo v${targetVer}...`,
    })
    try {
      // Flush active consultation or patient draft before terminating process
      if (navigationInterceptorRef.current) {
        await navigationInterceptorRef.current("dashboard")
      }

      // Stop workers, checkpoint WAL, elevate via UAC, exit cleanly & relaunch automatically
      const res = await installStagedUpdate(targetVer)
      if (!res.install_initiated) {
        setIsInstallingAppUpdate(false)
      }
    } catch (err: unknown) {
      setAppUpdateError(err instanceof Error ? err.message : String(err))
      setAppUpdateProgress(null)
      setIsInstallingAppUpdate(false)
    }
  }, [
    availableUpdate,
    updaterState,
    isDownloadingAppUpdate,
    isInstallingAppUpdate,
  ])

  // Proactive background session renewal before access token expiry
  useEffect(() => {
    if (!isTauriDesktop()) return
    const interval = setInterval(async () => {
      const current = desktopSessionRef.current || desktopSession
      if (!current || current.is_offline) return
      const nowSec = Math.floor(Date.now() / 1000)
      if (current.expires_at - nowSec < 180) {
        try {
          const refreshed = await refreshDesktopSession()
          if (refreshed?.session) {
            desktopSessionRef.current = refreshed.session
            setDesktopSession(refreshed.session)
          }
        } catch (e) {
          console.warn("[Cliniqo Desktop] Background proactive refresh:", e)
        }
      }
    }, 60000)
    return () => clearInterval(interval)
  }, [desktopSession])

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode)
    window.localStorage.setItem("cliniqo-theme", darkMode ? "dark" : "light")
  }, [darkMode])

  useEffect(() => {
    window.localStorage.setItem(
      "cliniqo-clinical-library",
      JSON.stringify(clinicalLibrary),
    )
  }, [clinicalLibrary])

  const go = async (next: Page, sessionOverride?: DesktopSessionContext | null) => {
    if (navigationInterceptorRef.current && next !== page) {
      try {
        const allowNavigation = await navigationInterceptorRef.current(next)
        if (allowNavigation === false) {
          return
        }
      } catch (err) {
        console.warn("[Cliniqo Navigation] Interceptor failed:", err)
      }
    }
    const effectiveSession =
      sessionOverride !== undefined
        ? sessionOverride
        : desktopSessionRef.current || desktopSession
    const effectiveOnboarding = onboardingDoctorRef.current || onboardingDoctor

    // Desktop Route Guard:
    // When running inside Tauri desktop container, do not allow navigation to protected pages without verified session
    if (
      isTauriDesktop() &&
      !effectiveSession &&
      next !== "login" &&
      next !== "register"
    ) {
      setPage("login")
      return
    }

    if (next === "patient-form" && !editingPatient) {
      const clinicId = effectiveSession?.clinic_id || "default"
      try {
        window.localStorage.removeItem(`cliniqo_draft_patient_${clinicId}`)
        window.localStorage.removeItem("cliniqo_draft_patient_default")
      } catch {}
      setNewPatientFormKey((k) => k + 1)
    }

    if (next === "preview") {
      const isFinalized = hasFinalizedActiveConsultationRef.current
      const { returnPage, clearHistorical, settingsTab } =
        resolvePrescriptionPreviewNavigation(
          page,
          prescriptionPreviewReturnPage,
          isFinalized,
        )
      setPrescriptionPreviewReturnPage(returnPage)
      if (settingsTab) {
        setSettingsInitialTab(settingsTab)
      }
      if (clearHistorical) {
        setViewingHistoricalPrescription(null)
      }
    }
    if (next === "consultation") {
      if (
        !selectedPatient ||
        !selectedPatient.id ||
        selectedPatient.id === "PT-INIT"
      ) {
        setActiveConsultationPrescriptionRecord(null)
        setActiveDraftConsultationId(null)
        setCommittedFinalizedPreview(null)
        setViewingHistoricalPrescription(null)
      } else if (
        activeConsultationPrescriptionRecord &&
        !doesRecordBelongToPatient(
          activeConsultationPrescriptionRecord.patient_id,
          selectedPatient,
        )
      ) {
        setActiveConsultationPrescriptionRecord(null)
        setActiveDraftConsultationId(null)
        setCommittedFinalizedPreview(null)
        setViewingHistoricalPrescription(null)
      }
    }
    if (next !== "preview") {
      hasFinalizedActiveConsultationRef.current = false
      setCommittedFinalizedPreview(null)
    }
    if (shouldClearHistoricalPrescriptionOnNavigation(next)) {
      setViewingHistoricalPrescription(null)
    }
    if (next === "bill-preview") {
      const isFinalized =
        hasFinalizedBillRef.current || billData.status === "FINALIZED"
      const { returnPage, settingsTab } = resolveBillPreviewNavigation(
        page,
        billPreviewReturnPage,
        isFinalized,
      )
      setBillPreviewReturnPage(returnPage)
      if (settingsTab) {
        setSettingsInitialTab(settingsTab)
      }
    }
    if (next !== "bill-preview") {
      hasFinalizedBillRef.current = false
    }
    if (page === "bill-preview" && next === "patient-profile") {
      const targetId =
        billData.patientId ||
        (selectedPatient && selectedPatient.id !== "PT-INIT"
          ? selectedPatient.id
          : undefined) ||
        (typeof window !== "undefined"
          ? window.localStorage.getItem("cliniqo_active_bill_patient_id") || undefined
          : undefined)
      if (targetId) {
        const matched = patientRecords.find(
          (p) =>
            p.id === targetId ||
            p.displayId === targetId ||
            p.patientCode === targetId,
        )
        if (matched) {
          setSelectedPatient(matched)
        }
      }
      setPatientProfileTab("Invoices")
    }
    if (page === "patient-form" && next !== "patient-form") {
      setNewPatientCareType("OPD")
      setEditingPatient(null)
    }
    if (next === "patient-form") {
      setEditingPatient(null)
      setNewPatientFormKey((k) => k + 1)
    }
    if (next === "discharge-preview" && page === "settings") {
      setDischargePreviewReturnPage("settings")
      setIsDischargeNewlyFinalized(false)
      setIsDischargeDraftPreview(false)
      setSettingsInitialTab("Discharge Card")
    }
    if (
      next === "settings" &&
      page !== "preview" &&
      page !== "bill-preview" &&
      page !== "discharge-preview"
    ) {
      setSettingsInitialTab("Doctor profile")
    }
    setPage(next)
    setSidebarOpen(false)
    window.scrollTo({ top: 0, behavior: "instant" })
  }

  const logout = async () => {
    if (isTauriDesktop()) {
      try {
        await logoutDesktopSession()
      } catch (err) {
        console.warn("[Cliniqo Desktop] Error during logout:", err)
      }
    }
    desktopSessionRef.current = null
    setDesktopSession(null)
    onboardingDoctorRef.current = null
    setOnboardingDoctor(null)
    setPatientRecords([])
    setSelectedPatient({
      id: "PT-INIT",
      name: "No patient selected",
      initials: "--",
      age: 0,
      gender: "Other",
      phone: "",
      lastVisit: "No visits yet",
      allergies: [],
      conditions: [],
    })
    setConsultationData(createEmptyConsultationData())
    setActiveDraftConsultationId(null)
    setViewingHistoricalPrescription(null)
    setCommittedFinalizedPreview(null)
    setActiveConsultationPrescriptionRecord(null)
    hasFinalizedActiveConsultationRef.current = false
    setVitals({
      systolic: "",
      diastolic: "",
      heartRate: "",
      spo2: "",
      bsl: "",
      temperature: "",
      height: "",
      weight: "",
    })
    go("login", null)
  }

  useEffect(() => {
    setConsultationActiveState(page === "consultation").catch(() => {})
  }, [page])

  useEffect(() => {
    if (isTauriDesktop()) return
    saveBrowserPatientsStore(
      desktopSession?.clinic_id || "default",
      patientRecords,
    )
  }, [patientRecords, desktopSession?.clinic_id])

  const openPatient = (patient: Patient) => {
    let resolvedPatient = patient
    if (!isTauriDesktop()) {
      const summary = getBrowserPatientIpdSummary(
        desktopSession?.clinic_id || "default",
        patient.id,
      )
      if (summary.uhid || summary.ipdStatus || summary.activeAdmissionId) {
        resolvedPatient = {
          ...patient,
          uhid: summary.uhid || patient.uhid,
          ipdStatus: summary.ipdStatus || patient.ipdStatus,
          activeAdmissionId: summary.activeAdmissionId,
        }
      }
    }
    setSelectedPatient(resolvedPatient)
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      getLocalPatientById(desktopSession.clinic_id, patient.id)
        .then((fresh) => {
          if (fresh) {
            const mapped = mapLocalRecordToPatient(fresh)
            setSelectedPatient((curr) => (curr.id === patient.id ? mapped : curr))
          }
        })
        .catch(() => {})
    }
    setPatientSaveFeedback(null)
    setActiveDraftConsultationId(null)
    setConsultationData(createEmptyConsultationData())
    setViewingHistoricalPrescription(null)
    setCommittedFinalizedPreview(null)
    setActiveConsultationPrescriptionRecord(null)
    hasFinalizedActiveConsultationRef.current = false
    setVitals({
      systolic: "",
      diastolic: "",
      heartRate: "",
      spo2: "",
      bsl: "",
      temperature: "",
      height: "",
      weight: "",
    })
    setDischargeTargetAdmission(null)
    setActiveDischargeRecord(null)
    setIsDischargeNewlyFinalized(false)
    setIsDischargeDraftPreview(false)
    setPatientProfileTab("Overview")
    go("patient-profile")
  }

  const syncPatientIpdState = async (
    patientId: string,
    latestAdmission?: LocalIpdAdmissionRecord,
  ) => {
    setPatientsRefreshTrigger((v) => v + 1)
    if (latestAdmission) {
      setDischargeTargetAdmission((curr) =>
        curr &&
        curr.id === latestAdmission.id &&
        curr.patient_id === patientId
          ? latestAdmission
          : curr,
      )
    }
    const applyIpdUpdate = (p: Patient): Patient => {
      if (p.id !== patientId) return p
      if (latestAdmission) {
        return {
          ...p,
          uhid: latestAdmission.uhid,
          ipdStatus: latestAdmission.status,
          activeAdmissionId:
            latestAdmission.status === "ADMITTED" ||
            latestAdmission.status === "UNDER_TREATMENT"
              ? latestAdmission.id
              : undefined,
        }
      }
      return {
        ...p,
        ipdStatus: "DISCHARGED",
        activeAdmissionId: undefined,
      }
    }
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      try {
        const fresh = await getLocalPatientById(
          desktopSession.clinic_id,
          patientId,
        )
        if (fresh) {
          const mapped = mapLocalRecordToPatient(fresh)
          setSelectedPatient(mapped)
          setPatientRecords((recs) =>
            recs.map((r) => (r.id === patientId ? mapped : r)),
          )
          return
        }
      } catch {}
    }
    setSelectedPatient((prev) => applyIpdUpdate(prev))
    setPatientRecords((recs) => recs.map(applyIpdUpdate))
  }

  const syncClinicalLibraryFromMedicines = (
    medicines: Array<{
      name?: string
      formulation?: string
      strength?: string
      dose?: string
      frequency?: string
      duration?: string
      food?: string
    }>,
  ) => {
    let currentLib = clinicalLibrary
    const clinicId = desktopSession?.clinic_id
    for (const m of medicines) {
      if (m.name?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Medicines",
          m.name.trim(),
          clinicId,
        )
      }
      if (m.formulation?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Formulations",
          m.formulation.trim(),
          clinicId,
        )
      }
      if (m.strength?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Strengths",
          m.strength.trim(),
          clinicId,
        )
      }
      if (m.dose?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Doses",
          m.dose.trim(),
          clinicId,
        )
      }
      if (m.frequency?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Frequencies",
          m.frequency.trim(),
          clinicId,
        )
      }
      if (m.duration?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "Durations",
          m.duration.trim(),
          clinicId,
        )
      }
      if (m.food?.trim()) {
        currentLib = addClinicalLibraryItem(
          currentLib,
          "FoodInstructions",
          m.food.trim(),
          clinicId,
        )
      }
    }
    setClinicalLibrary(currentLib)
  }

  const openDischargePage = (admission: LocalIpdAdmissionRecord) => {
    setDischargeTargetAdmission(admission)
    setActiveDischargeRecord(null)
    setIsDischargeNewlyFinalized(false)
    setIsDischargeDraftPreview(false)
    go("discharge")
  }

  const startDischargeFromQuickAction = async (
    patient: Patient,
    admission: LocalIpdAdmissionRecord,
  ) => {
    let resolvedPatient = patient
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      try {
        const fresh = await getLocalPatientById(
          desktopSession.clinic_id,
          patient.id,
        )
        if (fresh) {
          resolvedPatient = mapLocalRecordToPatient(fresh)
        }
      } catch {}
    }
    setSelectedPatient(resolvedPatient)
    setViewingHistoricalPrescription(null)
    openDischargePage(admission)
  }

  const openDischargePreview = async (admission: LocalIpdAdmissionRecord) => {
    setDischargeTargetAdmission(admission)
    setIsDischargeNewlyFinalized(false)
    setIsDischargeDraftPreview(false)
    setDischargePreviewReturnPage("patient-profile")
    try {
      const card = await getIpdDischargeCard(
        desktopSession?.clinic_id || "default",
        admission.id,
      )
      setActiveDischargeRecord(card)
    } catch {
      setActiveDischargeRecord(null)
    }
    go("discharge-preview")
  }

  const startConsultation = async (patient: Patient) => {
    if (isStartingConsultationRef.current) return
    if (!patient || !patient.id || patient.id === "PT-INIT") {
      alert("No valid patient selected for consultation.")
      return
    }
    isStartingConsultationRef.current = true
    try {
      setSelectedPatient(patient)
      setPatientSaveFeedback(null)
      setActiveDraftConsultationId(null)
      setViewingHistoricalPrescription(null)
      setCommittedFinalizedPreview(null)
      setActiveConsultationPrescriptionRecord(null)

      let initialConditions = patient.conditions || []
      if (isTauriDesktop() && desktopSession?.clinic_id) {
        try {
          const carriedConditions = await getLatestPatientMedicalHistory(
            desktopSession.clinic_id,
            patient.id,
          )
          if (carriedConditions.length > 0) {
            initialConditions = carriedConditions
          }
        } catch {}
      }

      // Clear any left-behind draft so starting a new consultation starts completely fresh
      try {
        const draftKey = `cliniqo_draft_consultation_${desktopSession?.clinic_id || "default"}_${patient.id}`
        window.localStorage.removeItem(draftKey)
      } catch {}

      const emptyData = createEmptyConsultationData()
      emptyData.conditions = initialConditions
      emptyData.allergies = []
      emptyData.attendingDoctorId = patient.attendingDoctorId || undefined
      emptyData.attendingDoctorName = patient.attendingDoctorName
      emptyData.attendingDoctorQualification =
        patient.attendingDoctorQualification
      emptyData.attendingDoctorRegistration =
        patient.attendingDoctorRegistration
      setConsultationData(emptyData)
      setVitals({
        systolic: "",
        diastolic: "",
        heartRate: "",
        spo2: "",
        bsl: "",
        temperature: "",
        height: "",
        weight: "",
      })
      go("consultation")
    } finally {
      setTimeout(() => {
        isStartingConsultationRef.current = false
      }, 500)
    }
  }

  const resumeConsultation = (
    patient: Patient,
    draftRecord: LocalConsultationRecord,
  ) => {
    setSelectedPatient(patient)
    setPatientSaveFeedback(null)
    setViewingHistoricalPrescription(null)
    setCommittedFinalizedPreview(null)
    setActiveConsultationPrescriptionRecord(null)

    let restoredData = createEmptyConsultationData()
    let restoredVitals: Vitals = {
      systolic: "",
      diastolic: "",
      heartRate: "",
      spo2: "",
      bsl: "",
      temperature: "",
      height: "",
      weight: "",
    }

    if (draftRecord.clinical_snapshot_json) {
      try {
        const snap = JSON.parse(draftRecord.clinical_snapshot_json)
        if (snap.vitals) {
          restoredVitals = { ...restoredVitals, ...snap.vitals }
        }
        restoredData = {
          date:
            snap.consultationDate ||
            snap.date ||
            (draftRecord.consultation_date
              ? draftRecord.consultation_date.slice(0, 10)
              : ""),
          time: snap.consultationTime || snap.time || "",
          chiefComplaint:
            snap.chiefComplaint || draftRecord.chief_complaint || "",
          symptomDuration: snap.symptomDuration || "",
          diagnosis: snap.diagnosis || draftRecord.diagnosis || "",
          medicines: Array.isArray(snap.medicines)
            ? normalizeMedicineList(snap.medicines)
            : [],
          followUpDate: snap.followUpDate || "",
          followUpInstructions: snap.followUpInstructions || "",
          allergies: Array.isArray(snap.allergies)
            ? snap.allergies
            : patient.allergies || [],
          conditions: Array.isArray(snap.conditions)
            ? snap.conditions
            : patient.conditions || [],
          attendingDoctorId:
            snap.attendingDoctorId ??
            patient.attendingDoctorId ??
            desktopSession?.doctor_id,
          attendingDoctorName:
            snap.attendingDoctorName !== undefined
              ? snap.attendingDoctorName
              : patient.attendingDoctorName,
          attendingDoctorQualification:
            snap.attendingDoctorQualification !== undefined
              ? snap.attendingDoctorQualification
              : patient.attendingDoctorQualification,
          attendingDoctorRegistration:
            snap.attendingDoctorRegistration !== undefined
              ? snap.attendingDoctorRegistration
              : patient.attendingDoctorRegistration,
        }
      } catch (err) {
        console.error("Failed to parse clinical snapshot for draft:", err)
      }
    } else {
      restoredData.chiefComplaint = draftRecord.chief_complaint || ""
      restoredData.diagnosis = draftRecord.diagnosis || ""
      if (draftRecord.consultation_date) {
        const parts = draftRecord.consultation_date.split("T")
        restoredData.date = parts[0] || ""
        restoredData.time = parts[1] || ""
      }
      restoredData.conditions = patient.conditions || []
    }

    try {
      const draftKey = `cliniqo_draft_consultation_${desktopSession?.clinic_id || "default"}_${patient.id}`
      const localSaved = window.localStorage.getItem(draftKey)
      if (localSaved) {
        const parsed = JSON.parse(localSaved)
        // Scoped check: only merge if the local draft belongs to this consultation or has no specific ID
        if (
          !parsed?.consultationId ||
          parsed.consultationId === draftRecord.id
        ) {
          if (parsed?.data) {
            restoredData = {
              ...restoredData,
              ...parsed.data,
              medicines: Array.isArray(parsed.data.medicines)
                ? normalizeMedicineList(parsed.data.medicines)
                : restoredData.medicines,
            }
          }
          if (parsed?.vitals) {
            restoredVitals = { ...restoredVitals, ...parsed.vitals }
          }
        }
      }
    } catch {}

    setConsultationData(restoredData)
    setVitals(restoredVitals)
    setActiveDraftConsultationId(draftRecord.id)
    go("consultation")
  }

  const viewHistoricalPrescription = async (
    rx: LocalPrescriptionRecord,
    patient?: Patient,
  ) => {
    const targetPatient = patient || selectedPatient
    setSelectedPatient(targetPatient)

    // Fetch exact associated consultation using verified clinic_id & consultation_id
    let matchedConsultation: LocalConsultationRecord | undefined
    const effectiveClinicId = rx.clinic_id || desktopSession?.clinic_id || "default"
    try {
      const findExactMatch = (list: LocalConsultationRecord[]) =>
        list.find(
          (c) =>
            (!rx.clinic_id || c.clinic_id === rx.clinic_id) &&
            (c.id === rx.consultation_id ||
              (Boolean(c.server_id) && c.server_id === rx.consultation_id)),
        )

      const cList = await getLocalConsultations(
        effectiveClinicId,
        targetPatient.id,
      )
      matchedConsultation = findExactMatch(cList)

      if (!matchedConsultation && rx.patient_id && rx.patient_id !== targetPatient.id) {
        const rxPatientConsults = await getLocalConsultations(
          effectiveClinicId,
          rx.patient_id,
        )
        matchedConsultation = findExactMatch(rxPatientConsults)
      }
    } catch (err) {
      console.error("Failed to fetch consultations for prescription:", err)
    }

    const {
      consultationData: reconstructedConsultation,
      vitals: parsedVitals,
      itemsError,
    } = reconstructHistoricalPrescription(rx, matchedConsultation)

    setCommittedFinalizedPreview(null)
    setActiveConsultationPrescriptionRecord(null)
    setActiveDraftConsultationId(null)
    setViewingHistoricalPrescription({
      record: rx,
      consultationData: reconstructedConsultation,
      vitals: parsedVitals,
      itemsError,
    })
    setPatientProfileTab("Prescriptions")
    setPrescriptionPreviewReturnPage("patient-profile")
    go("preview")
  }

  const handleRevisePrescription = async (
    medicinesOrData: Medicine[] | PrescriptionRevisionData,
    reasonForRevision?: string,
  ) => {
    const activeDesktopSession = desktopSessionRef.current || desktopSession
    const targetRecord =
      viewingHistoricalPrescription?.record ||
      activeConsultationPrescriptionRecord
    if (!targetRecord) {
      throw new Error("No active prescription selected.")
    }
    if (
      selectedPatient &&
      selectedPatient.id &&
      selectedPatient.id !== "PT-INIT" &&
      !doesRecordBelongToPatient(targetRecord.patient_id, selectedPatient)
    ) {
      throw new Error(
        `Ownership mismatch: Prescription '${targetRecord.id}' belongs to a different patient.`,
      )
    }
    if (!isTauriDesktop() || !activeDesktopSession?.clinic_id) {
      throw new Error(
        "Active clinic session is required to revise prescriptions.",
      )
    }

    const isFullData = !Array.isArray(medicinesOrData)
    const medicines: Medicine[] = isFullData
      ? medicinesOrData.medicines
      : medicinesOrData
    const effectiveReason: string = isFullData
      ? medicinesOrData.reasonForRevision || "Prescription revision"
      : reasonForRevision || "Prescription revision"

    const updatedVitals: Vitals = isFullData
      ? medicinesOrData.vitals
      : viewingHistoricalPrescription?.vitals ||
        committedFinalizedPreview?.vitals ||
        vitals

    const baseConsultationData =
      viewingHistoricalPrescription?.consultationData ||
      committedFinalizedPreview?.consultationData ||
      consultationData

    const updatedConsultationData: ConsultationData = isFullData
      ? {
          date: medicinesOrData.consultationDate,
          time: medicinesOrData.consultationTime,
          chiefComplaint: medicinesOrData.chiefComplaint,
          symptomDuration: medicinesOrData.symptomDuration,
          diagnosis: medicinesOrData.diagnosis,
          medicines,
          followUpDate: medicinesOrData.followUpDate,
          followUpInstructions: medicinesOrData.followUpInstructions,
          allergies: medicinesOrData.allergies,
          conditions: medicinesOrData.conditions,
          attendingDoctorId: baseConsultationData.attendingDoctorId,
          attendingDoctorName: baseConsultationData.attendingDoctorName,
          attendingDoctorQualification: baseConsultationData.attendingDoctorQualification,
          attendingDoctorRegistration: baseConsultationData.attendingDoctorRegistration,
        }
      : {
          ...baseConsultationData,
          medicines,
        }

    let newConsultationSnapshot:
      | {
          consultation_date: string
          chief_complaint: string
          diagnosis: string
          clinical_snapshot_json?: string | null
        }
      | undefined

    // If full data was provided, include consultation snapshot atomically in revise_local_prescription
    // so SQLite creates it directly as FINALIZED without leaving an unrelated consultation DRAFT.
    if (isFullData) {
      const consultDatePart = medicinesOrData.consultationDate
      const consultTimePart = medicinesOrData.consultationTime
      const combinedConsultationDate =
        consultDatePart.includes("T") || consultDatePart.includes(" ")
          ? consultDatePart
          : `${consultDatePart}T${consultTimePart}`

      newConsultationSnapshot = {
        consultation_date: combinedConsultationDate,
        chief_complaint: medicinesOrData.chiefComplaint,
        diagnosis: medicinesOrData.diagnosis,
        clinical_snapshot_json: JSON.stringify({
          vitals: medicinesOrData.vitals,
          time: consultTimePart,
          consultationTime: consultTimePart,
          consultationDate: consultDatePart,
          symptomDuration: medicinesOrData.symptomDuration,
          followUpDate: medicinesOrData.followUpDate,
          followUpInstructions: medicinesOrData.followUpInstructions,
          allergies: medicinesOrData.allergies,
          conditions: medicinesOrData.conditions,
          attendingDoctorId: baseConsultationData.attendingDoctorId || undefined,
          attendingDoctorName: baseConsultationData.attendingDoctorName || undefined,
          attendingDoctorQualification: baseConsultationData.attendingDoctorQualification || undefined,
          attendingDoctorRegistration: baseConsultationData.attendingDoctorRegistration || undefined,
        }),
      }

      // Persist any new custom complaints & diagnoses
      if (medicinesOrData.chiefComplaint?.trim()) {
        handleAddCustomChiefComplaint(medicinesOrData.chiefComplaint.trim())
      }
      if (medicinesOrData.diagnosis?.trim()) {
        handleAddCustomDiagnosis(medicinesOrData.diagnosis.trim())
      }

      // Persist new custom clinical library values
      let currentLib = clinicalLibrary
      for (const m of medicines) {
        if (m.name?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Medicines",
            m.name.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.formulation?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Formulations",
            m.formulation.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.strength?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Strengths",
            m.strength.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.dose?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Doses",
            m.dose.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.frequency?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Frequencies",
            m.frequency.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.duration?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Durations",
            m.duration.trim(),
            activeDesktopSession.clinic_id,
          )
        }
        if (m.food?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "FoodInstructions",
            m.food.trim(),
            activeDesktopSession.clinic_id,
          )
        }
      }
      setClinicalLibrary(currentLib)

      // Persist any custom medicines into SQLite formulary
      for (const m of medicines) {
        if (m.name?.trim() && m.formulation?.trim()) {
          try {
            await saveLocalFormularyItem({
              clinic_id: activeDesktopSession.clinic_id,
              name: m.name.trim(),
              formulation: m.formulation.trim(),
              strength: m.strength?.trim() || null,
              active_ingredient: m.activeIngredient?.trim() || null,
              default_dosage: m.dose?.trim() || null,
              default_route: m.route?.trim() || null,
              default_frequency: m.frequency?.trim() || null,
              default_duration: m.duration?.trim() || null,
              default_instructions: m.directions?.trim() || null,
            })
          } catch {}
        }
      }

      // If medical background changed, update patient record
      if (medicinesOrData.allergies || medicinesOrData.conditions) {
        updatePatientMedicalInfo(
          medicinesOrData.allergies || selectedPatient.allergies,
          medicinesOrData.conditions || selectedPatient.conditions,
        )
      }
    }

    if (
      selectedPatient &&
      selectedPatient.id &&
      selectedPatient.id !== "PT-INIT" &&
      !doesRecordBelongToPatient(targetRecord.patient_id, selectedPatient)
    ) {
      throw new Error(
        `Ownership mismatch: Prescription '${targetRecord.id}' belongs to a different patient.`,
      )
    }
    const newRecord = await executePrescriptionRevision({
      currentRecord: targetRecord,
      clinicId: activeDesktopSession.clinic_id,
      patientId: targetRecord.patient_id || selectedPatient.id,
      expectedPatientId: targetRecord.patient_id,
      expectedPatientIds: [
        selectedPatient?.id,
        selectedPatient?.displayId,
        selectedPatient?.patientCode,
      ].filter((v): v is string => typeof v === "string" && v.length > 0),
      medicines,
      reasonForRevision: effectiveReason,
      newConsultationSnapshot,
    })

    // Update preview state cleanly: historical Patient Info revisions must never mutate
    // active consultation state or initialize a consultation draft.
    const revisedSnapshotState: ViewingHistoricalPrescriptionState = {
      record: newRecord,
      consultationData: updatedConsultationData,
      vitals: updatedVitals,
      itemsError: null,
    }
    if (viewingHistoricalPrescription) {
      setViewingHistoricalPrescription(revisedSnapshotState)
      setActiveConsultationPrescriptionRecord(null)
      setActiveDraftConsultationId(null)
    } else {
      if (committedFinalizedPreview) {
        setCommittedFinalizedPreview(revisedSnapshotState)
      }
      setActiveConsultationPrescriptionRecord(newRecord)
      setConsultationData(updatedConsultationData)
      setVitals(updatedVitals)
    }
  }

  const handleUpdateActivePrescription = async (
    medicinesOrData: Medicine[] | PrescriptionRevisionData,
    _reasonForRevision?: string,
  ) => {
    const targetRecord = activeConsultationPrescriptionRecord
    if (!targetRecord) {
      throw new Error("No active prescription selected.")
    }
    if (
      selectedPatient &&
      selectedPatient.id &&
      selectedPatient.id !== "PT-INIT" &&
      !doesRecordBelongToPatient(targetRecord.patient_id, selectedPatient)
    ) {
      throw new Error(
        `Ownership mismatch: Prescription '${targetRecord.id}' belongs to a different patient.`,
      )
    }

    const isFullData = !Array.isArray(medicinesOrData)
    const medicines: Medicine[] = isFullData
      ? medicinesOrData.medicines
      : medicinesOrData

    const updatedVitals: Vitals = isFullData
      ? medicinesOrData.vitals
      : committedFinalizedPreview?.vitals || vitals

    const baseData = committedFinalizedPreview?.consultationData || consultationData
    const updatedConsultationData: ConsultationData = isFullData
      ? {
          date: medicinesOrData.consultationDate,
          time: medicinesOrData.consultationTime,
          chiefComplaint: medicinesOrData.chiefComplaint,
          symptomDuration: medicinesOrData.symptomDuration,
          diagnosis: medicinesOrData.diagnosis,
          medicines,
          followUpDate: medicinesOrData.followUpDate,
          followUpInstructions: medicinesOrData.followUpInstructions,
          allergies: medicinesOrData.allergies,
          conditions: medicinesOrData.conditions,
          attendingDoctorId: baseData.attendingDoctorId,
          attendingDoctorName: baseData.attendingDoctorName,
          attendingDoctorQualification: baseData.attendingDoctorQualification,
          attendingDoctorRegistration: baseData.attendingDoctorRegistration,
        }
      : {
          ...baseData,
          medicines,
        }

    let committedRecord: LocalPrescriptionRecord = {
      ...targetRecord,
      items_json: JSON.stringify(medicines),
    }

    if (isTauriDesktop() && desktopSession?.clinic_id) {
      if (isFullData && targetRecord.consultation_id) {
        const consultDatePart = medicinesOrData.consultationDate
        const consultTimePart = medicinesOrData.consultationTime
        const combinedConsultationDate =
          consultDatePart.includes("T") || consultDatePart.includes(" ")
            ? consultDatePart
            : `${consultDatePart}T${consultTimePart}`

        const updatedRes = await finalizeConsultationWithPrescription({
          clinic_id: desktopSession.clinic_id,
          patient_id: targetRecord.patient_id || selectedPatient.id,
          draft_consultation_id: targetRecord.consultation_id,
          consultation_date: combinedConsultationDate,
          chief_complaint: medicinesOrData.chiefComplaint,
          diagnosis: medicinesOrData.diagnosis,
          clinical_snapshot_json: JSON.stringify({
            vitals: medicinesOrData.vitals,
            time: consultTimePart,
            consultationTime: consultTimePart,
            consultationDate: consultDatePart,
            symptomDuration: medicinesOrData.symptomDuration,
            followUpDate: medicinesOrData.followUpDate,
            followUpInstructions: medicinesOrData.followUpInstructions,
            allergies: medicinesOrData.allergies,
            conditions: medicinesOrData.conditions,
            attendingDoctorId: baseData.attendingDoctorId || undefined,
            attendingDoctorName: baseData.attendingDoctorName || undefined,
            attendingDoctorQualification: baseData.attendingDoctorQualification || undefined,
            attendingDoctorRegistration: baseData.attendingDoctorRegistration || undefined,
          }),
          prescription_number: targetRecord.prescription_number,
          items_json: JSON.stringify(medicines),
          active_prescription_id: targetRecord.id,
        })
        if (!updatedRes?.prescription || !updatedRes?.consultation) {
          throw new Error("Failed to commit updated prescription atomically.")
        }
        committedRecord = updatedRes.prescription
        const reconstructed = reconstructHistoricalPrescription(
          updatedRes.prescription,
          updatedRes.consultation,
        )
        setCommittedFinalizedPreview({
          record: updatedRes.prescription,
          consultationData: {
            ...reconstructed.consultationData,
            prescriptionNumber: updatedRes.prescription.prescription_number,
          },
          vitals: reconstructed.vitals,
          itemsError: reconstructed.itemsError,
        })
      } else {
        await updateLocalPrescription({
          clinic_id: desktopSession.clinic_id,
          prescription_id: targetRecord.id,
          items_json: JSON.stringify(medicines),
          patient_id: targetRecord.patient_id,
          consultation_id: targetRecord.consultation_id,
        })
        setCommittedFinalizedPreview({
          record: committedRecord,
          consultationData: updatedConsultationData,
          vitals: updatedVitals,
          itemsError: null,
        })
      }

      // Persist any new custom complaints & diagnoses
      if (isFullData) {
        if (medicinesOrData.chiefComplaint?.trim()) {
          handleAddCustomChiefComplaint(medicinesOrData.chiefComplaint.trim())
        }
        if (medicinesOrData.diagnosis?.trim()) {
          handleAddCustomDiagnosis(medicinesOrData.diagnosis.trim())
        }
      }

      // Persist new custom clinical library values & formulary
      let currentLib = clinicalLibrary
      for (const m of medicines) {
        if (m.name?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Medicines",
            m.name.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.formulation?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Formulations",
            m.formulation.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.strength?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Strengths",
            m.strength.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.dose?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Doses",
            m.dose.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.frequency?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Frequencies",
            m.frequency.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.duration?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "Durations",
            m.duration.trim(),
            desktopSession.clinic_id,
          )
        }
        if (m.food?.trim()) {
          currentLib = addClinicalLibraryItem(
            currentLib,
            "FoodInstructions",
            m.food.trim(),
            desktopSession.clinic_id,
          )
        }
      }
      setClinicalLibrary(currentLib)

      for (const m of medicines) {
        if (m.name?.trim() && m.formulation?.trim()) {
          try {
            await saveLocalFormularyItem({
              clinic_id: desktopSession.clinic_id,
              name: m.name.trim(),
              formulation: m.formulation.trim(),
              strength: m.strength?.trim() || null,
              active_ingredient: m.activeIngredient?.trim() || null,
              default_dosage: m.dose?.trim() || null,
              default_route: m.route?.trim() || null,
              default_frequency: m.frequency?.trim() || null,
              default_duration: m.duration?.trim() || null,
              default_instructions: m.directions?.trim() || null,
            })
          } catch {}
        }
      }

      if (isFullData && (medicinesOrData.allergies || medicinesOrData.conditions)) {
        updatePatientMedicalInfo(
          medicinesOrData.allergies || selectedPatient.allergies,
          medicinesOrData.conditions || selectedPatient.conditions,
        )
      }
    }

    setActiveConsultationPrescriptionRecord(committedRecord)
    if (!isTauriDesktop()) {
      saveBrowserConsultationAndPrescription(null, committedRecord)
      setCommittedFinalizedPreview({
        record: committedRecord,
        consultationData: updatedConsultationData,
        vitals: updatedVitals,
        itemsError: null,
      })
    }
    setConsultationData(updatedConsultationData)
    setVitals(updatedVitals)
  }

  const editPatient = (patient: Patient) => {
    setSelectedPatient(patient)
    setPatientSaveFeedback(null)
    setEditingPatient(patient)
    setPage("patient-form")
    setSidebarOpen(false)
    window.scrollTo({ top: 0, behavior: "instant" })
  }

  const startBill = async (
    patient: Patient,
    existingInvoice?: LocalInvoiceRecord,
  ) => {
    setSelectedPatient(patient)
    if (typeof window !== "undefined" && patient?.id && patient.id !== "PT-INIT") {
      try {
        window.localStorage.setItem("cliniqo_active_bill_patient_id", patient.id)
      } catch {}
    }
    if (existingInvoice) {
      let parsedItems: BillItem[] = []
      try {
        const rawItems = Array.isArray(existingInvoice.items)
          ? existingInvoice.items
          : typeof (existingInvoice as any).items_json === "string"
            ? JSON.parse((existingInvoice as any).items_json)
            : []
        if (Array.isArray(rawItems)) {
          parsedItems = rawItems.map(
            (
              it: {
                category?: string
                description?: string
                quantity?: number
                unit_price_paise?: number
              },
              idx: number,
            ) => ({
              id: idx + 1,
              category: it.category
                ? normalizeBillItemCategory(it.category)
                : undefined,
              description: it.description || "",
              quantity: Number(it.quantity) || 1,
              rate:
                Math.round(((Number(it.unit_price_paise) || 0) / 100) * 100) /
                100,
            }),
          )
        }
      } catch {
        parsedItems = [
          { id: 1, description: "Consultation fee", quantity: 1, rate: 800 },
        ]
      }
      setBillData({
        id: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        date:
          existingInvoice.invoice_date ||
          (existingInvoice.created_at
            ? existingInvoice.created_at.slice(0, 10)
            : new Date().toISOString().slice(0, 10)),
        status: existingInvoice.status as "DRAFT" | "FINALIZED" | "CANCELLED",
        paymentStatus:
          (existingInvoice.payment_status || "").toUpperCase() === "PAID"
            ? "Paid"
            : (existingInvoice.payment_status || "").toUpperCase() === "PARTIALLY_PAID"
              ? "Partially paid"
              : "Unpaid",
        amountPaid: (existingInvoice.amount_paid_paise || 0) / 100,
        discount:
          Math.round(
            ((Number(existingInvoice.discount_paise) || 0) / 100) * 100,
          ) / 100,
        taxRatePercent: Number(existingInvoice.tax_rate_percent) || 0,
        notes: existingInvoice.notes || "",
        patientId: existingInvoice.patient_id || patient.id,
        consultationId: existingInvoice.consultation_id || undefined,
        items:
          parsedItems.length > 0
            ? parsedItems
            : [
                {
                  id: 1,
                  description: "Consultation fee",
                  quantity: 1,
                  rate: 800,
                },
              ],
      })
      if (existingInvoice.status === "FINALIZED") {
        hasFinalizedBillRef.current = true
        setBillPreviewReturnPage("patient-profile")
        go("bill-preview")
      } else {
        go("bill-form")
      }
      return
    }

    const currentYear = new Date().getFullYear()
    let invoiceNumber = `INV-${currentYear}-0001`
    const activeClinicId =
      desktopSession?.clinic_id ||
      (desktopSession as any)?.clinicId ||
      "web-clinic"
    try {
      const nextNum = await getNextInvoiceNumber(activeClinicId)
      if (nextNum && nextNum.trim().length > 0) {
        invoiceNumber = nextNum
      }
    } catch (err) {
      console.warn(
        "Failed to get next invoice number, fallback to default",
        err,
      )
    }

    setBillData({
      invoiceNumber,
      date: new Date().toISOString().slice(0, 10),
      status: "DRAFT",
      paymentStatus: "Unpaid",
      discount: 0,
      taxRatePercent: 0,
      patientId: patient.id,
      items: [
        {
          id: Date.now(),
          category: "Professional Charges",
          description: "Consultation fee",
          quantity: 1,
          rate: 800,
        },
      ],
    })
    go("bill-form")
  }

  const openNewPatientForm = (careTypeArg: PatientCareType | unknown = "OPD") => {
    const resolvedCareType: PatientCareType =
      careTypeArg === "IPD" ? "IPD" : "OPD"
    const clinicId = desktopSession?.clinic_id || "default"
    try {
      window.localStorage.removeItem(`cliniqo_draft_patient_${clinicId}`)
      window.localStorage.removeItem("cliniqo_draft_patient_default")
    } catch {}
    setEditingPatient(null)
    setNewPatientCareType(resolvedCareType)
    setNewPatientFormKey((k) => k + 1)
    go("patient-form")
  }

  const savePatient = async (
    patient: Patient,
    startConsultation = false,
    clientMutationId?: string,
    navigateAfterSave = true,
    ipdAdmission?: IpdAdmissionInput,
  ): Promise<Patient | null> => {
    if (isSavingPatientRef.current) return null
    isSavingPatientRef.current = true
    try {
      const normalizedPhone = (patient.phone || "").replace(/\D/g, "").slice(-10)
      const existingByPhone =
        normalizedPhone.length === 10
          ? patientRecords.find(
              (p) =>
                p.id !== patient.id &&
                (p.phone || "").replace(/\D/g, "").slice(-10) === normalizedPhone,
            )
          : null

      const wasEditing =
        Boolean(editingPatient) ||
        Boolean(existingByPhone) ||
        patientRecords.some(
          (p) =>
            p.id === patient.id ||
            (patient.displayId && p.displayId === patient.displayId) ||
            (patient.patientCode && p.patientCode === patient.patientCode),
        )

      let effectivePatient = patient
      if (
        existingByPhone &&
        !editingPatient &&
        (!patient.id || patient.id.startsWith("PT-") || /^[A-Z]{3}-\d{4}$/.test(patient.id))
      ) {
        effectivePatient = {
          ...patient,
          id: existingByPhone.id,
          displayId: existingByPhone.displayId || existingByPhone.patientCode,
          patientCode: existingByPhone.patientCode || existingByPhone.displayId,
        }
      }

      const targetId =
        editingPatient?.id ||
        (existingByPhone ? existingByPhone.id : null) ||
        (wasEditing && effectivePatient.id !== "PT-INIT" && !effectivePatient.id.startsWith("PT-") ? effectivePatient.id : null) ||
        (patientRecords.find((p) => p.id === effectivePatient.id)?.id ?? null)

      if (isTauriDesktop() && desktopSession?.clinic_id) {
        // Proactive token refresh if session is expired or within 60s of expiring
        const nowSec = Math.floor(Date.now() / 1000)
        if (desktopSession.expires_at <= nowSec + 60) {
          try {
            const refreshed = await refreshDesktopSession()
            if (refreshed?.session) {
              desktopSessionRef.current = refreshed.session
              setDesktopSession(refreshed.session)
            }
          } catch (refreshErr) {
            console.warn(
              "[Cliniqo Desktop] Proactive session refresh attempt:",
              refreshErr,
            )
          }
        }

        const publicCode =
          effectivePatient.displayId ||
          effectivePatient.patientCode ||
          (wasEditing
            ? (targetId || effectivePatient.id)
            : /^[A-Z]{3}-\d{4}$/.test(effectivePatient.id)
              ? effectivePatient.id
              : nextPatientId)

        const notesObj = {
          registeredAt: patient.registeredAt || getIndiaDateTimeLocalString(),
          alternatePhone: patient.alternatePhone,
          address: patient.address,
          ageMonths: patient.ageMonths !== undefined ? patient.ageMonths : 0,
          attendingDoctorId: patient.attendingDoctorId || undefined,
          attendingDoctorName: patient.attendingDoctorName || undefined,
          attendingDoctorQualification:
            patient.attendingDoctorQualification || undefined,
          attendingDoctorRegistration:
            patient.attendingDoctorRegistration || undefined,
        }

        if (ipdAdmission && !wasEditing) {
          const regIpdRes = await registerIpdPatient({
            id: null,
            clinic_id: desktopSession.clinic_id,
            patient_code: publicCode,
            name: effectivePatient.name,
            phone: effectivePatient.phone,
            gender: effectivePatient.gender,
            date_of_birth: effectivePatient.dateOfBirth || null,
            age: effectivePatient.age,
            allergies: effectivePatient.allergies,
            conditions: effectivePatient.conditions,
            sensitive_notes: JSON.stringify(notesObj),
            client_mutation_id: clientMutationId || null,
            admission_date: ipdAdmission.admissionDate,
            admission_reason: ipdAdmission.admissionReason,
            diagnosis: ipdAdmission.diagnosis,
            attending_doctor_id: ipdAdmission.attendingDoctorId || null,
            attending_doctor_name: ipdAdmission.attendingDoctorName,
            attending_doctor_qualification:
              ipdAdmission.attendingDoctorQualification || null,
            attending_doctor_registration:
              ipdAdmission.attendingDoctorRegistration || null,
            additional_doctors: ipdAdmission.additionalDoctors || [],
            department: ipdAdmission.department,
            ward: ipdAdmission.ward,
            room: ipdAdmission.room,
            bed: ipdAdmission.bed,
            clinical_notes: ipdAdmission.clinicalNotes || null,
            referral_type: ipdAdmission.referralType || "SELF",
            referred_doctor_name:
              ipdAdmission.referralType === "REF"
                ? ipdAdmission.referredDoctorName?.trim() || null
                : null,
          })
          effectivePatient = {
            ...mapLocalRecordToPatient(regIpdRes.patient),
            uhid: regIpdRes.admission.uhid,
            ipdStatus: regIpdRes.admission.status,
            activeAdmissionId: regIpdRes.admission.id,
          }
          setPatientsRefreshTrigger((v) => v + 1)
        } else {
          const saveRes = await saveLocalPatient({
            id: wasEditing ? targetId : null,
            clinic_id: desktopSession.clinic_id,
            patient_code: publicCode,
            name: effectivePatient.name,
            phone: effectivePatient.phone,
            gender: effectivePatient.gender,
            date_of_birth: effectivePatient.dateOfBirth || null,
            age: effectivePatient.age,
            allergies: effectivePatient.allergies,
            conditions: effectivePatient.conditions,
            sensitive_notes: JSON.stringify(notesObj),
            client_mutation_id: clientMutationId || null,
          })

          if (saveRes) {
            const canonicalId = saveRes.id
            const canonicalCode = saveRes.patient_code
            effectivePatient = {
              ...patient,
              id: wasEditing ? (targetId || patient.id) : canonicalId,
              displayId: canonicalCode,
              patientCode: canonicalCode,
              ageMonths: patient.ageMonths !== undefined ? patient.ageMonths : 0,
            }
            try {
              const hydratedRecord =
                saveRes.patient ??
                (await getLocalPatientById(desktopSession.clinic_id, canonicalId))
              if (hydratedRecord) {
                effectivePatient = mapLocalRecordToPatient(hydratedRecord)
              }
            } catch {}
            if (ipdAdmission && !editingPatient) {
              const adm = await admitPatientToIpd({
                clinic_id: desktopSession.clinic_id,
                patient_id: effectivePatient.id,
                admission_date: ipdAdmission.admissionDate,
                admission_reason: ipdAdmission.admissionReason,
                diagnosis: ipdAdmission.diagnosis,
                attending_doctor_id: ipdAdmission.attendingDoctorId || null,
                attending_doctor_name: ipdAdmission.attendingDoctorName,
                attending_doctor_qualification:
                  ipdAdmission.attendingDoctorQualification || null,
                attending_doctor_registration:
                  ipdAdmission.attendingDoctorRegistration || null,
                additional_doctors: ipdAdmission.additionalDoctors || [],
                department: ipdAdmission.department,
                ward: ipdAdmission.ward,
                room: ipdAdmission.room,
                bed: ipdAdmission.bed,
                clinical_notes: ipdAdmission.clinicalNotes || null,
                referral_type: ipdAdmission.referralType || "SELF",
                referred_doctor_name:
                  ipdAdmission.referralType === "REF"
                    ? ipdAdmission.referredDoctorName?.trim() || null
                    : null,
              })
              effectivePatient = {
                ...effectivePatient,
                uhid: adm.uhid,
                ipdStatus: adm.status,
                activeAdmissionId: adm.id,
              }
            }
            setPatientsRefreshTrigger((v) => v + 1)
          } else {
            throw new PatientSaveError({
              category: "UNKNOWN_SAVE_FAILURE",
              stage: "save_local_patient",
              command: "save_local_patient",
              message: wasEditing
                ? "Desktop bridge returned empty result for patient update."
                : "Desktop bridge returned empty result for patient save.",
              retryable: true,
            })
          }
        }
      }

      if (
        !effectivePatient ||
        !effectivePatient.id ||
        effectivePatient.id === "PT-INIT"
      ) {
        throw new Error(
          "Invalid patient record. Consultation cannot be started.",
        )
      }

      const regTime =
        patient.registeredAt ||
        effectivePatient.registeredAt ||
        getIndiaDateTimeLocalString()
      effectivePatient = {
        ...effectivePatient,
        registeredAt: regTime,
        lastVisit:
          effectivePatient.lastVisit && effectivePatient.lastVisit !== "No visits yet"
            ? effectivePatient.lastVisit
            : patient.lastVisit && patient.lastVisit !== "No visits yet"
              ? patient.lastVisit
              : regTime,
      }

      if (!isTauriDesktop() && ipdAdmission && !editingPatient) {
        const clinicId = desktopSession?.clinic_id || "default"
        const adm = await admitPatientToIpd({
          clinic_id: clinicId,
          patient_id: effectivePatient.id,
          admission_date: ipdAdmission.admissionDate,
          admission_reason: ipdAdmission.admissionReason,
          diagnosis: ipdAdmission.diagnosis,
          attending_doctor_id: ipdAdmission.attendingDoctorId || null,
          attending_doctor_name: ipdAdmission.attendingDoctorName,
          attending_doctor_qualification:
            ipdAdmission.attendingDoctorQualification || null,
          attending_doctor_registration:
            ipdAdmission.attendingDoctorRegistration || null,
          additional_doctors: ipdAdmission.additionalDoctors || [],
          department: ipdAdmission.department,
          ward: ipdAdmission.ward,
          room: ipdAdmission.room,
          bed: ipdAdmission.bed,
          clinical_notes: ipdAdmission.clinicalNotes || null,
          referral_type: ipdAdmission.referralType || "SELF",
          referred_doctor_name:
            ipdAdmission.referralType === "REF"
              ? ipdAdmission.referredDoctorName?.trim() || null
              : null,
        })
        effectivePatient = {
          ...effectivePatient,
          uhid: adm.uhid,
          ipdStatus: adm.status,
          activeAdmissionId: adm.id,
        }
        setPatientsRefreshTrigger((v) => v + 1)
      }

      setPatientRecords((records) => [
        effectivePatient,
        ...records.filter(
          (record) =>
            record.id !== patient.id &&
            record.id !== effectivePatient.id &&
            !(
              normalizedPhone.length === 10 &&
              (record.phone || "").replace(/\D/g, "").slice(-10) === normalizedPhone
            ),
        ),
      ])
      if (!wasEditing) {
        const publicCode =
          effectivePatient.displayId ||
          effectivePatient.patientCode ||
          effectivePatient.id
        const allocatedSeq = parseSequentialPatientId(publicCode)
        if (allocatedSeq && allocatedSeq > maxAllocatedSeq) {
          setMaxAllocatedSeq(allocatedSeq)
          if (typeof window !== "undefined" && window.localStorage) {
            const key = `cliniqo_last_patient_seq_${desktopSession?.clinic_id || "default"}`
            window.localStorage.setItem(key, String(allocatedSeq))
            window.localStorage.setItem(
              "cliniqo_last_patient_seq",
              String(allocatedSeq),
            )
          }
        }
      }
      setSelectedPatient(effectivePatient)
      setPatientSaveFeedback(
        startConsultation ? null : wasEditing ? "updated" : "added",
      )
      if (navigateAfterSave) {
        setEditingPatient(null)
        if (startConsultation) {
          hasFinalizedActiveConsultationRef.current = false
          setActiveDraftConsultationId(null)
          setViewingHistoricalPrescription(null)
          setCommittedFinalizedPreview(null)
          setActiveConsultationPrescriptionRecord(null)
          try {
            window.localStorage.removeItem(
              `cliniqo_draft_consultation_${desktopSession?.clinic_id || "default"}_${effectivePatient.id}`,
            )
          } catch {}
          const emptyData = createEmptyConsultationData()
          emptyData.conditions = effectivePatient.conditions || []
          emptyData.allergies = effectivePatient.allergies || []
          setConsultationData(emptyData)
          setVitals({
            systolic: "",
            diastolic: "",
            heartRate: "",
            spo2: "",
            bsl: "",
            temperature: "",
            height: "",
            weight: "",
          })
        }
        go(startConsultation ? "consultation" : "patient-profile")
      }
      return effectivePatient
    } finally {
      isSavingPatientRef.current = false
    }
  }

  const deletePatient = async (patientId: string) => {
    if (isDeletingPatientRef.current) return
    isDeletingPatientRef.current = true
    try {
      const targetPatient = patientRecords.find(
        (p) =>
          p.id === patientId ||
          p.patientCode === patientId ||
          p.displayId === patientId,
      )
      const matchesTarget = (p: Patient) =>
        p.id === patientId ||
        p.patientCode === patientId ||
        p.displayId === patientId ||
        (targetPatient ? p.id === targetPatient.id : false)

      if (isTauriDesktop()) {
        if (!desktopSession?.clinic_id) {
          throw new Error(
            "No active clinic session found. Please log in again before deleting a patient.",
          )
        }
        await deleteLocalPatient(desktopSession.clinic_id, patientId)
      }

      const remaining = patientRecords.filter((p) => !matchesTarget(p))
      setPatientRecords(remaining)

      if (!isTauriDesktop()) {
        saveBrowserPatientsStore(
          desktopSession?.clinic_id || "default",
          remaining,
        )
      }

      if (matchesTarget(selectedPatient)) {
        setSelectedPatient(
          remaining[0] || {
            id: "PT-INIT",
            name: "No patient selected",
            initials: "--",
            age: 0,
            gender: "Other",
            phone: "",
            lastVisit: "No visits yet",
            allergies: [],
            conditions: [],
          },
        )
        setActiveDraftConsultationId(null)
        setViewingHistoricalPrescription(null)
        setCommittedFinalizedPreview(null)
        setActiveConsultationPrescriptionRecord(null)
      }
      if (editingPatient && matchesTarget(editingPatient)) {
        setEditingPatient(null)
      }

      if (isTauriDesktop() && desktopSession?.clinic_id) {
        await refreshInitialPatientSlice(
          desktopSession.clinic_id,
          remaining.length === 0,
        ).catch(() => {})
      }

      setPatientsRefreshTrigger((v) => v + 1)
      setPatientDeleteFeedback(
        targetPatient?.name
          ? `${targetPatient.name} was removed from active patient lists.`
          : "Patient was removed from active patient lists.",
      )
      go("patients")
    } finally {
      isDeletingPatientRef.current = false
    }
  }

  const handleLoginSuccess = async (session: DesktopSessionContext) => {
    desktopSessionRef.current = session
    setDesktopSession(session)
    if (!session.clinic_id) {
      const doctorData = {
        id: session.doctor_id,
        email: session.doctor_email,
        fullName: session.doctor_name,
        accessToken: "",
      }
      onboardingDoctorRef.current = doctorData
      setOnboardingDoctor(doctorData)
      go("setup", session)
      return
    }

    try {
      await refreshInitialPatientSlice(session.clinic_id, true)
    } catch (err) {
      console.warn(
        "[Cliniqo Desktop] Failed to load local patients on login:",
        err,
      )
    }
    setCustomDiagnoses(loadCustomDiagnoses(session.clinic_id))
    setClinicalLibrary(loadClinicalLibrary(session.clinic_id))
    loadAndMergeLocalFormulary(session.clinic_id).catch(() => {})
    startCatalogueSync().catch(() => {})
    go("dashboard", session)
  }

  const addLibraryItem = (category: ClinicalLibraryCategory, value: string) => {
    setClinicalLibrary((library) => ({
      ...library,
      [category]: [...library[category], value],
    }))
  }

  const removeLibraryItem = (
    category: ClinicalLibraryCategory,
    value: string,
  ) => {
    setClinicalLibrary((library) => ({
      ...library,
      [category]: (library[category] || []).filter((item) => item !== value),
    }))
  }

  const addMedicineDefinition = (medicine: ClinicalMedicineDefinition) => {
    setClinicalLibrary((library) => {
      const trimmedName = medicine.name.trim()
      const trimmedFormulation = medicine.formulation.trim()
      const trimmedStrength = (medicine.strength || "").trim()

      const existingIndex = library.MedicineDefinitions.findIndex(
        (item) =>
          item.name.trim().toLowerCase() === trimmedName.toLowerCase() &&
          item.formulation.trim().toLowerCase() ===
            trimmedFormulation.toLowerCase() &&
          (item.strength || "").trim().toLowerCase() ===
            trimmedStrength.toLowerCase(),
      )

      if (existingIndex >= 0) {
        const existing = library.MedicineDefinitions[existingIndex]
        const updatedItem: ClinicalMedicineDefinition = {
          ...existing,
          activeIngredient:
            medicine.activeIngredient || existing.activeIngredient,
          defaultDosage: medicine.defaultDosage || existing.defaultDosage,
          defaultRoute: medicine.defaultRoute || existing.defaultRoute,
          defaultFrequency:
            medicine.defaultFrequency || existing.defaultFrequency,
          defaultDuration: medicine.defaultDuration || existing.defaultDuration,
          defaultInstructions:
            medicine.defaultInstructions || existing.defaultInstructions,
        }
        const updatedDefs = [...library.MedicineDefinitions]
        updatedDefs[existingIndex] = updatedItem
        return {
          ...library,
          MedicineDefinitions: updatedDefs,
        }
      }

      return {
        ...library,
        Medicines: library.Medicines.some(
          (item) => item.trim().toLowerCase() === trimmedName.toLowerCase(),
        )
          ? library.Medicines
          : [...library.Medicines, trimmedName],
        MedicineDefinitions: [
          ...library.MedicineDefinitions,
          {
            ...medicine,
            name: trimmedName,
            formulation: trimmedFormulation,
            strength: trimmedStrength,
          },
        ],
      }
    })
  }

  const openDoctorProfile = () => {
    setSettingsKey((key) => key + 1)
    go("settings")
  }

  const updateVital = (key: keyof Vitals, value: string) => {
    setVitals((current) => ({ ...current, [key]: value }))
  }

  // Global Keyboard Shortcuts System
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept when on unauthenticated screens
      if (page === "login" || page === "register" || page === "setup") {
        return
      }

      const isCmdOrCtrl = e.metaKey || e.ctrlKey

      // Esc — Close modal/dropdown
      if (e.key === "Escape") {
        if (showShortcutsModal) {
          e.preventDefault()
          setShowShortcutsModal(false)
          return
        }
        if (showConflictModal) {
          e.preventDefault()
          setShowConflictModal(false)
          return
        }
        dispatchShortcutEvent("escape")
        return
      }

      // Alt + 1-8 — Navigate main sections
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        let digit: number | null = null
        if (e.code && e.code.startsWith("Digit")) {
          digit = parseInt(e.code.replace("Digit", ""), 10)
        } else if (e.key >= "1" && e.key <= "8") {
          digit = parseInt(e.key, 10)
        }
        if (digit !== null && digit >= 1 && digit <= 8) {
          e.preventDefault()
          switch (digit) {
            case 1:
              go("dashboard")
              break
            case 2:
              go("patients")
              break
            case 3:
              if (
                selectedPatient &&
                selectedPatient.id &&
                selectedPatient.id !== "PT-INIT" &&
                page !== "consultation"
              ) {
                void startConsultation(selectedPatient)
              } else {
                go("consultation")
              }
              break
            case 4:
              go("bill-form")
              break
            case 5:
              setSettingsInitialTab("Clinical library")
              go("settings")
              break
            case 6:
              setSettingsInitialTab("Doctor profile")
              go("settings")
              break
            case 7:
              go("patient-profile")
              break
            case 8:
              openNewPatientForm()
              break
          }
          return
        }
      }

      if (isCmdOrCtrl) {
        const key = e.key.toLowerCase()

        // Ctrl + / — Show shortcut reference
        if (key === "/" || key === "?") {
          e.preventDefault()
          setShowShortcutsModal((prev) => !prev)
          return
        }

        // Ctrl + K — Global patient search
        if (key === "k" && !e.shiftKey) {
          e.preventDefault()
          dispatchShortcutEvent("global-patient-search")
          const searchInput = document.getElementById(
            "global-patient-search",
          ) as HTMLInputElement | null
          if (searchInput) {
            searchInput.focus()
            searchInput.select()
          } else {
            go("dashboard")
            setTimeout(() => {
              dispatchShortcutEvent("global-patient-search")
              const el = document.getElementById(
                "global-patient-search",
              ) as HTMLInputElement | null
              el?.focus()
              el?.select()
            }, 60)
          }
          return
        }

        // Ctrl + S — Save current draft
        if (key === "s" && !e.shiftKey) {
          e.preventDefault()
          dispatchShortcutEvent("save-draft")
          return
        }

        // Ctrl + P — Print current prescription/bill
        if (key === "p" && !e.shiftKey) {
          e.preventDefault()
          if (page === "consultation") {
            dispatchShortcutEvent("consultation-ctrl-p")
            return
          }
          if (page === "preview") {
            dispatchShortcutEvent("print-prescription")
            return
          }
          if (page === "bill-form") {
            if (billData.status === "FINALIZED") {
              go("bill-preview")
            }
            return
          }
          window.print()
          return
        }

        // Ctrl + N — Add patient
        if (key === "n" && !e.shiftKey) {
          e.preventDefault()
          openNewPatientForm()
          return
        }

        // Ctrl + E — Edit selected patient
        if (key === "e" && !e.shiftKey) {
          e.preventDefault()
          if (selectedPatient && selectedPatient.id !== "PT-INIT") {
            editPatient(selectedPatient)
          }
          return
        }

        // Ctrl + Shift + C — Save & start consultation (ONLY in patient-form and patient-profile)
        if (key === "c" && e.shiftKey) {
          e.preventDefault()
          if (page === "patient-form") {
            dispatchShortcutEvent("save-and-start-consultation")
            return
          }
          if (page === "patient-profile") {
            if (
              !selectedPatient ||
              !selectedPatient.id ||
              selectedPatient.id === "PT-INIT"
            ) {
              alert("No valid patient selected for consultation.")
              return
            }
            startConsultation(selectedPatient)
            return
          }
          // Disabled on Dashboard, Settings, Patient List, Consultation, Billing, and all other screens
          return
        }

        // Ctrl + Shift + M — Add medicine
        if (key === "m" && e.shiftKey) {
          e.preventDefault()
          if (page === "consultation") {
            dispatchShortcutEvent("add-medicine")
          }
          return
        }

        // Ctrl + Shift + V — Focus vitals
        if (key === "v" && e.shiftKey) {
          e.preventDefault()
          if (page === "consultation") {
            dispatchShortcutEvent("focus-vitals")
          }
          return
        }

        // Ctrl + Shift + D — Focus diagnosis
        if (key === "d" && e.shiftKey) {
          e.preventDefault()
          if (page === "consultation") {
            dispatchShortcutEvent("focus-diagnosis")
          }
          return
        }

        // Ctrl + Shift + A — Focus advice
        if (key === "a" && e.shiftKey) {
          e.preventDefault()
          if (page === "consultation") {
            dispatchShortcutEvent("focus-advice")
          }
          return
        }

        // Ctrl + F — Finalize prescription (confirmation required)
        if (key === "f" && !e.shiftKey) {
          if (page === "consultation") {
            e.preventDefault()
            dispatchShortcutEvent("finalize-prescription")
            return
          }
        }

        // Ctrl + ↑ / ↓ — Navigate medicine rows
        if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey) {
          if (page === "consultation") {
            e.preventDefault()
            dispatchShortcutEvent("navigate-medicine-rows", {
              direction: e.key === "ArrowUp" ? "up" : "down",
            })
            return
          }
        }

        // Ctrl + Shift + B — Open billing
        if (key === "b" && e.shiftKey) {
          e.preventDefault()
          if (selectedPatient && selectedPatient.id !== "PT-INIT") {
            startBill(selectedPatient)
          } else {
            go("bill-form")
          }
          return
        }

        // Ctrl + Shift + I — Add bill item
        if (key === "i" && e.shiftKey) {
          e.preventDefault()
          if (page === "bill-form") {
            dispatchShortcutEvent("add-bill-item")
          }
          return
        }

        // Ctrl + Shift + L — Open Medicine Library
        if (key === "l" && e.shiftKey) {
          e.preventDefault()
          setSettingsInitialTab("Clinical library")
          go("settings")
          return
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [
    page,
    selectedPatient,
    showShortcutsModal,
    showConflictModal,
    go,
    editPatient,
    startConsultation,
    startBill,
  ])

  if (isRestoringSession) {
    return (
      <StartupSplash
        error={startupError}
        onRetry={() => setBootstrapAttempt((prev) => prev + 1)}
        onContinue={() => {
          desktopSessionRef.current = null
          setDesktopSession(null)
          onboardingDoctorRef.current = null
          setOnboardingDoctor(null)
          setStartupError(null)
          setPage("login")
          setIsRestoringSession(false)
        }}
      />
    )
  }

  // Desktop unauthenticated route guard fallback
  const activeSession = desktopSessionRef.current || desktopSession
  const activeOnboarding = onboardingDoctorRef.current || onboardingDoctor

  if (
    isTauriDesktop() &&
    !activeSession &&
    page !== "login" &&
    page !== "register"
  ) {
    return <Login go={go} onLoginSuccess={handleLoginSuccess} />
  }

  if (page === "login") {
    return <Login go={go} onLoginSuccess={handleLoginSuccess} />
  }
  if (page === "register") {
    return (
      <Register
        go={go}
        onRegisterSuccess={(result) => {
          if (isTauriDesktop() && !result.session) {
            go("login")
            return
          }
          const doctorData = {
            id: result.doctor.id,
            email: result.doctor.email,
            fullName: result.doctor.fullName,
            phone: result.doctor.phone,
            accessToken: result.accessToken,
            refreshToken: result.refreshToken,
          }
          onboardingDoctorRef.current = doctorData
          setOnboardingDoctor(doctorData)
          if (result.session) {
            desktopSessionRef.current = result.session
            setDesktopSession(result.session)
          }
          go("setup", result.session)
        }}
      />
    )
  }
  if (page === "setup") {
    return (
      <Setup
        go={go}
        doctor={onboardingDoctor}
        session={desktopSessionRef.current || desktopSession}
        onSetupComplete={async (session) => {
          onboardingDoctorRef.current = null
          setOnboardingDoctor(null)
          desktopSessionRef.current = session
          setDesktopSession(session)
          await handleLoginSuccess(session)
        }}
      />
    )
  }

  let content: ReactNode
  if (page === "dashboard") {
    content = (
      <Dashboard
        go={go}
        patients={patientRecords}
        onOpenPatient={openPatient}
        desktopSession={desktopSession}
        refreshTrigger={patientsRefreshTrigger}
        onStartDischarge={startDischargeFromQuickAction}
        onStartBill={startBill}
        onAdmitNewPatient={() => openNewPatientForm("IPD")}
      />
    )
  } else if (page === "patients") {
    content = (
      <PatientsPage
        go={go}
        patients={patientRecords}
        desktopSession={desktopSession}
        refreshTrigger={patientsRefreshTrigger}
        deleteFeedback={patientDeleteFeedback}
        onOpenPatient={openPatient}
        onStartConsultation={startConsultation}
        onCreateBill={startBill}
        onEditPatient={editPatient}
        onDeletePatient={deletePatient}
      />
    )
  } else if (page === "patient-form") {
    content = (
      <PatientForm
        key={
          editingPatient
            ? `edit-${editingPatient.id}`
            : `new-patient-${newPatientFormKey}`
        }
        go={go}
        onSave={savePatient}
        onReviewPatient={openPatient}
        patient={editingPatient}
        patients={patientRecords}
        nextPatientId={nextPatientId}
        fieldPreferences={patientFormFieldPreferences}
        desktopSession={desktopSession}
        registerNavigationInterceptor={registerNavigationInterceptor}
        initialCareType={newPatientCareType}
      />
    )
  } else if (page === "patient-profile") {
    content = (
      <PatientProfile
        go={go}
        patient={selectedPatient}
        saveFeedback={patientSaveFeedback}
        onDeletePatient={deletePatient}
        onOpenConflictResolution={handleOpenConflicts}
        desktopSession={desktopSession}
        onStartBill={startBill}
        onStartConsultation={startConsultation}
        onResumeConsultation={resumeConsultation}
        onViewPrescription={viewHistoricalPrescription}
        onEditPatient={editPatient}
        onOpenDischargePage={openDischargePage}
        onOpenDischargePreview={openDischargePreview}
        onPatientIpdChanged={syncPatientIpdState}
        activeTab={patientProfileTab}
        onTabChange={setPatientProfileTab}
        initialPrescriptions={
          activeConsultationPrescriptionRecord &&
          (activeConsultationPrescriptionRecord.patient_id === selectedPatient.id ||
            activeConsultationPrescriptionRecord.patient_id === selectedPatient.displayId ||
            activeConsultationPrescriptionRecord.patient_id === selectedPatient.patientCode)
            ? [activeConsultationPrescriptionRecord]
            : undefined
        }
      />
    )
  } else if (page === "discharge" && dischargeTargetAdmission) {
    content = (
      <DischargePage
        key={`dsc-edit-${selectedPatient.id}-${dischargeTargetAdmission.id}`}
        go={go}
        patient={selectedPatient}
        admission={dischargeTargetAdmission}
        clinicId={desktopSession?.clinic_id || "default"}
        clinicalLibrary={clinicalLibrary}
        desktopSession={desktopSession}
        signatureImage={dischargeLayout.signatureImage}
        initialDischarge={activeDischargeRecord}
        onFinalized={async (discharge, _isEdit, shouldPrint) => {
          setActiveDischargeRecord(discharge)
          setIsDischargeNewlyFinalized(true)
          setIsDischargeDraftPreview(false)
          setAutoPrintDischarge(Boolean(shouldPrint))
          setDischargePreviewReturnPage("patient-profile")
          setDischargeTargetAdmission((curr) =>
            curr && curr.id === discharge.admission_id
              ? {
                  ...curr,
                  status: "DISCHARGED",
                  discharged_at: discharge.discharge_date,
                  has_discharge_card: true,
                  discharge_card_id: discharge.id,
                }
              : curr,
          )
          syncClinicalLibraryFromMedicines([
            ...(discharge.treatment_given_medicines || []),
            ...(discharge.discharge_medicines || []),
          ])
          await syncPatientIpdState(selectedPatient.id)
          go("discharge-preview")
        }}
      />
    )
  } else if (
    page === "discharge-preview" &&
    (dischargeTargetAdmission || dischargePreviewReturnPage === "settings")
  ) {
    const isSampleDischargePreview = dischargePreviewReturnPage === "settings"
    content = (
      <DischargePreview
        key={
          isSampleDischargePreview
            ? "dsc-sample-preview"
            : `dsc-prev-${selectedPatient.id}-${dischargeTargetAdmission!.id}`
        }
        go={go}
        patient={
          isSampleDischargePreview
            ? SAMPLE_PREVIEW_DISCHARGE_PATIENT
            : selectedPatient
        }
        admission={
          isSampleDischargePreview
            ? SAMPLE_PREVIEW_DISCHARGE_ADMISSION
            : dischargeTargetAdmission!
        }
        dischargeRecord={
          isSampleDischargePreview
            ? SAMPLE_PREVIEW_DISCHARGE_RECORD
            : activeDischargeRecord
        }
        clinicId={desktopSession?.clinic_id || "default"}
        desktopSession={desktopSession}
        bannerVisible={dischargeLayout.bannerVisible}
        showDoctorName={dischargeLayout.showDoctorName}
        showBannerOnSubsequentPages={Boolean(
          dischargeLayout.showBannerOnSubsequentPages,
        )}
        bannerImage={dischargeLayout.bannerImage}
        signatureImage={dischargeLayout.signatureImage}
        showClinicLogo={dischargeLayout.showClinicLogo}
        showClinicEmail={dischargeLayout.showClinicEmail}
        showAllergyWarning={dischargeLayout.showAllergyWarning}
        topSpacingMm={dischargeLayout.topSpacingMm}
        isNewlyFinalized={
          isSampleDischargePreview ? false : isDischargeNewlyFinalized
        }
        isDraftPreview={
          isSampleDischargePreview ? false : isDischargeDraftPreview
        }
        isSamplePreview={isSampleDischargePreview}
        autoPrint={isSampleDischargePreview ? false : autoPrintDischarge}
        onAutoPrintComplete={() => setAutoPrintDischarge(false)}
        returnPage={dischargePreviewReturnPage}
        onEditDischarge={() => {
          setIsDischargeNewlyFinalized(false)
          go("discharge")
        }}
        onAddPatient={openNewPatientForm}
      />
    )
  } else if (page === "consultation") {
    const ownedActivePrescription =
      activeConsultationPrescriptionRecord &&
      doesRecordBelongToPatient(
        activeConsultationPrescriptionRecord.patient_id,
        selectedPatient,
      )
        ? activeConsultationPrescriptionRecord
        : null
    content = (
      <Consultation
        key={`consult-${selectedPatient.id}-${activeDraftConsultationId || "new"}`}
        go={go}
        patient={selectedPatient}
        clinicalLibrary={clinicalLibrary}
        vitals={vitals}
        onVitalsChange={updateVital}
        data={consultationData}
        onDataChange={setConsultationData}
        onAddMedicine={addMedicineDefinition}
        desktopSession={desktopSession}
        activePrescriptionRecord={ownedActivePrescription}
        activeDraftConsultationId={activeDraftConsultationId}
        registerNavigationInterceptor={registerNavigationInterceptor}
        onUpdatePatientMedicalInfo={updatePatientMedicalInfo}
        customChiefComplaints={customChiefComplaints}
        onAddCustomChiefComplaint={handleAddCustomChiefComplaint}
        customDiagnoses={customDiagnoses}
        onAddCustomDiagnosis={handleAddCustomDiagnosis}
        onFinalized={(_consultationId, finalizedTimestamp, rxRecord, consultationRecord) => {
          setActiveDraftConsultationId(null)
          hasFinalizedActiveConsultationRef.current = true
          setPrescriptionPreviewReturnPage("patient-profile")

          const effectiveComplaint =
            consultationRecord?.chief_complaint ?? consultationData.chiefComplaint
          const effectiveDiagnosis =
            consultationRecord?.diagnosis ?? consultationData.diagnosis

          if (effectiveComplaint?.trim()) {
            handleAddCustomChiefComplaint(effectiveComplaint)
          }
          if (effectiveDiagnosis?.trim()) {
            handleAddCustomDiagnosis(effectiveDiagnosis)
          }
          const visitTimestamp = finalizedTimestamp || new Date().toISOString()
          setSelectedPatient((prev) => {
            const currentVisitTime = prev.lastVisit ? Date.parse(prev.lastVisit) : 0
            const newVisitTime = Date.parse(visitTimestamp)
            const effectiveTime =
              isNaN(newVisitTime) || isNaN(currentVisitTime) || newVisitTime >= currentVisitTime
                ? visitTimestamp
                : prev.lastVisit
            return {
              ...prev,
              lastVisit: effectiveTime,
            }
          })
          setPatientRecords((prev) =>
            prev.map((p) => {
              if (p.id !== selectedPatient.id) return p
              const currentVisitTime = p.lastVisit ? Date.parse(p.lastVisit) : 0
              const newVisitTime = Date.parse(visitTimestamp)
              const effectiveTime =
                isNaN(newVisitTime) || isNaN(currentVisitTime) || newVisitTime >= currentVisitTime
                  ? visitTimestamp
                  : p.lastVisit
              return { ...p, lastVisit: effectiveTime }
            }),
          )
          if (rxRecord && doesRecordBelongToPatient(rxRecord.patient_id, selectedPatient)) {
            setActiveConsultationPrescriptionRecord(rxRecord)
            if (consultationRecord) {
              const committedReconstructed = reconstructHistoricalPrescription(
                rxRecord,
                consultationRecord,
              )
              setCommittedFinalizedPreview({
                record: rxRecord,
                consultationData: {
                  ...committedReconstructed.consultationData,
                  prescriptionNumber: rxRecord.prescription_number,
                },
                vitals: committedReconstructed.vitals,
                itemsError: committedReconstructed.itemsError,
              })
            } else {
              setCommittedFinalizedPreview({
                record: rxRecord,
                consultationData: {
                  ...consultationData,
                  medicines: JSON.parse(JSON.stringify(consultationData.medicines || [])),
                  prescriptionNumber: rxRecord.prescription_number,
                },
                vitals: { ...vitals },
                itemsError: null,
              })
            }
          }

          // Sync custom medicine values to clinic's clinical library
          let currentLib = clinicalLibrary
          const clinicId = desktopSession?.clinic_id
          for (const m of consultationData.medicines) {
            if (m.name?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Medicines",
                m.name.trim(),
                clinicId,
              )
            }
            if (m.formulation?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Formulations",
                m.formulation.trim(),
                clinicId,
              )
            }
            if (m.strength?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Strengths",
                m.strength.trim(),
                clinicId,
              )
            }
            if (m.dose?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Doses",
                m.dose.trim(),
                clinicId,
              )
            }
            if (m.frequency?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Frequencies",
                m.frequency.trim(),
                clinicId,
              )
            }
            if (m.duration?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "Durations",
                m.duration.trim(),
                clinicId,
              )
            }
            if (m.food?.trim()) {
              currentLib = addClinicalLibraryItem(
                currentLib,
                "FoodInstructions",
                m.food.trim(),
                clinicId,
              )
            }
          }
          setClinicalLibrary(currentLib)

          if (isTauriDesktop() && desktopSession?.clinic_id) {
            setPatientsRefreshTrigger((v) => v + 1)
            getLocalPatientById(desktopSession.clinic_id, selectedPatient.id)
              .then((fresh) => {
                if (fresh) {
                  const updated = mapLocalRecordToPatient(fresh)
                  setSelectedPatient(updated)
                  setPatientRecords((records) => [
                    updated,
                    ...records.filter((p) => p.id !== updated.id),
                  ])
                }
              })
              .catch(() => {})
          }
        }}
      />
    )
  } else if (page === "preview") {
    const isNewlyFinalized = Boolean(
      hasFinalizedActiveConsultationRef.current ||
        (!viewingHistoricalPrescription && activeConsultationPrescriptionRecord),
    )
    const { isSamplePreview, isHistorical } = computePrescriptionPreviewState(
      prescriptionPreviewReturnPage,
      viewingHistoricalPrescription,
    )
    const activePreviewSnapshot = !isSamplePreview && !isHistorical
      ? committedFinalizedPreview
      : null
    content = (
      <PrescriptionPreview
        go={go}
        patient={isSamplePreview ? SAMPLE_PREVIEW_PATIENT : selectedPatient}
        vitals={
          isSamplePreview
            ? SAMPLE_PREVIEW_VITALS
            : isHistorical
              ? viewingHistoricalPrescription!.vitals
              : activePreviewSnapshot
                ? activePreviewSnapshot.vitals
                : vitals
        }
        data={
          isSamplePreview
            ? SAMPLE_PREVIEW_CONSULTATION
            : isHistorical
              ? viewingHistoricalPrescription!.consultationData
              : activePreviewSnapshot
                ? activePreviewSnapshot.consultationData
                : consultationData
        }
        bannerVisible={prescriptionBannerVisible}
        showDoctorName={showPrescriptionDoctorName}
        bannerImage={prescriptionBannerImage}
        signatureImage={doctorSignatureImage}
        showClinicLogo={showClinicLogo}
        showClinicEmail={showClinicEmail}
        showAllergyWarning={showAllergyWarning}
        topSpacingMm={prescriptionTopSpacingMm}
        returnPage={prescriptionPreviewReturnPage}
        desktopSession={desktopSession}
        prescriptionRecord={
          isHistorical
            ? viewingHistoricalPrescription!.record
            : activePreviewSnapshot
              ? activePreviewSnapshot.record
              : activeConsultationPrescriptionRecord
        }
        isHistorical={isHistorical}
        isNewlyFinalized={isNewlyFinalized}
        onRevisePrescription={
          isHistorical
            ? handleRevisePrescription
            : activeConsultationPrescriptionRecord
              ? handleUpdateActivePrescription
              : undefined
        }
        itemsError={
          isHistorical
            ? viewingHistoricalPrescription!.itemsError
            : activePreviewSnapshot
              ? activePreviewSnapshot.itemsError
              : null
        }
        onAddPatient={openNewPatientForm}
        clinicalLibrary={clinicalLibrary}
        customChiefComplaints={customChiefComplaints}
        customDiagnoses={customDiagnoses}
      />
    )
  } else if (page === "bill-form") {
    content = (
      <BillForm
        go={go}
        patient={selectedPatient}
        bill={billData}
        onChange={setBillData}
        desktopSession={desktopSession}
        onFinalized={(record) => {
          hasFinalizedBillRef.current = true
          setBillPreviewReturnPage("patient-profile")
          const targetPatientId = record?.patient_id || selectedPatient?.id
          if (targetPatientId) {
            try {
              window.localStorage.setItem("cliniqo_active_bill_patient_id", targetPatientId)
            } catch {}
            const matched = patientRecords.find(
              (p) =>
                p.id === targetPatientId ||
                p.displayId === targetPatientId ||
                p.patientCode === targetPatientId,
            )
            if (matched) {
              setSelectedPatient(matched)
            }
          }
        }}
      />
    )
  } else if (page === "bill-preview") {
    const isSamplePreview = billPreviewReturnPage === "settings"
    const effectivePatient = isSamplePreview ? SAMPLE_PREVIEW_PATIENT : selectedPatient
    content = (
      <BillPreview
        go={go}
        patient={effectivePatient}
        bill={isSamplePreview ? SAMPLE_PREVIEW_BILL : billData}
        bannerImage={prescriptionBannerImage}
        signatureImage={doctorSignatureImage}
        layout={billLayout}
        returnPage={billPreviewReturnPage}
        desktopSession={desktopSession}
        onBackToPatient={(targetPatientId) => {
          const id =
            targetPatientId ||
            billData.patientId ||
            effectivePatient?.id ||
            (typeof window !== "undefined"
              ? window.localStorage.getItem("cliniqo_active_bill_patient_id") || undefined
              : undefined)
          if (id) {
            const matched = patientRecords.find(
              (p) =>
                p.id === id ||
                p.displayId === id ||
                p.patientCode === id,
            )
            if (matched) {
              setSelectedPatient(matched)
            } else if (
              selectedPatient?.id !== id &&
              selectedPatient?.displayId !== id &&
              selectedPatient?.patientCode !== id &&
              isTauriDesktop() &&
              desktopSession?.clinic_id
            ) {
              getLocalPatientById(desktopSession.clinic_id, id)
                .then((rec) => {
                  if (rec) {
                    setSelectedPatient(mapLocalRecordToPatient(rec))
                  }
                })
                .catch(() => {})
            }
          }
          setPatientProfileTab("Invoices")
          go("patient-profile")
        }}
      />
    )
  } else {
    content = (
      <SettingsPage
        key={settingsKey}
        go={go}
        logout={logout}
        darkMode={darkMode}
        onDarkModeChange={changeDarkMode}
        clinicalLibrary={clinicalLibrary}
        onAddLibraryItem={addLibraryItem}
        onRemoveLibraryItem={removeLibraryItem}
        onAddMedicine={addMedicineDefinition}
        bannerVisible={prescriptionBannerVisible}
        onBannerVisibleChange={updatePrescriptionBannerVisible}
        showDoctorName={showPrescriptionDoctorName}
        onShowDoctorNameChange={updateShowPrescriptionDoctorName}
        bannerImage={prescriptionBannerImage}
        onBannerImageChange={updatePrescriptionBannerImage}
        signatureImage={doctorSignatureImage}
        onSignatureImageChange={updateDoctorSignatureImage}
        showClinicLogo={showClinicLogo}
        onShowClinicLogoChange={updateShowClinicLogo}
        showClinicEmail={showClinicEmail}
        onShowClinicEmailChange={updateShowClinicEmail}
        showAllergyWarning={showAllergyWarning}
        onShowAllergyWarningChange={updateShowAllergyWarning}
        prescriptionTopSpacingMm={prescriptionTopSpacingMm}
        onPrescriptionTopSpacingMmChange={updatePrescriptionTopSpacingMm}
        billLayout={billLayout}
        onBillLayoutChange={updateBillLayout}
        dischargeLayout={dischargeLayout}
        onDischargeLayoutChange={updateDischargeLayout}
        patientFormFieldPreferences={patientFormFieldPreferences}
        onPatientFormFieldPreferencesChange={updatePatientFormFieldPreferences}
        initialTab={settingsInitialTab}
        desktopSession={desktopSession}
        onOpenConflictModal={() => handleOpenConflicts()}
      />
    )
  }

  return (
    <div className={cn("app-shell", sidebarCollapsed && "sidebar-collapsed")}>
      <div
        className={cn("mobile-overlay", sidebarOpen && "open")}
        onClick={() => setSidebarOpen(false)}
      />
      <div
        className={cn(
          "sidebar-wrap",
          sidebarOpen && "open",
          sidebarCollapsed && "collapsed",
        )}
      >
        <Sidebar
          page={page}
          go={go}
          collapsed={sidebarCollapsed}
          onToggle={() => {
            if (window.matchMedia("(max-width: 820px)").matches) {
              setSidebarOpen(false)
            } else {
              setSidebarCollapsed((value) => !value)
            }
          }}
          onDoctorProfile={openDoctorProfile}
          desktopSession={desktopSession}
          conflictsCount={conflictsCount}
          onOpenConflicts={() => handleOpenConflicts()}
        />
      </div>
      <div className="main-shell">
        <div className="mobile-topbar">
          <IconButton
            label="Open navigation"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu size={20} />
          </IconButton>
          <Logo />
          <span className="sync-dot" />
        </div>
        {updateCompletionNotice && updateCompletionNotice.status !== "none" && (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              "mx-6 mt-3 px-4 py-2.5 rounded-lg border flex items-center justify-between gap-3 text-xs print:hidden",
              updateCompletionNotice.status === "completed"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/40 dark:border-emerald-900 dark:text-emerald-200"
                : "bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950/40 dark:border-amber-900 dark:text-amber-200",
            )}
          >
            <div className="flex items-center gap-2.5">
              {updateCompletionNotice.status === "completed" ? (
                <SavedBookmarkIcon size={17} className="text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle size={17} className="text-amber-600 shrink-0" />
              )}
              <span>{updateCompletionNotice.message}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss update status"
              className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10"
              onClick={() => setUpdateCompletionNotice(null)}
            >
              <X size={14} />
            </button>
          </div>
        )}
        {availableUpdate?.available && !updateBannerDismissed && (
          <div
            role="region"
            aria-label="Software update available"
            className="mx-6 mt-3 px-4 py-3 rounded-lg border border-teal-200 bg-teal-50/90 text-teal-950 dark:border-teal-900 dark:bg-teal-950/50 dark:text-teal-100 flex flex-col gap-2 print:hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs">
                <Download size={16} className="text-teal-700 dark:text-teal-300 shrink-0" />
                <div>
                  <strong>
                    Update Available: Cliniqo v{availableUpdate.target_version}
                  </strong>{" "}
                  <span className="opacity-80">
                    (Current: v{availableUpdate.current_version})
                  </span>
                  {page === "consultation" && (
                    <span className="ml-2 opacity-90">
                      • Active consultation draft will be auto-saved before restart.
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {updaterState?.stage === "ready-to-install" ||
                updaterState?.stage === "installing" ||
                updaterState?.stage === "installed" ||
                isInstallingAppUpdate ? (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={handleTriggerStartupUpdate}
                    loading={isInstallingAppUpdate}
                    disabled={isInstallingAppUpdate || isDownloadingAppUpdate}
                  >
                    {isInstallingAppUpdate ? "Updating..." : "Update Now"}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={handleDownloadAppUpdate}
                    loading={isDownloadingAppUpdate}
                    disabled={isDownloadingAppUpdate || isInstallingAppUpdate}
                  >
                    {isDownloadingAppUpdate
                      ? updaterState?.stage === "verifying"
                        ? "Verifying..."
                        : "Downloading..."
                      : "Download & Verify"}
                  </Button>
                )}
                {!isInstallingAppUpdate && !isDownloadingAppUpdate && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setUpdateBannerDismissed(true)}
                  >
                    Later
                  </Button>
                )}
              </div>
            </div>
            {(isDownloadingAppUpdate || isInstallingAppUpdate) && appUpdateProgress && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span>{appUpdateProgress.message}</span>
                  {typeof appUpdateProgress.percent === "number" && (
                    <span className="font-semibold">{appUpdateProgress.percent}%</span>
                  )}
                </div>
                <div className="w-full h-1.5 rounded-full bg-teal-200/80 dark:bg-teal-900 overflow-hidden">
                  <div
                    className="h-full bg-teal-600 transition-all duration-200"
                    style={{
                      width: `${Math.min(100, Math.max(5, appUpdateProgress.percent ?? 15))}%`,
                    }}
                  />
                </div>
              </div>
            )}
            {appUpdateError && (
              <div className="text-xs text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                <AlertCircle size={14} className="shrink-0" />
                <span>{appUpdateError}</span>
              </div>
            )}
          </div>
        )}
        <Suspense
          fallback={
            <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading workspace view...
            </div>
          }
        >
          {content}
        </Suspense>
      </div>
      {showConflictModal && (
        <Suspense fallback={null}>
          <ConflictResolutionModal
            isOpen={showConflictModal}
            onClose={() => {
              setShowConflictModal(false)
              setTargetConflictId(null)
            }}
            activeClinicId={desktopSession?.clinic_id || ""}
            initialConflictId={targetConflictId}
            onConflictResolved={handleConflictResolved}
          />
        </Suspense>
      )}
      {showShortcutsModal && (
        <ShortcutGuideModal
          isOpen={showShortcutsModal}
          onClose={() => setShowShortcutsModal(false)}
        />
      )}
    </div>
  )
}
