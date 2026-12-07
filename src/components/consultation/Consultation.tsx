import { useState, useEffect, useMemo, useRef } from "react"
import {
  ArrowLeft,
  Check,
  ExternalLink,
  CalendarDays,
  Activity,
  Stethoscope,
  Pill,
  Plus,
  Trash2,
  AlertCircle,
  HelpCircle,
  RefreshCw,
  Loader2,
} from "lucide-react"
import type {
  Page,
  Patient,
  ClinicalLibrary,
  Vitals,
  ConsultationData,
  Medicine,
  ClinicalMedicineDefinition,
  CatalogueItem,
} from "../../types"
import {
  emptyMedicine,
  createEmptyConsultationData,
  normalizeMedicineList,
  getDoseConfig,
  topicalFormulations,
  medicineOptions,
  complaintOptions,
  loadCustomChiefComplaints,
  getChiefComplaintOptions,
  addCustomChiefComplaint,
  symptomDurationOptions,
  diagnosisOptions,
  loadCustomDiagnoses,
  getDiagnosisOptions,
  addCustomDiagnosis,
  computeDefaultFollowUpDate,
  formatPatientAgeGender,
  getPublicPatientId,
  FORMULATION_SHORTCUTS,
  FORMULATION_LETTER_MAP,
  addClinicalLibraryItem,
  defaultClinicalLibrary,
} from "../../types"
import { validateMedicineFormulation, isMedicineEmpty } from "../../utils/billing"
import { analyzeAllergies } from "../../utils/allergy"
import { FREQUENCY_NUMERIC_MAP } from "../../utils/keyboardShortcuts"
import {
  doesRecordBelongToPatient,
  generateConsultationUuid,
  allocateNextBrowserRxNumber,
} from "../../routing/prescriptionRouting"
import {
  Button,
  ConfirmDialog,
  IconButton,
  Field,
  TextInput,
  DateTimeField,
  SelectInput,
  SearchableOptionSelect,
  type SearchOptionItem,
  FormSection,
  TextArea,
  SavedBookmarkIcon,
} from "../common"
import { AppHeader } from "../layout"
import { CompactField } from "./CompactField"
import { AdviceInstructionsField } from "./AdviceInstructionsField"
import { AttendingDoctorSelect } from "../patients/AttendingDoctorSelect"
import {
  isTauriDesktop,
  refreshDesktopSession,
  getLocalFormulary,
  saveLocalFormularyItem,
  finalizeConsultationWithPrescription,
  saveBrowserConsultationAndPrescription,
  saveLocalConsultationDraft,
  getLatestPatientMedicalHistory,
  searchCatalogue,
  getCatalogueStrengths,
  getCatalogueSyncStatus,
  mapStockUnitToFormulation,
  type CatalogueSyncStatus,
  type LocalFormularyItemRecord,
  type LocalConsultationRecord,
  type LocalPrescriptionRecord,
  type DesktopSessionContext,
} from "../../desktop/desktop-bridge"

export interface ConsultationProps {
  go: (page: Page) => void
  patient: Patient
  clinicalLibrary: ClinicalLibrary
  vitals: Vitals
  onVitalsChange: (key: keyof Vitals, value: string) => void
  data: ConsultationData
  onDataChange: (data: ConsultationData) => void
  onAddMedicine?: (medicine: ClinicalMedicineDefinition) => void
  desktopSession?: DesktopSessionContext | null
  activePrescriptionRecord?: LocalPrescriptionRecord | null
  activeDraftConsultationId?: string | null
  registerNavigationInterceptor?: (
    interceptor: ((next: Page) => Promise<boolean | void> | boolean | void) | null,
  ) => () => void
  onFinalized?: (
    consultationId?: string | null,
    finalizedTimestamp?: string,
    prescriptionRecord?: LocalPrescriptionRecord | null,
    consultationRecord?: LocalConsultationRecord | null,
  ) => void
  onUpdatePatientMedicalInfo?: (
    allergies: string[],
    conditions: string[],
  ) => void
  customChiefComplaints?: string[]
  onAddCustomChiefComplaint?: (complaint: string) => void
  customDiagnoses?: string[]
  onAddCustomDiagnosis?: (diagnosis: string) => void
  initialShowDiscardConfirm?: boolean
}

function computeConsultationSnapshot(
  d: ConsultationData,
  v: Vitals,
  allergiesStr: string,
  conditionsStr: string,
): string {
  return JSON.stringify({
    chiefComplaint: d.chiefComplaint || "",
    symptomDuration: d.symptomDuration || "",
    diagnosis: d.diagnosis || "",
    followUpDate: d.followUpDate || "",
    followUpInstructions: d.followUpInstructions || "",
    date: d.date || "",
    time: d.time || "",
    attendingDoctorName: d.attendingDoctorName || "",
    attendingDoctorId: d.attendingDoctorId || "",
    medicines: d.medicines || [],
    allergies: allergiesStr.trim(),
    conditions: conditionsStr.trim(),
    vitals: {
      systolic: v.systolic || "",
      diastolic: v.diastolic || "",
      heartRate: v.heartRate || "",
      spo2: v.spo2 || "",
      bsl: v.bsl || "",
      temperature: v.temperature || "",
      height: v.height || "",
      weight: v.weight || "",
    },
  })
}

export function Consultation({
  go,
  patient,
  clinicalLibrary = defaultClinicalLibrary,
  vitals,
  onVitalsChange,
  data,
  onDataChange,
  onAddMedicine,
  desktopSession,
  activePrescriptionRecord,
  activeDraftConsultationId,
  registerNavigationInterceptor,
  onFinalized,
  onUpdatePatientMedicalInfo,
  customChiefComplaints,
  onAddCustomChiefComplaint,
  customDiagnoses,
  onAddCustomDiagnosis,
  initialShowDiscardConfirm = false,
}: ConsultationProps) {
  const [saved, setSaved] = useState(false)
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false)
  const [isFinalizing, setIsFinalizing] = useState(false)
  const isFinalizingRef = useRef(false)
  const [isSavingAndLeaving, setIsSavingAndLeaving] = useState(false)
  const isSaveAndLeaveInFlightRef = useRef(false)
  const [finalizeError, setFinalizeError] = useState<string | null>(null)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(
    initialShowDiscardConfirm,
  )
  const showDiscardConfirmRef = useRef(initialShowDiscardConfirm)
  const pendingTargetPageRef = useRef<Page | null>(null)
  const allowNextNavigationRef = useRef(false)
  const [localFormulary, setLocalFormulary] =
    useState<LocalFormularyItemRecord[]>([])
  const [catalogueSuggestions, setCatalogueSuggestions] =
    useState<Record<number, CatalogueItem[]>>({})
  const [catalogueStrengthsMap, setCatalogueStrengthsMap] =
    useState<Record<number, string[]>>({})
  const [isOfflineSearchActive, setIsOfflineSearchActive] = useState(false)
  const [catalogueSyncStatus, setCatalogueSyncStatus] =
    useState<CatalogueSyncStatus | null>(null)

  const clinicId = desktopSession?.clinic_id
  const [internalCustomComplaints, setInternalCustomComplaints] =
    useState<string[]>(() =>
      customChiefComplaints !== undefined
        ? customChiefComplaints
        : loadCustomChiefComplaints(clinicId),
    )

  useEffect(() => {
    if (customChiefComplaints !== undefined) {
      setInternalCustomComplaints(customChiefComplaints)
    } else {
      setInternalCustomComplaints(loadCustomChiefComplaints(clinicId))
    }
  }, [clinicId, customChiefComplaints])

  const effectiveCustomComplaints =
    customChiefComplaints !== undefined
      ? customChiefComplaints
      : internalCustomComplaints

  const mergedComplaintOptions = useMemo(
    () => getChiefComplaintOptions(effectiveCustomComplaints),
    [effectiveCustomComplaints],
  )

  const [internalCustomDiagnoses, setInternalCustomDiagnoses] =
    useState<string[]>(() =>
      customDiagnoses !== undefined
        ? customDiagnoses
        : loadCustomDiagnoses(clinicId),
    )

  useEffect(() => {
    if (customDiagnoses !== undefined) {
      setInternalCustomDiagnoses(customDiagnoses)
    } else {
      setInternalCustomDiagnoses(loadCustomDiagnoses(clinicId))
    }
  }, [clinicId, customDiagnoses])

  const effectiveCustomDiagnoses =
    customDiagnoses !== undefined ? customDiagnoses : internalCustomDiagnoses

  const mergedDiagnosisOptions = useMemo(
    () => getDiagnosisOptions(effectiveCustomDiagnoses),
    [effectiveCustomDiagnoses],
  )

  const initialAllergies = useMemo(
    () =>
      data.allergies !== undefined ? data.allergies : patient.allergies || [],
    [data.allergies, patient.allergies],
  )
  const initialConditions = useMemo(
    () =>
      data.conditions !== undefined
        ? data.conditions
        : patient.conditions || [],
    [data.conditions, patient.conditions],
  )
  const [allergiesInput, setAllergiesInput] = useState(
    initialAllergies.join(", "),
  )
  const [conditionsInput, setConditionsInput] = useState(
    initialConditions.join(", "),
  )
  const userModifiedRef = useRef(false)
  const currentSnapshot = computeConsultationSnapshot(
    data,
    vitals,
    allergiesInput,
    conditionsInput,
  )
  const baselineSnapshotRef = useRef<string>(currentSnapshot)
  const hasUnsavedChangesRef = useRef(false)

  const markConsultationDirty = () => {
    if (isFinalizingRef.current || finalizedSessionRef.current !== null) return
    userModifiedRef.current = true
    hasUnsavedChangesRef.current = true
  }

  const allergyAnalysis = useMemo(
    () => analyzeAllergies(allergiesInput),
    [allergiesInput],
  )

  const ownedActivePrescription = useMemo(() => {
    if (!activePrescriptionRecord) return null
    if (!doesRecordBelongToPatient(activePrescriptionRecord.patient_id, patient)) {
      console.error(
        "[Cliniqo Ownership Guard] Ignoring activePrescriptionRecord from a different patient",
        {
          recordPatientId: activePrescriptionRecord.patient_id,
          currentPatientId: patient.id,
          prescriptionId: activePrescriptionRecord.id,
        },
      )
      return null
    }
    return activePrescriptionRecord
  }, [activePrescriptionRecord, patient])

  const draftStorageKey = `cliniqo_draft_consultation_${desktopSession?.clinic_id || "default"}_${patient.id}`
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const draftConsultationIdRef = useRef<string>(
    activeDraftConsultationId || (() => {
      try {
        const saved = window.localStorage.getItem(draftStorageKey)
        if (saved) {
          const parsed = JSON.parse(saved)
          const patientMatches = parsed?.patientId === patient.id
          const clinicMatches =
            !parsed?.clinicId ||
            !desktopSession?.clinic_id ||
            parsed.clinicId === desktopSession.clinic_id
          if (
            patientMatches &&
            clinicMatches &&
            parsed?.consultationId &&
            typeof parsed.consultationId === "string" &&
            !parsed.consultationId.startsWith("finalized_")
          ) {
            return parsed.consultationId
          }
        }
      } catch {}
      return generateConsultationUuid()
    })(),
  )

  useEffect(() => {
    if (activeDraftConsultationId) {
      draftConsultationIdRef.current = activeDraftConsultationId
    }
  }, [activeDraftConsultationId])
  const finalizedSessionRef = useRef<{
    consultationId: string | null
    consultationRecord: LocalConsultationRecord | null
    rxRecord: LocalPrescriptionRecord | null
    dateStr: string
  } | null>(null)
  const finalizationMutationIdRef = useRef<string | null>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isInitialDraftLoadedRef = useRef(false)
  const saveSeqRef = useRef(0)

  useEffect(() => {
    finalizationMutationIdRef.current = null
  }, [patient.id, ownedActivePrescription?.id])

  // Initial draft restoration or medical history carry-forward
  useEffect(() => {
    isInitialDraftLoadedRef.current = false
    let hasDraft = false
    try {
      const savedDraft = window.localStorage.getItem(draftStorageKey)
      if (savedDraft) {
        const parsed = JSON.parse(savedDraft)
        if (parsed && typeof parsed === "object") {
          const patientMatches = parsed.patientId === patient.id
          const clinicMatches =
            !parsed.clinicId ||
            !desktopSession?.clinic_id ||
            parsed.clinicId === desktopSession.clinic_id
          const draftIdMatches =
            !activeDraftConsultationId ||
            !parsed.consultationId ||
            parsed.consultationId === activeDraftConsultationId

          if (!patientMatches) {
            try {
              window.localStorage.removeItem(draftStorageKey)
            } catch {}
          } else if (patientMatches && clinicMatches && draftIdMatches) {
            hasDraft = true
            if (parsed.consultationId && typeof parsed.consultationId === "string") {
              draftConsultationIdRef.current = parsed.consultationId
            }
            if (parsed.data) {
              const normalizedData = {
                ...parsed.data,
                medicines: Array.isArray(parsed.data.medicines)
                  ? normalizeMedicineList(parsed.data.medicines)
                  : [],
              }
              onDataChange(normalizedData)
              if (parsed.data.conditions) {
                setConditionsInput(parsed.data.conditions.join(", "))
              }
              if (parsed.data.allergies) {
                setAllergiesInput(parsed.data.allergies.join(", "))
              }
            }
            if (parsed.vitals) {
              Object.entries(parsed.vitals).forEach(([k, v]) => {
                onVitalsChange(k as keyof Vitals, String(v))
              })
            }
            setAutoSaveStatus("saved")
          }
        }
      }
    } catch {}

    // If no draft exists, carry forward medical history from latest consultation
    if (!hasDraft && isTauriDesktop() && desktopSession?.clinic_id && patient.id && patient.id !== "PT-INIT") {
      getLatestPatientMedicalHistory(desktopSession.clinic_id, patient.id)
        .then((history) => {
          if (history.length > 0) {
            setConditionsInput(history.join(", "))
            onDataChange({ ...data, conditions: history })
            onUpdatePatientMedicalInfo?.(
              data.allergies ?? [],
              history,
            )
          } else if (patient.conditions && patient.conditions.length > 0) {
            setConditionsInput(patient.conditions.join(", "))
            onDataChange({ ...data, conditions: patient.conditions })
          }
        })
        .catch(() => {})
    }

    const timer = setTimeout(() => {
      isInitialDraftLoadedRef.current = true
    }, 300)
    return () => clearTimeout(timer)
  }, [patient.id, draftStorageKey])

  // Draft save with retry, sequence protection, and deterministic boolean confirmation
  const executeAutoSave = async (): Promise<boolean> => {
    if (isFinalizingRef.current || finalizedSessionRef.current !== null) {
      return false
    }
    const targetPatientId = patient.id
    if (!targetPatientId || targetPatientId === "PT-INIT") return false
    const targetClinicId = desktopSession?.clinic_id
    const targetDraftKey = draftStorageKey
    const targetConsultationId = draftConsultationIdRef.current
    const currentSeq = ++saveSeqRef.current
    setAutoSaveStatus("saving")

    // 1. Always persist to localStorage first so input is immediately safe offline
    let localSaved = false
    try {
      if (
        patientIdRef.current !== targetPatientId ||
        isFinalizingRef.current ||
        finalizedSessionRef.current !== null
      ) {
        return false
      }
      const draftPayload = {
        patientId: targetPatientId,
        clinicId: targetClinicId,
        consultationId: targetConsultationId,
        data,
        vitals,
        savedAt: new Date().toISOString(),
      }
      window.localStorage.setItem(targetDraftKey, JSON.stringify(draftPayload))
      localSaved = true
    } catch (lsErr) {
      console.warn("[Cliniqo] Failed to write consultation draft to localStorage:", lsErr)
    }

    // 2. Persist to local SQLite when running on desktop
    if (isTauriDesktop() && targetClinicId && targetPatientId && targetPatientId !== "PT-INIT") {
      if (
        patientIdRef.current !== targetPatientId ||
        isFinalizingRef.current ||
        finalizedSessionRef.current !== null
      ) {
        return false
      }
      const consultDatePart = data.date || new Date().toISOString().slice(0, 10)
      const consultTimePart = data.time || "00:00"
      const combinedDate = `${consultDatePart}T${consultTimePart}`
      const snapshot = JSON.stringify({
        vitals,
        time: consultTimePart,
        consultationTime: consultTimePart,
        consultationDate: consultDatePart,
        chiefComplaint: data.chiefComplaint,
        symptomDuration: data.symptomDuration,
        diagnosis: data.diagnosis,
        followUpDate: data.followUpDate,
        followUpInstructions: data.followUpInstructions,
        allergies: data.allergies ?? patient.allergies ?? [],
        conditions: data.conditions ?? patient.conditions ?? [],
        medicines: data.medicines,
        attendingDoctorId: data.attendingDoctorId ?? patient.attendingDoctorId,
        attendingDoctorName:
          data.attendingDoctorName ?? patient.attendingDoctorName,
        attendingDoctorQualification:
          data.attendingDoctorQualification ??
          patient.attendingDoctorQualification,
        attendingDoctorRegistration:
          data.attendingDoctorRegistration ??
          patient.attendingDoctorRegistration,
        savedAt: new Date().toISOString(),
      })

      let attempts = 0
      const maxAttempts = 3
      let saveSuccess = false
      let lastSaveErr: any = null

      while (attempts < maxAttempts && !saveSuccess) {
        attempts++
        try {
          if (
            patientIdRef.current !== targetPatientId ||
            currentSeq < saveSeqRef.current ||
            isFinalizingRef.current ||
            finalizedSessionRef.current !== null
          ) {
            return false
          }

          if (desktopSession?.expires_at) {
            const nowSec = Math.floor(Date.now() / 1000)
            if (desktopSession.expires_at <= nowSec + 60) {
              try {
                await refreshDesktopSession()
              } catch {}
            }
          }

          if (
            patientIdRef.current !== targetPatientId ||
            currentSeq < saveSeqRef.current ||
            isFinalizingRef.current ||
            finalizedSessionRef.current !== null
          ) {
            return false
          }

          const savedId = await saveLocalConsultationDraft({
            clinic_id: targetClinicId,
            consultation_id: targetConsultationId,
            patient_id: targetPatientId,
            consultation_date: combinedDate,
            chief_complaint: data.chiefComplaint || "",
            diagnosis: data.diagnosis || "",
            clinical_snapshot_json: snapshot,
          })

          if (
            patientIdRef.current !== targetPatientId ||
            currentSeq < saveSeqRef.current ||
            isFinalizingRef.current ||
            finalizedSessionRef.current !== null
          ) {
            return false
          }

          if (savedId && savedId !== targetConsultationId) {
            draftConsultationIdRef.current = savedId
            try {
              const updatedPayload = {
                patientId: targetPatientId,
                clinicId: targetClinicId,
                consultationId: savedId,
                data,
                vitals,
                savedAt: new Date().toISOString(),
              }
              window.localStorage.setItem(targetDraftKey, JSON.stringify(updatedPayload))
            } catch {}
          }
          saveSuccess = true
        } catch (err: any) {
          lastSaveErr = err
          if (attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, attempts * 400))
          }
        }
      }

      if (
        patientIdRef.current !== targetPatientId ||
        currentSeq < saveSeqRef.current ||
        isFinalizingRef.current ||
        finalizedSessionRef.current !== null
      ) {
        return false
      }

      if (saveSuccess) {
        setAutoSaveStatus("saved")
        return true
      }
      console.warn("[Cliniqo] Auto-save draft failed after retries:", lastSaveErr)
      setAutoSaveStatus("error")
      return false
    }

    if (localSaved && currentSeq === saveSeqRef.current) {
      setAutoSaveStatus("saved")
      return true
    }
    if (!localSaved) {
      setAutoSaveStatus("error")
    }
    return localSaved
  }

  useEffect(() => {
    if (
      !userModifiedRef.current ||
      isFinalizingRef.current ||
      finalizedSessionRef.current !== null
    ) {
      baselineSnapshotRef.current = currentSnapshot
      hasUnsavedChangesRef.current = false
      return
    }
    hasUnsavedChangesRef.current =
      currentSnapshot !== baselineSnapshotRef.current
  }, [currentSnapshot])

  const handleBlurCapture = () => {
    if (
      !isInitialDraftLoadedRef.current ||
      isFinalizingRef.current ||
      finalizedSessionRef.current !== null
    ) {
      return
    }
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
  }

  useEffect(() => {
    if (!registerNavigationInterceptor) return
    const unregister = registerNavigationInterceptor(async (nextPage) => {
      if (
        allowNextNavigationRef.current ||
        isFinalizingRef.current ||
        finalizedSessionRef.current !== null ||
        nextPage === "preview"
      ) {
        return true
      }
      if (!hasUnsavedChangesRef.current) {
        return true
      }
      if (showDiscardConfirmRef.current) {
        pendingTargetPageRef.current = nextPage
        return false
      }
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
      }
      pendingTargetPageRef.current = nextPage
      showDiscardConfirmRef.current = true
      setShowDiscardConfirm(true)
      return false
    })
    return unregister
  }, [registerNavigationInterceptor])

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        !isFinalizingRef.current &&
        finalizedSessionRef.current === null &&
        hasUnsavedChangesRef.current &&
        !allowNextNavigationRef.current
      ) {
        e.preventDefault()
        e.returnValue = ""
      }
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload)
    }
  }, [])

  const patientIdRef = useRef(patient.id)
  useEffect(() => {
    if (patientIdRef.current !== patient.id) {
      patientIdRef.current = patient.id
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      ++saveSeqRef.current
      finalizedSessionRef.current = null
      finalizationMutationIdRef.current = null
      draftConsultationIdRef.current =
        activeDraftConsultationId || generateConsultationUuid()
      setAllergiesInput((data.allergies ?? []).join(", "))
      setConditionsInput(
        (data.conditions ?? patient.conditions ?? []).join(", "),
      )
    }
  }, [
    patient.id,
    activeDraftConsultationId,
    data.allergies,
    data.conditions,
    patient.conditions,
  ])

  const handleAllergiesChange = (val: string) => {
    setAllergiesInput(val)
    const list = val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    updateData({ allergies: list })
    onUpdatePatientMedicalInfo?.(
      list,
      data.conditions ?? patient.conditions ?? [],
    )
  }

  const handleConditionsChange = (val: string) => {
    setConditionsInput(val)
    const list = val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    updateData({ conditions: list })
    onUpdatePatientMedicalInfo?.(
      data.allergies ?? patient.allergies ?? [],
      list,
    )
  }

  useEffect(() => {
    let mounted = true
    if (isTauriDesktop()) {
      getCatalogueSyncStatus()
        .then((status) => {
          if (mounted && status) setCatalogueSyncStatus(status)
        })
        .catch(() => {})
    }
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!isTauriDesktop()) return
    if (catalogueSyncStatus?.status !== "SYNCING") return

    const interval = setInterval(() => {
      getCatalogueSyncStatus()
        .then((status) => {
          if (status) setCatalogueSyncStatus(status)
        })
        .catch(() => {})
    }, 2000)

    return () => clearInterval(interval)
  }, [catalogueSyncStatus?.status])

  useEffect(() => {
    let mounted = true
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      getLocalFormulary(desktopSession.clinic_id)
        .then((items) => {
          if (mounted) setLocalFormulary(items)
        })
        .catch((err) => {
          console.error("Failed to load local formulary in consultation:", err)
        })
    }
    return () => {
      mounted = false
    }
  }, [desktopSession?.clinic_id])

  const searchDebounceTimers =
    useRef<Record<number, ReturnType<typeof setTimeout>>>({})

  useEffect(() => {
    return () => {
      Object.values(searchDebounceTimers.current).forEach((t) =>
        clearTimeout(t),
      )
    }
  }, [])

  const handleMedicineSearch = (
    medicineId: number,
    query: string,
    formulation?: string,
  ) => {
    // 1. Immediately update medicine name in state for instant typing responsiveness
    updateData({
      medicines: data.medicines.map((row) =>
        row.id === medicineId
          ? {
              ...row,
              name: query,
              sourceIdentifier: undefined,
              sourceProvenance: undefined,
              isCombination: undefined,
              isStrengthVerified: undefined,
              isCustom: true,
            }
          : row,
      ),
    })

    const trimmed = query.trim()
    if (!trimmed) {
      setCatalogueSuggestions((prev) => ({ ...prev, [medicineId]: [] }))
      setCatalogueStrengthsMap((prev) => ({ ...prev, [medicineId]: [] }))
      return
    }

    if (searchDebounceTimers.current[medicineId]) {
      clearTimeout(searchDebounceTimers.current[medicineId])
    }

    searchDebounceTimers.current[medicineId] = setTimeout(() => {
      // 2. Fetch catalogue suggestions (SQLite offline cache or bundled pharmacy stock report)
      searchCatalogue(trimmed, undefined, 20, formulation)
        .then((res) => {
          setCatalogueSuggestions((prev) => ({
            ...prev,
            [medicineId]: res.items || [],
          }))
          if (res.isOfflineCache && res.items && res.items.length > 0) {
            setIsOfflineSearchActive(true)
          }
        })
        .catch(() => {})

      // 3. Automatic strength lookup
      getCatalogueStrengths(trimmed, undefined, formulation)
        .then((res) => {
          setCatalogueStrengthsMap((prev) => ({
            ...prev,
            [medicineId]: res.strengths || [],
          }))
          if (res.isOfflineCache && res.strengths && res.strengths.length > 0) {
            setIsOfflineSearchActive(true)
          }
          if (res.strengths && res.strengths.length === 1) {
            updateMedicine(medicineId, "strength", res.strengths[0])
          }
        })
        .catch(() => {})
    }, 100)
  }

  const handleSelectMedicineOption = (
    medicineId: number,
    option: SearchOptionItem,
    formulation?: string,
  ) => {
    const catItem = option.meta as CatalogueItem | undefined

    if (catItem) {
      const isStock = catItem.sourceProvenance === "LOCAL_INVENTORY"
      const cleanName = catItem.productName || catItem.brandName || option.value
      const resolvedFormulation =
        formulation ||
        (catItem.dosageForm
          ? mapStockUnitToFormulation(catItem.dosageForm)
          : "") ||
        ""

      const singleStrength = isStock
        ? "" // Do not treat packaging unit (e.g. TAB) as chemical strength
        : catItem.strengths && catItem.strengths.length === 1
          ? catItem.rawStrengthSummary
          : catItem.rawStrengthSummary || ""

      const defaultDose =
        resolvedFormulation === "Tablet"
          ? "1 tablet"
          : resolvedFormulation === "Capsule"
            ? "1 capsule"
            : resolvedFormulation === "Syrup"
              ? "5 mL"
              : ""

      updateData({
        medicines: data.medicines.map((row) => {
          if (row.id !== medicineId) return row
          return {
            ...row,
            name: cleanName,
            formulation: resolvedFormulation || row.formulation,
            strength: singleStrength || row.strength,
            dose: row.dose || defaultDose,
            activeIngredient: catItem.genericName || row.activeIngredient,
            route:
              catItem.route ||
              row.route ||
              (resolvedFormulation === "Injection" ? "" : "Oral"),
            sourceIdentifier: catItem.sourceIdentifier,
            sourceProvenance: catItem.sourceProvenance,
            isCombination: catItem.isCombination,
            isStrengthVerified: catItem.isStrengthVerified ?? true,
            brandName: catItem.brandName || cleanName,
            genericName: catItem.genericName,
            productName: cleanName,
            releaseType: catItem.releaseType,
            manufacturer: catItem.manufacturer,
            isCustom: false,
          }
        }),
      })

      if (!isStock) {
        getCatalogueStrengths(
          cleanName,
          desktopSession?.doctor_id,
          resolvedFormulation || formulation,
        )
          .then((res) => {
            setCatalogueStrengthsMap((prev) => ({
              ...prev,
              [medicineId]: res.strengths || [],
            }))
            if (
              res.isOfflineCache &&
              res.strengths &&
              res.strengths.length > 0
            ) {
              setIsOfflineSearchActive(true)
            }
            if (res.strengths && res.strengths.length === 1) {
              updateMedicine(medicineId, "strength", res.strengths[0])
            }
          })
          .catch(() => {})
      }
    } else {
      const def =
        mergedDefinitions.find(
          (item) =>
            item.name.toLowerCase() === option.value.toLowerCase() &&
            (!formulation || item.formulation === formulation),
        ) ||
        mergedDefinitions.find(
          (item) => item.name.toLowerCase() === option.value.toLowerCase(),
        )
      if (def) {
        updateData({
          medicines: data.medicines.map((row) => {
            if (row.id !== medicineId) return row
            return {
              ...row,
              name: def.name,
              formulation: row.formulation || def.formulation,
              strength: row.strength || def.strength || "",
              activeIngredient: row.activeIngredient || def.activeIngredient,
              dose: row.dose || def.defaultDosage || "",
              route: row.route || def.defaultRoute || "",
              frequency: row.frequency || def.defaultFrequency || "",
              duration: row.duration || def.defaultDuration || "",
              directions: row.directions || def.defaultInstructions || "",
              isCustom: false,
            }
          }),
        })
      } else {
        updateData({
          medicines: data.medicines.map((row) =>
            row.id === medicineId
              ? {
                  ...row,
                  name: option.value,
                  isCustom: true,
                  isStrengthVerified: false,
                }
              : row,
          ),
        })
      }
    }
  }

  const effectiveLibrary = clinicalLibrary || defaultClinicalLibrary
  const mergedDefinitions: ClinicalMedicineDefinition[] = useMemo(() => {
    const list = [...(effectiveLibrary?.MedicineDefinitions || [])]
    for (const item of localFormulary) {
      if (
        !list.some(
          (existing) =>
            existing.name.toLowerCase() === item.name.toLowerCase() &&
            existing.formulation === item.formulation,
        )
      ) {
        list.push({
          id: item.id,
          name: item.name,
          formulation: item.formulation,
          strength: item.strength || "",
          activeIngredient: item.active_ingredient || undefined,
          defaultDosage: item.default_dosage || undefined,
          defaultRoute: item.default_route || undefined,
          defaultFrequency: item.default_frequency || undefined,
          defaultDuration: item.default_duration || undefined,
          defaultInstructions: item.default_instructions || undefined,
        })
      }
    }
    return list
  }, [effectiveLibrary?.MedicineDefinitions, localFormulary])

  const updateData = (updates: Partial<ConsultationData>) => {
    markConsultationDirty()
    onDataChange({ ...data, ...updates })
  }

  useEffect(() => {
    if (!data.followUpDate) {
      onDataChange({
        ...data,
        followUpDate: computeDefaultFollowUpDate(data.date),
      })
    }
  }, [data.date])

  const activeMedicines = useMemo(
    () => data.medicines.filter((m) => !isMedicineEmpty(m)),
    [data.medicines],
  )
  const medicinesValid = useMemo(
    () => activeMedicines.every((m) => validateMedicineFormulation(m).valid),
    [activeMedicines],
  )
  const consultationComplete = Boolean(
    activeMedicines.length === 0 || medicinesValid,
  )

  const updateMedicine = (id: number, key: keyof Medicine, value: string) =>
    updateData({
      medicines: data.medicines.map((row) =>
        row.id === id ? { ...row, [key]: value } : row,
      ),
    })

  const handleFormulationChange = (
    medicineId: number,
    newFormulation: string,
  ) => {
    setCatalogueSuggestions((prev) => ({ ...prev, [medicineId]: [] }))
    setCatalogueStrengthsMap((prev) => ({ ...prev, [medicineId]: [] }))

    const isNewInjection = newFormulation === "Injection"
    const isNewTopical = topicalFormulations.has(newFormulation)

    updateData({
      medicines: data.medicines.map((row) => {
        if (row.id !== medicineId) return row

        return {
          id: row.id,
          formulation: newFormulation,
          name: "",
          strength: "",
          dose: "",
          frequency: row.frequency,
          duration: row.duration,
          food: row.food,
          route: isNewInjection ? row.route : "",
          directions: isNewTopical ? row.directions : "",
          activeIngredient: "",
          sourceIdentifier: undefined,
          sourceProvenance: undefined,
          isCombination: undefined,
          isStrengthVerified: undefined,
          isCustom: undefined,
          brandName: undefined,
          genericName: undefined,
          productName: undefined,
          releaseType: undefined,
          manufacturer: undefined,
        }
      }),
    })

    if (newFormulation) {
      window.setTimeout(() => {
        const medInput = document.getElementById(`medicine-${medicineId}`)
        medInput?.focus()
      }, 50)
    }
  }

  const addMedicine = () => {
    const nextId = Math.max(...data.medicines.map((row) => row.id), 0) + 1
    updateData({
      medicines: [...data.medicines, emptyMedicine(nextId)],
    })
    window.setTimeout(() => {
      const el = document.getElementById(`formulation-${nextId}`)
      el?.focus()
    }, 60)
  }

  const removeMedicine = (id: number) =>
    updateData({
      medicines: data.medicines.filter((row) => row.id !== id),
    })

  const handleFinalize = async () => {
    if (isFinalizingRef.current) return
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    ++saveSeqRef.current
    isFinalizingRef.current = true
    setIsFinalizing(true)
    setFinalizeError(null)

    // Idempotency: If this consultation was already finalized in this session, reuse the committed snapshot
    if (finalizedSessionRef.current?.rxRecord) {
      const existing = finalizedSessionRef.current
      onFinalized?.(
        existing.consultationId,
        existing.dateStr,
        existing.rxRecord,
        existing.consultationRecord,
      )
      go("preview")
      isFinalizingRef.current = false
      setIsFinalizing(false)
      return
    }

    const finalizedDate = new Date()
    const finalizedDateStr = finalizedDate.toISOString().slice(0, 10)
    const finalizedTimeStr = finalizedDate.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    const finalizedTimestamp = finalizedDate.toISOString()

    // Capture an immutable deep-cloned snapshot of the clinical state at finalization time
    const consultDatePart = data.date || finalizedDateStr
    const consultTimePart = data.time || finalizedTimeStr
    const combinedConsultationDate =
      consultDatePart.includes("T") || consultDatePart.includes(" ")
        ? consultDatePart
        : `${consultDatePart}T${consultTimePart}`

    const snapshotMedicines: Medicine[] = JSON.parse(
      JSON.stringify(data.medicines || []),
    )
    const snapshotVitals: Vitals = { ...vitals }
    const snapshotAllergies = [...(data.allergies ?? patient.allergies ?? [])]
    const snapshotConditions = [...(data.conditions ?? patient.conditions ?? [])]

    const snapshotData: ConsultationData = {
      ...data,
      date: consultDatePart,
      time: consultTimePart,
      allergies: snapshotAllergies,
      conditions: snapshotConditions,
      medicines: snapshotMedicines,
    }
    onDataChange(snapshotData)

    const itemsJson = JSON.stringify(snapshotMedicines)
    const clinicalSnapshotJson = JSON.stringify({
      vitals: snapshotVitals,
      time: consultTimePart,
      consultationTime: consultTimePart,
      consultationDate: consultDatePart,
      symptomDuration: snapshotData.symptomDuration || "",
      followUpDate: snapshotData.followUpDate || "",
      followUpInstructions: snapshotData.followUpInstructions || "",
      allergies: snapshotAllergies,
      conditions: snapshotConditions,
      attendingDoctorId:
        snapshotData.attendingDoctorId ?? patient.attendingDoctorId,
      attendingDoctorName:
        snapshotData.attendingDoctorName ?? patient.attendingDoctorName,
      attendingDoctorQualification:
        snapshotData.attendingDoctorQualification ??
        patient.attendingDoctorQualification,
      attendingDoctorRegistration:
        snapshotData.attendingDoctorRegistration ??
        patient.attendingDoctorRegistration,
    })

    if (!finalizationMutationIdRef.current) {
      finalizationMutationIdRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `fin-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    }

    try {
      const targetPatientId = patient.id
      if (!targetPatientId || targetPatientId === "PT-INIT") {
        throw new Error("Cannot finalize consultation without a valid patient.")
      }
      if (isTauriDesktop() && desktopSession?.clinic_id) {
        const safeActivePrescription =
          ownedActivePrescription &&
          doesRecordBelongToPatient(ownedActivePrescription.patient_id, patient) &&
          (!ownedActivePrescription.clinic_id ||
            ownedActivePrescription.clinic_id === desktopSession.clinic_id)
            ? ownedActivePrescription
            : null
        const finalizedResult = await finalizeConsultationWithPrescription({
          clinic_id: desktopSession.clinic_id,
          patient_id: targetPatientId,
          draft_consultation_id: safeActivePrescription
            ? safeActivePrescription.consultation_id
            : draftConsultationIdRef.current,
          consultation_date: combinedConsultationDate,
          chief_complaint: snapshotData.chiefComplaint || "",
          diagnosis: snapshotData.diagnosis || "",
          clinical_snapshot_json: clinicalSnapshotJson,
          prescription_number: safeActivePrescription
            ? safeActivePrescription.prescription_number
            : null,
          items_json: itemsJson,
          active_prescription_id: safeActivePrescription?.id || null,
          client_mutation_id: finalizationMutationIdRef.current,
        })

        if (patientIdRef.current !== targetPatientId) {
          return
        }

        if (
          !finalizedResult?.prescription?.id ||
          !finalizedResult?.consultation?.id
        ) {
          throw new Error(
            "Prescription finalization did not return committed database records.",
          )
        }
        if (!doesRecordBelongToPatient(finalizedResult.prescription.patient_id, patient)) {
          throw new Error(
            `Ownership mismatch: Finalized prescription '${finalizedResult.prescription.id}' belongs to a different patient.`,
          )
        }

        const savedRxRecord = finalizedResult.prescription
        const savedConsultationRecord = finalizedResult.consultation
        const committedData: ConsultationData = {
          ...snapshotData,
          prescriptionNumber: savedRxRecord.prescription_number,
        }
        onDataChange(committedData)

        // Auto-add valid custom medicines to Clinical Medicine Library (local_formulary_v2)
        let addedCustom = false
        for (const m of snapshotMedicines) {
          const isCustomMed = m.isCustom || !m.sourceIdentifier
          if (
            isCustomMed &&
            m.name.trim() &&
            m.formulation.trim() &&
            validateMedicineFormulation(m).valid
          ) {
            const medDef: ClinicalMedicineDefinition = {
              name: m.name.trim(),
              formulation: m.formulation.trim(),
              strength: m.strength?.trim() || "",
              activeIngredient: m.activeIngredient?.trim() || undefined,
              defaultDosage: m.dose?.trim() || undefined,
              defaultRoute: m.route?.trim() || undefined,
              defaultFrequency: m.frequency?.trim() || undefined,
              defaultDuration: m.duration?.trim() || undefined,
              defaultInstructions: m.directions?.trim() || undefined,
            }
            onAddMedicine?.(medDef)

            if (desktopSession?.clinic_id) {
              try {
                await saveLocalFormularyItem({
                  clinic_id: desktopSession.clinic_id,
                  name: medDef.name,
                  formulation: medDef.formulation,
                  strength: medDef.strength,
                  active_ingredient: medDef.activeIngredient || null,
                  default_dosage: medDef.defaultDosage || null,
                  default_route: medDef.defaultRoute || null,
                  default_frequency: medDef.defaultFrequency || null,
                  default_duration: medDef.defaultDuration || null,
                  default_instructions: medDef.defaultInstructions || null,
                })
                addedCustom = true
              } catch (formularyErr) {
                console.warn(
                  "[Cliniqo Desktop] Failed to auto-save custom medicine to formulary:",
                  formularyErr,
                )
              }
            }
          }
        }

        if (addedCustom) {
          getLocalFormulary(desktopSession.clinic_id)
            .then((items) => setLocalFormulary(items))
            .catch(() => {})
        }

        // Sync all medicine fields to clinic's clinical library
        let updatedLib = clinicalLibrary
        for (const m of snapshotMedicines) {
          if (m.name?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Medicines",
              m.name.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.formulation?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Formulations",
              m.formulation.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.strength?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Strengths",
              m.strength.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.dose?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Doses",
              m.dose.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.frequency?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Frequencies",
              m.frequency.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.duration?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Durations",
              m.duration.trim(),
              desktopSession.clinic_id,
            )
          }
          if (m.food?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "FoodInstructions",
              m.food.trim(),
              desktopSession.clinic_id,
            )
          }
        }

        // Auto-save valid custom chief complaints to dropdown suggestions
        if (snapshotData.chiefComplaint?.trim()) {
          const updated = addCustomChiefComplaint(
            snapshotData.chiefComplaint,
            desktopSession.clinic_id,
          )
          setInternalCustomComplaints(updated)
          onAddCustomChiefComplaint?.(snapshotData.chiefComplaint.trim())
        }

        // Auto-save valid custom diagnoses to dropdown suggestions
        if (snapshotData.diagnosis?.trim()) {
          const updated = addCustomDiagnosis(
            snapshotData.diagnosis,
            desktopSession.clinic_id,
          )
          setInternalCustomDiagnoses(updated)
          onAddCustomDiagnosis?.(snapshotData.diagnosis.trim())
        }

        try {
          window.localStorage.removeItem(draftStorageKey)
        } catch {}
        finalizationMutationIdRef.current = null
        finalizedSessionRef.current = {
          consultationId: savedConsultationRecord.id,
          consultationRecord: savedConsultationRecord,
          rxRecord: savedRxRecord,
          dateStr: combinedConsultationDate || finalizedTimestamp,
        }
        onFinalized?.(
          savedConsultationRecord.id,
          combinedConsultationDate || finalizedTimestamp,
          savedRxRecord,
          savedConsultationRecord,
        )
        userModifiedRef.current = false
        baselineSnapshotRef.current = currentSnapshot
        hasUnsavedChangesRef.current = false
        allowNextNavigationRef.current = true
        go("preview")
      } else {
        // Auto-save valid custom chief complaints to dropdown suggestions in web/preview
        if (snapshotData.chiefComplaint?.trim()) {
          const updated = addCustomChiefComplaint(
            snapshotData.chiefComplaint,
            desktopSession?.clinic_id,
          )
          setInternalCustomComplaints(updated)
          onAddCustomChiefComplaint?.(snapshotData.chiefComplaint.trim())
        }

        // Auto-save valid custom diagnoses to dropdown suggestions in web/preview
        if (snapshotData.diagnosis?.trim()) {
          const updated = addCustomDiagnosis(
            snapshotData.diagnosis,
            desktopSession?.clinic_id,
          )
          setInternalCustomDiagnoses(updated)
          onAddCustomDiagnosis?.(snapshotData.diagnosis.trim())
        }

        // Sync all medicine fields to clinic's clinical library in web/preview
        let updatedLib = clinicalLibrary
        const activeClinicId = desktopSession?.clinic_id
        for (const m of snapshotMedicines) {
          if (m.name?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Medicines",
              m.name.trim(),
              activeClinicId,
            )
          }
          if (m.formulation?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Formulations",
              m.formulation.trim(),
              activeClinicId,
            )
          }
          if (m.strength?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Strengths",
              m.strength.trim(),
              activeClinicId,
            )
          }
          if (m.dose?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Doses",
              m.dose.trim(),
              activeClinicId,
            )
          }
          if (m.frequency?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Frequencies",
              m.frequency.trim(),
              activeClinicId,
            )
          }
          if (m.duration?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "Durations",
              m.duration.trim(),
              activeClinicId,
            )
          }
          if (m.food?.trim()) {
            updatedLib = addClinicalLibraryItem(
              updatedLib,
              "FoodInstructions",
              m.food.trim(),
              activeClinicId,
            )
          }
        }
        const rxNumber =
          ownedActivePrescription?.prescription_number ||
          allocateNextBrowserRxNumber(desktopSession?.clinic_id)
        const browserConsultId =
          ownedActivePrescription?.consultation_id ||
          draftConsultationIdRef.current ||
          generateConsultationUuid()
        const mockConsultationRecord: LocalConsultationRecord = {
          id: browserConsultId,
          server_id: null,
          clinic_id: desktopSession?.clinic_id || "browser-clinic",
          patient_id: patient.id,
          doctor_id: desktopSession?.doctor_id || "DOCTOR",
          consultation_date: combinedConsultationDate,
          status: "FINALIZED",
          chief_complaint: snapshotData.chiefComplaint || "",
          diagnosis: snapshotData.diagnosis || "",
          clinical_snapshot_json: clinicalSnapshotJson,
          sync_status: "PENDING",
          server_version: 0,
          local_version: 1,
          updated_at: finalizedTimestamp,
        }
        const mockRxRecord: LocalPrescriptionRecord = {
          id: ownedActivePrescription?.id || generateConsultationUuid(),
          server_id: null,
          clinic_id: desktopSession?.clinic_id || "browser-clinic",
          consultation_id: browserConsultId,
          patient_id: patient.id,
          doctor_id: desktopSession?.doctor_id || "DOCTOR",
          prescription_number: rxNumber,
          revision_number: 1,
          status: "ACTIVE",
          items_json: itemsJson,
          sync_status: "PENDING",
          server_version: 0,
          local_version: 1,
          created_at: finalizedTimestamp,
        }
        saveBrowserConsultationAndPrescription(mockConsultationRecord, mockRxRecord)
        onDataChange({
          ...snapshotData,
          prescriptionNumber: rxNumber,
        })
        try {
          window.localStorage.removeItem(draftStorageKey)
        } catch {}
        finalizationMutationIdRef.current = null
        finalizedSessionRef.current = {
          consultationId: mockConsultationRecord.id,
          consultationRecord: mockConsultationRecord,
          rxRecord: mockRxRecord,
          dateStr: combinedConsultationDate || finalizedTimestamp,
        }
        onFinalized?.(
          mockConsultationRecord.id,
          combinedConsultationDate || finalizedTimestamp,
          mockRxRecord,
          mockConsultationRecord,
        )
        userModifiedRef.current = false
        baselineSnapshotRef.current = currentSnapshot
        hasUnsavedChangesRef.current = false
        allowNextNavigationRef.current = true
        go("preview")
      }
    } catch (err: unknown) {
      console.error(
        "[Cliniqo Desktop] Failed to save consultation/prescription to SQLite:",
        err,
      )
      setFinalizeError(
        err instanceof Error
          ? err.message
          : "Failed to persist consultation to local encrypted storage. Your inputs are preserved.",
      )
    } finally {
      isFinalizingRef.current = false
      setIsFinalizing(false)
    }
  }

  const handleSaveDraft = async (): Promise<boolean> => {
    setHasAttemptedSubmit(true)
    const savedOk = await executeAutoSave()
    if (!savedOk) {
      return false
    }
    userModifiedRef.current = false
    baselineSnapshotRef.current = computeConsultationSnapshot(
      data,
      vitals,
      allergiesInput,
      conditionsInput,
    )
    hasUnsavedChangesRef.current = false
    setSaved(true)
    window.setTimeout(() => setSaved(false), 1800)
    return true
  }

  const handleSaveAndLeave = async () => {
    if (
      isSaveAndLeaveInFlightRef.current ||
      isFinalizingRef.current ||
      isFinalizing
    ) {
      return
    }
    isSaveAndLeaveInFlightRef.current = true
    setIsSavingAndLeaving(true)
    setFinalizeError(null)
    const targetPage = pendingTargetPageRef.current || "patient-profile"

    try {
      setHasAttemptedSubmit(true)
      const nonBlankMedicines = data.medicines.filter((m) => !isMedicineEmpty(m))
      const invalidMedicine = nonBlankMedicines
        .map((m, idx) => ({
          name: m.name && m.name.trim() ? m.name.trim() : `Medicine #${idx + 1}`,
          result: validateMedicineFormulation(m),
        }))
        .find((entry) => !entry.result.valid)

      if (invalidMedicine) {
        setFinalizeError(
          `Cannot save and leave: ${invalidMedicine.name} — ${invalidMedicine.result.error || "Incomplete medication details"}`,
        )
        showDiscardConfirmRef.current = false
        pendingTargetPageRef.current = null
        setShowDiscardConfirm(false)
        return
      }

      const savedOk = await handleSaveDraft()
      showDiscardConfirmRef.current = false
      pendingTargetPageRef.current = null
      setShowDiscardConfirm(false)
      if (!savedOk) {
        setFinalizeError(
          "Failed to save consultation draft. Please retry or discard changes.",
        )
        return
      }
      allowNextNavigationRef.current = true
      go(targetPage)
    } finally {
      isSaveAndLeaveInFlightRef.current = false
      setIsSavingAndLeaving(false)
    }
  }

  const handleTriggerFinalize = async () => {
    if (isFinalizingRef.current || isFinalizing) return
    setHasAttemptedSubmit(true)
    setFinalizeError(null)

    // Prune completely untouched empty rows
    const nonBlankMedicines = data.medicines.filter((m) => !isMedicineEmpty(m))
    if (nonBlankMedicines.length !== data.medicines.length) {
      updateData({ medicines: nonBlankMedicines })
    }

    // Validate active medicines
    const invalidMedicines: { index: number; name: string; error: string }[] = []
    nonBlankMedicines.forEach((m, idx) => {
      const v = validateMedicineFormulation(m)
      if (!v.valid) {
        invalidMedicines.push({
          index: idx + 1,
          name: m.name && m.name.trim() ? m.name.trim() : `Medicine #${idx + 1}`,
          error: v.error || "Incomplete medication details",
        })
      }
    })

    if (invalidMedicines.length > 0) {
      const errorMsg = invalidMedicines
        .map((im) => `${im.name}: ${im.error}`)
        .join("; ")
      setFinalizeError(
        `Cannot finalize prescription: Please complete required medication details — ${errorMsg}`,
      )

      // Scroll to the first invalid medicine element
      const firstInvalid = invalidMedicines[0]
      const targetMed = nonBlankMedicines[firstInvalid.index - 1]
      if (targetMed) {
        const el =
          document.getElementById(`formulation-${targetMed.id}`) ||
          document.getElementById(`medicine-${targetMed.id}`) ||
          document.getElementById(`dose-${targetMed.id}`)
        el?.scrollIntoView({ behavior: "smooth", block: "center" })
        el?.focus()
      }
      return
    }

    if (!consultationComplete && nonBlankMedicines.length > 0) {
      setFinalizeError(
        "Please fill in all required fields before finalizing the prescription.",
      )
      return
    }

    await handleFinalize()
  }

  const handleTriggerFinalizeRef = useRef(handleTriggerFinalize)
  handleTriggerFinalizeRef.current = handleTriggerFinalize

  const handleSaveDraftRef = useRef(handleSaveDraft)
  handleSaveDraftRef.current = handleSaveDraft

  useEffect(() => {
    const handleShortcut = (event: Event) => {
      const customEvent = event as CustomEvent<{
        action: string
        direction?: "up" | "down"
      }>
      const { action, direction } = customEvent.detail || {}
      if (action === "save-draft") {
        handleSaveDraftRef.current()
      } else if (
        action === "finalize-prescription" ||
        action === "consultation-ctrl-p"
      ) {
        handleTriggerFinalizeRef.current()
      } else if (action === "add-medicine") {
        addMedicine()
      } else if (action === "focus-vitals") {
        const systolicInput = document.getElementById("vital-systolic")
        systolicInput?.focus()
      } else if (action === "focus-diagnosis") {
        const diagInput = document.getElementById("diagnosis")
        diagInput?.focus()
      } else if (action === "focus-advice") {
        const adviceInput = document.getElementById("advice-instructions")
        adviceInput?.focus()
      } else if (action === "navigate-medicine-rows") {
        const meds = data.medicines
        if (meds.length === 0) return
        const activeEl = document.activeElement
        let currentIdx = -1
        let isOnFormulation = false
        for (let i = 0; i < meds.length; i++) {
          const medInput = document.getElementById(`medicine-${meds[i].id}`)
          const formInput = document.getElementById(`formulation-${meds[i].id}`)
          if (
            medInput &&
            (medInput === activeEl || medInput.contains(activeEl))
          ) {
            currentIdx = i
            isOnFormulation = false
            break
          }
          if (
            formInput &&
            (formInput === activeEl || formInput.contains(activeEl))
          ) {
            currentIdx = i
            isOnFormulation = true
            break
          }
        }
        let targetIdx = 0
        if (direction === "up") {
          targetIdx = currentIdx > 0 ? currentIdx - 1 : meds.length - 1
        } else {
          targetIdx =
            currentIdx >= 0 && currentIdx < meds.length - 1 ? currentIdx + 1 : 0
        }
        const targetInput = document.getElementById(
          isOnFormulation
            ? `formulation-${meds[targetIdx].id}`
            : `medicine-${meds[targetIdx].id}`,
        )
        targetInput?.focus()
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "p" || e.key.toLowerCase() === "f") &&
        !e.shiftKey
      ) {
        if (!e.defaultPrevented) {
          e.preventDefault()
          handleTriggerFinalizeRef.current()
        }
      }
    }

    window.addEventListener("cliniqo-shortcut", handleShortcut)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("cliniqo-shortcut", handleShortcut)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [consultationComplete, data.medicines])

  return (
    <>
      <AppHeader
        title="New consultation"
        subtitle={`${patient.name} · ${getPublicPatientId(patient)}`}
      >
        <IconButton
          className="topbar-back"
          label="Back to patient profile"
          onClick={() => go("patient-profile")}
        >
          <ArrowLeft size={18} />
        </IconButton>
        {autoSaveStatus === "saving" && (
          <span
            className="autosave-status text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 px-2 py-1"
            role="status"
          >
            <Loader2 size={13} className="animate-spin" /> Saving...
          </span>
        )}
        {autoSaveStatus === "saved" && (
          <span
            className="autosave-status text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 px-2 py-1"
            role="status"
          >
            <SavedBookmarkIcon size={13} className="shrink-0 text-emerald-600 dark:text-emerald-400" /> Saved
          </span>
        )}
        {autoSaveStatus === "error" && (
          <span
            className="autosave-status text-xs text-rose-600 dark:text-rose-400 flex items-center gap-1.5 px-2 py-1"
            role="alert"
          >
            <AlertCircle size={13} /> Unable to save –{" "}
            <button
              type="button"
              className="underline hover:text-rose-700 font-medium cursor-pointer ml-1"
              onClick={() => executeAutoSave()}
            >
              Retry
            </button>
          </span>
        )}
        <Button
          variant="draft"
          aria-live="polite"
          title="Save draft (Ctrl+S)"
          onClick={handleSaveDraft}
        >
          {saved ? (
            <>
              <SavedBookmarkIcon size={16} className="shrink-0 mr-1.5" /> Session draft updated
            </>
          ) : (
            "Update local draft"
          )}
        </Button>
        <Button
          variant="success"
          className="consultation-finalize-action"
          aria-label="Finalize prescription"
          title="Finalize prescription (Ctrl+F)"
          onClick={handleTriggerFinalize}
          disabled={isFinalizing}
          loading={isFinalizing}
        >
          {isFinalizing ? "Finalizing..." : "Finalize prescription"}
        </Button>
      </AppHeader>

      <div
        className="consultation-shell"
        onInputCapture={markConsultationDirty}
        onChangeCapture={markConsultationDirty}
        onBlurCapture={handleBlurCapture}
      >
        {finalizeError && (
          <div
            role="alert"
            className="consultation-error-banner"
            style={{
              margin: "16px 24px 0",
              padding: "12px 16px",
              backgroundColor: "var(--danger-soft, #fee2e2)",
              color: "var(--danger, #b91c1c)",
              border: "1px solid var(--danger-line, #fca5a5)",
              borderRadius: "8px",
              fontSize: "13px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <AlertCircle size={16} />
              <span>{finalizeError}</span>
            </div>
            <button
              type="button"
              onClick={() => setFinalizeError(null)}
              style={{
                background: "transparent",
                border: "none",
                cursor: "pointer",
                color: "inherit",
                fontSize: "16px",
                lineHeight: 1,
                padding: "2px 4px",
              }}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        )}
        <main className="consultation-main">
          <div className="patient-strip">
            <span className="avatar">{patient.initials}</span>
            <div className="patient-strip-identity">
              <strong className="patient-strip-name">{patient.name}</strong>
              <span className="patient-strip-details">
                ·{" "}
                {[
                  formatPatientAgeGender(
                    patient.age,
                    patient.gender,
                    "years",
                    patient.ageMonths,
                  ),
                  getPublicPatientId(patient),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            {allergyAnalysis.hasGenuineAllergies && (
              <span className="patient-allergy danger">
                <AlertCircle size={15} /> Allergy:{" "}
                {allergyAnalysis.displayLabel}
              </span>
            )}
            {allergyAnalysis.isNoKnownAllergies && (
              <span className="patient-allergy safe">
                <Check size={14} /> No Known Allergies
              </span>
            )}
            {allergyAnalysis.isUnknown && (
              <span className="patient-allergy warning">
                <AlertCircle size={14} /> Allergies: Unknown
              </span>
            )}
            <button onClick={() => go("patient-profile")}>
              View profile <ExternalLink size={14} />
            </button>
          </div>

          <section className="form-section">
            <div className="form-grid two">
              <Field label="Incharge Dr.">
                <AttendingDoctorSelect
                  name="consultationAttendingDoctor"
                  value={
                    data.attendingDoctorName !== undefined
                      ? data.attendingDoctorName
                      : patient.attendingDoctorName || ""
                  }
                  desktopSession={desktopSession}
                  onChange={(val) =>
                    updateData({
                      attendingDoctorName: val,
                      ...(!val.trim()
                        ? {
                            attendingDoctorId: undefined,
                            attendingDoctorQualification: undefined,
                            attendingDoctorRegistration: undefined,
                          }
                        : {}),
                    })
                  }
                  onSelectDoctor={(doc) =>
                    updateData({
                      attendingDoctorId: doc.id || undefined,
                      attendingDoctorName: doc.name,
                      attendingDoctorQualification: doc.qualification || undefined,
                      attendingDoctorRegistration:
                        doc.registrationNumber || undefined,
                    })
                  }
                  placeholder="Assigned Incharge Dr."
                />
              </Field>
            </div>
          </section>

          <section className="form-section consultation-datetime-section">
            <div className="consultation-datetime-row flex flex-wrap sm:flex-nowrap items-center justify-between gap-4">
              <div className="form-section-head flex items-center gap-3 shrink-0 mb-0">
                <span>
                  <CalendarDays size={18} />
                </span>
                <div>
                  <h2>Consultation date and time</h2>
                </div>
              </div>
              <DateTimeField
                className="consultation-datetime-inputs shrink-0"
                dateAriaLabel="Consultation date"
                timeAriaLabel="Consultation time"
                required
                dateValue={data.date}
                timeValue={data.time}
                onDateChange={(nextDate) => updateData({ date: nextDate })}
                onTimeChange={(nextTime) => updateData({ time: nextTime })}
              />
            </div>
          </section>

          <FormSection icon={Activity} title="Vitals">
            <div className="vitals-grid">
              <CompactField
                id="vital-systolic"
                label="Blood pressure"
                suffix="mmHg"
                placeholder="120"
                secondaryPlaceholder="80"
                value={vitals.systolic}
                secondaryValue={vitals.diastolic}
                onChange={(value) => onVitalsChange("systolic", value)}
                onSecondaryChange={(value) =>
                  onVitalsChange("diastolic", value)
                }
                wide
              />
              <CompactField
                label="Heart rate"
                suffix="bpm"
                placeholder="72"
                value={vitals.heartRate}
                onChange={(value) => onVitalsChange("heartRate", value)}
              />
              <CompactField
                label="SpO₂"
                suffix="%"
                placeholder="98"
                value={vitals.spo2}
                onChange={(value) => onVitalsChange("spo2", value)}
              />
              <CompactField
                label="BSL"
                suffix="mg/dL"
                placeholder="90"
                value={vitals.bsl || ""}
                onChange={(value) => onVitalsChange("bsl", value)}
              />
              <CompactField
                label="Temperature"
                suffix="°F"
                placeholder="98.6"
                value={vitals.temperature}
                onChange={(value) => onVitalsChange("temperature", value)}
                step="0.1"
              />
              <CompactField
                label="Height"
                suffix="cm"
                placeholder="165"
                value={vitals.height}
                onChange={(value) => onVitalsChange("height", value)}
                step="0.1"
              />
              <CompactField
                label="Weight"
                suffix="kg"
                placeholder="60"
                value={vitals.weight}
                onChange={(value) => onVitalsChange("weight", value)}
                step="0.1"
              />
            </div>
          </FormSection>

          <FormSection icon={Stethoscope} title="Clinical notes">
            <div className="form-grid three">
              <Field label="Chief complaints">
                <SearchableOptionSelect
                  id="chief-complaint"
                  value={data.chiefComplaint}
                  options={mergedComplaintOptions}
                  onChange={(value) => updateData({ chiefComplaint: value })}
                  placeholder="Select or search a common complaint"
                  ariaLabel="Search and select chief complaint"
                  emptyMessage="No matching complaint. Continue typing to use a custom value."
                />
              </Field>
              <Field label="Symptom duration">
                <SearchableOptionSelect
                  id="symptom-duration"
                  value={data.symptomDuration}
                  options={symptomDurationOptions}
                  onChange={(value) => updateData({ symptomDuration: value })}
                  placeholder="Select or search symptom duration"
                  ariaLabel="Search and select symptom duration"
                  emptyMessage="No matching duration. Continue typing to use a custom value."
                />
              </Field>
              <Field label="Diagnosis">
                <SearchableOptionSelect
                  id="diagnosis"
                  value={data.diagnosis}
                  options={mergedDiagnosisOptions}
                  onChange={(value) => updateData({ diagnosis: value })}
                  placeholder="Select or search a diagnosis"
                  ariaLabel="Search and select diagnosis"
                  emptyMessage="No matching diagnosis. Continue typing to use a custom value."
                />
              </Field>
            </div>
          </FormSection>

          <FormSection icon={Activity} title="Medical background">
            <div className="form-grid two">
              <Field label="Known allergies">
                <TextArea
                  value={allergiesInput}
                  onChange={(e) => handleAllergiesChange(e.target.value)}
                  rows={2}
                  placeholder="e.g. Drug, food, or environmental allergies (or 'NKDA' / 'None')"
                />
                {allergiesInput.trim() && (
                  <div
                    style={{
                      fontSize: "12px",
                      marginTop: "5px",
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      fontWeight: 500,
                      color: allergyAnalysis.hasGenuineAllergies
                        ? "var(--danger, #ba3d3d)"
                        : allergyAnalysis.isNoKnownAllergies
                          ? "var(--success, #237653)"
                          : allergyAnalysis.isUnknown
                            ? "var(--warning, #97691c)"
                            : "var(--muted)",
                    }}
                  >
                    {allergyAnalysis.hasGenuineAllergies && (
                      <>
                        <AlertCircle size={13} />
                        <span>
                          Recorded allergy: {allergyAnalysis.displayLabel}
                        </span>
                      </>
                    )}
                    {allergyAnalysis.isNoKnownAllergies && (
                      <>
                        <Check size={13} />
                        <span>
                          No Known Allergies (non-allergy entry recognized)
                        </span>
                      </>
                    )}
                    {allergyAnalysis.isUnknown && (
                      <>
                        <AlertCircle size={13} />
                        <span>
                          Unknown (status unconfirmed, not allergy-free)
                        </span>
                      </>
                    )}
                  </div>
                )}
              </Field>
              <Field label="Medical History">
                <TextArea
                  value={conditionsInput}
                  onChange={(e) => handleConditionsChange(e.target.value)}
                  rows={2}
                  placeholder="Existing or chronic conditions"
                />
              </Field>
            </div>
          </FormSection>

          <section className="form-section medicines-section">
            <div className="form-section-head medicines-head">
              <span>
                <Pill size={18} />
              </span>
              <div>
                <h2>Medicines</h2>
              </div>
              <Button
                size="sm"
                variant="secondary"
                icon={Plus}
                title="Add medicine (Ctrl+Shift+M)"
                onClick={addMedicine}
                className="self-center my-auto"
              >
                Add medicine
              </Button>
            </div>

            {data.medicines.length === 0 ? (
              <div className="medicine-empty flex flex-col items-center justify-center py-6 text-center">
                <Pill size={22} className="text-slate-400 mb-1" />
                <p className="text-sm text-slate-500">
                  No medicines added
                </p>
              </div>
            ) : (
              <div className="medicines-container">
                {data.medicines.map((medicine, index) => {
                  const doseConfig = getDoseConfig(medicine.formulation)
                  const availableStrengths =
                    catalogueStrengthsMap[medicine.id] || []
                  const strengthOptions = [
                    ...new Set([
                      ...availableStrengths,
                      ...clinicalLibrary.Strengths,
                      ...(["Syrup", "Suspension"].includes(medicine.formulation)
                        ? ["125 mg/5 mL", "250 mg/5 mL"]
                        : []),
                    ]),
                  ]
                  const doseOptions = [
                    ...new Set([
                      ...clinicalLibrary.Doses,
                      ...(doseConfig.unit === "mL"
                        ? ["2.5", "5", "10", "15"]
                        : doseConfig.step === "0.5"
                          ? ["0.5", "1", "1.5", "2"]
                          : ["1", "2", "3", "4"]),
                    ]),
                  ]
                  const availableFrequencies =
                    clinicalLibrary.Frequencies &&
                    clinicalLibrary.Frequencies.length > 0
                      ? clinicalLibrary.Frequencies
                      : defaultClinicalLibrary.Frequencies
                  const defaultBadgeMap: Record<string, string> = {
                    "Once daily": "1",
                    "Twice daily": "2",
                    "Three times daily": "3",
                    "Four times daily": "4",
                    "As needed": "5",
                  }
                  const frequencyOptions: SearchOptionItem[] =
                    availableFrequencies.map((freq, idx) => ({
                      value: freq,
                      label: freq,
                      badge: defaultBadgeMap[freq] || String(idx + 1),
                    }))
                  const validation = validateMedicineFormulation(medicine)

                  const rowSuggestions: SearchOptionItem[] = [
                    ...mergedDefinitions
                      .filter(
                        (item) =>
                          !medicine.formulation ||
                          item.formulation.trim().toLowerCase() ===
                            medicine.formulation.trim().toLowerCase(),
                      )
                      .map((item) => ({
                        value: item.name,
                        label: item.name,
                        badge: "Formulary",
                        subtitle: item.activeIngredient,
                      })),
                    ...(catalogueSuggestions[medicine.id] || [])
                      .filter((cat) => {
                        if (!medicine.formulation) return true
                        const mapped = cat.dosageForm
                          ? mapStockUnitToFormulation(cat.dosageForm) ||
                            cat.dosageForm
                          : ""
                        if (!mapped) return true
                        return (
                          mapped.trim().toLowerCase() ===
                          medicine.formulation.trim().toLowerCase()
                        )
                      })
                      .map((cat) => {
                        const isStock =
                          cat.sourceProvenance === "LOCAL_INVENTORY"
                        const cleanName =
                          cat.productName || cat.brandName || cat.name
                        const releaseBadge =
                          cat.releaseType &&
                          cat.releaseType !== "IMMEDIATE_RELEASE"
                            ? cat.releaseType
                                .replace("_RELEASE", "")
                                .replace("GASTRO_RESISTANT", "EC")
                                .replace("_", " ")
                            : null
                        const badgeText =
                          cat.sourceProvenance === "CLINICAL_LIBRARY"
                            ? "Clinic Library"
                            : isStock
                              ? "Pharmacy Stock"
                              : releaseBadge ||
                                (cat.isCombination ? "Combo" : cat.type)
                        const subtitleParts = [
                          cat.sourceProvenance === "CLINICAL_LIBRARY"
                            ? "Custom Clinic Import"
                            : null,
                          isStock
                            ? `Manufacturer: ${cat.manufacturer || "Unknown"}`
                            : cat.manufacturer,
                          isStock
                            ? `In Stock: ${cat.rawStrengthSummary || ""}`
                            : cat.productName || cat.genericName,
                        ].filter(Boolean)

                        return {
                          value: cleanName,
                          label: isStock ? cat.name : cleanName,
                          badge: badgeText || undefined,
                          subtitle: subtitleParts.join(" • ") || undefined,
                          meta: cat,
                        }
                      }),
                  ]

                  return (
                    <div
                      className="medicine-card medicine-row"
                      key={medicine.id}
                    >
                      <div className="medicine-card-body">
                        <div className="medicine-badge medicine-number">
                          {index + 1}
                        </div>
                        <div className="medicine-card-content">
                          {/* Row 1: Formulation, Medicine name, Strength, Dose */}
                          <div className="medicine-row-primary">
                            <Field
                              label="Formulation"
                              className="med-col-formulation"
                            >
                              <SelectInput
                                id={`formulation-${medicine.id}`}
                                value={medicine.formulation}
                                style={{ width: "100%", height: "40px" }}
                                onChange={(event) => {
                                  handleFormulationChange(
                                    medicine.id,
                                    event.target.value,
                                  )
                                }}
                                onKeyDown={(e) => {
                                  if (!e.ctrlKey && !e.altKey && !e.metaKey) {
                                    const shortcutKey = e.key.toLowerCase()
                                    if (FORMULATION_SHORTCUTS[shortcutKey]) {
                                      e.preventDefault()
                                      handleFormulationChange(
                                        medicine.id,
                                        FORMULATION_SHORTCUTS[shortcutKey],
                                      )
                                    }
                                  }
                                }}
                              >
                                <option value="">Select formulation</option>
                                {clinicalLibrary.Formulations.map((option) => (
                                  <option key={option} value={option}>
                                    {FORMULATION_LETTER_MAP[option]
                                      ? `${option} (${FORMULATION_LETTER_MAP[option]})`
                                      : option}
                                  </option>
                                ))}
                              </SelectInput>
                            </Field>

                            <Field
                              label="Medicine name"
                              required
                              className="med-col-name"
                            >
                              <SearchableOptionSelect
                                id={`medicine-${medicine.id}`}
                                value={medicine.name}
                                options={rowSuggestions}
                                onChange={(value) =>
                                  handleMedicineSearch(
                                    medicine.id,
                                    value,
                                    medicine.formulation,
                                  )
                                }
                                onSelectOption={(option) =>
                                  handleSelectMedicineOption(
                                    medicine.id,
                                    option,
                                    medicine.formulation,
                                  )
                                }
                                placeholder="Search medicine"
                                ariaLabel="Search and select medicine"
                                emptyMessage={
                                  catalogueSyncStatus?.status === "SYNCING" &&
                                  (catalogueSyncStatus.downloadedCount ?? 0) ===
                                    0
                                    ? "Catalogue is syncing in background... Continue typing to use custom name."
                                    : "No matching medicine. Continue typing to use a custom name."
                                }
                              />
                            </Field>

                            {medicine.formulation ? (
                              <>
                                <Field
                                  label="Strength"
                                  className="med-col-strength"
                                >
                                  <SearchableOptionSelect
                                    id={`strength-${medicine.id}`}
                                    value={medicine.strength}
                                    options={strengthOptions}
                                    onChange={(value) =>
                                      updateMedicine(
                                        medicine.id,
                                        "strength",
                                        value,
                                      )
                                    }
                                    placeholder="Search strength"
                                    ariaLabel="Search and select strength"
                                    emptyMessage="No matching strength. Continue typing to use a custom value."
                                  />
                                </Field>

                                <Field
                                  label="Dose"
                                  className="med-col-dose"
                                >
                                  <SearchableOptionSelect
                                    id={`dose-${medicine.id}`}
                                    value={medicine.dose}
                                    options={doseOptions}
                                    onChange={(value) =>
                                      updateMedicine(medicine.id, "dose", value)
                                    }
                                    placeholder="Search dose"
                                    ariaLabel="Search and select dose"
                                    emptyMessage="No matching dose. Continue typing to use a custom value."
                                  />
                                </Field>
                              </>
                            ) : null}
                          </div>

                          {/* Row 2: Frequency, Duration, Food instruction / Route / Directions */}
                          {medicine.formulation && (
                            <div className="medicine-row-secondary">
                              <Field label="Frequency">
                                <SearchableOptionSelect
                                  id={`frequency-${medicine.id}`}
                                  value={medicine.frequency}
                                  options={frequencyOptions}
                                  numericShortcuts={FREQUENCY_NUMERIC_MAP}
                                  onChange={(value) =>
                                    updateMedicine(
                                      medicine.id,
                                      "frequency",
                                      value,
                                    )
                                  }
                                  placeholder="Search frequency"
                                  ariaLabel="Search and select frequency"
                                  emptyMessage="No matching frequency. Continue typing to use a custom value."
                                />
                              </Field>

                              <Field label="Duration">
                                <SearchableOptionSelect
                                  id={`duration-${medicine.id}`}
                                  value={medicine.duration}
                                  options={clinicalLibrary.Durations}
                                  onChange={(value) =>
                                    updateMedicine(
                                      medicine.id,
                                      "duration",
                                      value,
                                    )
                                  }
                                  placeholder="Search duration"
                                  ariaLabel="Search and select duration"
                                  emptyMessage="No matching duration. Continue typing to use a custom value."
                                />
                              </Field>

                              <Field label="Food instruction">
                                <SelectInput
                                  value={medicine.food}
                                  style={{ height: "40px" }}
                                  onChange={(e) =>
                                    updateMedicine(
                                      medicine.id,
                                      "food",
                                      e.target.value,
                                    )
                                  }
                                >
                                  <option value="">Select</option>
                                  {(clinicalLibrary.FoodInstructions &&
                                  clinicalLibrary.FoodInstructions.length > 0
                                    ? clinicalLibrary.FoodInstructions
                                    : defaultClinicalLibrary.FoodInstructions
                                  ).map((instruction) => (
                                    <option
                                      key={instruction}
                                      value={instruction}
                                    >
                                      {instruction}
                                    </option>
                                  ))}
                                  <option>Not applicable</option>
                                </SelectInput>
                              </Field>

                              {medicine.formulation === "Injection" && (
                                <Field label="Route (Required)">
                                  <SelectInput
                                    value={medicine.route}
                                    style={{ height: "40px" }}
                                    onChange={(e) =>
                                      updateMedicine(
                                        medicine.id,
                                        "route",
                                        e.target.value,
                                      )
                                    }
                                  >
                                    <option value="">Select route</option>
                                    <option>Intravenous (IV)</option>
                                    <option>Intramuscular (IM)</option>
                                    <option>Subcutaneous (SC)</option>
                                    <option>Intradermal (ID)</option>
                                  </SelectInput>
                                </Field>
                              )}

                              {topicalFormulations.has(
                                medicine.formulation,
                              ) && (
                                <Field
                                  label="Application instructions (Required)"
                                  className="med-directions"
                                >
                                  <TextInput
                                    value={medicine.directions}
                                    onChange={(e) =>
                                      updateMedicine(
                                        medicine.id,
                                        "directions",
                                        e.target.value,
                                      )
                                    }
                                    placeholder="Site, amount, and method of application"
                                  />
                                </Field>
                              )}
                            </div>
                          )}
                        </div>

                        <IconButton
                          label={`Remove medicine ${index + 1}`}
                          onClick={() => removeMedicine(medicine.id)}
                          className="medicine-remove-btn"
                        >
                          <Trash2 size={17} />
                        </IconButton>
                      </div>

                      {hasAttemptedSubmit &&
                        !validation.valid &&
                        !isMedicineEmpty(medicine) && (
                          <div className="med-validation-warning">
                            <AlertCircle size={13} />
                            <span>{validation.error}</span>
                          </div>
                        )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <div className="add-medicine-divider-wrap flex justify-center items-center">
            <Button
              size="sm"
              variant="secondary"
              icon={Plus}
              title="Add medicine (Ctrl+Shift+M)"
              onClick={addMedicine}
              className="consultation-add-medicine-between"
            >
              Add medicine
            </Button>
          </div>

          <FormSection icon={CalendarDays} title="Adv.">
            <div className="form-grid consultation-followup-grid">
              <Field label="Follow up date">
                <TextInput
                  type="date"
                  className="consultation-followup-date-input"
                  value={data.followUpDate}
                  onChange={(event) =>
                    updateData({ followUpDate: event.target.value })
                  }
                />
              </Field>
              <AdviceInstructionsField
                clinicId={clinicId || "default"}
                value={data.followUpInstructions}
                onChange={(followUpInstructions) =>
                  updateData({ followUpInstructions })
                }
              />
            </div>
          </FormSection>
        </main>
      </div>

      <ConfirmDialog
        isOpen={showDiscardConfirm}
        title="Unsaved Changes"
        description="You have unsaved changes. Are you sure you want to leave this page? Any information not saved will be lost."
        cancelText="Stay on Page"
        secondaryActionText="Save & Leave"
        secondaryActionLoading={isSavingAndLeaving}
        onSecondaryAction={handleSaveAndLeave}
        confirmText="Discard & Leave"
        isDangerous
        onConfirm={() => {
          const targetPage = pendingTargetPageRef.current || "patient-profile"
          showDiscardConfirmRef.current = false
          pendingTargetPageRef.current = null
          setShowDiscardConfirm(false)
          userModifiedRef.current = false
          hasUnsavedChangesRef.current = false
          allowNextNavigationRef.current = true
          if (autoSaveTimerRef.current) {
            clearTimeout(autoSaveTimerRef.current)
          }
          try {
            window.localStorage.removeItem(draftStorageKey)
          } catch {}
          onDataChange(createEmptyConsultationData())
          go(targetPage)
        }}
        onCancel={() => {
          showDiscardConfirmRef.current = false
          pendingTargetPageRef.current = null
          setShowDiscardConfirm(false)
        }}
      />
    </>
  )
}

export default Consultation
