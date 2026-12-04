import { useState, type FormEvent } from "react"
import { AlertCircle, CheckCircle2 } from "lucide-react"
import {
  dischargeIpdPatient,
  type LocalIpdAdmissionRecord,
  type LocalIpdDischargeRecord,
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
  SelectInput,
  TextArea,
  TextInput,
  DateTimeField,
} from "../common"
import { formatDoctorDisplayName } from "./ipdHelpers"

export interface DischargeModalProps {
  isOpen: boolean
  onClose: () => void
  patient: Patient
  clinicId: string
  admission: LocalIpdAdmissionRecord
  onDischarged: (discharge: LocalIpdDischargeRecord) => void
}

export function DischargeModal({
  isOpen,
  onClose,
  patient,
  clinicId,
  admission,
  onDischarged,
}: DischargeModalProps) {
  const [dischargeDate, setDischargeDate] = useState(() =>
    getIndiaDateTimeLocalString(),
  )
  const [conditionAtDischarge, setConditionAtDischarge] = useState("Improved")
  const [finalDiagnosis, setFinalDiagnosis] = useState(
    admission.diagnosis || "",
  )
  const [dischargeNotes, setDischargeNotes] = useState("")
  const [followUpRecommendations, setFollowUpRecommendations] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isOpen) return null

  const alreadyDischarged = admission.status === "DISCHARGED"

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving || alreadyDischarged) return

    if (!dischargeDate.trim()) {
      setError("Discharge Date & Time is required.")
      return
    }

    setError(null)
    setSaving(true)
    try {
      const record = await dischargeIpdPatient({
        clinic_id: clinicId,
        admission_id: admission.id,
        discharge_date: dischargeDate.trim(),
        final_diagnosis: finalDiagnosis.trim() || admission.diagnosis,
        treatment_summary:
          dischargeNotes.trim() ||
          `Completed inpatient treatment (${admission.admission_reason}).`,
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: dischargeNotes.trim(),
        follow_up_recommendations: followUpRecommendations.trim(),
        attending_doctor_name: admission.attending_doctor_name,
        attending_doctor_qualification:
          admission.attending_doctor_qualification || null,
        attending_doctor_registration:
          admission.attending_doctor_registration || null,
        condition_at_discharge: conditionAtDischarge.trim() || null,
      })
      onDischarged(record)
      onClose()
    } catch (err: any) {
      setError(
        err?.message || "Failed to confirm discharge. Please retry.",
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Confirm Discharge"
      description={`${admission.admission_number} · UHID ${admission.uhid}`}
      onClose={onClose}
      width="medium"
    >
      <div className="ipd-patient-identity-bar">
        <div>
          <strong>
            {patient.name} ({getPublicPatientId(patient)})
          </strong>
          <span>
            Admitted: {formatDateTimeDDMMYYYY(admission.admission_date)} ·{" "}
            {admission.department} · {admission.ward}
            {admission.bed ? ` · Bed ${admission.bed}` : ""} ·{" "}
            {formatDoctorDisplayName(admission.attending_doctor_name)}
          </span>
        </div>
        <div className="ipd-udi-chip">
          <span>UHID: {admission.uhid}</span>
        </div>
      </div>

      {alreadyDischarged && (
        <div className="ipd-error-banner" role="alert">
          <AlertCircle size={18} />
          <span>This admission has already been discharged.</span>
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
          <Field label="Discharge Date & Time" required>
            <DateTimeField
              dateAriaLabel="Discharge Date"
              timeAriaLabel="Discharge Time"
              required
              value={dischargeDate}
              onChange={(val) => setDischargeDate(val)}
              disabled={alreadyDischarged}
            />
          </Field>

          <Field label="Condition at Discharge">
            <SelectInput
              value={conditionAtDischarge}
              onChange={(e) => setConditionAtDischarge(e.target.value)}
              style={{ height: "40px" }}
              disabled={alreadyDischarged}
            >
              <option value="Improved">Improved</option>
              <option value="Recovered">Recovered</option>
              <option value="Stable">Stable</option>
              <option value="Referred">Referred</option>
              <option value="DAMA">Discharged Against Medical Advice</option>
            </SelectInput>
          </Field>

          <Field label="Final Diagnosis" className="full">
            <TextInput
              value={finalDiagnosis}
              onChange={(e) => setFinalDiagnosis(e.target.value)}
              placeholder="Confirmed diagnosis at discharge"
              disabled={alreadyDischarged}
            />
          </Field>

          <Field label="Discharge Summary & Instructions" className="full">
            <TextArea
              rows={3}
              value={dischargeNotes}
              onChange={(e) => setDischargeNotes(e.target.value)}
              placeholder="Clinical course summary, care advice, or precautions"
              disabled={alreadyDischarged}
            />
          </Field>

          <Field label="Follow-up Advice" className="full">
            <TextInput
              value={followUpRecommendations}
              onChange={(e) => setFollowUpRecommendations(e.target.value)}
              placeholder="Recommended follow-up visit"
              disabled={alreadyDischarged}
            />
          </Field>
        </div>

        <div className="modal-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="success"
            icon={CheckCircle2}
            loading={saving}
            disabled={saving || alreadyDischarged}
            data-testid="confirm-discharge-btn"
          >
            Confirm Discharge
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export default DischargeModal
