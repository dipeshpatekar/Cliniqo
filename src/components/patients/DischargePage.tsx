import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  Check,
  ClipboardList,
  ExternalLink,
  FileText,
  FlaskConical,
  HeartPulse,
  Loader2,
  Pill,
  Plus,
  ScanLine,
  ShieldAlert,
  Stethoscope,
  Trash2,
} from "lucide-react"
import { cn } from "../../utils/cn"
import {
  dischargeIpdPatient,
  getIpdDischargeCard,
  updateIpdDischargeCard,
  type DesktopSessionContext,
  type IpdDischargeMedicine,
  type IpdInvestigationEntry,
  type LocalIpdAdmissionRecord,
  type LocalIpdDischargeRecord,
} from "../../desktop/desktop-bridge"
import { AttendingDoctorSelect } from "./AttendingDoctorSelect"
import { MedicineListEditor } from "../consultation/MedicineListEditor"
import {
  formatDateTimeDDMMYYYY,
  formatPatientAgeGender,
  getIndiaDateTimeLocalString,
  getPublicPatientId,
  type ClinicalLibrary,
  type Medicine,
  type Page,
  type Patient,
  type Vitals,
} from "../../types"
import { isMedicineEmpty } from "../../utils/billing"
import { analyzeAllergies } from "../../utils/allergy"
import {
  Button,
  Field,
  IconButton,
  SavedBookmarkIcon,
  SelectInput,
  TextArea,
  TextInput,
  DateTimeField,
} from "../common"
import { CompactField } from "../consultation/CompactField"
import { AppHeader } from "../layout"
import {
  DISCHARGE_CONDITION_OPTIONS,
  formatDoctorDisplayName,
  loadDischargeClinicConfig,
  NATURE_OF_DISCHARGE_OPTIONS,
  resolveRegisteredDoctorProfile,
} from "./ipdHelpers"

export interface DischargePageProps {
  go: (page: Page) => void
  patient: Patient
  admission: LocalIpdAdmissionRecord
  clinicId: string
  clinicalLibrary?: ClinicalLibrary
  desktopSession?: DesktopSessionContext | null
  signatureImage?: { src: string; name: string } | string | null
  initialDischarge?: LocalIpdDischargeRecord | null
  onFinalized: (
    discharge: LocalIpdDischargeRecord,
    isEdit: boolean,
    shouldPrint?: boolean,
  ) => Promise<void> | void
}

type EditableInvestigation = IpdInvestigationEntry & { id: string }

const makeEditableInvestigation = (
  base?: Partial<IpdInvestigationEntry>,
): EditableInvestigation => ({
  id: `dsc-inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  date: base?.date || "",
  name: base?.name || "",
  findings: base?.findings || "",
})

function ClinicalSection({
  stepNumber,
  icon: Icon,
  title,
  children,
  className,
}: {
  stepNumber: number
  icon: typeof Stethoscope
  title: string
  children: ReactNode
  className?: string
  summary?: string
  isOpen?: boolean
  onToggle?: () => void
}) {
  return (
    <section className={cn("form-section dsc-section-card", className)}>
      <div className="dsc-section-header">
        <span className="dsc-section-icon">
          <Icon size={17} />
        </span>
        <h2>
          {stepNumber}. {title}
        </h2>
      </div>
      <div className="dsc-section-body">{children}</div>
    </section>
  )
}

const CollapsibleSection = ClinicalSection

function SimpleInvestigationList({
  entries,
  namePlaceholder,
  addLabel,
  onAdd,
  onChange,
  onRemove,
}: {
  entries: EditableInvestigation[]
  namePlaceholder: string
  addLabel: string
  onAdd: () => void
  onChange: (id: string, patch: Partial<IpdInvestigationEntry>) => void
  onRemove: (id: string) => void
}) {
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const pendingFocusAfterCountRef = useRef<number | null>(null)

  useEffect(() => {
    if (
      pendingFocusAfterCountRef.current !== null &&
      entries.length > pendingFocusAfterCountRef.current
    ) {
      pendingFocusAfterCountRef.current = null
      const lastEntry = entries[entries.length - 1]
      if (lastEntry) {
        textareaRefs.current[lastEntry.id]?.focus()
      }
    }
  }, [entries])

  return (
    <div className="dsc-list-stack">
      {entries.map((entry, idx) => (
        <div key={entry.id} className="dsc-repeat-row dsc-inv-row-simple">
          <Field label="Date">
            <TextInput
              type="date"
              value={entry.date}
              onChange={(e) => onChange(entry.id, { date: e.target.value })}
            />
          </Field>
          <Field label="Investigation Name">
            <TextArea
              ref={(el) => {
                textareaRefs.current[entry.id] = el
              }}
              rows={2}
              className="dsc-inv-textarea"
              value={entry.name}
              onChange={(e) => onChange(entry.id, { name: e.target.value })}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  e.shiftKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.altKey
                ) {
                  e.preventDefault()
                  e.stopPropagation()
                  pendingFocusAfterCountRef.current = entries.length
                  onAdd()
                } else if (e.key === "Enter") {
                  e.stopPropagation()
                }
              }}
              placeholder={namePlaceholder}
            />
          </Field>
          <div className="dsc-repeat-remove">
            <IconButton
              label={`Remove investigation ${idx + 1}`}
              onClick={() => onRemove(entry.id)}
            >
              <Trash2 size={16} />
            </IconButton>
          </div>
        </div>
      ))}
      <div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={Plus}
          onClick={onAdd}
        >
          {addLabel}
        </Button>
      </div>
    </div>
  )
}

const RadiologicalInvestigationList = SimpleInvestigationList
const InvestigationEditorList = SimpleInvestigationList

export function DischargePage({
  go,
  patient,
  admission,
  clinicId,
  clinicalLibrary,
  desktopSession,
  signatureImage,
  initialDischarge = null,
  onFinalized,
}: DischargePageProps) {
  const ownedInitialDischarge = useMemo(() => {
    if (!initialDischarge) return null
    if (
      initialDischarge.admission_id !== admission.id ||
      (initialDischarge.patient_id &&
        patient.id &&
        initialDischarge.patient_id !== patient.id &&
        initialDischarge.patient_id !== admission.patient_id)
    ) {
      return null
    }
    return initialDischarge
  }, [initialDischarge, admission.id, admission.patient_id, patient.id])

  const isEditingFinalized = Boolean(
    ownedInitialDischarge?.id &&
      !ownedInitialDischarge.id.startsWith("draft-") &&
      admission.status === "DISCHARGED",
  )
  const draftStorageKey = `cliniqo_ipd_discharge_draft_${clinicId}_${patient.id}_${admission.id}`
  const clinicEmergencyDefaults = useMemo(
    () => loadDischargeClinicConfig(clinicId),
    [clinicId],
  )

  const [dischargeDate, setDischargeDate] = useState(() =>
    ownedInitialDischarge?.discharge_date
      ? getIndiaDateTimeLocalString(ownedInitialDischarge.discharge_date)
      : admission.discharged_at
        ? getIndiaDateTimeLocalString(admission.discharged_at)
        : getIndiaDateTimeLocalString(),
  )
  const [natureOfDischarge, setNatureOfDischarge] = useState(() => {
    const raw = ownedInitialDischarge?.nature_of_discharge || "Discharged"
    if (
      (NATURE_OF_DISCHARGE_OPTIONS as readonly string[]).includes(raw) ||
      !raw.trim()
    ) {
      return raw || "Discharged"
    }
    return "Other"
  })
  const [customNatureOther, setCustomNatureOther] = useState(() => {
    const raw = ownedInitialDischarge?.nature_of_discharge || ""
    return raw && !(NATURE_OF_DISCHARGE_OPTIONS as readonly string[]).includes(raw)
      ? raw
      : ""
  })
  const [dischargeStatus, setDischargeStatus] = useState(
    ownedInitialDischarge?.condition_at_discharge || "Improved",
  )

  // 1. Diagnosis
  const [finalDiagnosis, setFinalDiagnosis] = useState(
    ownedInitialDischarge?.final_diagnosis || admission.diagnosis || "",
  )
  const [provisionalDiagnosis, setProvisionalDiagnosis] = useState(
    ownedInitialDischarge?.provisional_diagnosis || "",
  )

  // 2. Chief Complaints (single multiline text entry)
  const [chiefComplaintsText, setChiefComplaintsText] = useState<string>(() => {
    if (ownedInitialDischarge?.chief_complaints_text) {
      return ownedInitialDischarge.chief_complaints_text
    }
    if (ownedInitialDischarge?.chief_complaints?.length) {
      return ownedInitialDischarge.chief_complaints.join("\n")
    }
    return admission.admission_reason?.trim() || ""
  })

  // 3. General / Local Examination (individual vitals inputs + multiline notes)
  const [vitals, setVitals] = useState<Vitals>(() => ({
    systolic: ownedInitialDischarge?.vitals?.systolic || "",
    diastolic: ownedInitialDischarge?.vitals?.diastolic || "",
    heartRate: ownedInitialDischarge?.vitals?.heart_rate || "",
    spo2: ownedInitialDischarge?.vitals?.spo2 || "",
    bsl: ownedInitialDischarge?.vitals?.bsl || "",
    temperature: ownedInitialDischarge?.vitals?.temperature || "",
    height: ownedInitialDischarge?.vitals?.height || "",
    weight: ownedInitialDischarge?.vitals?.weight || "",
  }))
  const [generalExamFindings, setGeneralExamFindings] = useState(
    ownedInitialDischarge?.general_examination_findings || "",
  )

  // 4. Systemic Examination
  const [systemicCvs, setSystemicCvs] = useState(
    ownedInitialDischarge?.systemic_cvs || "",
  )
  const [systemicCns, setSystemicCns] = useState(
    ownedInitialDischarge?.systemic_cns || "",
  )
  const [systemicRs, setSystemicRs] = useState(
    ownedInitialDischarge?.systemic_rs || "",
  )
  const [systemicPa, setSystemicPa] = useState(
    ownedInitialDischarge?.systemic_pa || "",
  )
  const [systemicOther, setSystemicOther] = useState(
    ownedInitialDischarge?.systemic_other ||
      ownedInitialDischarge?.systemic_examination ||
      "",
  )

  // 5 & 6. Investigations
  const [radiologicalInvestigations, setRadiologicalInvestigations] = useState<
    EditableInvestigation[]
  >(() =>
    ownedInitialDischarge?.radiological_investigations?.length
      ? ownedInitialDischarge.radiological_investigations.map((e) =>
          makeEditableInvestigation({ date: e.date, name: e.name, findings: "" }),
        )
      : [makeEditableInvestigation({ date: "", name: "", findings: "" })],
  )
  const [pathologicalInvestigations, setPathologicalInvestigations] = useState<
    EditableInvestigation[]
  >(() =>
    ownedInitialDischarge?.pathological_investigations?.length
      ? ownedInitialDischarge.pathological_investigations.map((e) =>
          makeEditableInvestigation(e),
        )
      : [makeEditableInvestigation()],
  )
  const [legacyInvestigationsNote, setLegacyInvestigationsNote] = useState(
    ownedInitialDischarge?.investigations || "",
  )

  // 7. Plan of Treatment (Type selection: Medical / Surgical / Both)
  const [treatmentPlanType, setTreatmentPlanType] = useState<
    "medical" | "surgical" | "both"
  >(() => {
    const hasMed = Boolean(ownedInitialDischarge?.treatment_plan_medical?.trim())
    const hasSurg = Boolean(
      ownedInitialDischarge?.treatment_plan_surgical?.trim(),
    )
    if (hasMed && hasSurg) return "both"
    if (hasSurg) return "surgical"
    return "medical"
  })
  const [planMedical, setPlanMedical] = useState(
    ownedInitialDischarge?.treatment_plan_medical || "",
  )
  const [planSurgical, setPlanSurgical] = useState(
    ownedInitialDischarge?.treatment_plan_surgical || "",
  )
  const [planOther, setPlanOther] = useState(
    ownedInitialDischarge?.treatment_plan_other ||
      ownedInitialDischarge?.further_plan ||
      "",
  )

  // 8. Course of Hospital
  const [courseOfHospital, setCourseOfHospital] = useState(
    ownedInitialDischarge?.course_of_hospital ||
      ownedInitialDischarge?.clinical_notes ||
      admission.clinical_notes ||
      "",
  )

  // 9. Treatment Given (Single text entry box for doctor to type)
  const [treatmentGivenText, setTreatmentGivenText] = useState<string>(() => {
    if (ownedInitialDischarge?.treatment_summary) {
      return ownedInitialDischarge.treatment_summary
    }
    if (ownedInitialDischarge?.treatment_given_medicines?.length) {
      return ownedInitialDischarge.treatment_given_medicines
        .map((m) =>
          [m.formulation, m.name, m.strength, m.dose, m.frequency, m.route, m.duration]
            .filter(Boolean)
            .join(" "),
        )
        .join("\n")
    }
    return ""
  })

  // 10. Discharge Advice / Follow-up (Structured Discharge Medications + legacy text fallback)
  const mapRecordMedsToEditor = (
    recs?: IpdDischargeMedicine[] | null,
  ): Medicine[] =>
    (recs || [])
      .filter((m) => m && m.name && m.name.trim())
      .map((m, idx) => ({
        id: idx + 1,
        formulation: m.formulation || "",
        name: m.name || "",
        strength: m.strength || "",
        dose: m.dose || "",
        frequency: m.frequency || "",
        duration: m.duration || "",
        food: m.food || "",
        directions: m.directions || "",
        route: m.route || "",
        activeIngredient: "",
      }))

  const [dischargeMedicines, setDischargeMedicines] = useState<Medicine[]>(() =>
    mapRecordMedsToEditor(ownedInitialDischarge?.discharge_medicines),
  )

  const [dischargeMedicinesText, setDischargeMedicinesText] = useState<string>(
    () => {
      if (ownedInitialDischarge?.discharge_medicines?.length) {
        return ""
      }
      if (ownedInitialDischarge?.discharge_medicines_text) {
        return ownedInitialDischarge.discharge_medicines_text
      }
      return ""
    },
  )
  const [dietInstructions, setDietInstructions] = useState(
    ownedInitialDischarge?.diet_instructions || "",
  )
  const [activityRestrictions, setActivityRestrictions] = useState(
    ownedInitialDischarge?.activity_restrictions || "",
  )
  const [followUpDate, setFollowUpDate] = useState(
    ownedInitialDischarge?.follow_up_date || "",
  )
  const [advice, setAdvice] = useState(
    ownedInitialDischarge?.discharge_instructions || "",
  )
  const [followUp, setFollowUp] = useState(
    ownedInitialDischarge?.follow_up_recommendations || "",
  )
  const [emergencyContactNumber, setEmergencyContactNumber] = useState(
    ownedInitialDischarge?.emergency_contact_number ??
      clinicEmergencyDefaults.emergencyContactNumber ??
      "",
  )
  const [emergencyWarningMessage, setEmergencyWarningMessage] = useState(
    ownedInitialDischarge?.emergency_warning_message ??
      clinicEmergencyDefaults.emergencyWarningMessage ??
      "",
  )

  // Authorised Signature metadata (Consultant Name and RMO Name)
  // The primary logged-in doctor account is automatically marked as RMO
  const [rmoName, setRmoName] = useState(
    ownedInitialDischarge?.rmo_name ||
      desktopSession?.doctor_name ||
      "",
  )
  const [consultantName, setConsultantName] = useState(
    ownedInitialDischarge?.consultant_name ||
      ownedInitialDischarge?.attending_doctor_name ||
      admission.attending_doctor_name ||
      "",
  )

  useEffect(() => {
    if (
      !ownedInitialDischarge &&
      admission.status !== "DISCHARGED" &&
      !admission.discharge_card_id &&
      admission.attending_doctor_name?.trim()
    ) {
      setConsultantName(admission.attending_doctor_name.trim())
    }
  }, [
    admission.id,
    admission.attending_doctor_name,
    admission.status,
    admission.discharge_card_id,
    ownedInitialDischarge,
  ])

  const [autoSaveStatus, setAutoSaveStatus] = useState<
    "idle" | "saving" | "saved"
  >("idle")
  const [draftSavedFlash, setDraftSavedFlash] = useState(false)
  const [isFinalizing, setIsFinalizing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draftLoadedRef = useRef(false)
  const finalizeRef = useRef<(shouldPrint?: boolean) => void>(() => {})
  const finalizeInFlightRef = useRef(false)
  const saveDraftRef = useRef<() => void>(() => {})

  const hydrateFromRecord = (rec: LocalIpdDischargeRecord) => {
    setDischargeDate(getIndiaDateTimeLocalString(rec.discharge_date))
    const rawNature = rec.nature_of_discharge || "Discharged"
    if ((NATURE_OF_DISCHARGE_OPTIONS as readonly string[]).includes(rawNature)) {
      setNatureOfDischarge(rawNature)
      setCustomNatureOther("")
    } else {
      setNatureOfDischarge("Other")
      setCustomNatureOther(rawNature)
    }
    setDischargeStatus(rec.condition_at_discharge || "Improved")
    setFinalDiagnosis(rec.final_diagnosis || "")
    setProvisionalDiagnosis(rec.provisional_diagnosis || "")

    if (rec.chief_complaints_text) {
      setChiefComplaintsText(rec.chief_complaints_text)
    } else if (rec.chief_complaints?.length) {
      setChiefComplaintsText(rec.chief_complaints.join("\n"))
    } else if (admission.admission_reason?.trim()) {
      setChiefComplaintsText(admission.admission_reason.trim())
    }

    if (rec.vitals) {
      setVitals({
        systolic: rec.vitals.systolic || "",
        diastolic: rec.vitals.diastolic || "",
        heartRate: rec.vitals.heart_rate || "",
        spo2: rec.vitals.spo2 || "",
        bsl: rec.vitals.bsl || "",
        temperature: rec.vitals.temperature || "",
        height: rec.vitals.height || "",
        weight: rec.vitals.weight || "",
      })
    }
    setGeneralExamFindings(rec.general_examination_findings || "")
    setSystemicCvs(rec.systemic_cvs || "")
    setSystemicCns(rec.systemic_cns || "")
    setSystemicRs(rec.systemic_rs || "")
    setSystemicPa(rec.systemic_pa || "")
    setSystemicOther(rec.systemic_other || rec.systemic_examination || "")

    setRadiologicalInvestigations(
      rec.radiological_investigations?.length
        ? rec.radiological_investigations.map((e) =>
            makeEditableInvestigation({ date: e.date, name: e.name, findings: "" }),
          )
        : [makeEditableInvestigation({ date: "", name: "", findings: "" })],
    )
    setPathologicalInvestigations(
      rec.pathological_investigations?.length
        ? rec.pathological_investigations.map((e) => makeEditableInvestigation(e))
        : [makeEditableInvestigation()],
    )
    setLegacyInvestigationsNote(rec.investigations || "")

    setPlanMedical(rec.treatment_plan_medical || "")
    setPlanSurgical(rec.treatment_plan_surgical || "")
    setPlanOther(rec.treatment_plan_other || rec.further_plan || "")
    const hasMed = Boolean(rec.treatment_plan_medical?.trim())
    const hasSurg = Boolean(rec.treatment_plan_surgical?.trim())
    if (hasMed && hasSurg) setTreatmentPlanType("both")
    else if (hasSurg) setTreatmentPlanType("surgical")
    else setTreatmentPlanType("medical")

    setCourseOfHospital(rec.course_of_hospital || rec.clinical_notes || "")

    if (rec.treatment_summary) {
      setTreatmentGivenText(rec.treatment_summary)
    } else if (rec.treatment_given_medicines?.length) {
      setTreatmentGivenText(
        rec.treatment_given_medicines
          .map((m) =>
            [m.formulation, m.name, m.strength, m.dose, m.frequency, m.route, m.duration]
              .filter(Boolean)
              .join(" "),
          )
          .join("\n"),
      )
    } else {
      setTreatmentGivenText("")
    }

    if (rec.discharge_medicines?.length) {
      setDischargeMedicines(mapRecordMedsToEditor(rec.discharge_medicines))
      setDischargeMedicinesText("")
    } else if (rec.discharge_medicines_text) {
      setDischargeMedicines([])
      setDischargeMedicinesText(rec.discharge_medicines_text)
    } else {
      setDischargeMedicines([])
      setDischargeMedicinesText("")
    }

    setDietInstructions(rec.diet_instructions || "")
    setActivityRestrictions(rec.activity_restrictions || "")
    setFollowUpDate(rec.follow_up_date || "")
    setAdvice(rec.discharge_instructions || "")
    setFollowUp(rec.follow_up_recommendations || "")
    setEmergencyContactNumber(
      rec.emergency_contact_number ||
        clinicEmergencyDefaults.emergencyContactNumber ||
        "",
    )
    setEmergencyWarningMessage(
      rec.emergency_warning_message ||
        clinicEmergencyDefaults.emergencyWarningMessage ||
        "",
    )
    setRmoName(rec.rmo_name || desktopSession?.doctor_name || "")
    setConsultantName(rec.consultant_name || rec.attending_doctor_name || "")
  }

  useEffect(() => {
    let active = true
    if (ownedInitialDischarge) {
      hydrateFromRecord(ownedInitialDischarge)
      draftLoadedRef.current = true
      return () => {
        active = false
      }
    }

    if (admission.status === "DISCHARGED" || admission.discharge_card_id) {
      getIpdDischargeCard(clinicId, admission.id)
        .then((rec) => {
          if (!active || !rec || rec.admission_id !== admission.id) return
          hydrateFromRecord(rec)
          draftLoadedRef.current = true
        })
        .catch(() => {})
      return () => {
        active = false
      }
    }

    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const raw = window.localStorage.getItem(draftStorageKey)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (
            parsed &&
            typeof parsed === "object" &&
            (!parsed.patientId || parsed.patientId === patient.id) &&
            (!parsed.admissionId || parsed.admissionId === admission.id)
          ) {
            if (parsed.dischargeDate) setDischargeDate(parsed.dischargeDate)
            if (typeof parsed.natureOfDischarge === "string")
              setNatureOfDischarge(parsed.natureOfDischarge)
            if (typeof parsed.customNatureOther === "string")
              setCustomNatureOther(parsed.customNatureOther)
            if (parsed.dischargeStatus) setDischargeStatus(parsed.dischargeStatus)
            if (typeof parsed.finalDiagnosis === "string")
              setFinalDiagnosis(parsed.finalDiagnosis)
            if (typeof parsed.provisionalDiagnosis === "string")
              setProvisionalDiagnosis(parsed.provisionalDiagnosis)
            if (typeof parsed.chiefComplaintsText === "string")
              setChiefComplaintsText(parsed.chiefComplaintsText)
            else if (Array.isArray(parsed.chiefComplaints))
              setChiefComplaintsText(parsed.chiefComplaints.join("\n"))
            if (parsed.vitals) setVitals((v) => ({ ...v, ...parsed.vitals }))
            if (typeof parsed.generalExamFindings === "string")
              setGeneralExamFindings(parsed.generalExamFindings)
            if (typeof parsed.systemicCvs === "string")
              setSystemicCvs(parsed.systemicCvs)
            if (typeof parsed.systemicCns === "string")
              setSystemicCns(parsed.systemicCns)
            if (typeof parsed.systemicRs === "string")
              setSystemicRs(parsed.systemicRs)
            if (typeof parsed.systemicPa === "string")
              setSystemicPa(parsed.systemicPa)
            if (typeof parsed.systemicOther === "string")
              setSystemicOther(parsed.systemicOther)
            if (Array.isArray(parsed.radiologicalInvestigations))
              setRadiologicalInvestigations(
                parsed.radiologicalInvestigations.map(
                  (e: Partial<IpdInvestigationEntry>) =>
                    makeEditableInvestigation({ date: e.date, name: e.name, findings: "" }),
                ),
              )
            if (Array.isArray(parsed.pathologicalInvestigations))
              setPathologicalInvestigations(
                parsed.pathologicalInvestigations.map(
                  (e: Partial<IpdInvestigationEntry>) =>
                    makeEditableInvestigation(e),
                ),
              )
            if (typeof parsed.legacyInvestigationsNote === "string")
              setLegacyInvestigationsNote(parsed.legacyInvestigationsNote)
            if (
              parsed.treatmentPlanType === "medical" ||
              parsed.treatmentPlanType === "surgical" ||
              parsed.treatmentPlanType === "both"
            ) {
              setTreatmentPlanType(parsed.treatmentPlanType)
            }
            if (typeof parsed.planMedical === "string")
              setPlanMedical(parsed.planMedical)
            if (typeof parsed.planSurgical === "string")
              setPlanSurgical(parsed.planSurgical)
            if (typeof parsed.planOther === "string") setPlanOther(parsed.planOther)
            if (typeof parsed.courseOfHospital === "string")
              setCourseOfHospital(parsed.courseOfHospital)
            if (typeof parsed.treatmentGivenText === "string")
              setTreatmentGivenText(parsed.treatmentGivenText)
            else if (typeof parsed.treatmentGivenNotes === "string")
              setTreatmentGivenText(parsed.treatmentGivenNotes)
            if (Array.isArray(parsed.dischargeMedicines))
              setDischargeMedicines(parsed.dischargeMedicines)
            if (typeof parsed.dischargeMedicinesText === "string")
              setDischargeMedicinesText(parsed.dischargeMedicinesText)
            if (typeof parsed.dietInstructions === "string")
              setDietInstructions(parsed.dietInstructions)
            if (typeof parsed.activityRestrictions === "string")
              setActivityRestrictions(parsed.activityRestrictions)
            if (typeof parsed.followUpDate === "string")
              setFollowUpDate(parsed.followUpDate)
            if (typeof parsed.advice === "string") setAdvice(parsed.advice)
            if (typeof parsed.followUp === "string") setFollowUp(parsed.followUp)
            if (typeof parsed.emergencyContactNumber === "string")
              setEmergencyContactNumber(parsed.emergencyContactNumber)
            if (typeof parsed.emergencyWarningMessage === "string")
              setEmergencyWarningMessage(parsed.emergencyWarningMessage)
            if (typeof parsed.rmoName === "string") setRmoName(parsed.rmoName)
            if (admission.attending_doctor_name?.trim()) {
              setConsultantName(admission.attending_doctor_name.trim())
            } else if (typeof parsed.consultantName === "string") {
              setConsultantName(parsed.consultantName)
            }
          }
        }
      }
    } catch {}

    resolveRegisteredDoctorProfile(desktopSession)
      .then((doc) => {
        if (!active) return
        setRmoName((curr) => curr.trim() || doc.name)
        setConsultantName(
          (curr) =>
            curr.trim() ||
            admission.attending_doctor_name?.trim() ||
            doc.coDoctorName ||
            doc.name,
        )
      })
      .catch(() => {})

    draftLoadedRef.current = true
    return () => {
      active = false
    }
  }, [admission.id, admission.status, admission.discharge_card_id, clinicId, patient.id, clinicEmergencyDefaults])

  const persistLocalDraft = (forceSave = false) => {
    if (
      (!forceSave && isEditingFinalized) ||
      typeof window === "undefined" ||
      !window.localStorage
    ) {
      return
    }
    setAutoSaveStatus("saving")
    try {
      window.localStorage.setItem(
        draftStorageKey,
        JSON.stringify({
          patientId: patient.id,
          admissionId: admission.id,
          dischargeDate,
          natureOfDischarge,
          customNatureOther,
          dischargeStatus,
          finalDiagnosis,
          provisionalDiagnosis,
          chiefComplaintsText,
          vitals,
          generalExamFindings,
          systemicCvs,
          systemicCns,
          systemicRs,
          systemicPa,
          systemicOther,
          radiologicalInvestigations,
          pathologicalInvestigations,
          legacyInvestigationsNote,
          treatmentPlanType,
          planMedical,
          planSurgical,
          planOther,
          courseOfHospital,
          treatmentGivenText,
          dischargeMedicines,
          dischargeMedicinesText,
          dietInstructions,
          activityRestrictions,
          followUpDate,
          advice,
          followUp,
          emergencyContactNumber,
          emergencyWarningMessage,
          rmoName,
          consultantName,
        }),
      )
      setAutoSaveStatus("saved")
    } catch {}
  }

  useEffect(() => {
    if (!draftLoadedRef.current || isEditingFinalized) return
    const timer = window.setTimeout(persistLocalDraft, 600)
    return () => window.clearTimeout(timer)
  }, [
    dischargeDate,
    natureOfDischarge,
    customNatureOther,
    dischargeStatus,
    finalDiagnosis,
    provisionalDiagnosis,
    chiefComplaintsText,
    vitals,
    generalExamFindings,
    systemicCvs,
    systemicCns,
    systemicRs,
    systemicPa,
    systemicOther,
    radiologicalInvestigations,
    pathologicalInvestigations,
    legacyInvestigationsNote,
    treatmentPlanType,
    planMedical,
    planSurgical,
    planOther,
    courseOfHospital,
    treatmentGivenText,
    dischargeMedicines,
    dischargeMedicinesText,
    dietInstructions,
    activityRestrictions,
    followUpDate,
    advice,
    followUp,
    emergencyContactNumber,
    emergencyWarningMessage,
    rmoName,
    consultantName,
  ])

  const cleanInvestigations = (
    list: EditableInvestigation[],
  ): IpdInvestigationEntry[] =>
    list
      .map((e) => ({
        date: e.date.trim(),
        name: e.name.trim(),
        findings: e.findings.trim(),
      }))
      .filter((e) => e.name.length > 0 || e.findings.length > 0)

  const buildStructuredSystemicText = () =>
    [
      systemicCvs.trim() ? `CVS - ${systemicCvs.trim()}` : "",
      systemicCns.trim() ? `CNS - ${systemicCns.trim()}` : "",
      systemicRs.trim() ? `RS - ${systemicRs.trim()}` : "",
      systemicPa.trim() ? `P/A - ${systemicPa.trim()}` : "",
      systemicOther.trim(),
    ]
      .filter(Boolean)
      .join("\n")

  const [dischargeDatePart, dischargeTimePart] = useMemo(() => {
    const raw = (dischargeDate || "").trim()
    const tIdx = raw.indexOf("T")
    if (tIdx >= 0) {
      return [raw.slice(0, tIdx), raw.slice(tIdx + 1, tIdx + 6)]
    }
    return [raw.slice(0, 10), ""]
  }, [dischargeDate])

  const effectiveNatureOfDischarge =
    natureOfDischarge === "Other"
      ? customNatureOther.trim() || "Other"
      : natureOfDischarge

  const buildPayload = () => {
    const cleanedRad = cleanInvestigations(radiologicalInvestigations)
    const cleanedPath = cleanInvestigations(pathologicalInvestigations)
    const systemicCombined = buildStructuredSystemicText()
    const complaintsList = chiefComplaintsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)

    const structuredDischargeMeds: IpdDischargeMedicine[] = dischargeMedicines
      .filter((m) => !isMedicineEmpty(m) && m.name.trim())
      .map((m) => ({
        name: m.name.trim(),
        formulation: (m.formulation || "").trim(),
        strength: (m.strength || "").trim(),
        dose: (m.dose || "").trim(),
        frequency: (m.frequency || "").trim(),
        duration: (m.duration || "").trim(),
        food: (m.food || "").trim(),
        directions: (m.directions || "").trim(),
        route: m.route?.trim() || null,
      }))

    return {
      clinic_id: clinicId,
      admission_id: admission.id,
      discharge_date: dischargeDate.trim(),
      final_diagnosis: finalDiagnosis.trim(),
      provisional_diagnosis: provisionalDiagnosis.trim() || null,
      treatment_summary: treatmentGivenText.trim(),
      procedures: [],
      discharge_medicines: structuredDischargeMeds,
      discharge_medicines_text:
        structuredDischargeMeds.length > 0
          ? null
          : dischargeMedicinesText.trim() || null,
      chief_complaints_text: chiefComplaintsText.trim() || null,
      discharge_instructions: advice.trim(),
      follow_up_recommendations: followUp.trim(),
      attending_doctor_name:
        consultantName.trim() || admission.attending_doctor_name,
      attending_doctor_qualification:
        admission.attending_doctor_qualification || null,
      attending_doctor_registration:
        admission.attending_doctor_registration || null,
      additional_doctors: admission.additional_doctors || [],
      condition_at_discharge: dischargeStatus.trim() || "Improved",
      clinical_notes: courseOfHospital.trim() || null,
      vitals: {
        systolic: vitals.systolic.trim(),
        diastolic: vitals.diastolic.trim(),
        heart_rate: vitals.heartRate.trim(),
        spo2: vitals.spo2.trim(),
        bsl: (vitals.bsl || "").trim(),
        temperature: vitals.temperature.trim(),
        height: vitals.height.trim(),
        weight: vitals.weight.trim(),
      },
      systemic_examination: systemicCombined || null,
      investigations: legacyInvestigationsNote.trim() || null,
      further_plan: planOther.trim() || null,
      rmo_name: rmoName.trim() || desktopSession?.doctor_name?.trim() || null,
      rmo_qualification: null,
      consultant_name: consultantName.trim() || admission.attending_doctor_name,
      consultant_qualification: null,
      consultant_registration: null,
      nature_of_discharge: effectiveNatureOfDischarge,
      secondary_diagnosis: null,
      associated_conditions: null,
      chief_complaints: complaintsList,
      general_examination_findings: generalExamFindings.trim() || null,
      systemic_cvs: systemicCvs.trim() || null,
      systemic_cns: systemicCns.trim() || null,
      systemic_rs: systemicRs.trim() || null,
      systemic_pa: systemicPa.trim() || null,
      systemic_other: systemicOther.trim() || null,
      radiological_investigations: cleanedRad,
      pathological_investigations: cleanedPath,
      treatment_plan_medical:
        treatmentPlanType === "medical" || treatmentPlanType === "both"
          ? planMedical.trim() || null
          : null,
      treatment_plan_surgical:
        treatmentPlanType === "surgical" || treatmentPlanType === "both"
          ? planSurgical.trim() || null
          : null,
      treatment_plan_other: planOther.trim() || null,
      course_of_hospital: courseOfHospital.trim() || null,
      treatment_given_medicines: [],
      diet_instructions: dietInstructions.trim() || null,
      activity_restrictions: activityRestrictions.trim() || null,
      wound_care: null,
      follow_up_date: followUpDate.trim() || null,
      emergency_contact_number: emergencyContactNumber.trim() || null,
      emergency_warning_message: emergencyWarningMessage.trim() || null,
      emergency_warning_signs: [],
    }
  }

  const handleSaveDraftClick = () => {
    persistLocalDraft(true)
    setDraftSavedFlash(true)
    window.setTimeout(() => setDraftSavedFlash(false), 2000)
  }

  const handleFinalize = async (shouldPrint = false) => {
    if (isFinalizing || finalizeInFlightRef.current) return
    if (!dischargeDate.trim()) {
      setError("Discharge date & time is required.")
      return
    }
    if (!finalDiagnosis.trim()) {
      setError("Primary diagnosis is required.")
      return
    }

    finalizeInFlightRef.current = true
    setError(null)
    setIsFinalizing(true)
    try {
      const payload = buildPayload()
      const record = isEditingFinalized
        ? await updateIpdDischargeCard(payload)
        : await dischargeIpdPatient(payload)

      try {
        window.localStorage?.removeItem(draftStorageKey)
      } catch {}

      await onFinalized(record, isEditingFinalized, shouldPrint)
    } catch (err: any) {
      setError(
        err?.message || "Failed to finalize discharge card. Please check details.",
      )
    } finally {
      finalizeInFlightRef.current = false
      setIsFinalizing(false)
    }
  }

  saveDraftRef.current = handleSaveDraftClick
  finalizeRef.current = handleFinalize

  useEffect(() => {
    if (typeof window === "undefined") return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase()
        if (key === "s") {
          e.preventDefault()
          saveDraftRef.current()
        } else if (key === "f" && !e.shiftKey) {
          e.preventDefault()
          finalizeRef.current(false)
        } else if (key === "p" && !e.shiftKey) {
          e.preventDefault()
          finalizeRef.current(true)
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  const publicPatientId = getPublicPatientId(patient)
  const allergyAnalysis = useMemo(
    () => analyzeAllergies(patient.allergies),
    [patient.allergies],
  )
  const resolvedSignatureSrc =
    typeof signatureImage === "string"
      ? signatureImage
      : signatureImage?.src || null

  return (
    <>
      <AppHeader
        title={isEditingFinalized ? "Edit Discharge Card" : "Discharge Card"}
        subtitle={`${patient.name} · UHID ${admission.uhid} · ${admission.admission_number} · Admitted ${formatDateTimeDDMMYYYY(admission.admission_date)}`}
      >
        <IconButton
          className="topbar-back"
          label={
            isEditingFinalized
              ? "Back to discharge preview"
              : "Back to patient profile"
          }
          onClick={() =>
            go(isEditingFinalized ? "discharge-preview" : "patient-profile")
          }
        >
          <ArrowLeft size={18} />
        </IconButton>

        {!isEditingFinalized && autoSaveStatus === "saving" && (
          <span
            className="autosave-status text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 px-2 py-1"
            role="status"
          >
            <Loader2 size={13} className="animate-spin" /> Saving...
          </span>
        )}
        {!isEditingFinalized && autoSaveStatus === "saved" && (
          <span
            className="autosave-status text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 px-2 py-1"
            role="status"
          >
            <SavedBookmarkIcon
              size={13}
              className="shrink-0 text-emerald-600 dark:text-emerald-400"
            />
            Draft saved
          </span>
        )}
        <Button
          type="button"
          variant="draft"
          onClick={handleSaveDraftClick}
          disabled={isFinalizing}
          title="Save Draft (Ctrl+S)"
          data-testid="header-save-discharge-draft-btn"
        >
          {draftSavedFlash ? "Draft Saved" : "Save Draft"}
        </Button>
        <Button
          type="button"
          variant={isEditingFinalized ? "update" : "success"}
          className="consultation-finalize-action"
          onClick={() => handleFinalize(false)}
          disabled={isFinalizing}
          loading={isFinalizing}
          title="Finalize & Generate (Ctrl+P to finalize & print)"
          data-testid="header-finalize-discharge-btn"
        >
          {isFinalizing
            ? "Generating..."
            : isEditingFinalized
              ? "Update Discharge Card"
              : "Finalize & Generate"}
        </Button>
      </AppHeader>

      <div className="consultation-shell" onBlurCapture={() => persistLocalDraft()}>
        {error && (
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
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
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

        <main className="consultation-main dsc-editor-main">
          {/* Patient & Admission Header Strip */}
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
                  publicPatientId,
                  `UHID ${admission.uhid}`,
                  `IPD ${admission.admission_number}`,
                  `Admitted ${formatDateTimeDDMMYYYY(admission.admission_date)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            {allergyAnalysis.hasGenuineAllergies && (
              <span className="patient-allergy danger">
                <AlertCircle size={15} /> Allergy: {allergyAnalysis.displayLabel}
              </span>
            )}
            {allergyAnalysis.isNoKnownAllergies && (
              <span className="patient-allergy safe">
                <Check size={14} /> No Known Allergies
              </span>
            )}
            <button type="button" onClick={() => go("patient-profile")}>
              View profile <ExternalLink size={14} />
            </button>
          </div>

          {/* Discharge Date/Time & Nature of Discharge Bar */}
          <section className="form-section">
            <div className="form-grid three">
              <Field label="Discharge Date & Time" required>
                <DateTimeField
                  dateAriaLabel="Discharge Date"
                  timeAriaLabel="Discharge Time"
                  required
                  dateValue={dischargeDatePart}
                  timeValue={dischargeTimePart}
                  onDateChange={(nextDate) => {
                    const timePart = dischargeTimePart || "00:00"
                    setDischargeDate(nextDate ? `${nextDate}T${timePart}` : "")
                  }}
                  onTimeChange={(nextTime) => {
                    const datePart =
                      dischargeDatePart ||
                      getIndiaDateTimeLocalString().slice(0, 10)
                    setDischargeDate(
                      nextTime ? `${datePart}T${nextTime}` : datePart,
                    )
                  }}
                />
              </Field>
              <Field label="Nature of Discharge" required>
                <SelectInput
                  aria-label="Nature of Discharge"
                  value={natureOfDischarge}
                  onChange={(e) => setNatureOfDischarge(e.target.value)}
                  style={{ height: "40px" }}
                >
                  {NATURE_OF_DISCHARGE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Condition at Discharge">
                <SelectInput
                  aria-label="Condition at Discharge"
                  value={dischargeStatus}
                  onChange={(e) => setDischargeStatus(e.target.value)}
                  style={{ height: "40px" }}
                >
                  {DISCHARGE_CONDITION_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              {natureOfDischarge === "Other" && (
                <Field label="Specify Nature of Discharge" className="full">
                  <TextInput
                    value={customNatureOther}
                    onChange={(e) => setCustomNatureOther(e.target.value)}
                    placeholder="Specify nature of discharge"
                  />
                </Field>
              )}
            </div>
          </section>

          {/* Row: 1. Chief Complaints (left) and 2. Diagnosis (right) */}
          <div className="dsc-two-col-row dsc-diagnosis-complaints-row">
            {/* 1. Chief Complaints on Admission (Single multiline text box) */}
            <ClinicalSection
              stepNumber={1}
              icon={ClipboardList}
              title="Chief Complaints"
            >
              <Field label="Complaints on Admission" className="full">
                <TextArea
                  name="chiefComplaints"
                  rows={3}
                  value={chiefComplaintsText}
                  onChange={(e) => setChiefComplaintsText(e.target.value)}
                  placeholder="Enter chief complaints on admission (press Enter for new lines)"
                />
              </Field>
            </ClinicalSection>

            {/* 2. Diagnosis */}
            <ClinicalSection
              stepNumber={2}
              icon={Stethoscope}
              title="Diagnosis"
            >
              <div className="form-grid full">
                <Field label="Provisional Diagnosis" className="full">
                  <TextArea
                    name="provisionalDiagnosis"
                    rows={3}
                    value={provisionalDiagnosis}
                    onChange={(e) => setProvisionalDiagnosis(e.target.value)}
                    placeholder="Enter provisional diagnosis"
                  />
                </Field>
                <Field label="Diagnosis" required className="full">
                  <TextArea
                    name="finalDiagnosis"
                    required
                    rows={3}
                    value={finalDiagnosis}
                    onChange={(e) => setFinalDiagnosis(e.target.value)}
                    placeholder="Enter diagnosis"
                  />
                </Field>
              </div>
            </ClinicalSection>
          </div>

          {/* 3. General / Local Examination */}
          <ClinicalSection
            stepNumber={3}
            icon={Activity}
            title="General / Local Examination"
          >
            <div className="dsc-list-stack">
              <div className="vitals-grid">
                <CompactField
                  id="discharge-vital-systolic"
                  label="BP"
                  suffix="mmHg"
                  placeholder="120"
                  secondaryPlaceholder="80"
                  value={vitals.systolic}
                  secondaryValue={vitals.diastolic}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, systolic: value }))
                  }
                  onSecondaryChange={(value) =>
                    setVitals((v) => ({ ...v, diastolic: value }))
                  }
                  wide
                />
                <CompactField
                  label="Pulse"
                  suffix="bpm"
                  placeholder="78"
                  value={vitals.heartRate}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, heartRate: value }))
                  }
                />
                <CompactField
                  label="SpO₂"
                  suffix="%"
                  placeholder="98"
                  value={vitals.spo2}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, spo2: value }))
                  }
                />
                <CompactField
                  label="BSL"
                  suffix="mg/dL"
                  placeholder="90"
                  value={vitals.bsl || ""}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, bsl: value }))
                  }
                />
                <CompactField
                  label="Temperature"
                  suffix="°F"
                  placeholder="98.6"
                  value={vitals.temperature}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, temperature: value }))
                  }
                  step="0.1"
                />
                <CompactField
                  label="Height"
                  suffix="cm"
                  placeholder="165"
                  value={vitals.height}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, height: value }))
                  }
                  step="0.1"
                />
                <CompactField
                  label="Weight"
                  suffix="kg"
                  placeholder="60"
                  value={vitals.weight}
                  onChange={(value) =>
                    setVitals((v) => ({ ...v, weight: value }))
                  }
                  step="0.1"
                />
              </div>
              <Field label="Other Examination Findings">
                <TextArea
                  rows={2}
                  value={generalExamFindings}
                  onChange={(e) => setGeneralExamFindings(e.target.value)}
                  placeholder="Pallor, icterus, edema, local examination findings, etc."
                />
              </Field>
            </div>
          </ClinicalSection>

          {/* 4. Systemic Examination */}
          <ClinicalSection
            stepNumber={4}
            icon={HeartPulse}
            title="Systemic Examination"
          >
            <div className="form-grid two">
              <Field label="CVS">
                <TextInput
                  value={systemicCvs}
                  onChange={(e) => setSystemicCvs(e.target.value)}
                  placeholder="e.g. S1 S2 heard, no murmur"
                />
              </Field>
              <Field label="CNS">
                <TextInput
                  value={systemicCns}
                  onChange={(e) => setSystemicCns(e.target.value)}
                  placeholder="e.g. Conscious, well oriented"
                />
              </Field>
              <Field label="RS">
                <TextInput
                  value={systemicRs}
                  onChange={(e) => setSystemicRs(e.target.value)}
                  placeholder="e.g. Clear / B/L air entry equal"
                />
              </Field>
              <Field label="P/A (Per Abdomen)">
                <TextInput
                  value={systemicPa}
                  onChange={(e) => setSystemicPa(e.target.value)}
                  placeholder="e.g. Soft, non-tender"
                />
              </Field>
              <Field label="Other Relevant Findings" className="full">
                <TextArea
                  rows={2}
                  value={systemicOther}
                  onChange={(e) => setSystemicOther(e.target.value)}
                  placeholder="Any additional systemic examination notes"
                />
              </Field>
            </div>
          </ClinicalSection>

          {/* 5. Radiological Investigations (Date + Name only) */}
          <ClinicalSection
            stepNumber={5}
            icon={ScanLine}
            title="Radiological Investigations"
          >
            <SimpleInvestigationList
              entries={radiologicalInvestigations}
              namePlaceholder="e.g. Chest X-Ray / USG Abdomen / HRCT"
              addLabel="Add Radiological Investigation"
              onAdd={() =>
                setRadiologicalInvestigations((prev) => [
                  ...prev,
                  makeEditableInvestigation({ date: "", name: "", findings: "" }),
                ])
              }
              onChange={(id, patch) =>
                setRadiologicalInvestigations((prev) =>
                  prev.map((e) => (e.id === id ? { ...e, ...patch } : e)),
                )
              }
              onRemove={(id) =>
                setRadiologicalInvestigations((prev) =>
                  prev.length > 1
                    ? prev.filter((e) => e.id !== id)
                    : [makeEditableInvestigation({ date: "", name: "", findings: "" })],
                )
              }
            />
          </ClinicalSection>

          {/* 6. Pathological Investigations (Date + Name only) */}
          <ClinicalSection
            stepNumber={6}
            icon={FlaskConical}
            title="Pathological Investigations"
          >
            <SimpleInvestigationList
              entries={pathologicalInvestigations}
              namePlaceholder="e.g. CBC / Serum Urea & Creat / ABG"
              addLabel="Add Pathological Investigation"
              onAdd={() =>
                setPathologicalInvestigations((prev) => [
                  ...prev,
                  makeEditableInvestigation({ date: "", name: "", findings: "" }),
                ])
              }
              onChange={(id, patch) =>
                setPathologicalInvestigations((prev) =>
                  prev.map((e) => (e.id === id ? { ...e, ...patch } : e)),
                )
              }
              onRemove={(id) =>
                setPathologicalInvestigations((prev) =>
                  prev.length > 1
                    ? prev.filter((e) => e.id !== id)
                    : [makeEditableInvestigation({ date: "", name: "", findings: "" })],
                )
              }
            />
            {legacyInvestigationsNote.trim() && (
              <div style={{ marginTop: "12px" }}>
                <Field label="Additional Investigation Notes">
                  <TextArea
                    rows={2}
                    value={legacyInvestigationsNote}
                    onChange={(e) =>
                      setLegacyInvestigationsNote(e.target.value)
                    }
                  />
                </Field>
              </div>
            )}
          </ClinicalSection>

          {/* 7. Plan of Treatment (Management type selection + text boxes) */}
          <ClinicalSection
            stepNumber={7}
            icon={FileText}
            title="Plan of Treatment"
          >
            <div className="dsc-list-stack">
              <div className="flex flex-wrap gap-3 items-center mb-1">
                <label className="dsc-plan-radio-label">
                  <input
                    type="radio"
                    name="treatmentPlanType"
                    value="medical"
                    checked={treatmentPlanType === "medical"}
                    onChange={() => setTreatmentPlanType("medical")}
                  />
                  <span>Medical Management</span>
                </label>
                <label className="dsc-plan-radio-label">
                  <input
                    type="radio"
                    name="treatmentPlanType"
                    value="surgical"
                    checked={treatmentPlanType === "surgical"}
                    onChange={() => setTreatmentPlanType("surgical")}
                  />
                  <span>Surgical Management</span>
                </label>
                <label className="dsc-plan-radio-label">
                  <input
                    type="radio"
                    name="treatmentPlanType"
                    value="both"
                    checked={treatmentPlanType === "both"}
                    onChange={() => setTreatmentPlanType("both")}
                  />
                  <span>Both (Medical & Surgical)</span>
                </label>
              </div>

              <div
                className={
                  treatmentPlanType === "both"
                    ? "form-grid three"
                    : "form-grid two"
                }
              >
                {(treatmentPlanType === "medical" ||
                  treatmentPlanType === "both") && (
                  <Field label="Medical Management">
                    <TextArea
                      rows={3}
                      value={planMedical}
                      onChange={(e) => setPlanMedical(e.target.value)}
                      placeholder="e.g. Conservative medical management"
                    />
                  </Field>
                )}
                {(treatmentPlanType === "surgical" ||
                  treatmentPlanType === "both") && (
                  <Field label="Surgical Management">
                    <TextArea
                      rows={3}
                      value={planSurgical}
                      onChange={(e) => setPlanSurgical(e.target.value)}
                      placeholder="Procedures / surgery performed (optional)"
                    />
                  </Field>
                )}
                <Field label="Other Treatment Plan">
                  <TextArea
                    rows={3}
                    value={planOther}
                    onChange={(e) => setPlanOther(e.target.value)}
                    placeholder="Oxygen/ventilatory support, physiotherapy, special care"
                  />
                </Field>
              </div>
            </div>
          </ClinicalSection>

          <div className="dsc-two-col-row">
            {/* 8. Course of Hospital */}
            <ClinicalSection
              stepNumber={8}
              icon={FileText}
              title="Course of Hospital"
            >
              <Field label="Clinical History & Hospital Course">
                <TextArea
                  name="courseOfHospital"
                  rows={4}
                  value={courseOfHospital}
                  onChange={(e) => setCourseOfHospital(e.target.value)}
                  placeholder="Clinical condition at admission, key clinical findings, inpatient treatment progression, response to treatment, and condition at discharge"
                />
              </Field>
            </ClinicalSection>

            {/* 9. Treatment Given (Single text entry box) */}
            <ClinicalSection
              stepNumber={9}
              icon={Pill}
              title="Treatment Given"
            >
              <Field label="Treatment Given" className="full">
                <TextArea
                  name="treatmentGiven"
                  rows={4}
                  value={treatmentGivenText}
                  onChange={(e) => setTreatmentGivenText(e.target.value)}
                  placeholder="Inpatient treatments, medications administered, IV fluids, procedures, etc."
                />
              </Field>
            </ClinicalSection>
          </div>

          {/* 10. Discharge Advice / Follow-up */}
          <ClinicalSection
            stepNumber={10}
            icon={CalendarDays}
            title="Discharge Advice / Follow-up"
          >
            <div className="dsc-list-stack">
              <div className="dsc-subblock dsc-meds-subsection">
                <h3 className="dsc-subblock-title dsc-meds-heading">
                  <span className="dsc-meds-icon">
                    <Pill size={16} />
                  </span>
                  Discharge Medications
                </h3>
                <MedicineListEditor
                  medicines={dischargeMedicines}
                  onChange={setDischargeMedicines}
                  clinicalLibrary={clinicalLibrary}
                  desktopSession={desktopSession}
                  idPrefix="dsc"
                  addButtonLabel="Add Medicine"
                  addButtonPlacement="top-left"
                  addButtonVariant="primary"
                  showBottomAddButton
                  bottomAddButtonVariant="secondary"
                  emptyText="No discharge medicines added yet."
                />
                {dischargeMedicines.length === 0 &&
                  dischargeMedicinesText.trim().length > 0 && (
                    <Field
                      label="Legacy Discharge Medications Note"
                      className="full"
                    >
                      <TextArea
                        name="dischargeMedicines"
                        rows={3}
                        value={dischargeMedicinesText}
                        onChange={(e) =>
                          setDischargeMedicinesText(e.target.value)
                        }
                        placeholder="Enter discharge medications..."
                      />
                    </Field>
                  )}
              </div>

              <div className="form-grid two">
                <Field label="Diet Instructions">
                  <TextInput
                    value={dietInstructions}
                    onChange={(e) => setDietInstructions(e.target.value)}
                    placeholder="e.g. Soft bland diet, adequate oral hydration"
                  />
                </Field>
                <Field label="Activity Restrictions">
                  <TextInput
                    value={activityRestrictions}
                    onChange={(e) => setActivityRestrictions(e.target.value)}
                    placeholder="e.g. Bed rest for 3 days, avoid heavy exertion"
                  />
                </Field>
                <Field label="Follow-up Date">
                  <TextInput
                    type="date"
                    value={followUpDate}
                    onChange={(e) => setFollowUpDate(e.target.value)}
                  />
                </Field>
                <Field label="Follow-up Instructions">
                  <TextArea
                    name="followUp"
                    rows={2}
                    value={followUp}
                    onChange={(e) => setFollowUp(e.target.value)}
                    placeholder="OPD follow-up schedule, department & review instructions"
                  />
                </Field>
                <Field label="General Discharge Advice" className="full">
                  <TextArea
                    name="advice"
                    rows={2}
                    value={advice}
                    onChange={(e) => setAdvice(e.target.value)}
                    placeholder="Additional discharge precautions & instructions"
                  />
                </Field>
              </div>

              {/* Emergency Warning */}
              <div className="dsc-subblock">
                <h3 className="dsc-subblock-title">
                  <ShieldAlert size={15} /> Emergency Warning Instructions
                </h3>
                <div className="form-grid two">
                  <Field label="Emergency Contact Number">
                    <TextInput
                      value={emergencyContactNumber}
                      onChange={(e) =>
                        setEmergencyContactNumber(e.target.value)
                      }
                      placeholder="Configured in Prescription Settings or enter here"
                    />
                  </Field>
                  <Field label="Emergency Instruction Message">
                    <TextInput
                      value={emergencyWarningMessage}
                      onChange={(e) =>
                        setEmergencyWarningMessage(e.target.value)
                      }
                      placeholder="If you notice any warning symptom, call immediately"
                    />
                  </Field>
                </div>
              </div>

              {/* Authorised Signatory */}
              <div className="dsc-subblock">
                <h3 className="dsc-subblock-title">Authorised Signatory</h3>
                <div className="form-grid two">
                  <Field label="Incharge Dr.">
                    <AttendingDoctorSelect
                      name="consultantName"
                      value={consultantName}
                      desktopSession={desktopSession}
                      onChange={(val) => setConsultantName(val)}
                      onSelectDoctor={(doc) => setConsultantName(doc.name)}
                      placeholder="Incharge Dr."
                    />
                  </Field>
                  <Field label="RMO (Resident Medical Officer)">
                    <TextInput
                      name="rmoName"
                      value={rmoName}
                      onChange={(e) => setRmoName(e.target.value)}
                      placeholder="Resident Medical Officer (RMO)"
                    />
                  </Field>
                  {resolvedSignatureSrc && (
                    <div className="flex items-end pb-1">
                      <img
                        src={resolvedSignatureSrc}
                        alt={`${consultantName || "Doctor"} signature`}
                        className="discharge-signature-img"
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </ClinicalSection>

          {/* Essential Bottom Actions */}
          <footer className="dsc-bottom-actions">
            <Button
              type="button"
              variant="draft"
              onClick={handleSaveDraftClick}
              title="Save Draft (Ctrl+S)"
              data-testid="save-discharge-draft-btn"
            >
              {draftSavedFlash ? "Draft Saved" : "Save Draft"}
            </Button>
            <Button
              type="button"
              variant={isEditingFinalized ? "update" : "success"}
              className="consultation-finalize-action"
              onClick={() => handleFinalize(false)}
              disabled={isFinalizing}
              loading={isFinalizing}
              title="Finalize & Generate (Ctrl+P to finalize & print)"
              data-testid="finalize-discharge-btn"
            >
              {isFinalizing
                ? "Generating..."
                : isEditingFinalized
                  ? "Update Discharge Card"
                  : "Finalize & Generate"}
            </Button>
          </footer>
        </main>
      </div>
    </>
  )
}

export default DischargePage
