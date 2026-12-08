import { Button, IpdStatusPill, StatusPill } from "../common"
import { cn } from "../../utils/cn"
import { analyzeAllergies } from "../../utils/allergy"
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatIndiaDateTime,
  formatPatientVisitDateTime,
  formatPatientAge,
  formatPatientGender,
  getPublicPatientId,
  type Page,
  type Patient,
} from "../../types"
import type {
  DesktopSessionContext,
  LocalConsultationRecord,
  LocalIpdAdmissionRecord,
  LocalPrescriptionRecord,
} from "../../desktop/desktop-bridge"
import {
  buildInchargeDoctorEntries,
  extractConsultationAttendingDoctor,
  formatDoctorDisplayName,
  formatIpdStatusLabel,
  getPatientCareStatusMeta,
  isValidDoctorName,
  resolvePatientAttendingDoctor,
} from "./ipdHelpers"

function renderAdmissionDoctorFields(admission: LocalIpdAdmissionRecord) {
  const entries = buildInchargeDoctorEntries(
    admission.attending_doctor_name,
    admission.additional_doctors,
  )
  const referredName =
    admission.referral_type === "REF" && admission.referred_doctor_name?.trim()
      ? formatDoctorDisplayName(admission.referred_doctor_name)
      : ""
  if (referredName) {
    entries.splice(entries.length > 0 ? 1 : 0, 0, {
      heading: "Referred Dr.",
      name: referredName,
    })
  }
  if (entries.length === 0) return null
  return (
    <div
      className="ipd-incharge-doctors-group"
      data-testid="ipd-incharge-doctors-group"
    >
      {entries.map((entry) => (
        <div
          className="ipd-incharge-doctor-item"
          key={`${entry.heading}-${entry.name}`}
        >
          <dt>{entry.heading}</dt>
          <dd>{entry.name}</dd>
        </div>
      ))}
    </div>
  )
}
import {
  BedDouble,
  CheckCircle2,
  ClipboardList,
  FileText,
  Stethoscope,
  ChevronRight,
  Plus,
} from "lucide-react"

export function OverviewTab({
  go,
  patient,
  hasHistory,
  consultations = [],
  prescriptions = [],
  ipdAdmissions = [],
  onEditPatient,
  onStartConsultation,
  onResumeConsultation,
  onViewPrescription,
  onAdmitToIpd,
  onEditIpdAdmission,
  onOpenDischargeModal,
  onViewDischargeSummary,
}: {
  go: (page: Page) => void
  patient: Patient
  hasHistory: boolean
  consultations?: LocalConsultationRecord[]
  prescriptions?: LocalPrescriptionRecord[]
  ipdAdmissions?: LocalIpdAdmissionRecord[]
  onEditPatient?: (patient: Patient) => void
  onStartConsultation?: (patient: Patient) => void
  onResumeConsultation?: (
    patient: Patient,
    draft: LocalConsultationRecord,
  ) => void
  onViewPrescription?: (rx: LocalPrescriptionRecord) => void
  onAdmitToIpd?: () => void
  onEditIpdAdmission?: (admission: LocalIpdAdmissionRecord) => void
  onOpenDischargeModal?: (admission: LocalIpdAdmissionRecord) => void
  onViewDischargeSummary?: (admission: LocalIpdAdmissionRecord) => void
}) {
  const statusMeta = getPatientCareStatusMeta(patient, ipdAdmissions)
  const latestAdmission = ipdAdmissions[0] || null
  const effectiveUhid = patient.uhid || latestAdmission?.uhid
  const effectiveAttendingDoctor = resolvePatientAttendingDoctor(
    patient,
    consultations,
    ipdAdmissions,
  )

  return (
    <div className="profile-grid">
      <section className="panel detail-panel">
        <div className="panel-head">
          <div>
            <h2>Patient details</h2>
          </div>
          <button
            className="text-btn"
            onClick={() =>
              onEditPatient ? onEditPatient(patient) : go("patient-form")
            }
          >
            Edit
          </button>
        </div>
        <dl className="details-list">
          <div>
            <dt>Age</dt>
            <dd>{formatPatientAge(patient.age, "years", patient.ageMonths)}</dd>
          </div>
          <div>
            <dt>Gender</dt>
            <dd>{formatPatientGender(patient.gender)}</dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{patient.phone}</dd>
          </div>
          <div>
            <dt>Patient ID</dt>
            <dd>{getPublicPatientId(patient)}</dd>
          </div>
          {effectiveUhid && (
            <div>
              <dt>Permanent UHID</dt>
              <dd className="mono-id">{effectiveUhid}</dd>
            </div>
          )}
          {effectiveAttendingDoctor && (
            <div>
              <dt>Incharge Dr.</dt>
              <dd>{effectiveAttendingDoctor}</dd>
            </div>
          )}
          <div>
            <dt>Department</dt>
            <dd>
              <StatusPill tone={statusMeta.isIpdPatient ? "info" : "neutral"}>
                {statusMeta.department}
              </StatusPill>
            </dd>
          </div>
          <div>
            <dt>Patient status</dt>
            <dd>
              <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
            </dd>
          </div>
          {patient.registeredAt && (
            <div>
              <dt>Registered</dt>
              <dd>{formatIndiaDateTime(patient.registeredAt)}</dd>
            </div>
          )}
          {patient.dateOfBirth && (
            <div>
              <dt>Date of birth</dt>
              <dd>{formatDateDDMMYYYY(patient.dateOfBirth)}</dd>
            </div>
          )}
          {patient.alternatePhone && (
            <div>
              <dt>Alternate Phone</dt>
              <dd>{patient.alternatePhone}</dd>
            </div>
          )}
          {patient.address && (
            <div className="wide">
              <dt>Address</dt>
              <dd>{patient.address}</dd>
            </div>
          )}
          <div className="wide">
            <dt>Consultation status</dt>
            <dd>
              {consultations.length > 0
                ? `Last visit: ${formatPatientVisitDateTime(consultations[0].consultation_date || consultations[0].updated_at) || "Recorded"}`
                : `Last visit: ${formatPatientVisitDateTime(patient.lastVisit || patient.registeredAt || patient.createdAt)}`}
            </dd>
          </div>
        </dl>
      </section>
      <section className="panel detail-panel">
        <div className="panel-head">
          <div>
            <h2>Clinical background</h2>
          </div>
        </div>
        <div className="clinical-item">
          <span>Known allergies</span>
          {(() => {
            const allergyAnalysis = analyzeAllergies(patient.allergies)
            return (
              <strong className={allergyAnalysis.hasGenuineAllergies ? "danger-text" : ""}>
                {allergyAnalysis.displayLabel}
              </strong>
            )
          })()}
        </div>
        <div className="clinical-item">
          <span>Medical conditions</span>
          <strong>{patient.conditions.join(", ") || "None recorded"}</strong>
        </div>
        <div className="clinical-item">
          <span>Current medicines</span>
          <strong>
            {prescriptions.length > 0
              ? `${prescriptions.length} active ${prescriptions.length === 1 ? "prescription" : "prescriptions"
              }`
              : "None recorded"}
          </strong>
        </div>
        <div className="clinical-item">
          <span>Family history</span>
          <strong>No significant history recorded</strong>
        </div>
      </section>
      {latestAdmission && (
        <section
          className="panel detail-panel ipd-overview-panel wide"
          data-testid="active-ipd-overview-card"
        >
          <div className="panel-head">
            <div>
              <h2>
                {latestAdmission.status === "DISCHARGED"
                  ? "IPD Admission Summary"
                  : "Active IPD Admission"}
              </h2>
              <p>
                Admission ID: {latestAdmission.admission_number} · Permanent UHID:{" "}
                {latestAdmission.uhid}
              </p>
            </div>
            <div className="patient-id-pill-row">
              <IpdStatusPill
                variant={
                  latestAdmission.status === "DISCHARGED"
                    ? "discharged"
                    : "admitted"
                }
              />
            </div>
          </div>
          <dl className="details-list">
            <div>
              <dt>Current Admission ID</dt>
              <dd className="mono-id">{latestAdmission.admission_number}</dd>
            </div>
            <div>
              <dt>Permanent UHID</dt>
              <dd className="mono-id">{latestAdmission.uhid}</dd>
            </div>
            <div>
              <dt>Admission Date & Time</dt>
              <dd>{formatDateTimeDDMMYYYY(latestAdmission.admission_date)}</dd>
            </div>
            <div>
              <dt>Department / Ward</dt>
              <dd>
                {[latestAdmission.department, latestAdmission.ward]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </dd>
            </div>
            <div>
              <dt>Room & Bed</dt>
              <dd>
                {[
                  latestAdmission.room ? `Room ${latestAdmission.room}` : "",
                  latestAdmission.bed ? `Bed ${latestAdmission.bed}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"}
              </dd>
            </div>
            {renderAdmissionDoctorFields(latestAdmission)}
            {latestAdmission.discharged_at && (
              <div>
                <dt>Discharged Date</dt>
                <dd>{formatDateTimeDDMMYYYY(latestAdmission.discharged_at)}</dd>
              </div>
            )}
            <div className="wide">
              <dt>Admission Diagnosis</dt>
              <dd>
                {latestAdmission.diagnosis}
                {latestAdmission.admission_reason
                  ? ` — ${latestAdmission.admission_reason}`
                  : ""}
              </dd>
            </div>
          </dl>
          <div className="ipd-admission-card-actions">
            {(latestAdmission.status === "ADMITTED" ||
              latestAdmission.status === "UNDER_TREATMENT") &&
              onEditIpdAdmission && (
                <Button
                  size="sm"
                  variant="admission"
                  onClick={() => onEditIpdAdmission(latestAdmission)}
                >
                  Update Admission
                </Button>
              )}
            {(latestAdmission.status === "ADMITTED" ||
              latestAdmission.status === "UNDER_TREATMENT") &&
              onOpenDischargeModal && (
                <Button
                  size="sm"
                  variant="success"
                  icon={CheckCircle2}
                  onClick={() => onOpenDischargeModal(latestAdmission)}
                >
                  Discharge
                </Button>
              )}
            {latestAdmission.status === "DISCHARGED" &&
              onViewDischargeSummary && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={FileText}
                  onClick={() => onViewDischargeSummary(latestAdmission)}
                >
                  View / Print Discharge
                </Button>
              )}
            {latestAdmission.status === "DISCHARGED" && onAdmitToIpd && (
              <Button
                size="sm"
                variant="admission"
                icon={BedDouble}
                onClick={onAdmitToIpd}
              >
                Admit to IPD
              </Button>
            )}
          </div>
        </section>
      )}
      <section className="panel timeline-panel">
        <div className="panel-head">
          <div>
            <h2>Recent clinical activity</h2>
          </div>
          <button
            className="text-btn"
            onClick={() =>
              onStartConsultation
                ? onStartConsultation(patient)
                : go("consultation")
            }
          >
            New consultation
          </button>
        </div>
        {consultations.length > 0 ? (
          consultations.slice(0, 3).map((entry) => {
            const isDraft = entry.status === "DRAFT"
            const dateStr =
              formatDateTimeDDMMYYYY(entry.consultation_date || entry.updated_at, true) ||
              "Recorded"
            const entryDoctor =
              extractConsultationAttendingDoctor(entry) || effectiveAttendingDoctor
            const summaryText =
              entry.diagnosis ||
              entry.chief_complaint ||
              "Clinical notes recorded"
            return (
              <div className="timeline-row" key={entry.id}>
                <span className={cn("timeline-icon", isDraft && "draft")}>
                  <FileText size={17} />
                </span>
                <div>
                  <strong>
                    {isDraft ? "Consultation draft" : "Consultation finalized"}
                  </strong>
                  <p>
                    {entryDoctor
                      ? `${summaryText} · ${entryDoctor}`
                      : summaryText}
                  </p>
                </div>
                <time>{dateStr}</time>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (isDraft) {
                      if (onResumeConsultation) {
                        onResumeConsultation(patient, entry)
                      } else {
                        go("consultation")
                      }
                      return
                    }
                    const linkedRx =
                      prescriptions.find(
                        (r) =>
                          (r.consultation_id === entry.id ||
                            (entry.server_id &&
                              r.consultation_id === entry.server_id)) &&
                          r.status === "ACTIVE",
                      ) ||
                      prescriptions.find(
                        (r) =>
                          r.consultation_id === entry.id ||
                          (entry.server_id &&
                            r.consultation_id === entry.server_id),
                      )
                    if (linkedRx && onViewPrescription) {
                      onViewPrescription(linkedRx)
                    } else {
                      go("preview")
                    }
                  }}
                >
                  {isDraft ? "Resume" : "Review"}
                </Button>
              </div>
            )
          })
        ) : (
          <div className="empty-state compact">
            <ClipboardList size={25} />
            <h2>No clinical activity yet</h2>
            <p>Start the first consultation when the patient is ready.</p>
            <Button
              icon={Stethoscope}
              onClick={() =>
                onStartConsultation
                  ? onStartConsultation(patient)
                  : go("consultation")
              }
            >
              Start consultation
            </Button>
          </div>
        )}
      </section>
    </div>
  )
}

export function HistoryTab({ patient }: { patient: Patient }) {
  const hasConditions = patient.conditions && patient.conditions.length > 0
  return (
    <section className="panel history-layout">
      <div className="history-block">
        <h2>Medical history</h2>
        {hasConditions ? (
          <div className="flex flex-wrap gap-2 mt-2">
            {patient.conditions.map((condition, idx) => (
              <span
                key={idx}
                className="px-3 py-1.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 text-sm font-medium border border-slate-200 dark:border-slate-700"
              >
                {condition}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-slate-500 text-sm mt-2">
            No medical history recorded for this patient.
          </p>
        )}
      </div>
    </section>
  )
}

export function ConsultationsTab({
  go,
  patient,
  hasHistory,
  consultations = [],
  prescriptions = [],
  loading = false,
  desktopSession,
  onStartConsultation,
  onResumeConsultation,
  onViewPrescription,
}: {
  go: (page: Page) => void
  patient?: Patient
  hasHistory?: boolean
  consultations?: LocalConsultationRecord[]
  prescriptions?: LocalPrescriptionRecord[]
  loading?: boolean
  desktopSession?: DesktopSessionContext | null
  onStartConsultation?: (patient: Patient) => void
  onResumeConsultation?: (
    patient: Patient,
    draft: LocalConsultationRecord,
  ) => void
  onViewPrescription?: (rx: LocalPrescriptionRecord) => void
}) {
  return (
    <section className="panel record-list">
      <div className="panel-head">
        <div>
          <h2>Consultation history</h2>
        </div>
        <Button
          size="sm"
          onClick={() =>
            patient && onStartConsultation
              ? onStartConsultation(patient)
              : go("consultation")
          }
          icon={Plus}
        >
          New consultation
        </Button>
      </div>
      {loading ? (
        <div className="p-8 text-center text-slate-500 dark:text-slate-400">
          <p className="text-sm">Loading encrypted consultation records...</p>
        </div>
      ) : consultations.length > 0 ? (
        consultations.map((c) => {
          const dateStr =
            formatDateTimeDDMMYYYY(c.consultation_date || c.updated_at, true) ||
            "Recorded"
          const isDraft = c.status === "DRAFT"
          const consultationDoctor =
            extractConsultationAttendingDoctor(c) ||
            (patient && isValidDoctorName(patient.attendingDoctorName)
              ? formatDoctorDisplayName(patient.attendingDoctorName)
              : "")
          return (
            <button
              key={c.id}
              onClick={() => {
                if (isDraft) {
                  if (onResumeConsultation && patient) {
                    onResumeConsultation(patient, c)
                  } else {
                    go("consultation")
                  }
                  return
                }
                const linkedRx =
                  prescriptions.find(
                    (r) =>
                      (r.consultation_id === c.id ||
                        (c.server_id && r.consultation_id === c.server_id)) &&
                      r.status === "ACTIVE",
                  ) ||
                  prescriptions.find(
                    (r) =>
                      r.consultation_id === c.id ||
                      (c.server_id && r.consultation_id === c.server_id),
                  )
                if (linkedRx && onViewPrescription) {
                  onViewPrescription(linkedRx)
                } else {
                  go("preview")
                }
              }}
            >
              <span className="record-icon">
                <ClipboardList size={18} />
              </span>
              <span>
                <strong>
                  {c.diagnosis || c.chief_complaint || "Clinical consultation"}
                </strong>
                <small>
                  {consultationDoctor ? `${consultationDoctor} · ${dateStr}` : dateStr}
                </small>
              </span>
              <StatusPill tone={isDraft ? "warning" : "success"}>
                {isDraft ? "Draft" : "Finalized"}
              </StatusPill>
              <ChevronRight size={17} />
            </button>
          )
        })
      ) : (
        <div className="empty-state compact">
          <ClipboardList size={25} />
          <h2>No consultations yet</h2>
          <p>New consultations will be preserved here.</p>
        </div>
      )}
    </section>
  )
}

export function PrescriptionsTab({
  go,
  patient,
  hasHistory,
  prescriptions = [],
  loading = false,
  desktopSession,
  onViewPrescription,
}: {
  go: (page: Page) => void
  patient?: Patient
  hasHistory?: boolean
  prescriptions?: LocalPrescriptionRecord[]
  loading?: boolean
  desktopSession?: DesktopSessionContext | null
  onViewPrescription?: (rx: LocalPrescriptionRecord) => void
}) {
  return (
    <section className="panel record-list">
      <div className="panel-head">
        <div>
          <h2>Prescription history</h2>
        </div>
      </div>
      {loading ? (
        <div className="p-8 text-center text-slate-500 dark:text-slate-400">
          <p className="text-sm">Loading encrypted prescription records...</p>
        </div>
      ) : prescriptions.length > 0 ? (
        prescriptions.map((r) => {
          const dateStr = r.created_at
            ? formatDateDDMMYYYY(r.created_at)
            : "Finalized"
          const revLabel =
            r.revision_number > 1 ? `Revision ${r.revision_number}` : "Original"
          let itemCount = 0
          try {
            if (r.items_json) {
              const parsed = JSON.parse(r.items_json)
              itemCount = Array.isArray(parsed) ? parsed.length : 0
            }
          } catch { }

          const handleClick = () => {
            if (onViewPrescription) {
              onViewPrescription(r)
            } else {
              go("preview")
            }
          }

          return (
            <button key={r.id} onClick={handleClick}>
              <span className="record-icon">
                <FileText size={18} />
              </span>
              <span>
                <strong>
                  {r.prescription_number} · {revLabel}
                </strong>
                <small>
                  Finalized {dateStr} · {itemCount}{" "}
                  {itemCount === 1 ? "medicine" : "medicines"}
                </small>
              </span>
              <StatusPill
                tone={
                  r.status === "ACTIVE"
                    ? "success"
                    : r.status === "SUPERSEDED"
                      ? "info"
                      : "warning"
                }
              >
                {r.status === "ACTIVE"
                  ? "Finalized"
                  : r.status === "SUPERSEDED"
                    ? "Superseded"
                    : r.status}
              </StatusPill>
              <ChevronRight size={17} />
            </button>
          )
        })
      ) : (
        <div className="empty-state compact">
          <FileText size={25} />
          <h2>No prescriptions yet</h2>
          <p>Finalized prescriptions and revisions will appear here.</p>
        </div>
      )}
    </section>
  )
}

export function IpdAdmissionsTab({
  patient,
  admissions = [],
  loading = false,
  onAdmitToIpd,
  onEditAdmission,
  onOpenDischargeModal,
  onViewDischargeSummary,
}: {
  patient: Patient
  admissions?: LocalIpdAdmissionRecord[]
  loading?: boolean
  onAdmitToIpd?: () => void
  onEditAdmission?: (admission: LocalIpdAdmissionRecord) => void
  onOpenDischargeModal?: (admission: LocalIpdAdmissionRecord) => void
  onViewDischargeSummary?: (admission: LocalIpdAdmissionRecord) => void
}) {
  const hasActive = admissions.some(
    (a) => a.status === "ADMITTED" || a.status === "UNDER_TREATMENT",
  )

  return (
    <section className="panel detail-panel ipd-admissions-panel">
      <div className="panel-head">
        <div>
          <h2>IPD Admissions & Inpatient History</h2>
          {Boolean(patient.uhid || admissions[0]?.uhid) && (
            <p>UHID: {patient.uhid || admissions[0]?.uhid}</p>
          )}
        </div>
        {!hasActive && onAdmitToIpd && (
          <Button size="sm" variant="admission" icon={BedDouble} onClick={onAdmitToIpd}>
            Admit to IPD
          </Button>
        )}
      </div>

      {loading && admissions.length === 0 ? (
        <div className="empty-state compact">
          <p>Loading admission records...</p>
        </div>
      ) : admissions.length > 0 ? (
        <div className="ipd-admission-cards">
          {admissions.map((adm) => {
            const isActive =
              adm.status === "ADMITTED" || adm.status === "UNDER_TREATMENT"
            const statusTone =
              adm.status === "DISCHARGED" ? "success" : "warning"
            return (
              <article key={adm.id} className="ipd-admission-card">
                <div className="ipd-admission-card-head">
                  <div>
                    <strong className="ipd-adm-number">
                      {adm.admission_number}
                    </strong>
                    <span className="ipd-adm-sub">
                      UHID {adm.uhid} · Admitted{" "}
                      {formatDateTimeDDMMYYYY(adm.admission_date)}
                      {adm.discharged_at
                        ? ` · Discharged ${formatDateTimeDDMMYYYY(adm.discharged_at)}`
                        : ""}
                    </span>
                  </div>
                  <div className="patient-id-pill-row">
                    <IpdStatusPill
                      variant={
                        adm.status === "DISCHARGED" ? "discharged" : "admitted"
                      }
                    />
                  </div>
                </div>

                <dl className="ipd-admission-meta">
                  <div>
                    <dt>Department</dt>
                    <dd>{adm.department || "—"}</dd>
                  </div>
                  <div>
                    <dt>Ward / Room / Bed</dt>
                    <dd>
                      {[
                        adm.ward,
                        adm.room ? `Rm ${adm.room}` : "",
                        adm.bed ? `Bed ${adm.bed}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </dd>
                  </div>
                  {renderAdmissionDoctorFields(adm)}
                  <div>
                    <dt>Diagnosis</dt>
                    <dd>{adm.diagnosis || "—"}</dd>
                  </div>
                  <div>
                    <dt>Complaints on Admission</dt>
                    <dd>{adm.admission_reason || "—"}</dd>
                  </div>
                  {adm.clinical_notes && (
                    <div className="wide">
                      <dt>Clinical Notes</dt>
                      <dd>{adm.clinical_notes}</dd>
                    </div>
                  )}
                </dl>

                {((isActive && (onEditAdmission || onOpenDischargeModal)) ||
                  (adm.status === "DISCHARGED" && onViewDischargeSummary)) && (
                    <div className="ipd-admission-card-actions">
                      {isActive && onEditAdmission && (
                        <Button
                          size="sm"
                          variant="admission"
                          onClick={() => onEditAdmission(adm)}
                        >
                          Update Admission
                        </Button>
                      )}
                      {isActive && onOpenDischargeModal && (
                        <Button
                          size="sm"
                          variant="success"
                          icon={CheckCircle2}
                          onClick={() => onOpenDischargeModal(adm)}
                        >
                          Discharge
                        </Button>
                      )}
                      {adm.status === "DISCHARGED" && onViewDischargeSummary && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={FileText}
                          onClick={() => onViewDischargeSummary(adm)}
                        >
                          View / Print Discharge
                        </Button>
                      )}
                    </div>
                  )}
              </article>
            )
          })}
        </div>
      ) : (
        <div className="empty-state compact">
          <BedDouble size={25} />
          <h2>No IPD admissions</h2>
          <p>
            This patient is currently managed under OPD with no inpatient stays
            recorded.
          </p>
        </div>
      )}
    </section>
  )
}
