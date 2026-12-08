import { useEffect, useRef, useState, type FormEvent } from "react"
import { AlertCircle, BedDouble, ShieldCheck } from "lucide-react"
import {
  admitPatientToIpd,
  updateIpdAdmission,
  type DesktopSessionContext,
  type IpdAssignedDoctor,
  type IpdReferralType,
  type LocalIpdAdmissionRecord,
} from "../../desktop/desktop-bridge"
import {
  formatDateTimeDDMMYYYY,
  getIndiaDateTimeLocalString,
  getPublicPatientId,
  type Patient,
} from "../../types"
import {
  Button,
  Field,
  Modal,
  TextArea,
  TextInput,
  DateTimeField,
} from "../common"
import {
  isValidDoctorName,
  resolveRegisteredDoctorProfile,
} from "./ipdHelpers"
import { IpdDoctorsSelector } from "./AttendingDoctorSelect"

export interface IpdAdmissionModalProps {
  isOpen: boolean
  onClose: () => void
  patient: Patient
  clinicId: string
  desktopSession?: DesktopSessionContext | null
  existingActiveAdmission?: LocalIpdAdmissionRecord | null
  editingAdmission?: LocalIpdAdmissionRecord | null
  onSuccess: (admission: LocalIpdAdmissionRecord) => void
}

export function IpdAdmissionModal({
  isOpen,
  onClose,
  patient,
  clinicId,
  desktopSession,
  existingActiveAdmission,
  editingAdmission,
  onSuccess,
}: IpdAdmissionModalProps) {
  const isEditing = Boolean(editingAdmission)
  const [admissionDate, setAdmissionDate] = useState(() =>
    editingAdmission?.admission_date
      ? getIndiaDateTimeLocalString(editingAdmission.admission_date)
      : getIndiaDateTimeLocalString(),
  )
  const [admissionReason, setAdmissionReason] = useState(
    editingAdmission?.admission_reason || "",
  )
  const [diagnosis, setDiagnosis] = useState(editingAdmission?.diagnosis || "")
  const [attendingDoctorId, setAttendingDoctorId] = useState(
    editingAdmission?.attending_doctor_id || desktopSession?.doctor_id || "",
  )
  const [attendingDoctorName, setAttendingDoctorName] = useState(
    editingAdmission?.attending_doctor_name &&
      isValidDoctorName(editingAdmission.attending_doctor_name)
      ? editingAdmission.attending_doctor_name
      : isValidDoctorName(desktopSession?.doctor_name)
        ? desktopSession!.doctor_name.trim()
        : "",
  )
  const doctorEditedRef = useRef(false)
  const [attendingDoctorQualification, setAttendingDoctorQualification] =
    useState(editingAdmission?.attending_doctor_qualification || "")
  const [attendingDoctorRegistration, setAttendingDoctorRegistration] =
    useState(editingAdmission?.attending_doctor_registration || "")
  const [additionalDoctors, setAdditionalDoctors] = useState<
    IpdAssignedDoctor[]
  >(editingAdmission?.additional_doctors || [])
  const [department, setDepartment] = useState(
    editingAdmission?.department || "General Medicine",
  )
  const [ward, setWard] = useState(editingAdmission?.ward || "General Ward")
  const [room, setRoom] = useState(editingAdmission?.room || "")
  const [bed, setBed] = useState(editingAdmission?.bed || "")
  const [clinicalNotes, setClinicalNotes] = useState(
    editingAdmission?.clinical_notes || "",
  )
  const [referralType, setReferralType] = useState<IpdReferralType>(() =>
    editingAdmission?.referral_type === "REF" &&
    Boolean(editingAdmission?.referred_doctor_name?.trim())
      ? "REF"
      : "SELF",
  )
  const [referredDoctorName, setReferredDoctorName] = useState(
    editingAdmission?.referred_doctor_name || "",
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isOpen) return
    if (editingAdmission) {
      setReferralType(
        editingAdmission.referral_type === "REF" &&
          Boolean(editingAdmission.referred_doctor_name?.trim())
          ? "REF"
          : "SELF",
      )
      setReferredDoctorName(editingAdmission.referred_doctor_name || "")
    } else {
      setReferralType("SELF")
      setReferredDoctorName("")
    }
  }, [
    isOpen,
    editingAdmission?.id,
    editingAdmission?.referral_type,
    editingAdmission?.referred_doctor_name,
  ])

  useEffect(() => {
    if (!isOpen || isEditing) return
    let active = true
    resolveRegisteredDoctorProfile(desktopSession)
      .then((doc) => {
        if (!active) return
        if (doc.name && !doctorEditedRef.current) {
          setAttendingDoctorName(doc.name)
        }
        if (doc.qualification && !attendingDoctorQualification.trim()) {
          setAttendingDoctorQualification(doc.qualification)
        }
        if (doc.registrationNumber && !attendingDoctorRegistration.trim()) {
          setAttendingDoctorRegistration(doc.registrationNumber)
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [isOpen, isEditing, desktopSession?.doctor_id, desktopSession?.doctor_name])

  if (!isOpen) return null

  const blockedByActive = !isEditing && Boolean(existingActiveAdmission)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (blockedByActive || saving) return

    if (!isValidDoctorName(attendingDoctorName)) {
      setError(
        "Please enter a valid Attending Doctor name (placeholders like 'na' are not allowed).",
      )
      return
    }

    if (referralType === "REF" && !referredDoctorName.trim()) {
      setError("Please enter the Referred Doctor (Ref. Dr.) name.")
      return
    }

    if (
      !admissionDate.trim() ||
      !admissionReason.trim() ||
      !diagnosis.trim() ||
      !department.trim() ||
      !ward.trim() ||
      !bed.trim()
    ) {
      setError("Please fill all required IPD admission details.")
      return
    }

    setError(null)
    setSaving(true)
    try {
      let result: LocalIpdAdmissionRecord
      if (isEditing && editingAdmission) {
        result = await updateIpdAdmission({
          clinic_id: clinicId,
          admission_id: editingAdmission.id,
          admission_reason: admissionReason.trim(),
          diagnosis: diagnosis.trim(),
          attending_doctor_id: attendingDoctorId || null,
          attending_doctor_name: attendingDoctorName.trim(),
          attending_doctor_qualification:
            attendingDoctorQualification.trim() || null,
          attending_doctor_registration:
            attendingDoctorRegistration.trim() || null,
          additional_doctors: additionalDoctors,
          department: department.trim(),
          ward: ward.trim(),
          room: room.trim(),
          bed: bed.trim(),
          clinical_notes: clinicalNotes.trim() || null,
          referral_type: referralType,
          referred_doctor_name:
            referralType === "REF" ? referredDoctorName.trim() : null,
        })
        if (result.status !== "DISCHARGED") {
          try {
            if (typeof window !== "undefined" && window.localStorage) {
              const draftKey = `cliniqo_ipd_discharge_draft_${clinicId}_${patient.id}_${result.id}`
              const rawDraft = window.localStorage.getItem(draftKey)
              if (rawDraft) {
                const parsed = JSON.parse(rawDraft)
                if (
                  parsed &&
                  typeof parsed === "object" &&
                  (!parsed.patientId || parsed.patientId === patient.id) &&
                  (!parsed.admissionId || parsed.admissionId === result.id)
                ) {
                  parsed.consultantName = result.attending_doctor_name
                  window.localStorage.setItem(draftKey, JSON.stringify(parsed))
                }
              }
            }
          } catch {}
        }
      } else {
        result = await admitPatientToIpd({
          clinic_id: clinicId,
          patient_id: patient.id,
          admission_date: admissionDate.trim(),
          admission_reason: admissionReason.trim(),
          diagnosis: diagnosis.trim(),
          attending_doctor_id: attendingDoctorId || null,
          attending_doctor_name: attendingDoctorName.trim(),
          attending_doctor_qualification:
            attendingDoctorQualification.trim() || null,
          attending_doctor_registration:
            attendingDoctorRegistration.trim() || null,
          additional_doctors: additionalDoctors,
          department: department.trim(),
          ward: ward.trim(),
          room: room.trim(),
          bed: bed.trim(),
          clinical_notes: clinicalNotes.trim() || null,
          referral_type: referralType,
          referred_doctor_name:
            referralType === "REF" ? referredDoctorName.trim() : null,
        })
      }
      onSuccess(result)
      onClose()
    } catch (err: any) {
      setError(
        err?.message ||
          "Unable to save IPD admission. Please check details and try again.",
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={isEditing ? "Update IPD Admission Details" : "Admit Patient to IPD"}
      description={
        isEditing && editingAdmission
          ? `Admission ${editingAdmission.admission_number} · UHID ${editingAdmission.uhid}`
          : undefined
      }
      onClose={onClose}
      width="large"
    >
      <div className="ipd-patient-identity-bar">
        <div>
          <strong>{patient.name}</strong>
          <span>
            Patient ID: {getPublicPatientId(patient)} · {patient.phone || "No phone"}
          </span>
        </div>
        {patient.uhid && (
          <div className="ipd-udi-chip">
            <ShieldCheck size={14} />
            <span>UHID: {patient.uhid}</span>
          </div>
        )}
      </div>

      {blockedByActive && existingActiveAdmission && (
        <div className="ipd-error-banner" role="alert">
          <AlertCircle size={18} />
          <div>
            <strong>Active Admission Already Exists</strong>
            <p>
              This patient is currently Under Treatment under{" "}
              <strong>{existingActiveAdmission.admission_number}</strong> (
              {existingActiveAdmission.ward}
              {existingActiveAdmission.bed
                ? `, Bed ${existingActiveAdmission.bed}`
                : ""}
              , {formatDateTimeDDMMYYYY(existingActiveAdmission.admission_date)}).
              Discharge the active admission before starting a new admission.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="ipd-error-banner" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="ipd-modal-form">
        <div className="form-grid two">
          <Field label="Admission Date & Time" required>
            <DateTimeField
              dateAriaLabel="Admission Date"
              timeAriaLabel="Admission Time"
              required
              value={admissionDate}
              onChange={(val) => setAdmissionDate(val)}
              disabled={blockedByActive || isEditing}
            />
          </Field>

          <Field label="Department" required>
            <TextInput
              required
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              placeholder="General Medicine, Surgery, Orthopedics..."
              disabled={blockedByActive}
            />
          </Field>

          <div className="full ipd-location-row">
            <Field label="Room">
              <TextInput
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                placeholder="Room number"
                disabled={blockedByActive}
              />
            </Field>

            <Field label="Bed" required>
              <TextInput
                required
                value={bed}
                onChange={(e) => setBed(e.target.value)}
                placeholder="Bed number"
                disabled={blockedByActive}
              />
            </Field>

            <Field label="Ward" required>
              <TextInput
                required
                value={ward}
                onChange={(e) => setWard(e.target.value)}
                placeholder="General Ward, ICU, Private..."
                disabled={blockedByActive}
              />
            </Field>
          </div>

          <div
            className="full flex items-center gap-6"
            role="radiogroup"
            aria-label="IPD Admission Type"
          >
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="radio"
                name="ipdModalReferralType"
                value="SELF"
                checked={referralType === "SELF"}
                onChange={() => setReferralType("SELF")}
                disabled={blockedByActive}
                className="h-4 w-4 accent-teal-600 cursor-pointer"
              />
              <span>Self</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="radio"
                name="ipdModalReferralType"
                value="REF"
                checked={referralType === "REF"}
                onChange={() => setReferralType("REF")}
                disabled={blockedByActive}
                className="h-4 w-4 accent-teal-600 cursor-pointer"
              />
              <span>Ref</span>
            </label>
          </div>

          <div
            className={
              referralType === "REF"
                ? "full grid grid-cols-1 sm:grid-cols-2 gap-3 items-start"
                : "full"
            }
          >
            <Field label="Incharge Dr." required>
              <IpdDoctorsSelector
                primaryDoctorName={attendingDoctorName}
                desktopSession={desktopSession}
                disabled={blockedByActive}
                onPrimaryDoctorChange={(val) => {
                  doctorEditedRef.current = true
                  setAttendingDoctorName(val)
                }}
                onSelectPrimaryDoctor={(doc) => {
                  doctorEditedRef.current = true
                  setAttendingDoctorId(doc.id || "")
                  setAttendingDoctorName(doc.name)
                  setAttendingDoctorQualification(doc.qualification || "")
                  setAttendingDoctorRegistration(doc.registrationNumber || "")
                }}
                additionalDoctors={additionalDoctors}
                onAdditionalDoctorsChange={setAdditionalDoctors}
              />
            </Field>

            {referralType === "REF" && (
              <Field label="Ref. Dr." required>
                <TextInput
                  name="referredDoctorName"
                  required
                  value={referredDoctorName}
                  onChange={(e) => setReferredDoctorName(e.target.value)}
                  placeholder="Enter referred doctor name"
                  disabled={blockedByActive}
                />
              </Field>
            )}
          </div>

          <Field label="Complaints on Admission" required className="full">
            <TextInput
              required
              value={admissionReason}
              onChange={(e) => setAdmissionReason(e.target.value)}
              placeholder="Enter patient's complaints at the time of admission"
              disabled={blockedByActive}
            />
          </Field>

          <Field label="Diagnosis" required className="full">
            <TextInput
              required
              value={diagnosis}
              onChange={(e) => setDiagnosis(e.target.value)}
              placeholder="Provisional or primary diagnosis"
              disabled={blockedByActive}
            />
          </Field>

          <Field label="Admission Notes" className="full">
            <TextArea
              rows={2}
              value={clinicalNotes}
              onChange={(e) => setClinicalNotes(e.target.value)}
              placeholder="Initial vitals, precautions, or inpatient care instructions"
              disabled={blockedByActive}
            />
          </Field>
        </div>

        <div className="modal-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="admission"
            icon={BedDouble}
            disabled={blockedByActive || saving}
            loading={saving}
          >
            {isEditing ? "Save admission updates" : "Confirm IPD Admission"}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export default IpdAdmissionModal
