import { useState, useMemo, useEffect, useRef, type FormEvent } from "react"
import {
  Button,
  ConfirmDialog,
  Field,
  FormSection,
  IconButton,
  SavedBookmarkIcon,
  SelectInput,
  TextArea,
  TextInput,
  DateTimeField,
} from "../common"
import { AppHeader } from "../layout"
import type {
  IpdAdmissionInput,
  Page,
  Patient,
  PatientCareType,
  PatientFormFieldPreferences,
} from "../../types"
import {
  defaultPatientFormFieldPreferences,
  getIndiaDateTimeLocalString,
  mapLocalRecordToPatient,
} from "../../types"
import {
  AlertCircle,
  ArrowLeft,
  BedDouble,
  Stethoscope,
  UserRound,
  Check,
  Loader2,
} from "lucide-react"
import {
  getLocalPatientsPage,
  isTauriDesktop,
  type PatientSaveDiagnostic,
  type DesktopSessionContext,
  type IpdAssignedDoctor,
} from "../../desktop/desktop-bridge"
import {
  isValidDoctorName,
  resolveRegisteredDoctorProfile,
} from "./ipdHelpers"
import { AttendingDoctorSelect, IpdDoctorsSelector } from "./AttendingDoctorSelect"

export function PatientForm({
  go,
  onSave,
  onReviewPatient,
  patient,
  patients,
  nextPatientId,
  fieldPreferences = defaultPatientFormFieldPreferences,
  desktopSession,
  registerNavigationInterceptor,
  initialCareType = "OPD",
}: {
  go: (page: Page) => void
  onSave: (
    patient: Patient,
    startConsultation?: boolean,
    clientMutationId?: string,
    navigateAfterSave?: boolean,
    ipdAdmission?: IpdAdmissionInput,
  ) => Promise<Patient | null | void> | void
  onReviewPatient: (patient: Patient) => void
  patient: Patient | null
  patients: Patient[]
  nextPatientId: string
  fieldPreferences?: PatientFormFieldPreferences
  desktopSession?: DesktopSessionContext | null
  registerNavigationInterceptor?: (
    interceptor: ((next: Page) => Promise<boolean | void> | boolean | void) | null,
  ) => () => void
  initialCareType?: PatientCareType
}) {
  const [submitted, setSubmitted] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false)
  const [saveError, setSaveError] = useState<PatientSaveDiagnostic | null>(null)
  const [careType, setCareType] = useState<PatientCareType>(initialCareType)
  const careTypeRef = useRef<PatientCareType>(initialCareType)
  careTypeRef.current = careType
  const [admissionDate, setAdmissionDate] = useState(() =>
    getIndiaDateTimeLocalString(),
  )
  const [registeredAt, setRegisteredAt] = useState(() =>
    patient?.registeredAt
      ? getIndiaDateTimeLocalString(patient.registeredAt)
      : getIndiaDateTimeLocalString(),
  )
  const [dateOfBirth, setDateOfBirth] = useState(patient?.dateOfBirth || "")
  const [admissionReason, setAdmissionReason] = useState("")
  const [ipdDiagnosis, setIpdDiagnosis] = useState("")
  const [attendingDoctorId, setAttendingDoctorId] = useState(
    patient?.attendingDoctorId ||
    (!patient && isValidDoctorName(desktopSession?.doctor_name)
      ? desktopSession?.doctor_id || ""
      : ""),
  )
  const [attendingDoctorName, setAttendingDoctorName] = useState(
    patient?.attendingDoctorName ||
    (!patient && isValidDoctorName(desktopSession?.doctor_name)
      ? desktopSession!.doctor_name.trim()
      : ""),
  )
  const attendingDoctorEditedRef = useRef(Boolean(patient?.attendingDoctorName))
  const [attendingDoctorQualification, setAttendingDoctorQualification] =
    useState(patient?.attendingDoctorQualification || "")
  const [attendingDoctorRegistration, setAttendingDoctorRegistration] =
    useState(patient?.attendingDoctorRegistration || "")
  const [ipdAdditionalDoctors, setIpdAdditionalDoctors] = useState<
    IpdAssignedDoctor[]
  >([])
  const [department, setDepartment] = useState("General Medicine")
  const [ward, setWard] = useState("General Ward")
  const [room, setRoom] = useState("")
  const [bed, setBed] = useState("")
  const [ipdClinicalNotes, setIpdClinicalNotes] = useState("")
  const [name, setName] = useState(patient?.name || "")
  const [phone, setPhone] = useState(patient?.phone || "")
  const [dirty, setDirty] = useState(false)
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle")
  const [remoteDuplicatePatient, setRemoteDuplicatePatient] = useState<Patient | undefined>(undefined)
  const duplicateLookupSeqRef = useRef(0)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isInitialDraftLoadedRef = useRef(false)
  const createdPatientIdRef = useRef<string | null>(patient?.id || null)
  const draftPatientKey = `cliniqo_draft_patient_${desktopSession?.clinic_id || "default"}`

  useEffect(() => {
    if (patient) return
    let active = true
    resolveRegisteredDoctorProfile(desktopSession)
      .then((doc) => {
        if (!active || attendingDoctorEditedRef.current) return
        if (doc.name) {
          setAttendingDoctorId(doc.id || desktopSession?.doctor_id || "")
          setAttendingDoctorName(doc.name)
          if (doc.qualification) {
            setAttendingDoctorQualification(doc.qualification)
          }
          if (doc.registrationNumber) {
            setAttendingDoctorRegistration(doc.registrationNumber)
          }
        }
      })
      .catch(() => { })
    return () => {
      active = false
    }
  }, [desktopSession?.doctor_id, desktopSession?.doctor_name, patient])

  const formRef = useRef<HTMLFormElement>(null)
  const isSavingRef = useRef(false)
  const lastStartConsultationRef = useRef(false)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const clientMutationIdRef = useRef<string>(
    patient?.id
      ? `patient-edit-${patient.id}`
      : `patient-create-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
  )

  // Restore draft on mount if creating a new patient
  useEffect(() => {
    if (patient) return
    try {
      const saved = window.localStorage.getItem(draftPatientKey)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (parsed && typeof parsed === "object") {
          // If this draft belongs to a patient who has already been registered in patients list, discard the stale draft!
          const draftCleanPhone = (parsed.phone || "").replace(/\D/g, "").slice(-10)
          const isAlreadySaved =
            draftCleanPhone.length === 10 &&
            patients.some(
              (p) => (p.phone || "").replace(/\D/g, "").slice(-10) === draftCleanPhone,
            )
          if (isAlreadySaved) {
            window.localStorage.removeItem(draftPatientKey)
            return
          }

          if (parsed.name && !name) setName(parsed.name)
          if (parsed.phone && !phone) setPhone(parsed.phone)
          if (formRef.current) {
            const form = formRef.current
            if (parsed.age !== undefined && form.elements.namedItem("age")) {
              ; (form.elements.namedItem("age") as HTMLInputElement).value = parsed.age
            }
            if (parsed.ageMonths !== undefined && form.elements.namedItem("ageMonths")) {
              ; (form.elements.namedItem("ageMonths") as HTMLInputElement).value = parsed.ageMonths
            }
            if (parsed.gender && form.elements.namedItem("gender")) {
              ; (form.elements.namedItem("gender") as HTMLSelectElement).value = parsed.gender
            }
            if (parsed.dateOfBirth && form.elements.namedItem("dateOfBirth")) {
              setDateOfBirth(parsed.dateOfBirth)
            }
            if (parsed.alternatePhone && form.elements.namedItem("alternatePhone")) {
              ; (form.elements.namedItem("alternatePhone") as HTMLInputElement).value = parsed.alternatePhone
            }
            if (parsed.address && form.elements.namedItem("address")) {
              ; (form.elements.namedItem("address") as HTMLTextAreaElement).value = parsed.address
            }
            if (parsed.registeredAt && form.elements.namedItem("registeredAt")) {
              setRegisteredAt(parsed.registeredAt)
            }
          }
          setAutoSaveStatus("saved")
        }
      }
    } catch { }

    const timer = setTimeout(() => {
      isInitialDraftLoadedRef.current = true
    }, 300)
    return () => clearTimeout(timer)
  }, [patient, draftPatientKey, patients])

  const executePatientAutoSave = async () => {
    if (isSavingRef.current) return
    const form = formRef.current
    if (!form) return

    const data = new FormData(form)
    const currentName = (name || String(data.get("name") || "")).trim()
    const currentPhone = (phone || String(data.get("phone") || "")).trim()
    const currentAddress = String(data.get("address") || "")
    const currentRegisteredAt = String(data.get("registeredAt") || "")
    const currentDateOfBirth = String(data.get("dateOfBirth") || "")
    const currentAlternatePhone = String(data.get("alternatePhone") || "")
    const currentGender = String(data.get("gender") || "")
    const currentAge =
      data.get("age") !== null && String(data.get("age")).trim() !== ""
        ? Math.max(0, parseInt(String(data.get("age")), 10) || 0)
        : (patient?.age ?? 0)
    const currentAgeMonths =
      data.get("ageMonths") !== null && String(data.get("ageMonths")).trim() !== ""
        ? Math.min(11, Math.max(0, parseInt(String(data.get("ageMonths")), 10) || 0))
        : (patient?.ageMonths ?? 0)

    // Also persist draft to localStorage for temporary crash recovery
    try {
      const payload = {
        name: currentName,
        phone: currentPhone,
        age: currentAge,
        ageMonths: currentAgeMonths,
        gender: currentGender,
        dateOfBirth: currentDateOfBirth,
        alternatePhone: currentAlternatePhone,
        address: currentAddress,
        registeredAt: currentRegisteredAt,
        savedAt: new Date().toISOString(),
      }
      window.localStorage.setItem(draftPatientKey, JSON.stringify(payload))
    } catch { }

    // For unconfirmed IPD registrations, keep crash-recovery draft local without creating a premature OPD record
    if (!patient && careTypeRef.current === "IPD") {
      return
    }

    // Only persist if at least some patient info is entered
    if (!currentName && !currentPhone && !currentAddress) {
      return
    }

    setAutoSaveStatus("saving")
    try {
      const normPhone = currentPhone.replace(/\D/g, "").slice(-10)
      const matchingExistingPatient =
        normPhone.length === 10
          ? patients.find(
            (record) =>
              record.id !== patient?.id &&
              (record.phone || "").replace(/\D/g, "").slice(-10) === normPhone,
          )
          : undefined

      if (matchingExistingPatient && !createdPatientIdRef.current && !patient) {
        createdPatientIdRef.current = matchingExistingPatient.id
      }

      const targetId =
        patient?.id ||
        createdPatientIdRef.current ||
        matchingExistingPatient?.id ||
        nextPatientId

      const candidatePatient: Patient = {
        id: targetId,
        name: currentName || "Unnamed Patient",
        initials:
          (currentName || "UP")
            .split(/\s+/)
            .slice(0, 2)
            .map((part) => part[0])
            .join("")
            .toUpperCase() || "PT",
        age: currentAge,
        ageMonths: currentAgeMonths,
        gender: currentGender || "Other",
        phone: currentPhone,
        lastVisit:
          patient?.lastVisit && patient.lastVisit !== "No visits yet"
            ? patient.lastVisit
            : currentRegisteredAt || new Date().toISOString(),
        allergies: patient?.allergies || [],
        conditions: patient?.conditions || [],
        dateOfBirth: currentDateOfBirth,
        alternatePhone: currentAlternatePhone,
        address: currentAddress,
        registeredAt:
          currentRegisteredAt ||
          patient?.registeredAt ||
          new Date().toISOString(),
      }

      const result = await onSave(
        candidatePatient,
        false,
        clientMutationIdRef.current,
        false,
      )

      if (result && typeof result === "object" && "id" in result) {
        createdPatientIdRef.current = (result as Patient).id
      } else {
        createdPatientIdRef.current = targetId
      }
      setAutoSaveStatus("saved")
      setDirty(false)

      // Once the patient is safely registered in SQLite / patientRecords, clear unpersisted form draft
      try {
        window.localStorage.removeItem(draftPatientKey)
      } catch { }
    } catch (err) {
      console.warn("[Cliniqo] Patient auto-save failed:", err)
      setAutoSaveStatus("error")
    }
  }

  const triggerDebouncedAutoSave = () => {
    setDirty(true)
    if (!isInitialDraftLoadedRef.current) return
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = setTimeout(() => {
      executePatientAutoSave()
    }, 700)
  }

  const handleBlurCapture = () => {
    if (!isInitialDraftLoadedRef.current) return
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    executePatientAutoSave()
  }

  useEffect(() => {
    // Automatically focus the patient name input on mount so the user can type immediately
    const timer = setTimeout(() => {
      nameInputRef.current?.focus()
    }, 50)
    return () => clearTimeout(timer)
  }, [])

  const editing = Boolean(patient)
  const showDob = editing || fieldPreferences.showDob
  const showPhone = editing || fieldPreferences.showPhone
  const showAlternatePhone = editing || fieldPreferences.showAlternatePhone
  const showAddress = editing || fieldPreferences.showAddress
  const normalizedPhone = phone.replace(/\D/g, "").slice(-10)

  const localDuplicatePatient = useMemo(
    () =>
      phone.trim() && normalizedPhone.length === 10
        ? patients.find(
          (record) =>
            record.id !== patient?.id &&
            record.phone.replace(/\D/g, "").slice(-10) === normalizedPhone,
        )
        : undefined,
    [normalizedPhone, patient?.id, patients, phone],
  )

  // Query SQLite blind-index when desktop patientRecords only holds a 50-row slice
  useEffect(() => {
    if (
      !isTauriDesktop() ||
      !desktopSession?.clinic_id ||
      normalizedPhone.length !== 10 ||
      localDuplicatePatient
    ) {
      setRemoteDuplicatePatient(undefined)
      return
    }
    const seq = ++duplicateLookupSeqRef.current
    const clinicId = desktopSession.clinic_id
    const timer = window.setTimeout(() => {
      getLocalPatientsPage({
        clinic_id: clinicId,
        query: normalizedPhone,
        limit: 1,
        offset: 0,
      })
        .then((res) => {
          if (duplicateLookupSeqRef.current !== seq) return
          const matched = res.items.find((rec) => rec.id !== patient?.id)
          setRemoteDuplicatePatient(
            matched ? mapLocalRecordToPatient(matched) : undefined,
          )
        })
        .catch(() => {
          if (duplicateLookupSeqRef.current === seq) {
            setRemoteDuplicatePatient(undefined)
          }
        })
    }, 150)

    return () => {
      window.clearTimeout(timer)
    }
  }, [desktopSession?.clinic_id, localDuplicatePatient, normalizedPhone, patient?.id])

  const duplicatePatient = localDuplicatePatient || remoteDuplicatePatient

  const executePatientAutoSaveRef = useRef(executePatientAutoSave)
  executePatientAutoSaveRef.current = executePatientAutoSave

  useEffect(() => {
    if (!registerNavigationInterceptor) return
    const unregister = registerNavigationInterceptor(async () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
      }
      await executePatientAutoSaveRef.current()
    })
    return unregister
  }, [registerNavigationInterceptor])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        executePatientAutoSaveRef.current()
      }
    }
    const handleBeforeUnload = () => {
      executePatientAutoSaveRef.current()
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      window.removeEventListener("beforeunload", handleBeforeUnload)
    }
  }, [])

  const leave = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    if (dirty || name.trim() || phone.trim()) {
      await executePatientAutoSave()
    }
    go("patients")
  }

  const performSave = async (startConsultation: boolean) => {
    lastStartConsultationRef.current = startConsultation
    if (isSavingRef.current || isSaving) return
    const form = formRef.current
    if (!form) return
    setSubmitted(true)

    const isIpdNewRegistration = !patient && careType === "IPD"
    const ipdDoctorInvalid =
      isIpdNewRegistration && !isValidDoctorName(attendingDoctorName)
    const ipdValidationMissing =
      isIpdNewRegistration &&
      (!admissionDate.trim() ||
        !admissionReason.trim() ||
        !ipdDiagnosis.trim() ||
        ipdDoctorInvalid ||
        !department.trim() ||
        !ward.trim() ||
        !bed.trim())

    if (
      !form.checkValidity() ||
      !name.trim() ||
      (phone.trim() && normalizedPhone.length !== 10) ||
      ipdValidationMissing
    ) {
      if (ipdDoctorInvalid) {
        setSaveError({
          category: "DATABASE_CONSTRAINT",
          stage: "validation",
          command: "register_ipd_patient",
          message:
            "Please enter a valid Attending Doctor name (placeholders like 'na' are not permitted).",
          retryable: false,
        })
      }
      return form.reportValidity()
    }

    const ipdAdmissionPayload: IpdAdmissionInput | undefined =
      isIpdNewRegistration
        ? {
          admissionDate: admissionDate.trim(),
          admissionReason: admissionReason.trim(),
          diagnosis: ipdDiagnosis.trim(),
          attendingDoctorId: attendingDoctorId || undefined,
          attendingDoctorName: attendingDoctorName.trim(),
          attendingDoctorQualification:
            attendingDoctorQualification.trim() || undefined,
          attendingDoctorRegistration:
            attendingDoctorRegistration.trim() || undefined,
          additionalDoctors:
            ipdAdditionalDoctors.length > 0 ? ipdAdditionalDoctors : undefined,
          department: department.trim(),
          ward: ward.trim(),
          room: room.trim(),
          bed: bed.trim(),
          clinicalNotes: ipdClinicalNotes.trim() || undefined,
        }
        : undefined

    if (!duplicatePatient) {
      isSavingRef.current = true
      setIsSaving(true)
      setSaveError(null)
      try {
        const data = new FormData(form)
        const submittedName = name.trim()
        const registeredAtVal = String(data.get("registeredAt") || "")

        const targetId =
          patient?.id || createdPatientIdRef.current || nextPatientId

        await onSave(
          {
            id: targetId,
            name: submittedName,
            initials: submittedName
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part[0])
              .join("")
              .toUpperCase(),
            age:
              data.get("age") !== null
                ? String(data.get("age")).trim() !== ""
                  ? Math.max(0, parseInt(String(data.get("age")), 10) || 0)
                  : 0
                : (patient?.age ?? 0),
            ageMonths:
              data.get("ageMonths") !== null
                ? String(data.get("ageMonths")).trim() !== ""
                  ? Math.min(
                    11,
                    Math.max(
                      0,
                      parseInt(String(data.get("ageMonths")), 10) || 0,
                    ),
                  )
                  : 0
                : (patient?.ageMonths ?? 0),
            gender: String(data.get("gender") || patient?.gender || "").trim(),
            phone: phone.trim() ? phone.trim() : patient?.phone || "",
            lastVisit:
              patient?.lastVisit && patient.lastVisit !== "No visits yet"
                ? patient.lastVisit
                : registeredAtVal || patient?.registeredAt || new Date().toISOString(),
            allergies: patient?.allergies || [],
            conditions: patient?.conditions || [],
            dateOfBirth: String(
              data.get("dateOfBirth") || patient?.dateOfBirth || "",
            ),
            alternatePhone: String(
              data.get("alternatePhone") || patient?.alternatePhone || "",
            ),
            address: String(data.get("address") || patient?.address || ""),
            attendingDoctorId: attendingDoctorName.trim()
              ? attendingDoctorId.trim() || desktopSession?.doctor_id || undefined
              : undefined,
            attendingDoctorName: attendingDoctorName.trim() || undefined,
            attendingDoctorQualification:
              attendingDoctorQualification.trim() || undefined,
            attendingDoctorRegistration:
              attendingDoctorRegistration.trim() || undefined,
            registeredAt:
              registeredAtVal ||
              patient?.registeredAt ||
              new Date().toISOString(),
          },
          startConsultation,
          clientMutationIdRef.current,
          true,
          ipdAdmissionPayload,
        )
        setDirty(false)
        try {
          window.localStorage.removeItem(draftPatientKey)
        } catch { }
      } catch (err: any) {
        const diag: PatientSaveDiagnostic = err?.diagnostic || {
          category: "UNKNOWN_SAVE_FAILURE",
          stage: "form_submission",
          command: "save_local_patient",
          sqlite_error_code: null,
          message:
            err?.message ||
            "Failed to save patient. Consultation cannot be started.",
          retryable: true,
        }
        setSaveError(diag)
      } finally {
        setIsSaving(false)
        isSavingRef.current = false
      }
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const submitter = (event.nativeEvent as SubmitEvent)
      ?.submitter as HTMLButtonElement | null
    await performSave(submitter?.value === "consultation")
  }

  const handleFormKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    // Only apply on the Add New Patient page (!editing)
    if (!editing && (event.key === "Enter" || event.keyCode === 13)) {
      if (event.nativeEvent?.isComposing) {
        return
      }
      const target = event.target as HTMLElement | null
      const tagName = target?.tagName?.toLowerCase()
      // Ensure multiline text fields retain their normal Enter/newline behavior
      if (tagName === "textarea") {
        return
      }
      // Allow explicit keyboard activation on buttons
      if (tagName === "button") {
        return
      }
      // Prevent unintended Enter-key form submission from input fields
      event.preventDefault()
    }
  }

  const performSaveRef = useRef(performSave)
  performSaveRef.current = performSave

  useEffect(() => {
    const handleShortcut = (e: Event) => {
      const customEvent = e as CustomEvent<{ action: string }>
      if (customEvent.detail?.action === "save-and-start-consultation") {
        performSaveRef.current(!patient && careTypeRef.current === "IPD" ? false : true)
      } else if (
        customEvent.detail?.action === "save-draft" ||
        customEvent.detail?.action === "save-patient"
      ) {
        performSaveRef.current(false)
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "s" || e.key === "S") &&
        !e.shiftKey
      ) {
        e.preventDefault()
        e.stopPropagation()
        performSaveRef.current(false)
      }
    }

    window.addEventListener("cliniqo-shortcut", handleShortcut)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      window.removeEventListener("cliniqo-shortcut", handleShortcut)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [patient])

  return (
    <>
      <AppHeader title={editing ? "Edit patient" : "Add new patient"}>
        <IconButton
          className="topbar-back"
          label="Back to patients"
          onClick={leave}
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
              onClick={executePatientAutoSave}
            >
              Retry
            </button>
          </span>
        )}
        {!editing && careType === "IPD" ? (
          <Button
            type="submit"
            form="patient-form"
            variant="admission"
            icon={BedDouble}
            disabled={isSaving}
            loading={isSaving}
            data-testid="admit-ipd-header-btn"
          >
            Admit to IPD
          </Button>
        ) : (
          <>
            <Button
              type="submit"
              form="patient-form"
              disabled={isSaving}
              loading={isSaving}
            >
              {editing ? "Save changes" : "Save patient"}
            </Button>
            <Button
              type="submit"
              form="patient-form"
              variant="process"
              value="consultation"
              icon={Stethoscope}
              title="Save & start consultation (Ctrl+Shift+C)"
              disabled={isSaving}
              loading={isSaving}
            >
              Save & start consultation
            </Button>
          </>
        )}
      </AppHeader>

      <form
        ref={formRef}
        id="patient-form"
        className="page-content form-page"
        onSubmit={submit}
        onKeyDown={handleFormKeyDown}
        onChange={triggerDebouncedAutoSave}
        onInput={triggerDebouncedAutoSave}
        onBlurCapture={handleBlurCapture}
      >
        <div className="form-main">
          {saveError && (
            <div
              className="patient-save-error-banner"
              role="alert"
              style={{
                margin: "0 0 16px 0",
                padding: "12px 16px",
                borderRadius: "8px",
                backgroundColor: "var(--color-bg-danger-subtle, #fef2f2)",
                border: "1px solid var(--color-border-danger, #fca5a5)",
                color: "var(--color-text-danger, #991b1b)",
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: "12px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  gap: "10px",
                  alignItems: "flex-start",
                }}
              >
                <AlertCircle
                  size={20}
                  style={{ flexShrink: 0, marginTop: "2px" }}
                />
                <div>
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: "14px",
                      marginBottom: "2px",
                    }}
                  >
                    {saveError.category === "SESSION_EXPIRED" &&
                      "Session Expired"}
                    {saveError.category === "CLINIC_MISMATCH" &&
                      "Clinic Tenancy Conflict"}
                    {saveError.category === "DATABASE_BUSY" && "Database Busy"}
                    {saveError.category === "DATABASE_FULL" &&
                      "Storage Space Full"}
                    {saveError.category === "DATABASE_CONSTRAINT" &&
                      "Validation Constraint Conflict"}
                    {saveError.category ===
                      "PATIENT_ID_ALLOCATION_FAILURE" &&
                      "Patient Code Allocation Error"}
                    {saveError.category === "ENCRYPTION_FAILURE" &&
                      "Security Encryption Error"}
                    {saveError.category ===
                      "DATABASE_TRANSACTION_FAILURE" &&
                      "Transaction Save Failed"}
                    {saveError.category === "UNKNOWN_SAVE_FAILURE" &&
                      "Patient Save Failed"}
                  </div>
                  <p style={{ margin: 0, fontSize: "13px", opacity: 0.9 }}>
                    {saveError.message}
                    {saveError.sqlite_error_code &&
                      !saveError.message.includes(
                        saveError.sqlite_error_code,
                      ) && (
                        <span style={{ marginLeft: "4px", opacity: 0.8 }}>
                          (Code: {saveError.sqlite_error_code})
                        </span>
                      )}
                    {saveError.category === "DATABASE_BUSY" &&
                      " The database was busy syncing. Click Retry to complete your save."}
                  </p>
                </div>
              </div>
              <div style={{ display: "flex", gap: "8px", flexShrink: 0 }}>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => performSave(lastStartConsultationRef.current)}
                  disabled={isSaving}
                  loading={isSaving}
                >
                  Retry
                </Button>
              </div>
            </div>
          )}

          {duplicatePatient && (
            <div className="duplicate-warning" role="alert">
              <AlertCircle size={20} />
              <div>
                <strong>Existing patient with this mobile number</strong>
                <p>
                  {duplicatePatient.name} · {duplicatePatient.id} ·{" "}
                  {duplicatePatient.phone}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => onReviewPatient(duplicatePatient)}
              >
                Review record
              </Button>
            </div>
          )}

          {!editing && (
            <div
              className="patient-care-toggle"
              role="group"
              aria-label="Visit type"
            >
              <button
                type="button"
                data-testid="care-type-opd"
                aria-pressed={careType === "OPD"}
                className={
                  careType === "OPD"
                    ? "care-type-btn care-type-btn-active"
                    : "care-type-btn"
                }
                onClick={() => setCareType("OPD")}
              >
                <Stethoscope size={16} />
                <span>OPD</span>
              </button>
              <button
                type="button"
                data-testid="care-type-ipd"
                aria-pressed={careType === "IPD"}
                className={
                  careType === "IPD"
                    ? "care-type-btn care-type-btn-ipd-active"
                    : "care-type-btn"
                }
                onClick={() => setCareType("IPD")}
              >
                <BedDouble size={16} />
                <span>IPD</span>
              </button>
            </div>
          )}

          <FormSection icon={UserRound} title="Personal details">
            <div className="patient-personal-fields">
              <div className="form-grid patient-personal-row-1">
                <Field
                  label="Full name"
                  required
                  error={
                    submitted && !name.trim()
                      ? "Full name is required"
                      : undefined
                  }
                >
                  <TextInput
                    ref={nameInputRef}
                    autoFocus
                    name="name"
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Enter patient's full name"
                    aria-invalid={submitted && !name.trim()}
                  />
                </Field>

                <Field label="Patient ID">
                  <TextInput value={patient?.id || nextPatientId} readOnly />
                </Field>

                <Field label="Age">
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: "8px",
                    }}
                  >
                    <TextInput
                      name="age"
                      type="number"
                      defaultValue={
                        patient?.age !== undefined && patient?.age !== null
                          ? patient.age
                          : ""
                      }
                      placeholder="Years"
                      min="0"
                      max="120"
                      aria-label="Age in years"
                    />
                    <TextInput
                      name="ageMonths"
                      type="number"
                      defaultValue={
                        patient?.ageMonths !== undefined &&
                          patient?.ageMonths !== null
                          ? patient.ageMonths
                          : ""
                      }
                      placeholder="Months"
                      min="0"
                      max="11"
                      aria-label="Age in months"
                    />
                  </div>
                </Field>

                <Field label="Gender">
                  <SelectInput
                    name="gender"
                    defaultValue={patient?.gender || ""}
                    style={{ height: "40px" }}
                  >
                    <option value="">Select gender</option>
                    <option>Female</option>
                    <option>Male</option>
                    <option>Non-binary</option>
                    <option>Prefer not to say</option>
                  </SelectInput>
                </Field>
              </div>

              <div className="form-grid patient-personal-row-2">
                <Field label="Registration Date & Time">
                  <DateTimeField
                    name="registeredAt"
                    dateAriaLabel="Registration Date"
                    timeAriaLabel="Registration Time"
                    value={registeredAt}
                    onChange={(val) => setRegisteredAt(val)}
                  />
                </Field>

                {showDob && (
                  <Field label="Date of birth">
                    <TextInput
                      name="dateOfBirth"
                      type="date"
                      value={dateOfBirth}
                      onChange={(e) => setDateOfBirth(e.target.value)}
                    />
                  </Field>
                )}

                {showPhone && (
                  <Field
                    label="Mobile number"
                    error={
                      submitted && phone.trim() && normalizedPhone.length !== 10
                        ? "Enter a valid 10-digit mobile number"
                        : undefined
                    }
                  >
                    <TextInput
                      name="phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+91 00000 00000"
                      aria-invalid={
                        submitted &&
                        Boolean(phone.trim()) &&
                        normalizedPhone.length !== 10
                      }
                    />
                  </Field>
                )}

                {showAlternatePhone && (
                  <Field label="Alternate phone">
                    <TextInput
                      name="alternatePhone"
                      type="tel"
                      defaultValue={patient?.alternatePhone || ""}
                      placeholder="+91 00000 00000"
                    />
                  </Field>
                )}
              </div>

              {showAddress && (
                <Field label="Address" className="full">
                  <TextArea
                    name="address"
                    rows={2}
                    defaultValue={patient?.address || ""}
                    placeholder="House / street, locality, city, postal code"
                  />
                </Field>
              )}

              {(careType === "OPD" || editing) && (
                <Field label="Attending Doctor" className="full">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <AttendingDoctorSelect
                        name="attendingDoctorName"
                        value={attendingDoctorName}
                        desktopSession={desktopSession}
                        onChange={(val) => {
                          attendingDoctorEditedRef.current = true
                          setAttendingDoctorName(val)
                          if (!val.trim()) {
                            setAttendingDoctorId("")
                            setAttendingDoctorQualification("")
                            setAttendingDoctorRegistration("")
                          }
                        }}
                        onSelectDoctor={(doc) => {
                          attendingDoctorEditedRef.current = true
                          setAttendingDoctorId(doc.id || "")
                          setAttendingDoctorName(doc.name)
                          setAttendingDoctorQualification(doc.qualification || "")
                          setAttendingDoctorRegistration(
                            doc.registrationNumber || "",
                          )
                        }}
                        placeholder="Registered doctor name"
                      />
                    </div>
                    {attendingDoctorName.trim() && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          attendingDoctorEditedRef.current = true
                          setAttendingDoctorId("")
                          setAttendingDoctorName("")
                          setAttendingDoctorQualification("")
                          setAttendingDoctorRegistration("")
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </Field>
              )}
            </div>
          </FormSection>

          {!editing && careType === "IPD" && (
            <FormSection icon={BedDouble} title="IPD Admission Details">
              <div className="patient-form-split">
                <div className="form-grid four ipd-admission-grid">
                <Field
                  label="Department"
                  required
                  error={
                    submitted && !department.trim()
                      ? "Department is required"
                      : undefined
                  }
                >
                  <TextInput
                    name="department"
                    required
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="e.g. General Medicine, Surgery, Pediatrics"
                  />
                </Field>

                <Field
                  label="Attending Doctor(s)"
                  required
                  className="two-col-span"
                  error={
                    submitted && !isValidDoctorName(attendingDoctorName)
                      ? "Valid attending doctor name is required"
                      : undefined
                  }
                >
                  <IpdDoctorsSelector
                    primaryDoctorName={attendingDoctorName}
                    desktopSession={desktopSession}
                    onPrimaryDoctorChange={(val) => {
                      attendingDoctorEditedRef.current = true
                      setAttendingDoctorName(val)
                    }}
                    onSelectPrimaryDoctor={(doc) => {
                      attendingDoctorEditedRef.current = true
                      setAttendingDoctorId(doc.id || "")
                      setAttendingDoctorName(doc.name)
                      setAttendingDoctorQualification(doc.qualification || "")
                      setAttendingDoctorRegistration(
                        doc.registrationNumber || "",
                      )
                    }}
                    additionalDoctors={ipdAdditionalDoctors}
                    onAdditionalDoctorsChange={setIpdAdditionalDoctors}
                  />
                </Field>

                <Field
                  label="Ward"
                  required
                  error={
                    submitted && !ward.trim() ? "Ward is required" : undefined
                  }
                >
                  <TextInput
                    name="ward"
                    required
                    value={ward}
                    onChange={(e) => setWard(e.target.value)}
                    placeholder="e.g. General Ward, ICU, Private"
                  />
                </Field>

                <Field label="Room">
                  <TextInput
                    name="room"
                    value={room}
                    onChange={(e) => setRoom(e.target.value)}
                    placeholder="e.g. Room 204"
                  />
                </Field>

                <Field
                  label="Bed"
                  required
                  className="two-col-span"
                  error={
                    submitted && !bed.trim() ? "Bed is required" : undefined
                  }
                >
                  <TextInput
                    name="bed"
                    required
                    value={bed}
                    onChange={(e) => setBed(e.target.value)}
                    placeholder="e.g. Bed B-02"
                  />
                </Field>

                <Field
                  label="Complaints on Admission"
                  required
                  className="two-col-span"
                  error={
                    submitted && !admissionReason.trim()
                      ? "Complaints on admission is required"
                      : undefined
                  }
                >
                  <TextInput
                    name="admissionReason"
                    required
                    value={admissionReason}
                    onChange={(e) => setAdmissionReason(e.target.value)}
                    placeholder="Enter patient's complaints at the time of admission"
                  />
                </Field>

                <Field
                  label="Diagnosis"
                  required
                  className="two-col-span"
                  error={
                    submitted && !ipdDiagnosis.trim()
                      ? "Admission diagnosis is required"
                      : undefined
                  }
                >
                  <TextInput
                    name="ipdDiagnosis"
                    required
                    value={ipdDiagnosis}
                    onChange={(e) => setIpdDiagnosis(e.target.value)}
                    placeholder="Provisional or primary diagnosis"
                  />
                </Field>

                <Field label="Clinical Admission Notes" className="full">
                  <TextArea
                    name="ipdClinicalNotes"
                    rows={2}
                    value={ipdClinicalNotes}
                    onChange={(e) => setIpdClinicalNotes(e.target.value)}
                    placeholder="Monitoring instructions, initial inpatient plan, or nursing notes"
                  />
                </Field>
                </div>
                <div className="patient-form-datetime-col">
                  <Field
                    label="Admission Date & Time"
                    required
                    error={
                      submitted && !admissionDate.trim()
                        ? "Admission date & time is required"
                        : undefined
                    }
                  >
                    <DateTimeField
                      name="admissionDate"
                      dateAriaLabel="Admission Date"
                      timeAriaLabel="Admission Time"
                      required
                      value={admissionDate}
                      onChange={(val) => setAdmissionDate(val)}
                    />
                  </Field>
                </div>
              </div>
            </FormSection>
          )}

          <div className="patient-form-bottom-actions">
            {!editing && careType === "IPD" ? (
              <Button
                type="submit"
                variant="admission"
                icon={BedDouble}
                value="profile"
                disabled={isSaving}
                loading={isSaving}
                data-testid="admit-ipd-bottom-btn"
              >
                Admit to IPD
              </Button>
            ) : (
              <>
                <Button
                  type="submit"
                  variant="primary"
                  value="profile"
                  disabled={isSaving}
                  loading={isSaving}
                >
                  {editing ? "Save changes" : "Save patient"}
                </Button>
                <Button
                  type="submit"
                  variant="process"
                  value="consultation"
                  icon={Stethoscope}
                  title="Save & start consultation (Ctrl+Shift+C)"
                  disabled={isSaving}
                  loading={isSaving}
                >
                  Save & start consultation
                </Button>
              </>
            )}
          </div>
        </div>
      </form>

      <ConfirmDialog
        isOpen={showDiscardConfirm}
        title="Discard unsaved changes?"
        description="You have unsaved changes in this patient form. If you leave now, your edits will not be saved."
        confirmText="Discard changes"
        cancelText="Continue editing"
        isDangerous
        onConfirm={() => {
          setShowDiscardConfirm(false)
          setDirty(false)
          try {
            window.localStorage.removeItem(draftPatientKey)
          } catch { }
          go("patients")
        }}
        onCancel={() => setShowDiscardConfirm(false)}
      />
    </>
  )
}
