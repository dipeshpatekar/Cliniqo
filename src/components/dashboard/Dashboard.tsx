import {
  useState,
  useEffect,
  useMemo,
  useRef,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import {
  Button,
  GlobalPatientSearch,
  IconButton,
  IpdStatusPill,
  Modal,
  StatusPill,
} from "../common"
import { AppHeader } from "../layout"
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  formatPatientAge,
  formatPatientGender,
  getPublicPatientId,
  mapLocalRecordToPatient,
  type Page,
  type Patient,
} from "../../types"
import { hasGenuineAllergies } from "../../utils/allergy"
import {
  AlertCircle,
  BedDouble,
  CalendarDays,
  ChevronRight,
  FileText,
  Loader2,
  MessageCircle,
  ReceiptIndianRupee,
  Search,
  Stethoscope,
  UserRoundPlus,
  Users,
  X,
} from "lucide-react"
import {
  getBrowserActiveIpdCount,
  getBrowserPatientIpdSummary,
  getIpdDischargeCard,
  getLocalConsultations,
  getLocalPatientsPage,
  getDashboardSummary,
  getPatientIpdAdmissions,
  isTauriDesktop,
  type LocalConsultationRecord,
  type DashboardSummaryRecord,
  type DesktopSessionContext,
  type LocalIpdAdmissionRecord,
} from "../../desktop/desktop-bridge"
import { getPatientCareStatusMeta } from "../patients/ipdHelpers"

export type QuickActionSearchMode = "discharge" | "bill"

/**
 * Filters and deduplicates existing clinic patients for Dashboard Quick Actions.
 * When `mode === "discharge"`, only patients with an active IPD admission
 * (ADMITTED / UNDER_TREATMENT) are returned.
 */
export function filterQuickActionPatients(
  patients: Patient[],
  mode: QuickActionSearchMode,
  query: string,
  clinicId?: string | null,
): Patient[] {
  const clinicKey = clinicId || "default"
  const q = query.trim().toLowerCase()
  const qCompact = q.replace(/\s+/g, "")
  const seenIds = new Set<string>()
  const results: Patient[] = []

  for (const rawPatient of patients) {
    if (!rawPatient?.id || rawPatient.id === "PT-INIT" || seenIds.has(rawPatient.id)) {
      continue
    }
    seenIds.add(rawPatient.id)

    let patient = rawPatient
    if (!isTauriDesktop()) {
      const summary = getBrowserPatientIpdSummary(clinicKey, rawPatient.id)
      if (summary.uhid || summary.ipdStatus || summary.activeAdmissionId) {
        patient = {
          ...rawPatient,
          uhid: summary.uhid || rawPatient.uhid,
          ipdStatus: summary.ipdStatus || rawPatient.ipdStatus,
          activeAdmissionId: summary.activeAdmissionId,
        }
      }
    }

    const careMeta = getPatientCareStatusMeta(patient)
    if (mode === "discharge" && !careMeta.hasActiveAdmission) {
      continue
    }

    if (q) {
      const publicId = getPublicPatientId(patient).toLowerCase()
      const name = (patient.name || "").toLowerCase()
      const uhid = (patient.uhid || "").toLowerCase()
      const phone = (patient.phone || "").toLowerCase()
      const phoneCompact = phone.replace(/\s+/g, "")
      const internalId = patient.id.toLowerCase()
      const matches =
        name.includes(q) ||
        publicId.includes(q) ||
        uhid.includes(q) ||
        phone.includes(q) ||
        (qCompact.length > 0 && phoneCompact.includes(qCompact)) ||
        internalId.includes(q)
      if (!matches) continue
    }

    results.push(patient)
    if (results.length >= 20) break
  }

  return results
}

/**
 * Verifies a patient has a single active non-discharged IPD admission without an
 * existing finalized discharge card, preventing duplicate discharge creation.
 */
export async function resolvePatientActiveAdmissionForDischarge(
  clinicId: string,
  patientId: string,
): Promise<
  | { ok: true; admission: LocalIpdAdmissionRecord }
  | { ok: false; error: string }
> {
  const admissions = await getPatientIpdAdmissions(clinicId, patientId)
  const activeAdmission = admissions.find(
    (adm) => adm.status === "ADMITTED" || adm.status === "UNDER_TREATMENT",
  )
  if (!activeAdmission) {
    return {
      ok: false,
      error:
        "No active IPD admission found for this patient (it may already be discharged).",
    }
  }

  if (activeAdmission.has_discharge_card || activeAdmission.discharge_card_id) {
    return {
      ok: false,
      error: "A discharge card already exists for this active admission.",
    }
  }

  try {
    const existingCard = await getIpdDischargeCard(clinicId, activeAdmission.id)
    if (existingCard && existingCard.admission_id === activeAdmission.id) {
      return {
        ok: false,
        error: "A discharge card already exists for this admission.",
      }
    }
  } catch {
    // Allow continuing to editor if lookup cannot confirm an existing record
  }

  return { ok: true, admission: activeAdmission }
}

export const Dashboard = memo(function Dashboard({
  go,
  patients,
  onOpenPatient,
  desktopSession,
  onOpenSearch,
  onStartDischarge,
  onStartBill,
  onAdmitNewPatient,
  initialQuickActionMode = null,
  refreshTrigger = 0,
}: {
  go: (page: Page) => void
  patients: Patient[]
  onOpenPatient: (patient: Patient) => void
  desktopSession?: DesktopSessionContext | null
  onOpenSearch?: () => void
  onStartDischarge?: (
    patient: Patient,
    admission: LocalIpdAdmissionRecord,
  ) => Promise<void> | void
  onStartBill?: (patient: Patient) => Promise<void> | void
  onAdmitNewPatient?: () => void
  initialQuickActionMode?: QuickActionSearchMode | null
  refreshTrigger?: number
}) {
  const [consultations, setConsultations] = useState<LocalConsultationRecord[]>(
    [],
  )
  const [summary, setSummary] = useState<DashboardSummaryRecord | null>(null)
  const [isLoadingSummary, setIsLoadingSummary] = useState(false)
  const [quickSearchMode, setQuickSearchMode] =
    useState<QuickActionSearchMode | null>(initialQuickActionMode)
  const [quickSearchQuery, setQuickSearchQuery] = useState("")
  const [quickSearchRemotePatients, setQuickSearchRemotePatients] = useState<
    Patient[] | null
  >(null)
  const [quickSearchLoading, setQuickSearchLoading] = useState(false)
  const [quickSearchError, setQuickSearchError] = useState<string | null>(null)
  const [selectingPatientId, setSelectingPatientId] = useState<string | null>(
    null,
  )
  const [highlightedIndex, setHighlightedIndex] = useState(0)
  const quickSearchSeqRef = useRef(0)
  const isSelectingRef = useRef(false)

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), [])

  useEffect(() => {
    if (!desktopSession?.clinic_id) return
    let active = true
    if (isTauriDesktop()) {
      setIsLoadingSummary(true)
      getDashboardSummary(desktopSession.clinic_id, todayIso)
        .then((res) => {
          if (active && res) setSummary(res)
        })
        .catch(() => {})
        .finally(() => {
          if (active) setIsLoadingSummary(false)
        })
    } else {
      getLocalConsultations(desktopSession.clinic_id)
        .then((items) => {
          if (active && items) setConsultations(items)
        })
        .catch(() => {})
    }
    return () => {
      active = false
    }
  }, [desktopSession?.clinic_id, todayIso, refreshTrigger, patients.length])

  const useDesktopSummary = Boolean(
    isTauriDesktop() && desktopSession?.clinic_id && summary,
  )

  const patientLookup = useMemo(() => {
    const map = new Map<string, Patient>()
    for (const p of patients) {
      map.set(p.id, p)
      if (p.displayId) map.set(p.displayId, p)
      if (p.patientCode) map.set(p.patientCode, p)
    }
    return map
  }, [patients])

  const finalizedConsultations = useMemo(() => {
    if (useDesktopSummary && summary) {
      return summary.recent_consultations
    }
    return consultations
      .filter((c) => c.status !== "DRAFT" && patientLookup.has(c.patient_id))
      .sort((a, b) =>
        (b.consultation_date || b.updated_at).localeCompare(
          a.consultation_date || a.updated_at,
        ),
      )
      .slice(0, 5)
  }, [useDesktopSummary, summary, consultations, patientLookup])

  const totalPatientsCount =
    useDesktopSummary && summary ? summary.total_patients : patients.length

  const seenToday = useMemo(() => {
    if (useDesktopSummary && summary) {
      return summary.seen_today
    }
    const finalizedToday = consultations.filter(
      (c) =>
        c.status !== "DRAFT" &&
        patientLookup.has(c.patient_id) &&
        (c.consultation_date || c.updated_at || "").startsWith(todayIso),
    )
    return finalizedToday.length > 0
      ? finalizedToday.length
      : patients.filter((patient) =>
          patient.lastVisit.toLowerCase().startsWith("today"),
        ).length
  }, [useDesktopSummary, summary, consultations, patients, patientLookup, todayIso])

  const allergyRecords = useMemo(() => {
    if (useDesktopSummary && summary) return summary.allergy_records
    return patients.filter((patient) => hasGenuineAllergies(patient.allergies))
      .length
  }, [useDesktopSummary, summary, patients])

  const opdToday = useMemo(() => {
    if (useDesktopSummary && summary) return summary.opd_today ?? 0

    const outpatientConsultationsToday = consultations.filter((consultation) => {
      if (
        consultation.status === "DRAFT" ||
        !(consultation.consultation_date || consultation.updated_at || "").startsWith(todayIso)
      ) {
        return false
      }
      const patient = patientLookup.get(consultation.patient_id)
      return Boolean(patient && !getPatientCareStatusMeta(patient).isIpdPatient)
    })
    if (outpatientConsultationsToday.length > 0) {
      return outpatientConsultationsToday.length
    }

    return patients.filter(
      (patient) =>
        patient.lastVisit.toLowerCase().startsWith("today") &&
        !getPatientCareStatusMeta(patient).isIpdPatient,
    ).length
  }, [useDesktopSummary, summary, consultations, patients, patientLookup, todayIso])

  const activeIpdCount = useMemo(() => {
    if (useDesktopSummary && summary) {
      return summary.active_ipd_admissions ?? 0
    }
    const storeCount = getBrowserActiveIpdCount(desktopSession?.clinic_id)
    if (storeCount > 0) return storeCount
    const hasPersistedStore =
      typeof window !== "undefined" &&
      Boolean(window.localStorage?.getItem("cliniqo_local_ipd_store_v1"))
    if (hasPersistedStore) return 0
    return patients.filter(
      (patient) =>
        patient.ipdStatus === "UNDER_TREATMENT" ||
        patient.ipdStatus === "ADMITTED",
    ).length
  }, [useDesktopSummary, summary, desktopSession?.clinic_id, patients])

  const recentPatientsList = useMemo(() => {
    if (useDesktopSummary && summary) {
      return summary.recent_patients.map(mapLocalRecordToPatient)
    }
    const clinicKey = desktopSession?.clinic_id || "default"
    return patients.slice(0, 5).map((p) => {
      const ipd = getBrowserPatientIpdSummary(clinicKey, p.id)
      if (!ipd.uhid && !ipd.ipdStatus && !ipd.activeAdmissionId) return p
      return {
        ...p,
        uhid: ipd.uhid || p.uhid,
        ipdStatus: ipd.ipdStatus || p.ipdStatus,
        activeAdmissionId: ipd.activeAdmissionId,
      }
    })
  }, [useDesktopSummary, summary, patients, desktopSession?.clinic_id])

  const useDesktopSearch = Boolean(
    isTauriDesktop() && desktopSession?.clinic_id,
  )

  useEffect(() => {
    if (!quickSearchMode || !useDesktopSearch || !desktopSession?.clinic_id) {
      setQuickSearchRemotePatients(null)
      setQuickSearchLoading(false)
      return
    }
    const seq = ++quickSearchSeqRef.current
    const trimmed = quickSearchQuery.trim()
    const timer = window.setTimeout(
      () => {
        setQuickSearchLoading(true)
        getLocalPatientsPage({
          clinic_id: desktopSession.clinic_id,
          query: trimmed || null,
          care_type: quickSearchMode === "discharge" ? "IPD_ADMITTED" : "ALL",
          sort: "Created Date (newest first)",
          limit: 20,
          offset: 0,
        })
          .then((res) => {
            if (quickSearchSeqRef.current !== seq) return
            const mapped = res.items.map(mapLocalRecordToPatient)
            setQuickSearchRemotePatients(
              quickSearchMode === "discharge"
                ? mapped.filter(
                    (p) => getPatientCareStatusMeta(p).hasActiveAdmission,
                  )
                : mapped,
            )
          })
          .catch(() => {
            if (quickSearchSeqRef.current !== seq) return
            setQuickSearchRemotePatients(null)
          })
          .finally(() => {
            if (quickSearchSeqRef.current === seq) {
              setQuickSearchLoading(false)
            }
          })
      },
      trimmed ? 140 : 0,
    )
    return () => window.clearTimeout(timer)
  }, [
    quickSearchMode,
    quickSearchQuery,
    useDesktopSearch,
    desktopSession?.clinic_id,
    refreshTrigger,
    patients.length,
  ])

  const quickSearchPatients = useMemo(() => {
    if (!quickSearchMode) return []
    if (useDesktopSearch && quickSearchRemotePatients !== null) {
      return quickSearchRemotePatients
    }
    return filterQuickActionPatients(
      patients,
      quickSearchMode,
      quickSearchQuery,
      desktopSession?.clinic_id,
    )
  }, [
    quickSearchMode,
    useDesktopSearch,
    quickSearchRemotePatients,
    patients,
    quickSearchQuery,
    desktopSession?.clinic_id,
  ])

  useEffect(() => {
    setHighlightedIndex(0)
  }, [quickSearchMode, quickSearchPatients.length])

  const openQuickSearch = (mode: QuickActionSearchMode) => {
    setQuickSearchQuery("")
    setQuickSearchError(null)
    setSelectingPatientId(null)
    isSelectingRef.current = false
    setHighlightedIndex(0)
    setQuickSearchMode(mode)
  }

  const closeQuickSearch = () => {
    if (isSelectingRef.current) return
    setQuickSearchMode(null)
    setQuickSearchQuery("")
    setQuickSearchError(null)
    setSelectingPatientId(null)
  }

  const handleSelectQuickActionPatient = async (patient: Patient) => {
    if (!quickSearchMode || isSelectingRef.current) return
    isSelectingRef.current = true
    setSelectingPatientId(patient.id)
    setQuickSearchError(null)
    const clinicId = desktopSession?.clinic_id || "default"
    try {
      if (quickSearchMode === "discharge") {
        const resolution = await resolvePatientActiveAdmissionForDischarge(
          clinicId,
          patient.id,
        )
        if (!resolution.ok) {
          setQuickSearchError(resolution.error)
          return
        }
        setQuickSearchMode(null)
        setQuickSearchQuery("")
        if (onStartDischarge) {
          await onStartDischarge(patient, resolution.admission)
        } else {
          onOpenPatient(patient)
        }
        return
      }

      setQuickSearchMode(null)
      setQuickSearchQuery("")
      if (onStartBill) {
        await onStartBill(patient)
      } else {
        onOpenPatient(patient)
      }
    } catch (err: any) {
      setQuickSearchError(
        err?.message || "Unable to open workflow for the selected patient.",
      )
    } finally {
      isSelectingRef.current = false
      setSelectingPatientId(null)
    }
  }

  const handleQuickSearchKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      if (quickSearchPatients.length > 0) {
        setHighlightedIndex((prev) =>
          prev < quickSearchPatients.length - 1 ? prev + 1 : 0,
        )
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      if (quickSearchPatients.length > 0) {
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : quickSearchPatients.length - 1,
        )
      }
    } else if (e.key === "Enter") {
      e.preventDefault()
      const selected = quickSearchPatients[highlightedIndex]
      if (selected) {
        void handleSelectQuickActionPatient(selected)
      }
    }
  }

  const weekday = new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
  }).format(new Date())
  const todayStr = `${weekday}, ${formatDateDDMMYYYY(new Date())}`

  return (
    <>
      <AppHeader title="Doctor workspace" subtitle={todayStr}>
        <GlobalPatientSearch
          patients={patients}
          onSelectPatient={onOpenPatient}
          clinicId={desktopSession?.clinic_id}
        />
        <Button
          icon={UserRoundPlus}
          title="Add patient (Ctrl+N)"
          onClick={() => go("patient-form")}
        >
          Add patient
        </Button>
      </AppHeader>
      <div className="page-content dashboard-page">
        <section className="stat-grid" aria-label="Clinic statistics">
          {[
            {
              variant: "teal",
              label: "Patient records",
              value: String(totalPatientsCount),
              icon: Users,
            },
            {
              variant: "blue",
              label: "Seen today",
              value: String(seenToday),
              icon: CalendarDays,
            },
            {
              variant: "amber",
              label: "Allergy records",
              value: String(allergyRecords),
              icon: AlertCircle,
            },
            {
              variant: "purple",
              label: "OPD today",
              value: String(opdToday),
              icon: Stethoscope,
            },
            {
              variant: "ipd",
              label: "Admitted (IPD)",
              value: String(activeIpdCount),
              icon: BedDouble,
            },
          ].map((stat) => (
            <article
              className={`stat-item stat-${stat.variant}`}
              key={stat.label}
            >
              <div className="stat-icon">
                <stat.icon size={20} />
              </div>
              <div>
                <span>{stat.label}</span>
                <strong>{stat.value}</strong>
              </div>
            </article>
          ))}
        </section>

        <div className="dashboard-columns">
          <section className="panel">
            <div className="panel-head">
              <div className="flex items-center gap-2.5">
                <h2>
                  {finalizedConsultations.length > 0
                    ? "Recent consultations"
                    : "Recent patients"}
                </h2>
                {isLoadingSummary && (
                  <span
                    className="text-xs font-medium text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/60 px-2 py-0.5 rounded-full"
                    role="status"
                  >
                    Refreshing summary...
                  </span>
                )}
              </div>
              <button className="text-btn" onClick={() => go("patients")}>
                View all <ChevronRight size={15} />
              </button>
            </div>
            <div className="consultation-list">
              {finalizedConsultations.length > 0 ? (
                finalizedConsultations.map((c) => {
                  const hydratedPatient =
                    "patient" in c && c.patient
                      ? mapLocalRecordToPatient(c.patient)
                      : null
                  const patient =
                    hydratedPatient ||
                    patientLookup.get(c.patient_id) || {
                    id: c.patient_id,
                    displayId:
                      /^[A-Z]{3}-\d{4}$/.test(c.patient_id) ||
                      /^PC-\d+/i.test(c.patient_id) ||
                      /^P-\d+/i.test(c.patient_id)
                        ? c.patient_id
                        : getPublicPatientId({ id: c.patient_id }) || "AAA-0001",
                    name: "Consultation Patient",
                    initials: "PT",
                    age: 0,
                    gender: "—",
                    phone: "",
                    lastVisit: "",
                    allergies: [],
                    conditions: [],
                  }
                  const dateStr = (
                    c.consultation_date ||
                    c.updated_at ||
                    ""
                  ).slice(0, 10)
                  const timeLabel =
                    dateStr === todayIso ? "Today" : dateStr || "Recorded"
                  return (
                    <button
                      className="consultation-row"
                      key={c.id}
                      onClick={() => onOpenPatient(patient)}
                    >
                      <span className="avatar subtle">{patient.initials}</span>
                      <span className="patient-cell">
                        <strong>{patient.name}</strong>
                        <small>
                          {getPublicPatientId(patient)} ·{" "}
                          {formatPatientAge(patient.age, "yrs", patient.ageMonths)}
                        </small>
                      </span>
                      <span className="visit-reason">
                        {c.diagnosis ||
                          c.chief_complaint ||
                          "Recorded consultation"}
                      </span>
                      <StatusPill tone="success">Finalized</StatusPill>
                      <span className="time">{timeLabel}</span>
                      <ChevronRight size={17} />
                    </button>
                  )
                })
              ) : totalPatientsCount === 0 && recentPatientsList.length === 0 ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                  <p className="text-sm">
                    No patients or consultations recorded yet.
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    onClick={() => go("patient-form")}
                  >
                    Add new patient
                  </Button>
                </div>
              ) : (
                recentPatientsList.map((patient) => {
                  const isNew =
                    patient.lastVisit === "No visits yet" || !patient.lastVisit
                  const careMeta = getPatientCareStatusMeta(patient)
                  const statusLabel = careMeta.isIpdPatient
                    ? `${careMeta.department} · ${careMeta.shortStatusLabel}`
                    : "OPD"
                  return (
                    <button
                      className="consultation-row recent-patient-row"
                      key={patient.id}
                      onClick={() => onOpenPatient(patient)}
                    >
                      <span className="avatar subtle">{patient.initials}</span>
                      <span className="patient-cell">
                        <strong>{patient.name}</strong>
                        <small>
                          {getPublicPatientId(patient)}
                          {patient.uhid ? ` · ${patient.uhid}` : ""} ·{" "}
                          {formatPatientAge(patient.age, "yrs", patient.ageMonths)}
                        </small>
                      </span>
                      {careMeta.isIpdPatient ? (
                        <IpdStatusPill
                          variant={careMeta.hasActiveAdmission ? "admitted" : "discharged"}
                        />
                      ) : (
                        <StatusPill tone={careMeta.tone}>
                          {statusLabel}
                        </StatusPill>
                      )}
                      <span className="time">
                        {isNew
                          ? "Recently added"
                          : formatDateTimeDDMMYYYY(patient.lastVisit, true) ||
                            patient.lastVisit}
                      </span>
                      <ChevronRight size={17} />
                    </button>
                  )
                })
              )}
            </div>
          </section>
          <div className="side-stack">
            <section className="panel action-panel">
              <div className="panel-head">
                <div>
                  <h2>Quick actions</h2>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openQuickSearch("discharge")}
                data-testid="quick-action-discharge-card"
              >
                <span>
                  <FileText size={21} />
                </span>
                <div>
                  <strong>Discharge Card</strong>
                </div>
                <ChevronRight size={17} />
              </button>
              <button
                type="button"
                onClick={() => openQuickSearch("bill")}
                data-testid="quick-action-make-bill"
              >
                <span>
                  <ReceiptIndianRupee size={21} />
                </span>
                <div>
                  <strong>Make Bill</strong>
                </div>
                <ChevronRight size={17} />
              </button>
              <button
                type="button"
                onClick={() =>
                  onAdmitNewPatient ? onAdmitNewPatient() : go("patient-form")
                }
                data-testid="quick-action-admit-patient"
              >
                <span>
                  <BedDouble size={21} />
                </span>
                <div>
                  <strong>Admit New Patient</strong>
                </div>
                <ChevronRight size={17} />
              </button>
            </section>
            <section className="panel delivery-panel">
              <div className="panel-head">
                <div>
                  <h2>WhatsApp delivery</h2>
                </div>
                <MessageCircle size={19} />
              </div>
              <div className="delivery-counts">
                <div>
                  <strong>—</strong>
                  <span>
                    <i className="dot success" /> Delivered
                  </span>
                </div>
                <div>
                  <strong>—</strong>
                  <span>
                    <i className="dot warning" /> Queued
                  </span>
                </div>
                <div>
                  <strong>—</strong>
                  <span>
                    <i className="dot danger" /> Failed
                  </span>
                </div>
              </div>
              <button className="failure-row" onClick={() => go("settings")}>
                <AlertCircle size={16} />
                <span>View messaging configuration</span>
                <ChevronRight size={16} />
              </button>
            </section>
          </div>
        </div>
      </div>
      {quickSearchMode && (
        <Modal
          title={
            quickSearchMode === "discharge"
              ? "Select Patient for Discharge Card"
              : "Select Patient for Bill"
          }
          onClose={closeQuickSearch}
          width="medium"
        >
          <div
            data-testid={`quick-action-search-dialog-${quickSearchMode}`}
            style={{
              height: "410px",
              padding: "18px 20px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div className="search-box" style={{ flexShrink: 0 }}>
              <Search size={18} style={{ flexShrink: 0 }} />
              <input
                type="text"
                value={quickSearchQuery}
                onChange={(e) => {
                  setQuickSearchQuery(e.target.value)
                  setQuickSearchError(null)
                }}
                onKeyDown={handleQuickSearchKeyDown}
                placeholder={
                  quickSearchMode === "discharge"
                    ? "Search active IPD patient by name, ID, UHID, or phone..."
                    : "Search existing patient by name, ID, UHID, or phone..."
                }
                aria-label={
                  quickSearchMode === "discharge"
                    ? "Search active IPD patients"
                    : "Search existing patients"
                }
                autoFocus
              />
              {quickSearchQuery && (
                <IconButton
                  label="Clear search"
                  onClick={() => {
                    setQuickSearchQuery("")
                    setQuickSearchError(null)
                  }}
                >
                  <X size={16} />
                </IconButton>
              )}
            </div>

            {quickSearchError && (
              <div
                className="ipd-error-banner"
                role="alert"
                style={{ flexShrink: 0 }}
              >
                <AlertCircle size={16} />
                <span>{quickSearchError}</span>
              </div>
            )}

            <div
              className="divide-y divide-slate-100 dark:divide-slate-700/60 border border-slate-200 dark:border-slate-700 rounded-xl"
              style={{ flex: 1, minHeight: 0, overflowY: "auto" }}
              role="listbox"
              aria-label={
                quickSearchMode === "discharge"
                  ? "Active IPD patients"
                  : "Existing patients"
              }
            >
              {quickSearchLoading && quickSearchPatients.length === 0 ? (
                <div className="h-full p-6 text-center text-sm text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
                  <Loader2 size={16} className="animate-spin" />
                  <span>Searching patients...</span>
                </div>
              ) : quickSearchPatients.length === 0 ? (
                <div className="h-full p-6 text-center text-sm text-slate-500 dark:text-slate-400 flex items-center justify-center">
                  {quickSearchMode === "discharge"
                    ? quickSearchQuery.trim()
                      ? `No active admitted IPD patients found matching "${quickSearchQuery.trim()}".`
                      : "No active admitted IPD patients found."
                    : quickSearchQuery.trim()
                      ? `No patients found matching "${quickSearchQuery.trim()}".`
                      : "No existing patients found."}
                </div>
              ) : (
                quickSearchPatients.map((p, idx) => {
                  const careMeta = getPatientCareStatusMeta(p)
                  const isHighlighted = idx === highlightedIndex
                  const isBusy = selectingPatientId === p.id
                  const publicId = getPublicPatientId(p)
                  const ageText = formatPatientAge(p.age, "yrs", p.ageMonths)
                  const genderText = formatPatientGender(p.gender)
                  const metaParts = [
                    publicId,
                    p.uhid || "",
                    p.phone || "",
                    [ageText, genderText].filter(Boolean).join(" · "),
                  ].filter(Boolean)
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      disabled={Boolean(selectingPatientId)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={() => void handleSelectQuickActionPatient(p)}
                      data-testid={`quick-search-patient-${p.id}`}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors ${
                        isHighlighted
                          ? "bg-teal-50/70 dark:bg-teal-950/30"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="avatar subtle shrink-0">
                          {p.initials}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <strong className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {p.name}
                            </strong>
                            {careMeta.isIpdPatient ? (
                              <IpdStatusPill
                                variant={
                                  careMeta.hasActiveAdmission
                                    ? "admitted"
                                    : "discharged"
                                }
                              />
                            ) : (
                              <StatusPill tone="neutral">OPD</StatusPill>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                            {metaParts.join(" · ")}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-slate-400">
                        {isBusy ? (
                          <Loader2 size={16} className="animate-spin text-teal-600" />
                        ) : (
                          <ChevronRight size={17} />
                        )}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
          <div className="modal-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={closeQuickSearch}
              disabled={Boolean(selectingPatientId)}
            >
              Cancel
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
})

export default Dashboard
