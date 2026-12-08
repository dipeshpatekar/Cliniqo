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
  IpdReferralType,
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
  initialShowDiscardConfirm = false,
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
  initialShowDiscardConfirm?: boolean
}) {
  const [submitted, setSubmitted] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isSavingAndLeaving, setIsSavingAndLeaving] = useState(false)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(
    initialShowDiscardConfirm,
  )
  const showDiscardConfirmRef = useRef(initialShowDiscardConfirm)
  const pendingTargetPageRef = useRef<Page | null>(null)
  const allowNextNavigationRef = useRef(false)
  const isSaveAndLeaveInFlightRef = useRef(false)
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
  const [ipdReferralType, setIpdReferralType] = useState<IpdReferralType>("SELF")
  const [referredDoctorName, setReferredDoctorName] = useState("")
  const [name, setName] = useState(patient?.name || "")
  const [phone, setPhone] = useState(patient?.phone || "")
  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  const markDirty = () => {
    dirtyRef.current = true
    setDirty(true)
  }
  const clearDirty = () => {
    dirtyRef.current = false
    setDirty(false)
  }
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

  // Never auto-create or persist patient records to the database on blur or navigation.
  // Only store optional crash-recovery draft locally in localStorage while on the form,
  // and clear it cleanly on explicit Leave Page or successful submission.
  const executePatientAutoSave = async () => {
    if (isSavingRef.current || !dirtyRef.current) return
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

    if (!currentName && !currentPhone && !currentAddress) {
      return
    }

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
  }

  const triggerDebouncedAutoSave = () => {
    markDirty()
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

  useEffect(() => {
    if (!registerNavigationInterceptor) return
    const unregister = registerNavigationInterceptor(async (nextPage) => {
      if (allowNextNavigationRef.current || isSavingRef.current) {
        return true
      }
      if (!dirtyRef.current) {
        return true
      }
      if (showDiscardConfirmRef.current) {
        pendingTargetPageRef.current = nextPage
        return false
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
        dirtyRef.current &&
        !isSavingRef.current &&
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

  const leave = () => {
    go("patients")
  }

  const performSave = async (
    startConsultation: boolean,
    navigateAfterSave = true,
  ): Promise<boolean> => {
    lastStartConsultationRef.current = startConsultation
    if (isSavingRef.current || isSaving) return false
    const form = formRef.current
    if (!form) return false
    setSubmitted(true)

    const isIpdNewRegistration = !patient && careType === "IPD"
    const ipdDoctorInvalid =
      isIpdNewRegistration && !isValidDoctorName(attendingDoctorName)
    const ipdReferralDoctorMissing =
      isIpdNewRegistration &&
      ipdReferralType === "REF" &&
      !referredDoctorName.trim()
    const ipdValidationMissing =
      isIpdNewRegistration &&
      (!admissionDate.trim() ||
        !admissionReason.trim() ||
        !ipdDiagnosis.trim() ||
        ipdDoctorInvalid ||
        ipdReferralDoctorMissing ||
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
      form.reportValidity()
      return false
    }

    if (duplicatePatient) {
      setSaveError({
        category: "DATABASE_CONSTRAINT",
        stage: "validation",
        command: "save_local_patient",
        sqlite_error_code: null,
        message:
          "A patient with this phone number already exists. Review the existing patient record or update the phone number.",
        retryable: false,
      })
      return false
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
          referralType: ipdReferralType,
          referredDoctorName:
            ipdReferralType === "REF" ? referredDoctorName.trim() : undefined,
        }
        : undefined

    isSavingRef.current = true
    setIsSaving(true)
    setSaveError(null)
    try {
      const data = new FormData(form)
      const submittedName = name.trim()
      const registeredAtVal = String(data.get("registeredAt") || "")

      const targetId =
        patient?.id || createdPatientIdRef.current || nextPatientId

      if (navigateAfterSave) {
        allowNextNavigationRef.current = true
        clearDirty()
      }
      const savedResult = await onSave(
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
        navigateAfterSave,
        ipdAdmissionPayload,
      )
      if (savedResult === null) {
        throw new Error("Unable to persist patient record. Please try again.")
      }
      clearDirty()
      try {
        window.localStorage.removeItem(draftPatientKey)
      } catch { }
      return true
    } catch (err: any) {
      allowNextNavigationRef.current = false
      markDirty()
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
      return false
    } finally {
      setIsSaving(false)
      isSavingRef.current = false
    }
  }

  const handleSaveAndLeave = async () => {
    if (isSaveAndLeaveInFlightRef.current || isSavingRef.current) return
    isSaveAndLeaveInFlightRef.current = true
    setIsSavingAndLeaving(true)
    const targetPage = pendingTargetPageRef.current || "patients"
    try {
      const savedOk = await performSave(false, false)
      showDiscardConfirmRef.current = false
      pendingTargetPageRef.current = null
      setShowDiscardConfirm(false)
      if (!savedOk) {
        return
      }
      allowNextNavigationRef.current = true
      clearDirty()
      go(targetPage)
    } finally {
      isSaveAndLeaveInFlightRef.current = false
      setIsSavingAndLeaving(false)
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
                <strong>Existing patient with this phone number</strong>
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
                onClick={() => {
                  if (careType !== "OPD") markDirty()
                  setCareType("OPD")
                }}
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
                onClick={() => {
                  if (careType !== "IPD") markDirty()
                  setCareType("IPD")
                }}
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
                    onChange={(val) => {
                      markDirty()
                      setRegisteredAt(val)
                    }}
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
                    label="Phone"
                    error={
                      submitted && phone.trim() && normalizedPhone.length !== 10
                        ? "Enter a valid 10-digit phone number"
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
                  <Field label="Alternate Phone">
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
                <Field label="Incharge Dr." className="full">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <AttendingDoctorSelect
                        name="attendingDoctorName"
                        value={attendingDoctorName}
                        desktopSession={desktopSession}
                        onChange={(val) => {
                          attendingDoctorEditedRef.current = true
                          markDirty()
                          setAttendingDoctorName(val)
                          if (!val.trim()) {
                            setAttendingDoctorId("")
                            setAttendingDoctorQualification("")
                            setAttendingDoctorRegistration("")
                          }
                        }}
                        onSelectDoctor={(doc) => {
                          attendingDoctorEditedRef.current = true
                          markDirty()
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
                          markDirty()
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
              <div className="form-grid ipd-admission-grid">
                <div
                  className="full flex items-center gap-6"
                  role="radiogroup"
                  aria-label="IPD Admission Type"
                >
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="radio"
                      name="ipdReferralType"
                      value="SELF"
                      checked={ipdReferralType === "SELF"}
                      onChange={() => {
                        markDirty()
                        setIpdReferralType("SELF")
                      }}
                      className="h-4 w-4 accent-teal-600 cursor-pointer"
                    />
                    <span>Self</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="radio"
                      name="ipdReferralType"
                      value="REF"
                      checked={ipdReferralType === "REF"}
                      onChange={() => {
                        markDirty()
                        setIpdReferralType("REF")
                      }}
                      className="h-4 w-4 accent-teal-600 cursor-pointer"
                    />
                    <span>Ref</span>
                  </label>
                </div>

                <Field
                  label="Incharge Dr."
                  required
                  className="ipd-col-6"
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
                      markDirty()
                      setAttendingDoctorName(val)
                    }}
                    onSelectPrimaryDoctor={(doc) => {
                      attendingDoctorEditedRef.current = true
                      markDirty()
                      setAttendingDoctorId(doc.id || "")
                      setAttendingDoctorName(doc.name)
                      setAttendingDoctorQualification(doc.qualification || "")
                      setAttendingDoctorRegistration(
                        doc.registrationNumber || "",
                      )
                    }}
                    additionalDoctors={ipdAdditionalDoctors}
                    onAdditionalDoctorsChange={(nextDoctors) => {
                      markDirty()
                      setIpdAdditionalDoctors(nextDoctors)
                    }}
                  />
                </Field>

                {ipdReferralType === "REF" ? (
                  <Field
                    label="Ref. Dr."
                    required
                    className="ipd-col-6"
                    error={
                      submitted && !referredDoctorName.trim()
                        ? "Referred doctor name is required"
                        : undefined
                    }
                  >
                    <TextInput
                      name="referredDoctorName"
                      required
                      value={referredDoctorName}
                      onChange={(e) => {
                        markDirty()
                        setReferredDoctorName(e.target.value)
                      }}
                      placeholder="Enter referred doctor name"
                    />
                  </Field>
                ) : (
                  <div className="ipd-col-6 hidden sm:block" aria-hidden="true" />
                )}

                <Field
                  label="Department"
                  required
                  className="ipd-col-6"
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
                  label="Admission Date & Time"
                  required
                  className="ipd-col-6"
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

                <Field
                  label="Ward"
                  required
                  className="ipd-col-4"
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

                <Field label="Room" className="ipd-col-4">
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
                  className="ipd-col-4"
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
                  className="ipd-col-6"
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
                  className="ipd-col-6"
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
        title="Unsaved Changes"
        description="You have unsaved changes. Are you sure you want to leave this page? Any information not saved will be lost."
        cancelText="Stay on Page"
        secondaryActionText="Save & Leave"
        secondaryActionLoading={isSavingAndLeaving}
        onSecondaryAction={handleSaveAndLeave}
        confirmText="Discard & Leave"
        isDangerous
        onConfirm={() => {
          const targetPage = pendingTargetPageRef.current || "patients"
          showDiscardConfirmRef.current = false
          pendingTargetPageRef.current = null
          setShowDiscardConfirm(false)
          clearDirty()
          allowNextNavigationRef.current = true
          if (autoSaveTimerRef.current) {
            clearTimeout(autoSaveTimerRef.current)
          }
          try {
            window.localStorage.removeItem(draftPatientKey)
          } catch { }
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
