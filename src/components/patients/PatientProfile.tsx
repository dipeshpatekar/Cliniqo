import { useCallback, useEffect, useRef, useState } from "react"
import {
  Button,
  ConfirmDialog,
  IconButton,
  IpdStatusPill,
  SavedBookmarkIcon,
  StatusPill,
} from "../common"
import { AppHeader } from "../layout"
import { analyzeAllergies } from "../../utils/allergy"
import { InvoicesTab } from "./InvoicesTab"
import { IpdAdmissionModal } from "./IpdAdmissionModal"
import { DischargeModal } from "./DischargeModal"
import {
  getPatientCareStatusMeta,
  resolvePatientAttendingDoctor,
} from "./ipdHelpers"
import {
  OverviewTab,
  HistoryTab,
  ConsultationsTab,
  PrescriptionsTab,
  IpdAdmissionsTab,
} from "./tabs"
import {
  formatIndiaDateTime,
  formatPatientVisitDateTime,
  formatPatientAgeGender,
  getPublicPatientId,
  type Page,
  type Patient,
} from "../../types"
import {
  isTauriDesktop,
  getLocalConsultations,
  getLocalPrescriptions,
  getPatientIpdAdmissions,
  type DesktopSessionContext,
  type LocalConsultationRecord,
  type LocalInvoiceRecord,
  type LocalIpdAdmissionRecord,
  type LocalPrescriptionRecord,
} from "../../desktop/desktop-bridge"
import {
  AlertCircle,
  ArrowLeft,
  BedDouble,
  CalendarDays,
  CheckCircle2,
  Edit3,
  MoreVertical,
  Phone,
  ReceiptIndianRupee,
  ShieldCheck,
  Stethoscope,
  Trash2,
  UserRound,
} from "lucide-react"
import { cn } from "../../utils/cn"

export function PatientProfile({
  go,
  patient,
  saveFeedback,
  onDeletePatient,
  onOpenConflictResolution,
  desktopSession,
  onStartBill,
  onStartConsultation,
  onResumeConsultation,
  onViewPrescription,
  onEditPatient,
  onPatientIpdChanged,
  onOpenDischargePage,
  onOpenDischargePreview,
  activeTab,
  onTabChange,
  initialPrescriptions,
  initialConsultations,
}: {
  go: (page: Page) => void
  patient: Patient
  saveFeedback: "added" | "updated" | null
  onDeletePatient?: (patientId: string) => void
  onOpenConflictResolution?: (patientId: string) => void
  desktopSession?: DesktopSessionContext | null
  onStartBill?: (patient: Patient, invoice?: LocalInvoiceRecord) => void
  onStartConsultation?: (patient: Patient) => void
  onResumeConsultation?: (
    patient: Patient,
    draft: LocalConsultationRecord,
  ) => void
  onViewPrescription?: (rx: LocalPrescriptionRecord) => void
  onEditPatient?: (patient: Patient) => void
  onPatientIpdChanged?: (
    patientId: string,
    latestAdmission?: LocalIpdAdmissionRecord,
  ) => Promise<void> | void
  onOpenDischargePage?: (admission: LocalIpdAdmissionRecord) => void
  onOpenDischargePreview?: (admission: LocalIpdAdmissionRecord) => void
  activeTab?: string
  onTabChange?: (tab: string) => void
  initialPrescriptions?: LocalPrescriptionRecord[]
  initialConsultations?: LocalConsultationRecord[]
}) {
  const [internalTab, setInternalTab] = useState(activeTab || "Overview")
  const tab = activeTab ?? internalTab

  const handleSelectTab = (newTab: string) => {
    setInternalTab(newTab)
    onTabChange?.(newTab)
  }
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [consultations, setConsultations] = useState<LocalConsultationRecord[]>(
    initialConsultations || [],
  )
  const [prescriptions, setPrescriptions] = useState<LocalPrescriptionRecord[]>(
    initialPrescriptions || [],
  )
  const [invoiceCount, setInvoiceCount] = useState(0)
  const [ipdAdmissions, setIpdAdmissions] = useState<LocalIpdAdmissionRecord[]>(
    [],
  )
  const [showAdmitModal, setShowAdmitModal] = useState(false)
  const [editingAdmission, setEditingAdmission] =
    useState<LocalIpdAdmissionRecord | null>(null)
  const [dischargeTargetAdmission, setDischargeTargetAdmission] =
    useState<LocalIpdAdmissionRecord | null>(null)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [showSaveBanner, setShowSaveBanner] = useState(Boolean(saveFeedback))
  const [fadingSaveBanner, setFadingSaveBanner] = useState(false)
  const [showMoreActions, setShowMoreActions] = useState(false)
  const moreActionsRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const [indicatorStyle, setIndicatorStyle] = useState({
    left: 0,
    width: 0,
    ready: false,
  })

  useEffect(() => {
    const updateIndicator = () => {
      const el = tabRefs.current[tab]
      if (!el) return
      setIndicatorStyle({
        left: el.offsetLeft,
        width: el.offsetWidth,
        ready: true,
      })
    }
    updateIndicator()
    window.addEventListener("resize", updateIndicator)
    return () => window.removeEventListener("resize", updateIndicator)
  }, [tab, ipdAdmissions.length, consultations.length, prescriptions.length])

  useEffect(() => {
    if (!showMoreActions) return
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (
        moreActionsRef.current &&
        !moreActionsRef.current.contains(e.target as Node)
      ) {
        setShowMoreActions(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowMoreActions(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    document.addEventListener("touchstart", handleClickOutside)
    window.addEventListener("keydown", handleKeyDown)
    return () => {
      document.removeEventListener("mousedown", handleClickOutside)
      document.removeEventListener("touchstart", handleClickOutside)
      window.removeEventListener("keydown", handleKeyDown)
    }
  }, [showMoreActions])

  useEffect(() => {
    if (!saveFeedback) {
      setShowSaveBanner(false)
      setFadingSaveBanner(false)
      return
    }
    setShowSaveBanner(true)
    setFadingSaveBanner(false)
    const fadeTimer = window.setTimeout(() => {
      setFadingSaveBanner(true)
    }, 2600)
    const hideTimer = window.setTimeout(() => {
      setShowSaveBanner(false)
      setFadingSaveBanner(false)
    }, 3000)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(hideTimer)
    }
  }, [saveFeedback, patient.id])

  const allergyAnalysis = analyzeAllergies(patient.allergies)
  const allergyLabel = allergyAnalysis.displayLabel

  const loadHistory = useCallback(async () => {
    let matchedC: LocalConsultationRecord[] = []
    let dedupedRx: LocalPrescriptionRecord[] = [...(initialPrescriptions || [])]
    const activeClinicId = desktopSession?.clinic_id || "default"
    const isDesktop = isTauriDesktop() && Boolean(desktopSession?.clinic_id)

    if (isDesktop) {
      setLoadingHistory(true)
    }
    try {
      const [cList, rxList] = await Promise.all([
        getLocalConsultations(activeClinicId, patient.id).catch(() => []),
        getLocalPrescriptions(activeClinicId, patient.id).catch(() => []),
      ])
      matchedC = (cList || []).filter(
        (c) =>
          c.patient_id === patient.id ||
          c.patient_id === patient.displayId ||
          c.patient_id === patient.patientCode,
      )
      const matchedRx = (rxList || []).filter(
        (r) =>
          r.patient_id === patient.id ||
          r.patient_id === patient.displayId ||
          r.patient_id === patient.patientCode,
      )
      // Merge fetched prescriptions with initialPrescriptions and deduplicate
      const seenKeys = new Set<string>()
      dedupedRx = []
      for (const r of [...matchedRx, ...(initialPrescriptions || [])]) {
        const key = r.id || `${r.prescription_number}_rev${r.revision_number}`
        if (!seenKeys.has(key)) {
          seenKeys.add(key)
          dedupedRx.push(r)
        }
      }
    } catch (err) {
      console.error("Failed to load patient history:", err)
    } finally {
      if (isDesktop) {
        setLoadingHistory(false)
      }
    }

    // Merge in any draft stored in localStorage (available in desktop & web mode)
    let mergedConsultations = [...matchedC]
    try {
      const draftKey = `cliniqo_draft_consultation_${desktopSession?.clinic_id || "default"}_${patient.id}`
      const localDraftRaw = window.localStorage.getItem(draftKey)
      if (localDraftRaw) {
        const parsed = JSON.parse(localDraftRaw)
        if (
          parsed &&
          typeof parsed === "object" &&
          (parsed.data || parsed.vitals)
        ) {
          const draftId =
            parsed.consultationId || `draft_consult_${patient.id}`
          const exists = mergedConsultations.some((c) => c.id === draftId)
          if (!exists) {
            const draftRecord: LocalConsultationRecord = {
              id: draftId,
              server_id: null,
              clinic_id: desktopSession?.clinic_id || "default",
              patient_id: patient.id,
              doctor_id: desktopSession?.doctor_id || "doctor",
              consultation_date: parsed.data?.date
                ? `${parsed.data.date}T${parsed.data.time || "00:00"}`
                : parsed.savedAt || new Date().toISOString(),
              status: "DRAFT",
              chief_complaint: parsed.data?.chiefComplaint || "",
              diagnosis: parsed.data?.diagnosis || "",
              clinical_snapshot_json: JSON.stringify({
                vitals: parsed.vitals,
                ...parsed.data,
              }),
              sync_status: "PENDING",
              server_version: 0,
              local_version: 1,
              updated_at: parsed.savedAt || new Date().toISOString(),
            }
            mergedConsultations = [draftRecord, ...mergedConsultations]
          }
        }
      }
    } catch { }

    setConsultations(mergedConsultations)
    setPrescriptions(dedupedRx)

    try {
      const clinicId = desktopSession?.clinic_id || "default"
      const admList = await getPatientIpdAdmissions(clinicId, patient.id)
      setIpdAdmissions(admList)
    } catch (err) {
      console.error("Failed to load IPD admissions:", err)
      setIpdAdmissions([])
    }
  }, [
    desktopSession?.clinic_id,
    desktopSession?.doctor_id,
    patient.id,
    patient.displayId,
    patient.patientCode,
    initialPrescriptions,
  ])

  useEffect(() => {
    loadHistory()
  }, [loadHistory])

  const hasHistory =
    consultations.length > 0 ||
    prescriptions.length > 0 ||
    patient.lastVisit !== "No visits yet"

  const effectiveLastVisit =
    patient.lastVisit && patient.lastVisit !== "No visits yet"
      ? patient.lastVisit
      : consultations.filter((c) => c.status !== "DRAFT").length > 0
        ? consultations.filter((c) => c.status !== "DRAFT")[0].consultation_date || consultations[0].updated_at
        : patient.registeredAt || patient.createdAt || new Date().toISOString()

  const effectiveRegisteredAt = patient.registeredAt || patient.createdAt

  const clinicId = desktopSession?.clinic_id || "default"
  const activeAdmission =
    ipdAdmissions.find(
      (a) => a.status === "ADMITTED" || a.status === "UNDER_TREATMENT",
    ) || null
  const statusMeta = getPatientCareStatusMeta(patient, ipdAdmissions)
  const effectiveAttendingDoctor = resolvePatientAttendingDoctor(
    patient,
    consultations,
    ipdAdmissions,
  )
  const effectiveUhid = patient.uhid || ipdAdmissions[0]?.uhid
  const hasIpdHistory = ipdAdmissions.length > 0 || Boolean(effectiveUhid)

  const publicPatientId = getPublicPatientId(patient)

  const handleDelete = async () => {
    if (!onDeletePatient || isDeleting) return
    setIsDeleting(true)
    setDeleteError(null)
    try {
      await onDeletePatient(patient.id)
      setShowDeleteConfirm(false)
    } catch (err) {
      console.error("Failed to delete patient:", err)
      setDeleteError(
        err instanceof Error
          ? err.message
          : "Unable to delete patient. Please try again.",
      )
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <>
      <AppHeader
        title="Patient profile"
        subtitle={`Patient ID ${publicPatientId}`}
      >
        <IconButton
          className="topbar-back"
          label="Back to patients"
          onClick={() => go("patients")}
        >
          <ArrowLeft size={18} />
        </IconButton>
        {!activeAdmission && (
          <Button
            variant="admission"
            icon={BedDouble}
            data-testid="admit-to-ipd-btn"
            onClick={() => {
              setEditingAdmission(null)
              setShowAdmitModal(true)
            }}
          >
            Admit to IPD
          </Button>
        )}
        {activeAdmission && (
          <>
            <Button
              variant="admission"
              icon={BedDouble}
              data-testid="update-admission-btn"
              onClick={() => {
                setEditingAdmission(activeAdmission)
                setShowAdmitModal(true)
              }}
            >
              Update Admission
            </Button>
            <Button
              variant="success"
              icon={CheckCircle2}
              data-testid="discharge-btn"
              onClick={() =>
                onOpenDischargePage
                  ? onOpenDischargePage(activeAdmission)
                  : setDischargeTargetAdmission(activeAdmission)
              }
            >
              Discharge
            </Button>
          </>
        )}
        <Button
          variant="billing"
          icon={ReceiptIndianRupee}
          title="Open billing (Ctrl+Shift+B)"
          onClick={() => onStartBill?.(patient)}
        >
          Create bill
        </Button>
        <Button
          variant="process"
          icon={Stethoscope}
          title="Start consultation (Ctrl+Shift+C)"
          onClick={() => {
            if (!patient || !patient.id || patient.id === "PT-INIT") {
              alert("No valid patient selected for consultation.")
              return
            }
            if (onStartConsultation) {
              onStartConsultation(patient)
            } else {
              go("consultation")
            }
          }}
        >
          Start consultation
        </Button>
        <div className="relative inline-block" ref={moreActionsRef}>
          <IconButton
            label="More patient options"
            aria-label="More patient options"
            aria-haspopup="true"
            aria-expanded={showMoreActions}
            className={cn(
              "w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition-colors",
              showMoreActions &&
              "bg-slate-100 dark:bg-slate-700 border-teal-500/50 text-teal-700 dark:text-teal-300",
            )}
            onClick={() => setShowMoreActions((prev) => !prev)}
          >
            <MoreVertical size={18} />
          </IconButton>

          {showMoreActions && (
            <div
              role="menu"
              aria-label="Patient options"
              className="absolute right-0 top-[calc(100%+6px)] w-56 min-w-[224px] z-50 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl p-1.5 text-sm text-slate-800 dark:text-slate-100 animate-in fade-in zoom-in-95 duration-100"
            >
              <button
                type="button"
                role="menuitem"
                className="w-full px-3 py-2 rounded-lg text-left flex items-center gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition-colors cursor-pointer group"
                onClick={() => {
                  setShowMoreActions(false)
                  if (onEditPatient) onEditPatient(patient)
                  else go("patient-form")
                }}
              >
                <Edit3
                  size={16}
                  className="shrink-0 text-slate-500 dark:text-slate-400 group-hover:text-teal-600 dark:group-hover:text-teal-400"
                />
                <span className="flex-1 font-medium whitespace-nowrap">Edit patient</span>
                <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500 font-mono whitespace-nowrap">
                  Ctrl+E
                </span>
              </button>

              {onDeletePatient && (
                <>
                  <div className="border-t border-slate-100 dark:border-slate-700/60 my-1" />
                  <button
                    type="button"
                    role="menuitem"
                    className="w-full px-3 py-2 rounded-lg text-left flex items-center gap-2.5 text-rose-600 dark:text-rose-400 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition-colors cursor-pointer group"
                    onClick={() => {
                      setShowMoreActions(false)
                      setDeleteError(null)
                      setShowDeleteConfirm(true)
                    }}
                  >
                    <Trash2
                      size={16}
                      className="shrink-0 text-rose-600 dark:text-rose-400"
                    />
                    <span className="font-medium whitespace-nowrap">Delete patient</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </AppHeader>

      <div className="page-content profile-page">
        {showSaveBanner && saveFeedback && (
          <div
            className={
              fadingSaveBanner
                ? "success-banner is-fading-out"
                : "success-banner"
            }
            role="status"
            aria-live="polite"
          >
            <SavedBookmarkIcon size={19} className="shrink-0" />
            <div>
              <strong>Patient saved</strong>
            </div>
          </div>
        )}

        {patient.syncStatus === "CONFLICT" && (
          <div
            className="mb-4 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-500 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3"
            role="alert"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle
                size={20}
                className="text-amber-600 dark:text-amber-400 shrink-0"
              />
              <div>
                <strong className="block text-sm font-semibold">
                  Clinical Sync Conflict Detected
                </strong>
                <p className="text-xs text-amber-800 dark:text-amber-300">
                  This patient record has conflicting updates between this
                  device and the cloud.
                </p>
              </div>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onOpenConflictResolution?.(patient.id)}
            >
              Resolve Conflict
            </Button>
          </div>
        )}

        <section className="patient-hero">
          <div className="patient-identity">
            <span className="profile-avatar">{patient.initials}</span>
            <div>
              <div className="patient-hero-title-row">
                <h2>{patient.name}</h2>
                {statusMeta.isIpdPatient ? (
                  <IpdStatusPill
                    variant={
                      statusMeta.hasActiveAdmission ? "admitted" : "discharged"
                    }
                    data-testid="patient-status-pill"
                  />
                ) : (
                  <StatusPill tone={statusMeta.tone} data-testid="patient-status-pill">
                    {statusMeta.label}
                  </StatusPill>
                )}
              </div>
              <p>
                {formatPatientAgeGender(
                  patient.age,
                  patient.gender,
                  "years",
                  patient.ageMonths,
                )}
              </p>
              <span className="last-seen">
                <CalendarDays size={14} />{" "}
                {`Last visit ${formatPatientVisitDateTime(effectiveLastVisit)}`}
              </span>
            </div>
          </div>
          <div className="contact-grid">
            <span>
              <Phone size={16} />
              <small>Phone</small>
              <strong>{patient.phone || "Not provided"}</strong>
            </span>
            <span>
              <UserRound size={16} />
              <small>Patient ID</small>
              <strong>{publicPatientId}</strong>
            </span>
            {effectiveUhid && (
              <span>
                <ShieldCheck size={16} />
                <small>UHID</small>
                <strong data-testid="patient-uhid">{effectiveUhid}</strong>
              </span>
            )}
            {effectiveAttendingDoctor && (
              <span>
                <UserRound size={16} />
                <small>Incharge Dr.</small>
                <strong data-testid="patient-attending-doctor">
                  {effectiveAttendingDoctor}
                </strong>
              </span>
            )}
            <span>
              <BedDouble size={16} />
              <small>Department</small>
              <strong data-testid="hero-department">{statusMeta.department}</strong>
            </span>
            <span>
              <CheckCircle2 size={16} />
              <small>Patient status</small>
              <strong data-testid="hero-patient-status">{statusMeta.shortStatusLabel}</strong>
            </span>
            {effectiveRegisteredAt && (
              <span>
                <CalendarDays size={16} />
                <small>Registered</small>
                <strong>{formatIndiaDateTime(effectiveRegisteredAt)}</strong>
              </span>
            )}
          </div>
        </section>

        {allergyAnalysis.hasGenuineAllergies && (
          <div className="allergy-alert" role="alert">
            <AlertCircle size={20} />
            <div>
              <strong>Allergy alert: {allergyLabel}</strong>
              <p>Review and confirm with the patient before prescribing.</p>
            </div>
          </div>
        )}

        <div className="tabs" role="tablist">
          {[
            "Overview",
            "Medical History",
            ...(hasIpdHistory ? ["IPD Admissions"] : []),
            "Consultations",
            "Prescriptions",
            "Invoices",
          ].map((item) => (
            <button
              key={item}
              ref={(el) => {
                tabRefs.current[item] = el
              }}
              role="tab"
              aria-selected={tab === item}
              className={tab === item ? "active" : ""}
              onClick={() => handleSelectTab(item)}
            >
              {item}
              {item === "IPD Admissions" && ipdAdmissions.length > 0 && (
                <span>{ipdAdmissions.length}</span>
              )}
              {item === "Consultations" && consultations.length > 0 && (
                <span>{consultations.length}</span>
              )}
              {item === "Prescriptions" && <span>{prescriptions.length}</span>}
              {item === "Invoices" && <span>{invoiceCount}</span>}
            </button>
          ))}
          <span
            className="tabs-active-indicator"
            aria-hidden="true"
            style={{
              transform: `translateX(${indicatorStyle.left}px)`,
              width: `${indicatorStyle.width}px`,
              opacity: indicatorStyle.ready ? 1 : 0,
            }}
          />
        </div>

        {tab === "Overview" && (
          <OverviewTab
            go={go}
            patient={patient}
            hasHistory={hasHistory}
            consultations={consultations}
            prescriptions={prescriptions}
            ipdAdmissions={ipdAdmissions}
            onEditPatient={onEditPatient}
            onStartConsultation={onStartConsultation}
            onResumeConsultation={onResumeConsultation}
            onViewPrescription={onViewPrescription}
            onAdmitToIpd={() => {
              setEditingAdmission(null)
              setShowAdmitModal(true)
            }}
            onEditIpdAdmission={(adm) => {
              setEditingAdmission(adm)
              setShowAdmitModal(true)
            }}
            onOpenDischargeModal={(adm) =>
              onOpenDischargePage
                ? onOpenDischargePage(adm)
                : setDischargeTargetAdmission(adm)
            }
            onViewDischargeSummary={(adm) =>
              (onOpenDischargePreview || onOpenDischargePage)?.(adm)
            }
          />
        )}
        {tab === "IPD Admissions" && (
          <IpdAdmissionsTab
            patient={patient}
            admissions={ipdAdmissions}
            loading={loadingHistory}
            onAdmitToIpd={() => {
              setEditingAdmission(null)
              setShowAdmitModal(true)
            }}
            onEditAdmission={(adm) => {
              setEditingAdmission(adm)
              setShowAdmitModal(true)
            }}
            onOpenDischargeModal={(adm) =>
              onOpenDischargePage
                ? onOpenDischargePage(adm)
                : setDischargeTargetAdmission(adm)
            }
            onViewDischargeSummary={(adm) =>
              (onOpenDischargePreview || onOpenDischargePage)?.(adm)
            }
          />
        )}
        {tab === "Medical History" && <HistoryTab patient={patient} />}
        {tab === "Consultations" && (
          <ConsultationsTab
            go={go}
            patient={patient}
            hasHistory={hasHistory}
            consultations={consultations}
            prescriptions={prescriptions}
            loading={loadingHistory}
            desktopSession={desktopSession}
            onStartConsultation={onStartConsultation}
            onResumeConsultation={onResumeConsultation}
            onViewPrescription={onViewPrescription}
          />
        )}
        {tab === "Prescriptions" && (
          <PrescriptionsTab
            go={go}
            patient={patient}
            hasHistory={hasHistory}
            prescriptions={prescriptions}
            loading={loadingHistory}
            desktopSession={desktopSession}
            onViewPrescription={onViewPrescription}
          />
        )}
        <div style={{ display: tab === "Invoices" ? undefined : "none" }}>
          <InvoicesTab
            patient={patient}
            desktopSession={desktopSession}
            onStartBill={onStartBill}
            onCountChange={setInvoiceCount}
          />
        </div>
      </div>

      <ConfirmDialog
        isOpen={showDeleteConfirm}
        title={`Delete patient ${patient.name}?`}
        description={`Are you sure you want to delete patient ${patient.name} (${publicPatientId})? The patient will be removed from active clinic lists and searches while linked clinical audit history remains preserved.`}
        confirmText="Delete patient"
        cancelText="Cancel"
        isDangerous
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={handleDelete}
        onCancel={() => {
          setDeleteError(null)
          setShowDeleteConfirm(false)
        }}
      />

      {showAdmitModal && (
        <IpdAdmissionModal
          isOpen={showAdmitModal}
          onClose={() => {
            setShowAdmitModal(false)
            setEditingAdmission(null)
          }}
          patient={patient}
          clinicId={clinicId}
          desktopSession={desktopSession}
          existingActiveAdmission={editingAdmission ? null : activeAdmission}
          editingAdmission={editingAdmission}
          onSuccess={async (admission) => {
            setIpdAdmissions((prev) => [
              admission,
              ...prev.filter((a) => a.id !== admission.id),
            ])
            await onPatientIpdChanged?.(patient.id, admission)
            await loadHistory()
          }}
        />
      )}

      {dischargeTargetAdmission && (
        <DischargeModal
          isOpen={Boolean(dischargeTargetAdmission)}
          onClose={() => setDischargeTargetAdmission(null)}
          patient={patient}
          clinicId={clinicId}
          admission={dischargeTargetAdmission}
          onDischarged={async (discharge) => {
            setDischargeTargetAdmission(null)
            setIpdAdmissions((prev) =>
              prev.map((a) =>
                a.id === discharge.admission_id
                  ? {
                    ...a,
                    status: "DISCHARGED",
                    discharged_at: discharge.discharge_date,
                    has_discharge_card: true,
                    discharge_card_id: discharge.id,
                  }
                  : a,
              ),
            )
            await onPatientIpdChanged?.(patient.id)
            await loadHistory()
          }}
        />
      )}
    </>
  )
}

export default PatientProfile
