import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderToString } from "react-dom/server"
import { PatientForm } from "./PatientForm"
import { PatientProfile } from "./PatientProfile"
import { PatientsPage } from "./PatientsPage"
import { IpdAdmissionModal } from "./IpdAdmissionModal"
import { DischargeModal } from "./DischargeModal"
import { DischargePage } from "./DischargePage"
import { DischargePreview } from "./DischargePreview"
import { IpdAdmissionsTab, OverviewTab } from "./tabs"
import { Dashboard } from "../dashboard/Dashboard"
import { DischargeLayoutSettings } from "../settings/DischargeLayoutSettings"
import { PrescriptionSettings } from "../settings/PrescriptionSettings"
import {
  formatDoctorDisplayName,
  isValidDoctorName,
  resolveAdditionalConsultantNames,
  resolvePatientAttendingDoctor,
  resolveRegisteredDoctorProfile,
  saveDischargeClinicConfig,
} from "./ipdHelpers"
import {
  admitPatientToIpd,
  dischargeIpdPatient,
  getBrowserActiveIpdCount,
  getIpdDischargeCard,
  getPatientIpdAdmissions,
  loadBrowserPatientsStore,
  saveBrowserPatientsStore,
  updateIpdAdmission,
  updateIpdDischargeCard,
  type DesktopSessionContext,
  type LocalIpdAdmissionRecord,
  type LocalIpdDischargeRecord,
} from "../../desktop/desktop-bridge"
import type { Patient } from "../../types"
import {
  loadDischargeLayoutPreferences,
  loadPrescriptionLayoutPreferences,
  saveDischargeLayoutPreferences,
  savePrescriptionLayoutPreferences,
} from "../../types"

describe("Cliniqo OPD + IPD Module (UHID, Under Treatment & Discharge Corrections)", () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v))
        },
        removeItem: (k: string) => {
          store.delete(k)
        },
        clear: () => {
          store.clear()
        },
      },
    })
  })

  it("PatientForm renders only OPD and IPD buttons without container headings/text and defaults strictly to OPD", () => {
    const html = renderToString(
      <PatientForm
        go={() => {}}
        onSave={vi.fn()}
        onReviewPatient={() => {}}
        patient={null}
        patients={[]}
        nextPatientId="AAA-0001"
      />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain('data-testid="care-type-opd"')
    expect(html).toContain('data-testid="care-type-ipd"')
    expect(html).toContain("care-type-btn care-type-btn-active")
    expect(html).not.toContain("DEPARTMENT / CARE MODE")
    expect(html).not.toContain("Standard outpatient visit")
    expect(html).not.toContain("IPD Admission Details")
    expect(html).toContain("Save patient")
    expect(html).toContain("Save &amp; start consultation")
    expect(html).not.toContain("UDI")

    const ipdHtml = renderToString(
      <PatientForm
        go={() => {}}
        onSave={vi.fn()}
        onReviewPatient={() => {}}
        patient={null}
        patients={[]}
        nextPatientId="AAA-0001"
        initialCareType="IPD"
        desktopSession={{
          doctor_id: "doc_owner",
          clinic_id: "clinic_1",
          doctor_email: "owner@clinic.in",
          doctor_name: "Dr. Rohan Verma",
          role: "OWNER",
          expires_at: 9999999999,
        }}
      />,
    ).replace(/<!-- -->/g, "")

    expect(ipdHtml).toContain("IPD Admission Details")
    expect(ipdHtml).toContain('data-testid="admit-ipd-header-btn"')
    expect(ipdHtml).toContain('data-testid="admit-ipd-bottom-btn"')
    expect(ipdHtml).toContain("Admit to IPD")
    expect(ipdHtml).not.toContain("Save patient")
    expect(ipdHtml).not.toContain("Auto-generated on Save")
    expect(ipdHtml).toContain("Dr. Rohan Verma")
  })

  it("Attending doctor validator rejects placeholders like 'na' and resolves registered clinic doctor name", async () => {
    expect(isValidDoctorName("na")).toBe(false)
    expect(isValidDoctorName("Dr. na")).toBe(false)
    expect(isValidDoctorName("")).toBe(false)
    expect(isValidDoctorName("Doctor")).toBe(false)
    expect(isValidDoctorName("Dr. Aarti Deshmukh")).toBe(true)
    expect(formatDoctorDisplayName("Dr. Aarti Deshmukh")).toBe(
      "Dr. Aarti Deshmukh",
    )
    expect(formatDoctorDisplayName("Aarti Deshmukh")).toBe(
      "Dr. Aarti Deshmukh",
    )

    const resolved = await resolveRegisteredDoctorProfile({
      doctor_id: "doc_1",
      clinic_id: "clinic_1",
      doctor_email: "aarti@clinic.in",
      doctor_name: "Dr. Aarti Deshmukh",
      role: "OWNER",
      expires_at: 9999999999,
    })
    expect(resolved.name).toBe("Dr. Aarti Deshmukh")
  })

  it("IpdAdmissionModal omits explanatory duplicate-patient subtitle and shows no premature UHID chip for OPD patient", () => {
    const opdPatient: Patient = {
      id: "pat-opd-modal",
      displayId: "AAA-0018",
      patientCode: "AAA-0018",
      name: "Anil",
      initials: "AN",
      age: 40,
      gender: "Male",
      phone: "+91 9822000018",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }

    const html = renderToString(
      <IpdAdmissionModal
        isOpen={true}
        onClose={() => {}}
        patient={opdPatient}
        clinicId="clinic_test"
        desktopSession={{
          doctor_id: "doc-owner",
          clinic_id: "clinic_test",
          doctor_email: "owner@clinic.in",
          doctor_name: "Dr. Rajesh Kulkarni",
          role: "OWNER",
          expires_at: 9999999999,
        }}
        onSuccess={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain("Admit Patient to IPD")
    expect(html).not.toContain(
      "Reuses existing patient record without creating a duplicate patient",
    )
    expect(html).not.toContain("UDI")
    expect(html).toContain("Dr. Rajesh Kulkarni")
  })

  it("PatientProfile shows OPD status + Admit to IPD and hides Discharge actions for OPD-only patients", () => {
    const opdPatient: Patient = {
      id: "pat-opd-1",
      displayId: "AAA-0001",
      patientCode: "AAA-0001",
      name: "Sunita Rao",
      initials: "SR",
      age: 38,
      gender: "Female",
      phone: "+91 9822000001",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }

    const html = renderToString(
      <PatientProfile go={() => {}} patient={opdPatient} saveFeedback={null} />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain(">OPD<")
    expect(html).toContain("Admit to IPD")
    expect(html).not.toContain("Discharge")
    expect(html).not.toContain("Mark Under Treatment")
    expect(html).not.toContain("Prepare Discharge Card")
    expect(html).not.toContain("UHID")
  })

  it("PatientProfile and PatientsPage clearly display Under Treatment badge, UHID, and single Discharge action", () => {
    const ipdPatient: Patient = {
      id: "pat-ipd-ui-1",
      displayId: "AAA-0022",
      patientCode: "AAA-0022",
      uhid: "HMS-MUM-2026-000004",
      ipdStatus: "UNDER_TREATMENT",
      activeAdmissionId: "adm-1",
      name: "Vikram Joshi",
      initials: "VJ",
      age: 48,
      gender: "Male",
      phone: "+91 9822000022",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }

    const profileHtml = renderToString(
      <PatientProfile go={() => {}} patient={ipdPatient} saveFeedback={null} />,
    ).replace(/<!-- -->/g, "")
    expect(profileHtml).toContain("HMS-MUM-2026-000004")
    expect(profileHtml).toContain("UHID")
    expect(profileHtml).toContain("Under Treatment")
    expect(profileHtml).toContain("IPD Admissions")
    expect(profileHtml).not.toContain("active-ipd-banner")
    expect(profileHtml).not.toContain("Mark Under Treatment")
    expect(profileHtml).not.toContain("Discharge Card")
    expect(profileHtml).not.toContain("UDI")

    const listHtml = renderToString(
      <PatientsPage
        go={() => {}}
        patients={[ipdPatient]}
        onOpenPatient={() => {}}
        onStartConsultation={() => {}}
        onCreateBill={() => {}}
        onEditPatient={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(listHtml).toContain("HMS-MUM-2026-000004")
    expect(listHtml).toContain(">IPD<")
    expect(listHtml).toContain(">Admitted<")
  })

  it("generates atomic UHID & Admission ID in HMS-MUM format, starts in Under Treatment, preserves history on Discharge, and allows repeat admission", async () => {
    const clinicId = "clinic_vitest_ipd"
    const patientId = "pat-ipd-conv-1"
    const year = new Date().getFullYear()

    await expect(
      admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: patientId,
        admission_date: "2026-11-29T09:00",
        admission_reason: "Fever",
        diagnosis: "Dengue",
        attending_doctor_name: "na",
        department: "General Medicine",
        ward: "Ward A",
        room: "101",
        bed: "B-1",
      }),
    ).rejects.toThrow(/valid Attending Doctor/)

    const adm1 = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patientId,
      admission_date: "2026-11-29T09:00",
      admission_reason: "Acute Dengue",
      diagnosis: "Dengue Fever",
      attending_doctor_name: "Dr. Mehta",
      department: "General Medicine",
      ward: "Ward A",
      room: "101",
      bed: "B-1",
    })
    expect(adm1.uhid).toBe(`HMS${year}000001`)
    expect(adm1.admission_number).toBe(`${year}000001`)
    expect(adm1.uhid).not.toMatch(/[- ]|MUM/)
    expect(adm1.admission_number).not.toMatch(/[- ]|ADM|MUM/)
    expect(adm1.status).toBe("UNDER_TREATMENT")

    await expect(
      admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: patientId,
        admission_date: "2026-11-29T11:00",
        admission_reason: "Second attempt",
        diagnosis: "Dengue",
        attending_doctor_name: "Dr. Mehta",
        department: "ICU",
        ward: "ICU",
        room: "2",
        bed: "I-2",
      }),
    ).rejects.toThrow(/Duplicate active IPD admission/)

    const dischargeModalHtml = renderToString(
      <DischargeModal
        isOpen={true}
        onClose={() => {}}
        patient={{
          id: patientId,
          uhid: adm1.uhid,
          ipdStatus: "UNDER_TREATMENT",
          name: "Meera Kale",
          initials: "MK",
          age: 42,
          gender: "Female",
          phone: "+91 9822000044",
          lastVisit: "Today",
          allergies: [],
          conditions: [],
        }}
        clinicId={clinicId}
        admission={adm1}
        onDischarged={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(dischargeModalHtml).toContain("Confirm Discharge")
    expect(dischargeModalHtml).toContain(adm1.uhid)
    expect(dischargeModalHtml).toContain(adm1.admission_number)

    const discharge1 = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: adm1.id,
      discharge_date: "2026-12-02T14:00",
      final_diagnosis: "Recovered Dengue Fever",
      treatment_summary: "Supportive IV fluids.",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "Adequate hydration",
      follow_up_recommendations: "OPD review in 5 days",
      condition_at_discharge: "Improved",
    })
    expect(discharge1.uhid).toBe(adm1.uhid)

    await expect(
      dischargeIpdPatient({
        clinic_id: clinicId,
        admission_id: adm1.id,
        discharge_date: "2026-12-03T10:00",
        final_diagnosis: "Again",
        treatment_summary: "Again",
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: "",
        follow_up_recommendations: "",
      }),
    ).rejects.toThrow(/already discharged/)

    const adm2 = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patientId,
      admission_date: "2026-12-18T10:00",
      admission_reason: "Post-viral weakness",
      diagnosis: "Observation",
      attending_doctor_name: "Dr. Mehta",
      department: "General Medicine",
      ward: "Private",
      room: "305",
      bed: "P-5",
    })
    expect(adm2.uhid).toBe(adm1.uhid)
    expect(adm2.admission_number).toBe(`${year}000002`)
    expect(adm2.admission_number).not.toMatch(/[- ]|ADM|MUM/)
    expect(adm2.status).toBe("UNDER_TREATMENT")

    const list = await getPatientIpdAdmissions(clinicId, patientId)
    expect(list.length).toBe(2)

    const tabsHtml = renderToString(
      <IpdAdmissionsTab
        patient={{
          id: patientId,
          uhid: adm1.uhid,
          ipdStatus: "UNDER_TREATMENT",
          name: "Meera Kale",
          initials: "MK",
          age: 42,
          gender: "Female",
          phone: "+91 9822000044",
          lastVisit: "Today",
          allergies: [],
          conditions: [],
        }}
        admissions={list}
        onEditAdmission={() => {}}
        onOpenDischargeModal={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(tabsHtml).toContain(adm1.admission_number)
    expect(tabsHtml).toContain(adm2.admission_number)
    expect(tabsHtml).toContain("Discharged")
    expect(tabsHtml).toContain("Admitted")
    expect(tabsHtml).toContain(">IPD<")
    expect(tabsHtml).toContain("Update Admission")
    expect(tabsHtml).toContain(">Discharge<")
    expect(tabsHtml).not.toContain("Discharge Card")
    expect(tabsHtml).not.toContain("Mark Under Treatment")

    const overviewHtml = renderToString(
      <OverviewTab
        go={() => {}}
        patient={{
          id: patientId,
          uhid: adm1.uhid,
          ipdStatus: "UNDER_TREATMENT",
          name: "Meera Kale",
          initials: "MK",
          age: 42,
          gender: "Female",
          phone: "+91 9822000044",
          lastVisit: "Today",
          allergies: [],
          conditions: [],
        }}
        hasHistory={true}
        ipdAdmissions={list}
      />,
    ).replace(/<!-- -->/g, "")
    expect(overviewHtml).toContain("Active IPD Admission")
    expect(overviewHtml).toContain(adm2.admission_number)
    expect(overviewHtml).toContain(adm1.uhid)
    expect(overviewHtml).toContain(">IPD<")
    expect(overviewHtml).toContain("Admitted")
    expect(overviewHtml).toContain("Room 305")
    expect(overviewHtml).toContain("Bed P-5")
    expect(overviewHtml).toContain("Dr. Mehta")
    expect(overviewHtml).toContain("Observation")

    saveBrowserPatientsStore(clinicId, [
      {
        id: patientId,
        displayId: "AAA-0099",
        patientCode: "AAA-0099",
        name: "Meera Kale",
        initials: "MK",
        age: 42,
        gender: "Female",
        phone: "+91 9822000044",
        lastVisit: "Today",
        allergies: [],
        conditions: [],
      },
    ])
    const reloadedPatients = loadBrowserPatientsStore<Patient>(clinicId, [])
    expect(reloadedPatients.length).toBe(1)
    expect(reloadedPatients[0].uhid).toBe(adm1.uhid)
    expect(reloadedPatients[0].ipdStatus).toBe("UNDER_TREATMENT")
    expect(reloadedPatients[0].activeAdmissionId).toBe(adm2.id)
    expect(getBrowserActiveIpdCount(clinicId)).toBe(1)

    const dashHtml = renderToString(
      <Dashboard
        go={() => {}}
        patients={reloadedPatients}
        onOpenPatient={() => {}}
        desktopSession={{ clinic_id: clinicId } as any}
      />,
    ).replace(/<!-- -->/g, "")
    expect(dashHtml).toContain("Admitted (IPD)")
    expect(dashHtml).toContain("ipd-admitted-pill")
    expect(dashHtml).toContain(">IPD<")
    expect(dashHtml).toContain(">Admitted<")
  })

  it("handles legacy browser IPD store records with udi_id and missing uhid without code.match crash", async () => {
    const clinicId = `clinic-legacy-${Date.now()}`
    const legacyStore = {
      [clinicId]: {
        udiByPatientId: { "AAA-0018": "UDI-2026-0003", "AAA-0019": undefined },
        counters: {},
        admissions: [
          {
            id: "adm-legacy-1",
            clinic_id: clinicId,
            patient_id: "AAA-0018",
            udi_id: "UDI-2026-0003",
            admission_number: "ADM-2026-0004",
            admission_date: "2026-11-29T15:31",
            status: "ADMITTED",
            discharged_at: null,
            admission_reason: "Obs",
            diagnosis: "Viral fever",
            attending_doctor_name: "Dr. Patel",
            department: "General Medicine",
            ward: "General Ward",
            room: "01",
            bed: "01",
            clinical_notes: null,
            has_discharge_card: false,
            discharge_card_id: null,
            sync_status: "LOCAL_ONLY",
            local_version: 1,
            created_at: "2026-11-29T10:00:00Z",
            updated_at: "2026-11-29T10:00:00Z",
          },
        ],
        discharges: [],
      },
    }
    window.localStorage.setItem(
      "cliniqo_local_ipd_store_v1",
      JSON.stringify(legacyStore),
    )

    const legacyAdmissions = await getPatientIpdAdmissions(clinicId, "AAA-0018")
    expect(legacyAdmissions.length).toBe(1)
    expect(legacyAdmissions[0].uhid).toBe("UDI-2026-0003")
    expect(legacyAdmissions[0].status).toBe("UNDER_TREATMENT")

    const year = new Date().getFullYear()
    const admNew = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: "AAA-0025",
      admission_date: "2026-11-29T16:01",
      admission_reason: "Chest discomfort",
      diagnosis: "Observation",
      attending_doctor_name: "Dr. Rao",
      department: "General Medicine",
      ward: "General Ward",
      room: "01",
      bed: "01",
      clinical_notes: "01",
    })
    expect(admNew.uhid).toBe(`HMS${year}000001`)
    expect(admNew.admission_number).toBe(`${year}000001`)
    expect(admNew.status).toBe("UNDER_TREATMENT")
  })

  it("DischargePage renders simple collapsible Sushrut clinical sections, persists structured discharge fields, and DischargePreview renders multi-page white A4 card with strict patient isolation", async () => {
    const clinicId = `clinic-discharge-page-${Date.now()}`
    const patientId = "pat-discharge-1"
    const patient: Patient = {
      id: patientId,
      displayId: "AAA-0041",
      patientCode: "AAA-0041",
      uhid: "HMS-MUM-2026-000041",
      ipdStatus: "UNDER_TREATMENT",
      name: "Ashabai Thokal",
      initials: "AT",
      age: 70,
      gender: "Female",
      phone: "+91 9820012345",
      address: "A/P Nayfad",
      lastVisit: "Today",
      allergies: ["Sulfa"],
      conditions: ["COPD"],
    }

    const otherPatient: Patient = {
      id: "pat-discharge-other",
      displayId: "AAA-0099",
      patientCode: "AAA-0099",
      uhid: "HMS-MUM-2026-000099",
      ipdStatus: "UNDER_TREATMENT",
      name: "Other Patient",
      initials: "OP",
      age: 40,
      gender: "Male",
      phone: "+91 9800000099",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }

    const adm = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patientId,
      admission_date: "2026-11-11T17:00",
      admission_reason: "Shortness of breath",
      diagnosis: "COPD with Type 2 Respiratory Failure",
      attending_doctor_name: "Dr. Dilip Bambale",
      attending_doctor_qualification: "MD Medicine",
      attending_doctor_registration: "MMC-44891",
      department: "General Medicine",
      ward: "ICU",
      room: "204",
      bed: "B-4",
      clinical_notes: "Admitted with acute exacerbation",
    })

    const pageHtml = renderToString(
      <DischargePage
        go={() => {}}
        patient={patient}
        admission={adm}
        clinicId={clinicId}
        onFinalized={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    // Minimal editor header, collapsible 1-10 sections, individual vitals, essential bottom actions
    expect(pageHtml).toContain("Discharge Card")
    expect(pageHtml).toContain("patient-strip")
    expect(pageHtml).toContain("Save Draft")
    expect(pageHtml).not.toContain("Preview Discharge Card")
    expect(pageHtml).not.toContain("preview-discharge-card-btn")
    expect(pageHtml).toContain("Finalize &amp; Generate")
    expect(pageHtml).toContain("Ctrl+P to finalize &amp; print")
    expect(pageHtml).toContain("Nature of Discharge")
    expect(pageHtml).toContain("cliniqo-datetime-grid")
    expect(pageHtml).toContain("cliniqo-datetime-input")
    expect(pageHtml).toContain('type="date"')
    expect(pageHtml).toContain('type="time"')
    expect(pageHtml).toContain('aria-label="Discharge Date"')
    expect(pageHtml).toContain('aria-label="Discharge Time"')
    expect(pageHtml).toContain("1. Chief Complaints")
    expect(pageHtml).toContain("2. Diagnosis")
    expect(pageHtml).toContain('class="input textarea" name="finalDiagnosis"')
    expect(pageHtml).toContain("Diagnosis")
    expect(pageHtml).not.toContain("Primary Diagnosis")
    expect((pageHtml.match(/class="dsc-two-col-row/g) || []).length).toBe(2)
    expect(pageHtml).toContain("3. General / Local Examination")
    expect(pageHtml).toContain("4. Systemic Examination")
    expect(pageHtml).toContain("5. Radiological Investigations")
    expect(pageHtml).toContain("6. Pathological Investigations")
    expect(pageHtml).toContain("7. Plan of Treatment")
    expect(pageHtml).toContain("8. Course of Hospital")
    expect(pageHtml).toContain("9. Treatment Given")
    expect(pageHtml).toContain("10. Discharge Advice / Follow-up")
    expect(pageHtml).toContain("vitals-grid")
    expect(pageHtml).toContain("Discharge Medications")
    expect(pageHtml).toContain("Add Radiological Investigation")
    expect(pageHtml).toContain("Add Pathological Investigation")
    expect(pageHtml).toContain("dsc-inv-textarea")
    expect(pageHtml).not.toContain("Result / Findings")
    expect(pageHtml).toContain("Add Medicine")
    expect(pageHtml).toContain("No discharge medicines added yet.")
    expect(pageHtml).not.toContain("dsc-collapsible-trigger")
    expect(pageHtml).not.toContain("dsc-collapsible-chevron")
    expect(pageHtml).toContain("dsc-section-card")
    expect(pageHtml).toContain("dsc-section-header")
    expect(pageHtml).toContain("dsc-section-body")
    expect(adm.status).toBe("UNDER_TREATMENT")

    // Draft preview renders cleanly without discharging the patient
    const draftPreviewHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={adm}
        dischargeRecord={{
          id: "draft-preview",
          clinic_id: clinicId,
          patient_id: patient.id,
          admission_id: adm.id,
          uhid: adm.uhid,
          admission_number: adm.admission_number,
          discharge_number: "DRAFT",
          admission_date: adm.admission_date,
          discharge_date: "2026-11-15T17:00",
          nature_of_discharge: "Discharged",
          final_diagnosis: "COPD with Type 2 Respiratory Failure",
          treatment_summary: "",
          procedures: [],
          discharge_medicines: [],
          discharge_instructions: "",
          follow_up_recommendations: "",
          attending_doctor_name: adm.attending_doctor_name,
          department: adm.department,
          ward: adm.ward,
          room: adm.room,
          bed: adm.bed,
          condition_at_discharge: "Improved",
          sync_status: "PENDING",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          local_version: 1,
        }}
        clinicId={clinicId}
        isDraftPreview={true}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(draftPreviewHtml).toContain("Draft Preview")
    expect(draftPreviewHtml).not.toContain("DISCHARGE SUMMARY / CARD")
    expect((await getPatientIpdAdmissions(clinicId, patient.id))[0]?.status).toBe(
      "UNDER_TREATMENT",
    )

    const saved = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: adm.id,
      discharge_date: "2026-11-15T17:00",
      nature_of_discharge: "Discharged",
      final_diagnosis: "COPD with Type 2 Respiratory Failure",
      secondary_diagnosis: "Acute exacerbation of asthma",
      associated_conditions: "Hypertension",
      chief_complaints: [
        "Severe breathlessness",
        "Cough with chest pain",
        "Fever",
      ],
      condition_at_discharge: "Improved",
      clinical_notes: "Admitted with COPD exacerbation; stabilized on BiPAP.",
      course_of_hospital:
        "70 yr female admitted with acute breathlessness and CO2 retention. Treated with IV antibiotics, PPI, antiemetics, nebulization, and BiPAP support.",
      vitals: {
        systolic: "150",
        diastolic: "80",
        heart_rate: "123",
        spo2: "70",
        temperature: "99.3",
        height: "158",
        weight: "56",
      },
      general_examination_findings: "Pallor nil, cyanosis mild on admission",
      systemic_cvs: "S1 S2 heard",
      systemic_cns: "Conscious and oriented",
      systemic_rs: "B/L wheezing and crepts ++",
      systemic_pa: "Soft, non-tender",
      radiological_investigations: [
        { date: "2026-11-11", name: "HRCT Thorax", findings: "WNL" },
        { date: "2026-11-11", name: "CXR", findings: "B/L hilar haziness ++" },
      ],
      pathological_investigations: [
        {
          date: "2026-11-11",
          name: "CBC & Renal",
          findings: "HB 9.7, WBC 9800, PLT 221000, CRP 22.4",
        },
        {
          date: "2026-11-14",
          name: "ABG & Electrolytes",
          findings: "PCO2 92.0, HCO3 41.7, Na 139, K 3.4",
        },
      ],
      treatment_plan_medical: "Medical Management",
      treatment_summary: "Oxygen supplementation and BiPAP as needed",
      treatment_given_medicines: [
        {
          name: "Emset",
          formulation: "Inj.",
          strength: "4 mg",
          dose: "4 mg",
          frequency: "BD",
          route: "IV",
          duration: "4 days",
          food: "",
          directions: "Slow IV",
        },
        {
          name: "Esopraz",
          formulation: "Inj.",
          strength: "40 mg",
          dose: "40 mg",
          frequency: "BD",
          route: "IV",
          duration: "4 days",
          food: "",
          directions: "",
        },
      ],
      procedures: [],
      discharge_medicines: [
        {
          name: "Cefixime",
          formulation: "Tab",
          strength: "200 mg",
          dose: "1 tab",
          frequency: "BD",
          route: "Oral",
          duration: "5 days",
          food: "After food",
          directions: "Complete course",
        },
      ],
      diet_instructions: "High-protein soft diet and warm fluids",
      activity_restrictions: "Avoid dust, smoke, and heavy exertion",
      wound_care: "",
      follow_up_date: "2026-11-22",
      discharge_instructions: "Continue inhaler spacer technique.",
      follow_up_recommendations: "OPD review after 7 days with repeat ABG",
      emergency_contact_number: "91460 62047",
      emergency_warning_message:
        "If you have any of the following symptoms, call immediately",
      emergency_warning_signs: [
        "Fever",
        "Breathing difficulty",
        "Altered consciousness",
      ],
      rmo_name: "Dr. Rohan Nair",
      rmo_qualification: "MBBS",
      consultant_name: "Dr. Dilip Bambale",
      consultant_qualification: "MD Medicine",
      consultant_registration: "MMC-44891",
    })

    expect(saved.secondary_diagnosis).toBe("Acute exacerbation of asthma")
    expect(saved.chief_complaints).toHaveLength(3)
    expect(saved.radiological_investigations).toHaveLength(2)
    expect(saved.pathological_investigations).toHaveLength(2)
    expect(saved.treatment_given_medicines?.[0]?.route).toBe("IV")
    expect(saved.emergency_contact_number).toBe("91460 62047")

    // Edit finalized discharge card seamlessly
    const edited = await updateIpdDischargeCard({
      ...saved,
      final_diagnosis: "COPD with Type 2 Respiratory Failure — Stabilized",
    })
    expect(edited.discharge_number).toBe(saved.discharge_number)
    expect(edited.local_version).toBe(2)

    const editModeHtml = renderToString(
      <DischargePage
        go={() => {}}
        patient={patient}
        admission={{ ...adm, status: "DISCHARGED" }}
        clinicId={clinicId}
        initialDischarge={edited}
        onFinalized={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(editModeHtml).toContain("Edit Discharge Card")
    expect(editModeHtml).toContain("Update Discharge Card")

    // Multi-page preview follows exact Sushrut section sequence & reuses prescription letterhead
    const previewHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={{ ...adm, status: "DISCHARGED" }}
        dischargeRecord={edited}
        clinicId={clinicId}
        isNewlyFinalized={true}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(previewHtml).toContain("rx-header")
    expect(previewHtml).not.toContain("DISCHARGE SUMMARY / CARD")
    expect(previewHtml).not.toContain("Page No :")
    expect(previewHtml).toContain('<div class="rx-page-number">Page 2 of')
    expect(previewHtml).toContain('class="dsc-patient-info"')
    expect(previewHtml).not.toContain("dsc-patient-box")
    expect(previewHtml.match(/PATIENT NAME/g)).toHaveLength(1)
    expect(previewHtml).toContain("ASHABAI THOKAL")
    expect(previewHtml).toContain("A/P NAYFAD")
    expect(previewHtml).toContain(edited.uhid)
    expect(previewHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')
    expect(previewHtml).toContain('<small class="dsc-sig-designation">RMO</small>')
    expect(previewHtml).toContain("91460 62047")
    expect(previewHtml).toContain("Medical Management")

    // Verify exact clinical section sequence in generated output
    const headingsOrder = [
      "Diagnosis :",
      "Chief Complaints on Admission :",
      "General/Local Examination :",
      "Systemic Examination :",
      "Radiological Investigations :",
      "Pathological Investigations :",
      "Plan of Treatment :",
      "Course of Hospital :",
      "Treatment Given :",
      "Discharge Advice",
    ]
    let prevPos = -1
    for (const h of headingsOrder) {
      const idx = previewHtml.indexOf(h)
      expect(idx).toBeGreaterThan(prevPos)
      prevPos = idx
    }

    // Strict patient isolation: Foreign discharge record is never shown for another patient
    const crossPatientPreview = renderToString(
      <DischargePreview
        go={() => {}}
        patient={otherPatient}
        admission={{
          ...adm,
          id: "adm-other",
          patient_id: otherPatient.id,
          uhid: "HMS-MUM-2026-000099",
          admission_number: "ADM-HMS-MUM-2026-000099",
          diagnosis: "Simple viral fever",
          admission_reason: "Fever",
        }}
        dischargeRecord={edited}
        clinicId={clinicId}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(crossPatientPreview).toContain("OTHER PATIENT")
    expect(crossPatientPreview).not.toContain("ASHABAI THOKAL")
    expect(crossPatientPreview).not.toContain("COPD with Type 2 Respiratory Failure")
  })

  it("automatically marks the authenticated primary doctor as RMO and displays doctor name with designation RMO in the signature section of Discharge Card", async () => {
    const testClinicId = "clinic-rmo-test"
    const testPatient: Patient = {
      id: "pat-rmo-test-1",
      name: "Ramesh Pawar",
      initials: "RP",
      age: 48,
      gender: "Male",
      phone: "+91 98200 11223",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }

    const sessionDoctorName = "Dr. Sameer Kulkarni"
    const sessionContext: DesktopSessionContext = {
      doctor_id: "doc-rmo-test-1",
      clinic_id: testClinicId,
      doctor_email: "sameer@clinic.test",
      doctor_name: sessionDoctorName,
      role: "DOCTOR",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }

    const recordWithoutRmo: LocalIpdDischargeRecord = {
      id: "dsc-no-rmo-1",
      clinic_id: testClinicId,
      admission_id: "adm-test-rmo",
      patient_id: testPatient.id,
      uhid: "HMS-MUM-2026-000001",
      admission_number: "ADM-HMS-MUM-2026-000001",
      discharge_number: "DSC-2026-000001",
      admission_date: "2026-11-20T10:00:00.000Z",
      discharge_date: "2026-11-24T12:00:00.000Z",
      final_diagnosis: "Bilateral Lobar Pneumonia",
      treatment_summary: "",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "",
      follow_up_recommendations: "",
      attending_doctor_name: "Dr. Dilip Bambale",
      department: "General Medicine",
      ward: "General Ward",
      room: "101",
      bed: "B1",
      consultant_name: "Dr. Dilip Bambale",
      nature_of_discharge: "Discharged",
      vitals: { systolic: "120", diastolic: "80", heart_rate: "76", spo2: "98", temperature: "98.4", height: "", weight: "" },
      radiological_investigations: [],
      pathological_investigations: [],
      sync_status: "SYNCED",
      local_version: 1,
      created_at: "2026-11-24T12:00:00.000Z",
      updated_at: "2026-11-24T12:00:00.000Z",
    }

    const previewHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={testPatient}
        admission={{
          id: "adm-test-rmo",
          clinic_id: testClinicId,
          patient_id: testPatient.id,
          uhid: "HMS-MUM-2026-000001",
          admission_number: "ADM-HMS-MUM-2026-000001",
          admission_date: "2026-11-20T10:00:00.000Z",
          discharged_at: "2026-11-24T12:00:00.000Z",
          admission_reason: "Breathlessness",
          diagnosis: "Bilateral Lobar Pneumonia",
          attending_doctor_name: "Dr. Dilip Bambale",
          department: "General Medicine",
          ward: "General Ward",
          room: "101",
          bed: "B1",
          has_discharge_card: true,
          status: "DISCHARGED",
          local_version: 1,
          sync_status: "SYNCED",
          created_at: "2026-11-20T10:00:00.000Z",
          updated_at: "2026-11-20T10:00:00.000Z",
        }}
        dischargeRecord={recordWithoutRmo}
        clinicId={testClinicId}
        desktopSession={sessionContext}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    // Verify the signature section contains Consultant (left) and RMO (right) with designations
    expect(previewHtml).toContain(sessionDoctorName.toUpperCase())
    expect(previewHtml).toContain("dsc-sig-designation")
    expect(previewHtml).toContain('<small class="dsc-sig-designation">RMO</small>')
    expect(previewHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')
    expect(previewHtml).toContain("DR. DILIP BAMBALE")
    expect(previewHtml).toContain("Page 1 of 1")

    // Verify DischargePage form automatically populates RMO with the authenticated doctor's name
    const dischargePageHtml = renderToString(
      <DischargePage
        go={() => {}}
        patient={testPatient}
        admission={{
          id: "adm-test-rmo",
          clinic_id: testClinicId,
          patient_id: testPatient.id,
          uhid: "HMS-MUM-2026-000001",
          admission_number: "ADM-HMS-MUM-2026-000001",
          admission_date: "2026-11-20T10:00:00.000Z",
          discharged_at: null,
          admission_reason: "Breathlessness",
          diagnosis: "Bilateral Lobar Pneumonia",
          attending_doctor_name: "Dr. Dilip Bambale",
          department: "General Medicine",
          ward: "General Ward",
          room: "101",
          bed: "B1",
          has_discharge_card: false,
          status: "ADMITTED",
          local_version: 1,
          sync_status: "SYNCED",
          created_at: "2026-11-20T10:00:00.000Z",
          updated_at: "2026-11-20T10:00:00.000Z",
        }}
        clinicId={testClinicId}
        desktopSession={sessionContext}
        onFinalized={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(dischargePageHtml).toContain("RMO (Resident Medical Officer)")
    expect(dischargePageHtml).toContain(`value="${sessionDoctorName}"`)
  })

  it("renders Discharge Card Layout settings with emergency visibility controls and excludes removed Hospital stamp / Warning signs UI", () => {
    const testClinicId = "clinic-layout-test"
    saveDischargeClinicConfig(testClinicId, {
      emergencyContactNumber: "+91 98765 43210",
      emergencyWarningMessage: "Contact emergency desk immediately",
      showEmergencyContact: false,
      showEmergencyWarning: true,
    })

    const layoutHtml = renderToString(
      <DischargeLayoutSettings go={() => {}} clinicId={testClinicId} />,
    ).replace(/<!-- -->/g, "")

    expect(layoutHtml).toContain("<h2>Discharge Card</h2>")
    expect(layoutHtml).toContain("Preview Discharge Card")
    expect(layoutHtml).toContain("A4 discharge card")
    expect(layoutHtml).not.toContain("discharge-settings-sample-preview")
    expect(layoutHtml).not.toContain("ROHAN DESHMUKH")
    expect(layoutHtml).not.toContain("Discharge Card Layout")
    expect(layoutHtml).not.toContain("Configure emergency warning details")
    expect(layoutHtml).not.toContain("Printed card visibility")
    expect(layoutHtml).not.toContain("Emergency warning details")
    expect(layoutHtml).toContain("Emergency Contact Number")
    expect(layoutHtml).toContain("Emergency Warning Message")
    expect(layoutHtml).toContain("+91 98765 43210")
    expect(layoutHtml).toContain("Contact emergency desk immediately")
    expect(layoutHtml).not.toContain("Hospital stamp")
    expect(layoutHtml).not.toContain("Warning signs shown")

    const rxSettingsHtml = renderToString(
      <PrescriptionSettings
        go={() => {}}
        bannerVisible={true}
        onBannerVisibleChange={() => {}}
        bannerImage={null}
        onBannerImageChange={() => {}}
        signatureImage={null}
        onSignatureImageChange={() => {}}
        showClinicLogo={true}
        onShowClinicLogoChange={() => {}}
        showClinicEmail={true}
        onShowClinicEmailChange={() => {}}
        showAllergyWarning={true}
        onShowAllergyWarningChange={() => {}}
        clinicId={testClinicId}
      />,
    ).replace(/<!-- -->/g, "")

    expect(rxSettingsHtml).not.toContain("Hospital stamp")
    expect(rxSettingsHtml).not.toContain("Warning signs shown")
    expect(rxSettingsHtml).not.toContain("Discharge card emergency warning instructions")

    const previewHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={{
          id: "pat-layout-1",
          displayId: "AAA-0010",
          name: "Test Patient",
          initials: "TP",
          age: 40,
          gender: "Male",
          phone: "9999999999",
          lastVisit: "20/11/2026",
          allergies: [],
          conditions: [],
        }}
        admission={{
          id: "adm-layout-1",
          clinic_id: testClinicId,
          patient_id: "pat-layout-1",
          uhid: "HMS-MUM-2026-000010",
          admission_number: "ADM-HMS-MUM-2026-000010",
          admission_date: "2026-11-20T10:00:00.000Z",
          discharged_at: null,
          admission_reason: "Viral Fever",
          diagnosis: "Viral Fever",
          attending_doctor_name: "Dr. Test",
          department: "General Medicine",
          ward: "General Ward",
          room: "101",
          bed: "B1",
          has_discharge_card: false,
          status: "ADMITTED",
          local_version: 1,
          sync_status: "SYNCED",
          created_at: "2026-11-20T10:00:00.000Z",
          updated_at: "2026-11-20T10:00:00.000Z",
        }}
        dischargeRecord={{
          id: "dsc-layout-1",
          clinic_id: testClinicId,
          patient_id: "pat-layout-1",
          admission_id: "adm-layout-1",
          uhid: "HMS-MUM-2026-000010",
          admission_number: "ADM-HMS-MUM-2026-000010",
          discharge_number: "DSC-0010",
          admission_date: "2026-11-20T10:00:00.000Z",
          discharge_date: "2026-11-21T10:00:00.000Z",
          final_diagnosis: "Viral Fever",
          treatment_summary: "",
          procedures: [],
          discharge_medicines: [],
          discharge_instructions: "",
          follow_up_recommendations: "",
          attending_doctor_name: "Dr. Test",
          department: "General Medicine",
          ward: "General Ward",
          room: "101",
          bed: "B1",
          emergency_contact_number: "+91 98765 43210",
          emergency_warning_message: "Contact emergency desk immediately",
          sync_status: "SYNCED",
          created_at: "2026-11-21T10:00:00.000Z",
          updated_at: "2026-11-21T10:00:00.000Z",
          local_version: 1,
        }}
        clinicId={testClinicId}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(previewHtml).toContain("Contact emergency desk immediately")
    expect(previewHtml).not.toContain("+91 98765 43210")
    expect(previewHtml).not.toContain("Hospital stamp / seal")

    const samplePreviewHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={{
          id: "sample-p",
          displayId: "SAMPLE 0001",
          patientCode: "SAMPLE 0001",
          uhid: "SAM2026000001",
          name: "Sample Patient",
          initials: "SP",
          age: 42,
          gender: "Male",
          phone: "+91 98201 11223",
          lastVisit: "30/11/2026",
          address: "Sample Address",
          allergies: [],
          conditions: [],
        }}
        admission={{
          id: "sample-a",
          clinic_id: testClinicId,
          patient_id: "sample-p",
          uhid: "SAM2026000001",
          admission_number: "202600001",
          admission_date: "2026-11-28T10:15",
          status: "DISCHARGED",
          discharged_at: "2026-11-30T16:30",
          admission_reason: "Fever",
          diagnosis: "Community-Acquired Pneumonia",
          attending_doctor_name: "Sample Consultant",
          department: "General Medicine",
          ward: "General Ward",
          room: "204",
          bed: "B-02",
          has_discharge_card: true,
          created_at: "2026-11-28T10:15:00.000Z",
          updated_at: "2026-11-30T16:30:00.000Z",
          local_version: 1,
          sync_status: "SYNCED",
        }}
        dischargeRecord={{
          id: "sample-r",
          clinic_id: testClinicId,
          patient_id: "sample-p",
          admission_id: "sample-a",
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
          final_diagnosis: "Community-Acquired Pneumonia",
          treatment_summary: "IV Antibiotics",
          procedures: [],
          chief_complaints: ["Fever"],
          general_examination_findings: "Afebrile",
          vitals: { systolic: "120", diastolic: "78", heart_rate: "78", spo2: "98", temperature: "98.4", height: "170", weight: "68" },
          treatment_plan_medical: "IV Antibiotics",
          discharge_medicines: [],
          discharge_instructions: "Complete course",
          follow_up_recommendations: "Review after 7 days",
          created_at: "2026-11-30T16:30:00.000Z",
          updated_at: "2026-11-30T16:30:00.000Z",
          local_version: 1,
          sync_status: "SYNCED",
        }}
        clinicId={testClinicId}
        desktopSession={{
          doctor_id: "doc-real",
          doctor_name: "Dr. Real LoggedIn",
          doctor_email: "real@clinic.com",
          clinic_id: testClinicId,
          role: "DOCTOR",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        }}
        returnPage="settings"
        isSamplePreview={true}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(samplePreviewHtml).toContain("Discharge Card Sample Preview")
    expect(samplePreviewHtml).toContain("Back to settings")
    expect(samplePreviewHtml).toContain("SAMPLE PATIENT")
    expect(samplePreviewHtml).toContain("SAMPLE 0001")
    expect(samplePreviewHtml).toContain("SAM2026000001")
    expect(samplePreviewHtml).toContain("202600001")
    expect(samplePreviewHtml).toContain("SAMPLE CONSULTANT")
    expect(samplePreviewHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')
    expect(samplePreviewHtml).toContain("<strong>DOCTOR</strong>")
    expect(samplePreviewHtml).toContain('<small class="dsc-sig-designation">RMO</small>')
    expect(samplePreviewHtml).toContain("Page 1 of 1")
    expect(samplePreviewHtml).not.toContain("Page 2 of")
    expect(samplePreviewHtml).not.toContain("Dr. Real LoggedIn")
    expect(samplePreviewHtml).not.toContain("Dr. Aarav Sharma")
    expect(samplePreviewHtml).not.toContain("DISCHARGE SUMMARY / CARD")
    expect(samplePreviewHtml).not.toContain("Page No :")
    expect(samplePreviewHtml).toContain("Sample preview using dummy patient and clinical data")
    expect(samplePreviewHtml).not.toContain("Edit discharge")
  })

  it("syncs updated IPD admission attending doctor to unfinalized Discharge Card consultant while preserving finalized discharge records", async () => {
    const clinicId = `clinic-adm-doc-sync-${Date.now()}`
    const patient: Patient = {
      id: "pat-sync-1",
      displayId: "AAA-0201",
      name: "Meera Joshi",
      initials: "MJ",
      age: 38,
      gender: "Female",
      phone: "9800000201",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }
    const adm = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patient.id,
      admission_date: "2026-12-01T09:00",
      admission_reason: "Acute appendicitis",
      diagnosis: "Acute Appendicitis",
      attending_doctor_name: "Dr. Old Consultant",
      department: "Surgery",
      ward: "Surgical Ward",
      room: "102",
      bed: "S-2",
    })

    const updatedAdm = await updateIpdAdmission({
      clinic_id: clinicId,
      admission_id: adm.id,
      attending_doctor_name: "Dr. New Consultant",
    })
    expect(updatedAdm.attending_doctor_name).toBe("Dr. New Consultant")

    const unfinalizedHtml = renderToString(
      <DischargePage
        go={() => {}}
        patient={patient}
        admission={updatedAdm}
        clinicId={clinicId}
        onFinalized={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(unfinalizedHtml).toContain('value="Dr. New Consultant"')

    const finalized = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: updatedAdm.id,
      discharge_date: "2026-12-02T11:00",
      nature_of_discharge: "Discharged",
      condition_at_discharge: "Improved",
      final_diagnosis: "Acute Appendicitis — Post-op",
      treatment_summary: "Appendectomy and IV antibiotics",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "Keep wound clean and dry",
      follow_up_recommendations: "Review after 7 days",
      consultant_name: "Dr. Historical Final Consultant",
      rmo_name: "Dr. RMO",
    })
    const finalizedHtml = renderToString(
      <DischargePage
        go={() => {}}
        patient={patient}
        admission={{ ...updatedAdm, status: "DISCHARGED", discharge_card_id: finalized.id }}
        clinicId={clinicId}
        initialDischarge={finalized}
        onFinalized={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(finalizedHtml).toContain('value="Dr. Historical Final Consultant"')
  })

  it("flows DischargePreview content continuously across A4 pages for short, medium, and long records without blank gaps or lost items", async () => {
    const clinicId = `clinic-flow-${Date.now()}`
    const patient: Patient = {
      id: "pat-flow-1",
      displayId: "PAT-501",
      uhid: "HMS2026000501",
      name: "Flow Test Patient",
      initials: "FT",
      age: 45,
      gender: "Male",
      phone: "9800000501",
      lastVisit: "Today",
      allergies: [],
      conditions: [],
    }
    const adm = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patient.id,
      admission_date: "2026-12-01T09:00",
      admission_reason: "Acute pain abdomen",
      diagnosis: "Acute Pancreatitis",
      attending_doctor_name: "Dr. Flow Consultant",
      department: "Medicine",
      ward: "Ward A",
      room: "105",
      bed: "B2",
    })

    // 1. Short discharge record -> 1 page, all content + signatures on Page 1
    const shortRecord = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: adm.id,
      discharge_date: "2026-12-02T10:00",
      nature_of_discharge: "Discharged",
      condition_at_discharge: "Stable",
      final_diagnosis: "Acute Gastritis",
      treatment_summary: "IV Pantoprazole and oral antacids",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "Avoid spicy food",
      follow_up_recommendations: "OPD after 5 days",
      consultant_name: "Dr. Flow Consultant",
      rmo_name: "Dr. Flow RMO",
    })
    const shortHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={{ ...adm, status: "DISCHARGED" }}
        dischargeRecord={shortRecord}
        clinicId={clinicId}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(shortHtml).toContain("Page 1 of 1")
    expect(shortHtml).not.toContain("printable-discharge-page-2")
    expect(shortHtml).toContain("Acute Gastritis")
    expect(shortHtml).toContain("IV Pantoprazole and oral antacids")

    // 2. Long discharge record with many investigations, long notes, and extensive advice -> flows continuously across multiple pages without losing any item
    const manyPath = Array.from({ length: 18 }, (_, i) => ({
      date: "2026-12-01",
      name: `Pathology Panel ${i + 1}`,
      findings: `Within expected post-treatment range (${i + 1})`,
    }))
    const manyRad = Array.from({ length: 10 }, (_, i) => ({
      date: "2026-12-01",
      name: `Radiology Scan ${i + 1}`,
      findings: `Within expected post-treatment range (${i + 1})`,
    }))
    const longCourse = Array.from(
      { length: 12 },
      (_, i) =>
        `Hospital Day ${i + 1}: Patient remained hemodynamically stable with gradual improvement in clinical parameters and oral intake.`,
    ).join("\n")

    const longRecord = {
      ...shortRecord,
      final_diagnosis: "Acute Pancreatitis with Pleural Effusion",
      chief_complaints_text: "Severe epigastric pain radiating to back\nNausea and vomiting for 2 days",
      radiological_investigations: manyRad,
      pathological_investigations: manyPath,
      treatment_plan_medical: "IV fluids, analgesics, PPI, broad-spectrum antibiotics",
      treatment_plan_surgical: "Conservative management; no surgical intervention required",
      course_of_hospital: longCourse,
      treatment_summary:
        "Inj. Meropenem 1g IV TDS\nInj. Pantoprazole 40mg IV OD\nInj. Paracetamol 1g IV SOS\nIV Normal Saline @ 100ml/hr",
      discharge_medicines_text:
        "Tab. Pantoprazole 40mg 1-0-0 before breakfast x 14 days\nCap. Pancreatin 25000 IU 1-1-1 with meals x 30 days",
      diet_instructions: "Low-fat soft bland diet, plenty of oral fluids",
      activity_restrictions: "Avoid strenuous exertion for 2 weeks",
      discharge_instructions: "Report immediately if severe abdominal pain or fever recurs",
      follow_up_recommendations: "Gastroenterology OPD after 7 days with repeat LFT & Amylase",
    }

    const longHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={{ ...adm, status: "DISCHARGED" }}
        dischargeRecord={longRecord}
        clinicId={clinicId}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    // Must flow across multiple pages and include Radiological Investigations on Page 1 (before Page 2 starts)
    expect(longHtml).toContain("printable-discharge-page-2")
    const page2SplitIdx = longHtml.indexOf('id="printable-discharge-page-2"')
    const page1Html = longHtml.slice(0, page2SplitIdx)
    const afterPage1Html = longHtml.slice(page2SplitIdx)

    // Patient info exclusively on Page 1
    expect(page1Html).toContain("dsc-patient-info")
    expect(afterPage1Html).not.toContain("dsc-patient-info")

    // Radiological Investigations starts on Page 1 (not pushed unnecessarily to Page 2)
    expect(page1Html).toContain("Radiological Investigations :")

    // Clinic & Doctor banner is on Page 1 only by default (hidden on subsequent pages)
    expect(afterPage1Html).not.toContain("rx-header")

    // All investigation items preserved without loss
    expect(longHtml).toContain("Radiology Scan 1")
    expect(longHtml).toContain("Radiology Scan 10")
    expect(longHtml).toContain("Pathology Panel 1")
    expect(longHtml).toContain("Pathology Panel 18")
    expect(longHtml).toContain("Hospital Day 12:")
    expect(longHtml).toContain("Cap. Pancreatin 25000 IU")
  })

  it("persists Discharge Card layout preferences independently from Prescription Layout and applies showAllergyWarning in DischargePreview", async () => {
    const clinicId = `clinic-dsc-indep-${Date.now()}`

    savePrescriptionLayoutPreferences(
      {
        bannerVisible: false,
        showClinicLogo: false,
        showClinicEmail: false,
        showAllergyWarning: false,
        topSpacingMm: 25,
        bannerImage: { src: "data:image/png;base64,RXBANNER", name: "rx-banner.png" },
        signatureImage: { src: "data:image/png;base64,RXSIG", name: "rx-sig.png" },
      },
      clinicId,
    )

    saveDischargeLayoutPreferences(
      {
        bannerVisible: true,
        showClinicLogo: true,
        showClinicEmail: true,
        showAllergyWarning: false,
        topSpacingMm: 14,
        bannerImage: { src: "data:image/png;base64,DSCBANNER", name: "dsc-banner.png" },
        signatureImage: { src: "data:image/png;base64,DSCSIG", name: "dsc-sig.png" },
      },
      clinicId,
    )

    const loadedRx = loadPrescriptionLayoutPreferences(clinicId)
    const loadedDsc = loadDischargeLayoutPreferences(clinicId)

    expect(loadedRx.bannerImage?.name).toBe("rx-banner.png")
    expect(loadedRx.signatureImage?.name).toBe("rx-sig.png")
    expect(loadedRx.topSpacingMm).toBe(25)
    expect(loadedRx.bannerVisible).toBe(false)

    expect(loadedDsc.bannerImage?.name).toBe("dsc-banner.png")
    expect(loadedDsc.signatureImage?.name).toBe("dsc-sig.png")
    expect(loadedDsc.topSpacingMm).toBe(14)
    expect(loadedDsc.bannerVisible).toBe(true)
    expect(loadedDsc.showAllergyWarning).toBe(false)

    const settingsHtml = renderToString(
      <DischargeLayoutSettings go={() => {}} clinicId={clinicId} layout={loadedDsc} />,
    ).replace(/<!-- -->/g, "")
    expect(settingsHtml).toContain("Show discharge card banner")
    expect(settingsHtml).toContain("Show clinic logo")
    expect(settingsHtml).toContain("Show clinic email")
    expect(settingsHtml).toContain("Include allergy warning")
    expect(settingsHtml).toContain("dsc-banner.png")
    expect(settingsHtml).toContain("dsc-sig.png")
    expect(settingsHtml).toContain("14 mm")

    const patient: Patient = {
      id: "pat-allergy-toggle",
      displayId: "PAT-601",
      uhid: "HMS2026000601",
      name: "Allergy Toggle Patient",
      initials: "AT",
      age: 35,
      gender: "Female",
      phone: "9800000601",
      lastVisit: "Today",
      allergies: ["Penicillin"],
      conditions: [],
    }
    const adm = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patient.id,
      admission_date: "2026-12-01T09:00",
      admission_reason: "Fever",
      diagnosis: "Viral Fever",
      attending_doctor_name: "Dr. Consultant",
      department: "Medicine",
      ward: "General",
      room: "101",
      bed: "B1",
    })
    const rec = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: adm.id,
      discharge_date: "2026-12-02T10:00",
      nature_of_discharge: "Discharged",
      condition_at_discharge: "Improved",
      final_diagnosis: "Viral Fever",
      treatment_summary: "Supportive care",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "Rest",
      follow_up_recommendations: "OPD in 5 days",
      consultant_name: "Dr. Consultant",
      rmo_name: "Dr. RMO",
    })

    const hiddenAllergyHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={{ ...adm, status: "DISCHARGED" }}
        dischargeRecord={rec}
        clinicId={clinicId}
        bannerVisible={loadedDsc.bannerVisible}
        bannerImage={loadedDsc.bannerImage}
        signatureImage={loadedDsc.signatureImage}
        showClinicLogo={loadedDsc.showClinicLogo}
        showClinicEmail={loadedDsc.showClinicEmail}
        showAllergyWarning={false}
        topSpacingMm={loadedDsc.topSpacingMm}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    expect(hiddenAllergyHtml).not.toContain("rx-allergy-label")
    expect(hiddenAllergyHtml).toContain("data:image/png;base64,DSCBANNER")
    expect(hiddenAllergyHtml).toContain("data:image/png;base64,DSCSIG")
    expect(hiddenAllergyHtml).toContain("--rx-top-spacing:14mm")

    // Verify dynamic top spacing & collapsed hidden header elements across all combinations
    const renderCombo = (opts: {
      bannerVisible: boolean
      showClinicLogo: boolean
      showClinicEmail: boolean
      topSpacingMm: number
    }) =>
      renderToString(
        <DischargePreview
          go={() => {}}
          patient={patient}
          admission={{ ...adm, status: "DISCHARGED" }}
          dischargeRecord={rec}
          clinicId={clinicId}
          bannerVisible={opts.bannerVisible}
          bannerImage={null}
          showClinicLogo={opts.showClinicLogo}
          showClinicEmail={opts.showClinicEmail}
          showAllergyWarning={true}
          topSpacingMm={opts.topSpacingMm}
          onEditDischarge={() => {}}
        />,
      ).replace(/<!-- -->/g, "")

    // 1. All header elements visible (auto-sized header slot, logo present)
    const allVisibleHtml = renderCombo({
      bannerVisible: true,
      showClinicLogo: true,
      showClinicEmail: true,
      topSpacingMm: 0,
    })
    expect(allVisibleHtml).toContain("dsc-banner-slot-auto")
    expect(allVisibleHtml).toContain("rx-logo")
    expect(allVisibleHtml).not.toContain("rx-content-hidden")

    // 2. All header elements hidden at 0mm -> zero .rx-banner-slot / .rx-header / .rx-logo
    const allHidden0Html = renderCombo({
      bannerVisible: false,
      showClinicLogo: false,
      showClinicEmail: false,
      topSpacingMm: 0,
    })
    expect(allHidden0Html).not.toContain("rx-banner-slot")
    expect(allHidden0Html).not.toContain("rx-header")
    expect(allHidden0Html).not.toContain("rx-logo")
    expect(allHidden0Html).toContain("--rx-top-spacing:0mm")

    // 3. Banner visible, logo hidden -> header present, .rx-logo completely removed
    const bannerOnlyLogoHiddenHtml = renderCombo({
      bannerVisible: true,
      showClinicLogo: false,
      showClinicEmail: true,
      topSpacingMm: 0,
    })
    expect(bannerOnlyLogoHiddenHtml).toContain("rx-header")
    expect(bannerOnlyLogoHiddenHtml).not.toContain("rx-logo")

    // 4. All header elements hidden with 30mm and 60mm top spacing
    const allHidden30Html = renderCombo({
      bannerVisible: false,
      showClinicLogo: false,
      showClinicEmail: false,
      topSpacingMm: 30,
    })
    expect(allHidden30Html).not.toContain("rx-banner-slot")
    expect(allHidden30Html).toContain("padding-top:calc(40px + 30mm)")
    expect(allHidden30Html).toContain("--rx-top-spacing:30mm")

    const allHidden60Html = renderCombo({
      bannerVisible: false,
      showClinicLogo: false,
      showClinicEmail: false,
      topSpacingMm: 60,
    })
    expect(allHidden60Html).not.toContain("rx-banner-slot")
    expect(allHidden60Html).toContain("padding-top:calc(40px + 60mm)")
    expect(allHidden60Html).toContain("--rx-top-spacing:60mm")
  })

  it("renders structured Discharge Medication editor in Section 10 with saved discharge_medicines and uppercases patient info in DischargePreview", () => {
    const clinicId = `clinic-dsc-meds-${Date.now()}`
    const patient: Patient = {
      id: "pat-dsc-meds-1",
      displayId: "AAA-0999",
      uhid: "HMS2026000999",
      name: "Rahul Sharma",
      initials: "RS",
      age: 42,
      gender: "Male",
      phone: "9876500001",
      address: "42 Park Avenue, Medical District",
      allergies: [],
      conditions: [],
      lastVisit: "03/12/2026",
    }
    const admission: LocalIpdAdmissionRecord = {
      id: "adm-dsc-meds-1",
      clinic_id: clinicId,
      patient_id: patient.id,
      uhid: patient.uhid!,
      admission_number: "2026000999",
      attending_doctor_name: "Dr. Dilip Bambale",
      admission_date: "2026-12-01T10:00",
      discharged_at: null,
      admission_reason: "Viral Fever",
      diagnosis: "Viral Fever",
      department: "General Medicine",
      ward: "General Ward",
      room: "101",
      bed: "B1",
      status: "UNDER_TREATMENT",
      has_discharge_card: false,
      sync_status: "PENDING",
      local_version: 1,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
    }
    const record: LocalIpdDischargeRecord = {
      id: "dsc-meds-rec-1",
      clinic_id: clinicId,
      patient_id: patient.id,
      admission_id: admission.id,
      uhid: patient.uhid!,
      admission_number: admission.admission_number,
      discharge_number: "DSC-2026-0999",
      admission_date: admission.admission_date,
      discharge_date: "2026-12-03T11:00",
      final_diagnosis: "Viral Fever",
      treatment_summary: "IV fluids and antipyretics",
      procedures: [],
      discharge_medicines: [
        {
          name: "Paracetamol",
          formulation: "Tablet",
          strength: "650 mg",
          dose: "1 tablet",
          frequency: "Three times daily",
          duration: "5 days",
          food: "After food",
          directions: "",
          route: null,
        },
      ],
      discharge_instructions: "Adequate hydration",
      follow_up_recommendations: "Review after 5 days",
      attending_doctor_name: "Dr. Dilip Bambale",
      department: "General Medicine",
      ward: "General Ward",
      room: "101",
      bed: "B1",
      condition_at_discharge: "Improved",
      sync_status: "PENDING",
      local_version: 1,
      created_at: "2026-12-03T11:00:00Z",
      updated_at: "2026-12-03T11:00:00Z",
    }

    const editorHtml = renderToString(
      <DischargePage
        go={vi.fn()}
        patient={patient}
        admission={admission}
        clinicId={clinicId}
        initialDischarge={record}
        onFinalized={vi.fn()}
      />,
    )
    expect(editorHtml).toContain("dsc-med-editor")
    expect(editorHtml).toContain("Add Medicine")
    expect(editorHtml).toContain("dsc-meds-subsection")
    expect(editorHtml).toContain("dsc-med-add-top")
    expect(editorHtml).toContain("Paracetamol")
    expect(editorHtml).toContain("650 mg")
    expect(editorHtml).toContain('data-testid="header-save-discharge-draft-btn"')
    expect(editorHtml).toContain('data-testid="header-finalize-discharge-btn"')
    expect(editorHtml).toContain('data-testid="save-discharge-draft-btn"')
    expect(editorHtml).toContain('data-testid="finalize-discharge-btn"')

    const previewHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patient}
        admission={admission}
        dischargeRecord={record}
        clinicId={clinicId}
        onEditDischarge={vi.fn()}
      />,
    )
    expect(previewHtml).toContain("RAHUL SHARMA")
    expect(previewHtml).toContain("42 PARK AVENUE, MEDICAL DISTRICT")
    const normalizedPreviewHtml = previewHtml.replace(/<!-- -->/g, "")
    expect(normalizedPreviewHtml).toContain("MEDICINE ON DISCHARGE :")
    expect(normalizedPreviewHtml).toContain("rx-medicines")
    expect(normalizedPreviewHtml).toContain("Tablet · Paracetamol")
    expect(normalizedPreviewHtml).toContain("650 mg")
    expect(patient.name).toBe("Rahul Sharma")
  })

  it("supports multi-doctor IPD assignment, deduplication, updates, Patient Info tabs, and Discharge Card rendering", async () => {
    const clinicId = `clinic-multi-doc-${Date.now()}`
    const patient: Patient = {
      id: `pat-multi-${Date.now()}`,
      name: "Sneha Deshmukh",
      initials: "SD",
      age: 46,
      gender: "Female",
      phone: "9876500112",
      lastVisit: "04/12/2026",
      allergies: [],
      conditions: [],
      uhid: "HMS-2026-0091",
    }

    const admitted = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: patient.id,
      admission_date: "2026-12-04T09:00",
      admission_reason: "Post-op care",
      diagnosis: "Appendicitis",
      attending_doctor_id: "doc-primary",
      attending_doctor_name: "Dr. Arvind Joshi",
      attending_doctor_qualification: "MS General Surgery",
      additional_doctors: [
        {
          id: "doc-primary",
          name: "Dr. Arvind Joshi", // duplicate of primary should be stripped
          qualification: "MS General Surgery",
        },
        {
          id: "doc-c1",
          name: "Dr. Neha Kulkarni",
          qualification: "MD Anaesthesia",
        },
        {
          id: "doc-c2",
          name: "Dr. Vikram Patel",
          qualification: "MD Medicine",
        },
        {
          id: "doc-c1",
          name: "Dr. Neha Kulkarni", // duplicate additional should be stripped
        },
      ],
      department: "Surgery",
      ward: "Surgical Ward",
      room: "204",
      bed: "B-2",
    })

    expect(admitted.attending_doctor_name).toBe("Dr. Arvind Joshi")
    expect(admitted.additional_doctors).toHaveLength(2)
    expect(admitted.additional_doctors?.map((d) => d.name)).toEqual([
      "Dr. Neha Kulkarni",
      "Dr. Vikram Patel",
    ])

    // Unrelated update (e.g. bed transfer) preserves existing additional_doctors
    const afterUnrelatedUpdate = await updateIpdAdmission({
      clinic_id: clinicId,
      admission_id: admitted.id,
      bed: "B-3",
    })
    expect(afterUnrelatedUpdate.bed).toBe("B-3")
    expect(afterUnrelatedUpdate.additional_doctors?.map((d) => d.name)).toEqual([
      "Dr. Neha Kulkarni",
      "Dr. Vikram Patel",
    ])

    // Updating doctors (removing one, keeping one) persists cleanly
    const afterDoctorUpdate = await updateIpdAdmission({
      clinic_id: clinicId,
      admission_id: admitted.id,
      additional_doctors: [
        {
          id: "doc-c2",
          name: "Dr. Vikram Patel",
          qualification: "MD Medicine",
        },
      ],
    })
    expect(afterDoctorUpdate.additional_doctors?.map((d) => d.name)).toEqual([
      "Dr. Vikram Patel",
    ])

    // IpdAdmissionModal renders multi-doctor selector with existing additional doctors
    const modalHtml = renderToString(
      <IpdAdmissionModal
        isOpen={true}
        onClose={vi.fn()}
        patient={patient}
        clinicId={clinicId}
        editingAdmission={afterUnrelatedUpdate}
        onSuccess={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")
    expect(modalHtml).toContain("Incharge Dr.")
    expect(modalHtml).toContain("Add Doctor")
    expect(modalHtml).toContain("Incharge Dr. 2")
    expect(modalHtml).toContain("Incharge Dr. 3")
    expect(modalHtml).toContain("Dr. Arvind Joshi")
    expect(modalHtml).toContain("Dr. Neha Kulkarni")
    expect(modalHtml).toContain("Dr. Vikram Patel")
    expect(modalHtml).toContain('aria-label="Remove Doctor 2"')
    expect(modalHtml).toContain('aria-label="Remove Doctor 3"')

    // OverviewTab & IpdAdmissionsTab display sequential Incharge Dr. designations
    const overviewHtml = renderToString(
      <OverviewTab
        go={vi.fn()}
        hasHistory={false}
        patient={patient}
        ipdAdmissions={[afterUnrelatedUpdate]}
      />,
    ).replace(/<!-- -->/g, "")
    expect(overviewHtml).toContain("<dt>Incharge Dr.</dt><dd>Dr. Arvind Joshi</dd>")
    expect(overviewHtml).toContain("<dt>Incharge Dr. 2</dt><dd>Dr. Neha Kulkarni</dd>")
    expect(overviewHtml).toContain("<dt>Incharge Dr. 3</dt><dd>Dr. Vikram Patel</dd>")

    const admissionsHtml = renderToString(
      <IpdAdmissionsTab
        patient={patient}
        admissions={[afterUnrelatedUpdate]}
      />,
    ).replace(/<!-- -->/g, "")
    expect(admissionsHtml).toContain("<dt>Incharge Dr.</dt><dd>Dr. Arvind Joshi</dd>")
    expect(admissionsHtml).toContain("<dt>Incharge Dr. 2</dt><dd>Dr. Neha Kulkarni</dd>")
    expect(admissionsHtml).toContain("<dt>Incharge Dr. 3</dt><dd>Dr. Vikram Patel</dd>")

    // DischargeCard snapshots and renders Incharge Dr., Incharge Dr. 2, Incharge Dr. 3
    const dischargeRecord = await dischargeIpdPatient({
      clinic_id: clinicId,
      admission_id: admitted.id,
      discharge_date: "2026-12-06T11:00",
      final_diagnosis: "Appendicitis (Resolved)",
      treatment_summary: "Laparoscopic appendectomy",
      procedures: ["Appendectomy"],
      discharge_medicines: [],
      discharge_instructions: "Rest for 1 week",
      follow_up_recommendations: "Review after 7 days",
      attending_doctor_name: afterUnrelatedUpdate.attending_doctor_name,
      additional_doctors: afterUnrelatedUpdate.additional_doctors,
    })

    const dischargeHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patient}
        admission={afterUnrelatedUpdate}
        dischargeRecord={dischargeRecord}
        clinicId={clinicId}
        onEditDischarge={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")
    const dischargeHeaderHtml = dischargeHtml.split('class="dsc-patient-info"')[0]
    expect(dischargeHeaderHtml).not.toContain("INCHARGE DR.")
    expect(dischargeHeaderHtml).not.toContain("DR. ARVIND JOSHI")
    expect(dischargeHeaderHtml).not.toContain("DR. NEHA KULKARNI")
    expect(dischargeHeaderHtml).not.toContain("DR. VIKRAM PATEL")
    const dischargePatientInfoHtml = dischargeHtml.slice(
      dischargeHtml.indexOf('<section class="dsc-patient-info">'),
      dischargeHtml.indexOf("</section>", dischargeHtml.indexOf('<section class="dsc-patient-info">')) +
        "</section>".length,
    )
    expect(dischargePatientInfoHtml).not.toContain("INCHARGE DR.")
    expect(dischargePatientInfoHtml).not.toContain("DR. ARVIND JOSHI")
    expect(dischargePatientInfoHtml).not.toContain("DR. NEHA KULKARNI")
    expect(dischargePatientInfoHtml).not.toContain("DR. VIKRAM PATEL")
    expect(dischargePatientInfoHtml).toContain("<span>PHONE</span>")
    expect(dischargeHtml).toContain("DR. ARVIND JOSHI")
    expect(dischargeHtml).toContain("DR. NEHA KULKARNI")
    expect(dischargeHtml).toContain("DR. VIKRAM PATEL")
  })

  it("renders Discharge Card banner on page 1 only by default, and repeats on subsequent pages when enabled in settings", () => {
    const settingsHtml = renderToString(
      <DischargeLayoutSettings
        go={vi.fn()}
        clinicId="clinic-banner-test"
      />,
    ).replace(/<!-- -->/g, "")
    expect(settingsHtml).toContain("Show banner on subsequent pages")

    const longText = Array.from({ length: 24 }, (_, i) =>
      `Day ${i + 1}: Patient remained hemodynamically stable with regular monitoring, physiotherapy, and step-down oral medications.`,
    ).join("\n")

    const longPatient: Patient = {
      id: "pat-multipage-1",
      name: "Kavita Rao",
      initials: "KR",
      age: 52,
      gender: "Female",
      phone: "9876500199",
      lastVisit: "04/12/2026",
      allergies: [],
      conditions: [],
      uhid: "HMS-2026-0111",
    }
    const longAdmission: any = {
      id: "adm-multipage-1",
      clinic_id: "clinic-banner-test",
      patient_id: longPatient.id,
      uhid: "HMS-2026-0111",
      admission_number: "ADM-2026-0111",
      admission_date: "2026-12-01T09:00",
      status: "DISCHARGED",
      discharged_at: "2026-12-04T11:00",
      admission_reason: "Severe respiratory tract infection",
      diagnosis: "Community-Acquired Pneumonia",
      attending_doctor_name: "Dr. Arvind Joshi",
      department: "Medicine",
      ward: "ICU",
      room: "101",
      bed: "ICU-1",
    }
    const longDischarge: any = {
      id: "dsc-multipage-1",
      clinic_id: "clinic-banner-test",
      admission_id: longAdmission.id,
      patient_id: longPatient.id,
      uhid: "HMS-2026-0111",
      admission_number: "ADM-2026-0111",
      discharge_number: "DSC-2026-0111",
      admission_date: longAdmission.admission_date,
      discharge_date: "2026-12-04T11:00",
      final_diagnosis: "Community-Acquired Pneumonia",
      treatment_summary: longText,
      course_of_hospital: longText,
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: longText,
      follow_up_recommendations: "Review after 5 days",
      attending_doctor_name: "Dr. Arvind Joshi",
      department: "Medicine",
      ward: "ICU",
      room: "101",
      bed: "ICU-1",
    }

    const defaultHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={longPatient}
        admission={longAdmission}
        dischargeRecord={longDischarge}
        clinicId="clinic-banner-test"
        bannerVisible={true}
        onEditDischarge={vi.fn()}
      />,
    )
    const defaultPageCount = (defaultHtml.match(/id="printable-discharge-page-/g) || []).length
    const defaultHeaderCount = (defaultHtml.match(/class="rx-header/g) || []).length
    expect(defaultPageCount).toBeGreaterThanOrEqual(2)
    expect(defaultHeaderCount).toBe(1)

    const repeatedHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={longPatient}
        admission={longAdmission}
        dischargeRecord={longDischarge}
        clinicId="clinic-banner-test"
        bannerVisible={true}
        showBannerOnSubsequentPages={true}
        onEditDischarge={vi.fn()}
      />,
    )
    const repeatedPageCount = (repeatedHtml.match(/id="printable-discharge-page-/g) || []).length
    const repeatedHeaderCount = (repeatedHtml.match(/class="rx-header/g) || []).length
    expect(repeatedPageCount).toBeGreaterThanOrEqual(2)
    expect(repeatedHeaderCount).toBe(repeatedPageCount)
  })

  it("renders Pathological Investigations as a dynamic 4-5 column date-above-value table and wraps >5 entries into additional rows", () => {
    const patient: Patient = {
      id: "pat-path-tbl-1",
      name: "Meena Joshi",
      initials: "MJ",
      age: 44,
      gender: "Female",
      phone: "9876500222",
      lastVisit: "04/12/2026",
      allergies: [],
      conditions: [],
      uhid: "HMS-2026-0222",
    }
    const admission: any = {
      id: "adm-path-tbl-1",
      clinic_id: "clinic-path-test",
      patient_id: patient.id,
      uhid: "HMS-2026-0222",
      admission_number: "ADM-2026-0222",
      admission_date: "2026-12-01T09:00",
      status: "DISCHARGED",
      discharged_at: "2026-12-04T11:00",
      admission_reason: "Fever",
      diagnosis: "Viral Fever",
      attending_doctor_name: "Dr. Arvind Joshi",
      department: "Medicine",
      ward: "General Ward",
      room: "102",
      bed: "B-4",
    }
    const discharge: any = {
      id: "dsc-path-tbl-1",
      clinic_id: "clinic-path-test",
      admission_id: admission.id,
      patient_id: patient.id,
      uhid: "HMS-2026-0222",
      admission_number: "ADM-2026-0222",
      discharge_number: "DSC-2026-0222",
      admission_date: admission.admission_date,
      discharge_date: "2026-12-04T11:00",
      final_diagnosis: "Viral Fever",
      treatment_summary: "Supportive care",
      procedures: [],
      discharge_medicines: [],
      pathological_investigations: [
        { date: "2026-12-01", name: "CBC", findings: "Hb 12.1" },
        { date: "2026-12-01", name: "CRP", findings: "14 mg/L" },
        { date: "2026-12-02", name: "ESR", findings: "22 mm/hr" },
        { date: "2026-12-02", name: "LFT", findings: "Normal" },
        { date: "2026-12-03", name: "RFT", findings: "Creatinine 0.9" },
        { date: "2026-12-03", name: "Electrolytes", findings: "Na 139 / K 4.1" },
        { date: "2026-12-04", name: "Urine R/M", findings: "Clear" },
      ],
      discharge_instructions: "Rest",
      follow_up_recommendations: "Review in 5 days",
      attending_doctor_name: "Dr. Arvind Joshi",
      department: "Medicine",
      ward: "General Ward",
      room: "102",
      bed: "B-4",
    }

    const html = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patient}
        admission={admission}
        dischargeRecord={discharge}
        clinicId="clinic-path-test"
        onEditDischarge={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain('class="dsc-path-table"')
    expect(html).toContain('class="dsc-path-date-row"')
    expect(html).toContain('class="dsc-path-val-row"')
    expect((html.match(/class="dsc-path-table"/g) || []).length).toBe(1)
    expect((html.match(/class="dsc-path-date-row"/g) || []).length).toBe(2)
    expect((html.match(/class="dsc-path-val-row"/g) || []).length).toBe(2)
    expect((html.match(/<col style="width:20\.0000%"/g) || []).length).toBe(5)
    expect((html.match(/<th><\/th>/g) || []).length).toBe(0)
    expect((html.match(/<td><\/td>/g) || []).length).toBe(0)
    expect(html).toContain("01/12/2026")
    expect(html).toContain("04/12/2026")
    expect(html).toContain("CBC")
    expect(html).toContain("Hb 12.1")
    expect(html).toContain("Electrolytes")
    expect(html).toContain("Urine R/M")
  })

  it("handles consultant deduplication, missing doctors, long multi-consultant names, and sample-vs-actual print container parity", async () => {
    expect(
      resolveAdditionalConsultantNames(
        [
          { name: "Arvind Joshi" },
          { name: "Neha Kulkarni" },
          { name: "dr. neha kulkarni" },
          { name: "N/A" },
          { name: "—" },
          { name: "Vikram Patel" },
        ],
        "Dr. Arvind Joshi",
      ),
    ).toEqual(["Dr. Neha Kulkarni", "Dr. Vikram Patel"])

    const patient: Patient = {
      id: "pat-multi-doc-edge",
      displayId: "AAA-0088",
      name: "Meera Narayanan",
      initials: "MN",
      age: 48,
      gender: "Female",
      phone: "9876543210",
      address: "Mumbai",
      lastVisit: "2026-12-06",
      allergies: [],
      conditions: [],
    }

    const noDoctorsAdmission = {
      id: "adm-no-doc",
      clinic_id: "clinic-edge",
      patient_id: patient.id,
      uhid: "HMS-2026-0088",
      admission_number: "IPD-0088",
      admission_date: "2026-12-01T09:00",
      status: "ADMITTED",
      admission_reason: "Observation",
      diagnosis: "Observation",
      attending_doctor_name: "N/A",
      additional_doctors: [{ name: "—" }, { name: "unknown" }],
      has_discharge_card: false,
      sync_status: "PENDING",
      local_version: 1,
      created_at: "2026-12-01T09:00:00Z",
      updated_at: "2026-12-01T09:00:00Z",
    } as any

    const overviewNoDocs = renderToString(
      <OverviewTab
        go={vi.fn()}
        hasHistory={false}
        patient={patient}
        ipdAdmissions={[noDoctorsAdmission]}
      />,
    ).replace(/<!-- -->/g, "")
    expect(overviewNoDocs).not.toContain("Incharge Dr.")
    expect(overviewNoDocs).not.toContain("Incharge Dr. 2")

    const tabsNoDocs = renderToString(
      <IpdAdmissionsTab patient={patient} admissions={[noDoctorsAdmission]} />,
    ).replace(/<!-- -->/g, "")
    expect(tabsNoDocs).not.toContain("Incharge Dr.")
    expect(tabsNoDocs).not.toContain("Incharge Dr. 2")

    const multiLongAdmission = {
      ...noDoctorsAdmission,
      id: "adm-long-docs",
      status: "DISCHARGED",
      attending_doctor_name: "Dr. Chandrashekhar Venkataraman",
      additional_doctors: [
        { name: "Dr. Chandrashekhar Venkataraman" },
        { name: "Dr. Padmavathi Krishnamurthy" },
        { name: "Dr. Subramanian Balasubramanian" },
        { name: "dr. padmavathi krishnamurthy" },
      ],
    } as any

    const multiLongDischarge = {
      id: "dsc-long-docs",
      clinic_id: "clinic-edge",
      patient_id: patient.id,
      admission_id: multiLongAdmission.id,
      uhid: multiLongAdmission.uhid,
      admission_number: multiLongAdmission.admission_number,
      discharge_number: "DSC-2026-0088",
      admission_date: multiLongAdmission.admission_date,
      discharge_date: "2026-12-06T12:00",
      attending_doctor_name: multiLongAdmission.attending_doctor_name,
      consultant_name: multiLongAdmission.attending_doctor_name,
      additional_doctors: multiLongAdmission.additional_doctors,
      rmo_name: "Dr. Clinic Owner",
      nature_of_discharge: "Discharged",
      final_diagnosis: "Recovered",
      treatment_summary: "Conservative care",
      procedures: [],
      discharge_medicines: [],
      discharge_instructions: "Follow up after 7 days",
      follow_up_recommendations: "",
      condition_at_discharge: "Improved",
      sync_status: "PENDING",
      local_version: 1,
      created_at: "2026-12-06T12:00:00Z",
      updated_at: "2026-12-06T12:00:00Z",
    } as any

    const actualHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patient}
        admission={multiLongAdmission}
        dischargeRecord={multiLongDischarge}
        clinicId="clinic-edge"
        isSamplePreview={false}
        onEditDischarge={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")

    const sampleHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patient}
        admission={multiLongAdmission}
        dischargeRecord={multiLongDischarge}
        clinicId="clinic-edge"
        isSamplePreview={true}
        onEditDischarge={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")

    expect(actualHtml).toContain('class="discharge-print-sheets is-preview"')
    expect(actualHtml).toContain('class="prescription-paper discharge-print-paper"')
    expect(sampleHtml).toContain('class="discharge-print-sheets is-preview"')
    expect(sampleHtml).toContain('class="prescription-paper discharge-print-paper"')
    const actualPatientInfoStart = actualHtml.indexOf('<section class="dsc-patient-info">')
    const actualPatientInfoEnd = actualHtml.indexOf("</section>", actualPatientInfoStart)
    const actualPatientInfo = actualHtml.slice(actualPatientInfoStart, actualPatientInfoEnd)
    expect(actualPatientInfo).not.toContain("CHANDRASHEKHAR VENKATARAMAN")
    expect(actualPatientInfo).not.toContain("PADMAVATHI KRISHNAMURTHY")
    expect(actualPatientInfo).not.toContain("SUBRAMANIAN BALASUBRAMANIAN")
    expect(actualHtml).toContain("DR. CHANDRASHEKHAR VENKATARAMAN")
    expect(actualHtml).toContain("DR. PADMAVATHI KRISHNAMURTHY")
    expect(actualHtml).toContain("DR. SUBRAMANIAN BALASUBRAMANIAN")
    expect(actualHtml).not.toContain("INCHARGE DR. 4")
    expect(actualHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')
    expect(actualHtml).toContain('<small class="dsc-sig-designation">RMO</small>')
    expect(sampleHtml).toContain("<strong>SAMPLE CONSULTANT</strong>")
    expect(sampleHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')
    expect(actualHtml).toContain("Page 1 of ")

    const fs = await import("fs")
    const cssText = fs.readFileSync("src/index.css", "utf8")
    expect(cssText).toMatch(
      /\.discharge-print-sheets\.is-preview\s*\{[^}]*width:\s*100%/,
    )
  })

  it("keeps OPD and IPD doctor assignments independent, stacks Incharge Dr. 2+ vertically below Incharge Dr., and aligns IPD Admission Details fields cleanly", async () => {
    const clinicId = "clinic-opd-ipd-indep"
    const opdPatient: Patient = {
      id: "pat-shraddha",
      displayId: "AAA-0010",
      patientCode: "AAA-0010",
      name: "Shraddha",
      initials: "S",
      age: 26,
      gender: "Female",
      phone: "9876543210",
      lastVisit: "07/12/2026",
      allergies: [],
      conditions: [],
      attendingDoctorId: "doc-opd",
      attendingDoctorName: "Dipesh Patekar",
      attendingDoctorQualification: "MD",
      attendingDoctorRegistration: "MMC-1001",
    }

    // 1. Admit existing OPD patient to IPD with different IPD Incharge Dr. 1 & 2
    const adm = await admitPatientToIpd({
      clinic_id: clinicId,
      patient_id: opdPatient.id,
      admission_date: "2026-12-07T09:48",
      admission_reason: "High fever",
      diagnosis: "Viral pyrexia",
      attending_doctor_id: "doc-ipd-1",
      attending_doctor_name: "Gargi More",
      additional_doctors: [{ id: "doc-ipd-2", name: "Aachal Rakede" }],
      department: "General Medicine",
      ward: "General Ward",
      room: "01",
      bed: "01",
    })

    // PatientProfile / resolvePatientAttendingDoctor must retain OPD Incharge (Dipesh Patekar)
    expect(resolvePatientAttendingDoctor(opdPatient, [], [adm])).toBe("Dr. Dipesh Patekar")

    const patientWithIpdStatus: Patient = {
      ...opdPatient,
      uhid: adm.uhid,
      ipdStatus: adm.status,
      activeAdmissionId: adm.id,
    }

    const profileHtml = renderToString(
      <PatientProfile
        go={vi.fn()}
        patient={patientWithIpdStatus}
        saveFeedback={null}
        onDeletePatient={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")
    expect(profileHtml).toContain('data-testid="patient-attending-doctor">Dr. Dipesh Patekar</strong>')
    expect(profileHtml).not.toContain('data-testid="patient-attending-doctor">Dr. Gargi More</strong>')

    // OverviewTab: Patient details retains OPD Incharge while Active IPD Admission shows stacked IPD doctors
    const overviewHtml = renderToString(
      <OverviewTab
        go={vi.fn()}
        patient={patientWithIpdStatus}
        hasHistory={false}
        consultations={[]}
        prescriptions={[]}
        ipdAdmissions={[adm]}
      />,
    ).replace(/<!-- -->/g, "")

    expect(overviewHtml).toContain("<dt>Incharge Dr.</dt><dd>Dr. Dipesh Patekar</dd>")
    expect(overviewHtml).toContain('data-testid="ipd-incharge-doctors-group"')
    expect(overviewHtml).toContain(
      '<div class="ipd-incharge-doctors-group" data-testid="ipd-incharge-doctors-group"><div class="ipd-incharge-doctor-item"><dt>Incharge Dr.</dt><dd>Dr. Gargi More</dd></div><div class="ipd-incharge-doctor-item"><dt>Incharge Dr. 2</dt><dd>Dr. Aachal Rakede</dd></div></div>',
    )

    // 2. Subsequent IPD admission update adds Dr. 3 and still leaves OPD doctor intact
    const updatedAdm = await updateIpdAdmission({
      clinic_id: clinicId,
      admission_id: adm.id,
      admission_reason: adm.admission_reason,
      diagnosis: adm.diagnosis,
      attending_doctor_id: adm.attending_doctor_id,
      attending_doctor_name: "Gargi More",
      additional_doctors: [
        { id: "doc-ipd-2", name: "Aachal Rakede" },
        { id: "doc-ipd-3", name: "Kranti Metkar" },
      ],
      department: adm.department,
      ward: adm.ward,
      room: adm.room,
      bed: adm.bed,
    })

    expect(resolvePatientAttendingDoctor(patientWithIpdStatus, [], [updatedAdm])).toBe("Dr. Dipesh Patekar")
    const updatedOverviewHtml = renderToString(
      <OverviewTab
        go={vi.fn()}
        patient={patientWithIpdStatus}
        hasHistory={false}
        consultations={[]}
        prescriptions={[]}
        ipdAdmissions={[updatedAdm]}
      />,
    ).replace(/<!-- -->/g, "")
    expect(updatedOverviewHtml).toContain(
      '<div class="ipd-incharge-doctor-item"><dt>Incharge Dr. 3</dt><dd>Dr. Kranti Metkar</dd></div>',
    )

    // DischargePreview still uses IPD admission doctors cleanly
    const dscPreviewHtml = renderToString(
      <DischargePreview
        go={vi.fn()}
        patient={patientWithIpdStatus}
        admission={updatedAdm}
        dischargeRecord={null}
        clinicId={clinicId}
        isSamplePreview={false}
        onEditDischarge={vi.fn()}
      />,
    ).replace(/<!-- -->/g, "")
    const dscPatientInfoStart = dscPreviewHtml.indexOf('<section class="dsc-patient-info">')
    const dscPatientInfoEnd = dscPreviewHtml.indexOf("</section>", dscPatientInfoStart)
    const dscPatientInfo = dscPreviewHtml.slice(dscPatientInfoStart, dscPatientInfoEnd)
    expect(dscPatientInfo).not.toContain("DR. GARGI MORE")
    expect(dscPatientInfo).not.toContain("DR. AACHAL RAKEDE")
    expect(dscPatientInfo).not.toContain("DR. KRANTI METKAR")
    expect(dscPreviewHtml).toContain("DR. GARGI MORE")
    expect(dscPreviewHtml).toContain("DR. AACHAL RAKEDE")
    expect(dscPreviewHtml).toContain("DR. KRANTI METKAR")

    // Legacy IPD-only fallback still resolves admission doctor when patient has no OPD doctor or consultation
    const legacyPatient: Patient = {
      ...patientWithIpdStatus,
      attendingDoctorId: undefined,
      attendingDoctorName: undefined,
    }
    expect(resolvePatientAttendingDoctor(legacyPatient, [], [updatedAdm])).toBe("Dr. Gargi More")

    // 3. Add New Patient -> IPD Admission Details uses aligned responsive 12-col grid without split squeeze
    const newIpdFormHtml = renderToString(
      <PatientForm
        go={vi.fn()}
        patient={null}
        patients={[]}
        onSave={vi.fn()}
        onReviewPatient={vi.fn()}
        nextPatientId="AAA-0011"
        initialCareType="IPD"
      />,
    ).replace(/<!-- -->/g, "")
    expect(newIpdFormHtml).toContain("IPD Admission Details")
    expect(newIpdFormHtml).toContain('class="form-grid ipd-admission-grid"')
    expect(newIpdFormHtml).not.toContain('class="patient-form-split"')
    expect(newIpdFormHtml).toContain('name="department"')
    expect(newIpdFormHtml).toContain('name="ward"')
    expect(newIpdFormHtml).toContain('name="admissionDate"')
    expect(newIpdFormHtml).toContain('name="ipdDiagnosis"')

    const ipdSectionHtml = newIpdFormHtml.slice(newIpdFormHtml.indexOf("IPD Admission Details"))
    const drIdx = ipdSectionHtml.indexOf("Incharge Dr.")
    const deptIdx = ipdSectionHtml.indexOf("Department")
    const dtIdx = ipdSectionHtml.indexOf("Admission Date &amp; Time")
    expect(drIdx).toBeGreaterThan(-1)
    expect(deptIdx).toBeGreaterThan(drIdx)
    expect(dtIdx).toBeGreaterThan(deptIdx)

    const fs = await import("fs")
    const cssText = fs.readFileSync("src/index.css", "utf8")
    expect(cssText).toMatch(/\.form-grid\.ipd-admission-grid\s*\{[^}]*grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\);/)
    expect(cssText).toMatch(/\.details-list\s+\.ipd-incharge-doctors-group,\s*\.ipd-admission-meta\s+\.ipd-incharge-doctors-group/)
  })

  describe("IPD Self / Ref (Referred Doctor) End-to-End Workflow", () => {
    beforeEach(() => {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.clear()
      }
    })

    it("Add Patient defaults to Self without Ref. Dr. field, leaves OPD unchanged, and places Ref. Dr. as manual text input to the right of Incharge Dr.", async () => {
      // OPD form remains completely untouched without Self / Ref radios or IPD Admission Details
      const opdHtml = renderToString(
        <PatientForm
          go={vi.fn()}
          patient={null}
          patients={[]}
          onSave={vi.fn()}
          onReviewPatient={vi.fn()}
          nextPatientId="AAA-0020"
          initialCareType="OPD"
        />,
      ).replace(/<!-- -->/g, "")
      expect(opdHtml).not.toContain("IPD Admission Details")
      expect(opdHtml).not.toContain('name="ipdReferralType"')
      expect(opdHtml).not.toContain('name="referredDoctorName"')

      // IPD form defaults to Self (no Ref. Dr. input shown initially)
      const ipdSelfHtml = renderToString(
        <PatientForm
          go={vi.fn()}
          patient={null}
          patients={[]}
          onSave={vi.fn()}
          onReviewPatient={vi.fn()}
          nextPatientId="AAA-0021"
          initialCareType="IPD"
        />,
      ).replace(/<!-- -->/g, "")
      expect(ipdSelfHtml).toContain('name="ipdReferralType"')
      expect(ipdSelfHtml).toContain('checked="" value="SELF"')
      expect(ipdSelfHtml).not.toContain('name="referredDoctorName"')
      expect(ipdSelfHtml).not.toContain("Ref. Dr.")
      // In Self mode, Incharge Dr. occupies 50% width (ipd-col-6), not full row
      const selfIpdSlice = ipdSelfHtml.slice(
        ipdSelfHtml.indexOf("Incharge Dr.") - 80,
        ipdSelfHtml.indexOf("Department"),
      )
      expect(selfIpdSlice).toContain('class="field ipd-col-6"')
      expect(selfIpdSlice).not.toContain('class="field full"')

      // Row ordering: Radios -> Incharge Dr. (with Ref. Dr. right next to it when Ref) -> Department + Admission Date & Time -> Ward / Room / Bed
      const fs = await import("fs")
      const formSrc = fs.readFileSync("src/components/patients/PatientForm.tsx", "utf8")
      expect(formSrc).toContain('label="Ref. Dr."')
      expect(formSrc).toContain('name="referredDoctorName"')
      expect(formSrc).toContain("ipdReferralType === \"REF\"")
      // Department and Admission Date & Time sit together on the row following Doctors (6+6 cols), Ward/Room/Bed on following row
      const ipdSection = formSrc.slice(formSrc.indexOf('title="IPD Admission Details"'))
      const refDrPos = ipdSection.indexOf('label="Ref. Dr."')
      const deptPos = ipdSection.indexOf('label="Department"')
      const admDatePos = ipdSection.indexOf('label="Admission Date & Time"')
      const wardPos = ipdSection.indexOf('label="Ward"')
      expect(refDrPos).toBeGreaterThan(ipdSection.indexOf('label="Incharge Dr."'))
      expect(deptPos).toBeGreaterThan(refDrPos)
      expect(admDatePos).toBeGreaterThan(deptPos)
      expect(wardPos).toBeGreaterThan(admDatePos)
      // Mandatory manual text validation when Ref is selected
      expect(formSrc).toContain("Referred doctor name is required")
    })

    it("Active IPD Admission displays Referred Dr. directly below Incharge Dr. only for Ref admissions and omits it for Self", () => {
      const patient: Patient = {
        id: "pat-ref-1",
        displayId: "AAA-0101",
        name: "Rohan Deshmukh",
        initials: "RD",
        age: 42,
        gender: "Male",
        phone: "9810000101",
        lastVisit: "Today",
        allergies: [],
        conditions: [],
        uhid: "HMS2026000101",
        ipdStatus: "UNDER_TREATMENT",
      }

      const refAdmission: LocalIpdAdmissionRecord = {
        id: "adm-ref-1",
        clinic_id: "clinic-ref-ui",
        patient_id: patient.id,
        uhid: "HMS2026000101",
        admission_number: "2026000101",
        admission_date: "2026-12-08T10:00",
        status: "UNDER_TREATMENT",
        discharged_at: null,
        admission_reason: "High fever",
        diagnosis: "Enteric Fever",
        attending_doctor_id: "doc-1",
        attending_doctor_name: "Dr. Nikhil Kanade",
        additional_doctors: [{ name: "Dr. Co Consultant" }],
        department: "General Medicine",
        ward: "General Ward",
        room: "101",
        bed: "B-2",
        referral_type: "REF",
        referred_doctor_name: "Anil Sharma",
        has_discharge_card: false,
        sync_status: "LOCAL_ONLY",
        local_version: 1,
        created_at: "2026-12-08T10:00:00Z",
        updated_at: "2026-12-08T10:00:00Z",
      }

      const refOverviewHtml = renderToString(
        <OverviewTab
          go={vi.fn()}
          patient={patient}
          hasHistory={false}
          ipdAdmissions={[refAdmission]}
        />,
      ).replace(/<!-- -->/g, "")

      const refDocIdx = refOverviewHtml.indexOf("<dt>Referred Dr.</dt>")
      const inchargeIdx = refOverviewHtml.indexOf("<dt>Incharge Dr.</dt>")
      const secondInchargeIdx = refOverviewHtml.indexOf("<dt>Incharge Dr. 2</dt>")
      expect(inchargeIdx).toBeGreaterThan(-1)
      expect(refDocIdx).toBeGreaterThan(inchargeIdx)
      expect(secondInchargeIdx).toBeGreaterThan(refDocIdx)
      expect(refOverviewHtml).toContain("Dr. Anil Sharma")

      const selfOverviewHtml = renderToString(
        <OverviewTab
          go={vi.fn()}
          patient={patient}
          hasHistory={false}
          ipdAdmissions={[
            {
              ...refAdmission,
              referral_type: "SELF",
              referred_doctor_name: null,
            },
          ]}
        />,
      ).replace(/<!-- -->/g, "")
      expect(selfOverviewHtml).not.toContain("Referred Dr.")
      expect(selfOverviewHtml).not.toContain("Anil Sharma")
    })

    it("Update Admission pre-fills saved Ref. Dr., switches Ref to Self cleanly in persistence, and preserves backward compatibility", async () => {
      const clinicId = "clinic-ref-persist"
      const basePatient: Patient = {
        id: "pat-ref-upd",
        displayId: "AAA-0102",
        name: "Meera Joshi",
        initials: "MJ",
        age: 36,
        gender: "Female",
        phone: "9810000102",
        lastVisit: "Today",
        allergies: [],
        conditions: [],
      }

      // Legacy admission (no referral fields stored at all) defaults safely to SELF
      const created = await admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: basePatient.id,
        admission_date: "2026-12-08T09:00",
        admission_reason: "Gastritis",
        diagnosis: "Acute Gastritis",
        attending_doctor_name: "Dr. Nikhil Kanade",
        department: "General Medicine",
        ward: "Ward 1",
        room: "105",
        bed: "B-4",
        referral_type: "REF",
        referred_doctor_name: "Dr. S. Kulkarni",
      })
      expect(created.referral_type).toBe("REF")
      expect(created.referred_doctor_name).toBe("Dr. S. Kulkarni")

      // Update Admission modal loads saved REF + pre-fills Ref. Dr. input beside Incharge Dr.
      const editModalHtml = renderToString(
        <IpdAdmissionModal
          isOpen
          onClose={vi.fn()}
          patient={basePatient}
          clinicId={clinicId}
          editingAdmission={created}
          onSuccess={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")
      expect(editModalHtml).toContain('checked="" value="REF"')
      expect(editModalHtml).toContain("Ref. Dr.")
      expect(editModalHtml).toContain('value="Dr. S. Kulkarni"')

      // Edit referred doctor's name without touching ward/bed/diagnosis
      const updatedRef = await updateIpdAdmission({
        clinic_id: clinicId,
        admission_id: created.id,
        referral_type: "REF",
        referred_doctor_name: "Dr. V. Patwardhan",
      })
      expect(updatedRef.referral_type).toBe("REF")
      expect(updatedRef.referred_doctor_name).toBe("Dr. V. Patwardhan")
      expect(updatedRef.diagnosis).toBe("Acute Gastritis")
      expect(updatedRef.bed).toBe("B-4")

      // Switch Ref -> Self clears referred_doctor_name cleanly with zero duplicate admissions
      const switchedSelf = await updateIpdAdmission({
        clinic_id: clinicId,
        admission_id: created.id,
        referral_type: "SELF",
        referred_doctor_name: null,
      })
      expect(switchedSelf.referral_type).toBe("SELF")
      expect(switchedSelf.referred_doctor_name).toBeNull()

      // Self admission modal does NOT render Ref. Dr. field
      const selfModalHtml = renderToString(
        <IpdAdmissionModal
          isOpen
          onClose={vi.fn()}
          patient={basePatient}
          clinicId={clinicId}
          editingAdmission={switchedSelf}
          onSuccess={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")
      expect(selfModalHtml).toContain('checked="" value="SELF"')
      expect(selfModalHtml).not.toContain('name="referredDoctorName"')

      const admissions = await getPatientIpdAdmissions(clinicId, basePatient.id)
      expect(admissions).toHaveLength(1)
    })

    it("Discharge Card displays Referred Dr. directly below Incharge Dr. for Ref admissions and omits it for Self admissions", async () => {
      const clinicId = "clinic-ref-discharge"
      const patient: Patient = {
        id: "pat-ref-dsc",
        displayId: "AAA-0103",
        name: "Kiran Sawant",
        initials: "KS",
        age: 50,
        gender: "Male",
        phone: "9810000103",
        lastVisit: "Today",
        allergies: [],
        conditions: [],
        uhid: "HMS2026000103",
      }

      const refAdm = await admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: patient.id,
        admission_date: "2026-12-08T08:00",
        admission_reason: "Fracture radius",
        diagnosis: "Distal Radius Fracture",
        attending_doctor_name: "Dr. Nikhil Kanade",
        department: "Orthopedics",
        ward: "Ortho Ward",
        room: "201",
        bed: "O-1",
        referral_type: "REF",
        referred_doctor_name: "Prakash Nair",
      })

      const dscRecord = await dischargeIpdPatient({
        clinic_id: clinicId,
        admission_id: refAdm.id,
        discharge_date: "2026-12-10T14:00",
        final_diagnosis: "Distal Radius Fracture (Fixed)",
        treatment_summary: "Closed reduction and cast applied",
        procedures: ["CRIF"],
        discharge_medicines: [],
        discharge_instructions: "Keep limb elevated",
        follow_up_recommendations: "Follow up in 1 week",
        attending_doctor_name: "Dr. Nikhil Kanade",
      })
      expect(dscRecord.referral_type).toBe("REF")
      expect(dscRecord.referred_doctor_name).toBe("Prakash Nair")

      const refDischargeHtml = renderToString(
        <DischargePreview
          go={vi.fn()}
          patient={patient}
          admission={refAdm}
          dischargeRecord={dscRecord}
          clinicId={clinicId}
          onEditDischarge={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")

      const inchargePos = refDischargeHtml.indexOf("INCHARGE DR.</small>")
      const referredPos = refDischargeHtml.indexOf("REFERRED DR.</small>")
      expect(inchargePos).toBeGreaterThan(-1)
      expect(referredPos).toBeGreaterThan(inchargePos)
      expect(refDischargeHtml).toContain("DR. PRAKASH NAIR")
      // Footer Incharge Dr. signature stays intact cleanly
      expect(refDischargeHtml).toContain('<small class="dsc-sig-designation">INCHARGE DR.</small>')

      // Self admission discharge card omits REFERRED DR.
      const selfDischargeHtml = renderToString(
        <DischargePreview
          go={vi.fn()}
          patient={patient}
          admission={{ ...refAdm, referral_type: "SELF", referred_doctor_name: null }}
          dischargeRecord={{ ...dscRecord, referral_type: "SELF", referred_doctor_name: null }}
          clinicId={clinicId}
          onEditDischarge={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")
      expect(selfDischargeHtml).not.toContain("REFERRED DR.")
      expect(selfDischargeHtml).not.toContain("PRAKASH NAIR")
    })

    it("supports Provisional Diagnosis form field, separate save/update/reload, and conditional display in Discharge Card", async () => {
      const clinicId = `clinic-prov-${Date.now()}`
      const patient: Patient = {
        id: "pat-prov-1",
        displayId: "P-PROV-1",
        name: "Kavita Deshpande",
        initials: "KD",
        age: 39,
        gender: "Female",
        phone: "9876543210",
        lastVisit: "Today",
        allergies: [],
        conditions: [],
        uhid: "HMS2026000199",
      }
      const adm = await admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: patient.id,
        admission_date: "2026-12-08T10:00",
        admission_reason: "Abdominal pain",
        diagnosis: "Acute Cholecystitis",
        attending_doctor_name: "Dr. Nilima Kanade",
        department: "Surgery",
        ward: "Ward A",
        room: "102",
        bed: "B-1",
      })

      // Provisional Diagnosis appears before Diagnosis in the Diagnosis card
      const formHtml = renderToString(
        <DischargePage
          go={vi.fn()}
          patient={patient}
          admission={adm}
          clinicId={clinicId}
          onFinalized={vi.fn()}
        />,
      )
      const diagFieldIdx = formHtml.indexOf('name="finalDiagnosis"')
      const provFieldIdx = formHtml.indexOf('name="provisionalDiagnosis"')
      expect(diagFieldIdx).toBeGreaterThan(-1)
      expect(provFieldIdx).toBeGreaterThan(-1)
      expect(provFieldIdx).toBeLessThan(diagFieldIdx)

      // Save both fields independently without merging or overwriting Diagnosis
      const saved = await dischargeIpdPatient({
        clinic_id: clinicId,
        admission_id: adm.id,
        discharge_date: "2026-12-10T12:00",
        final_diagnosis: "Calculous Cholecystitis (Confirmed)",
        provisional_diagnosis: "Suspected Biliary Colic",
        treatment_summary: "Laparoscopic cholecystectomy",
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: "Soft low-fat diet",
        follow_up_recommendations: "Review after 7 days",
        attending_doctor_name: "Dr. Nilima Kanade",
      })
      expect(saved.final_diagnosis).toBe("Calculous Cholecystitis (Confirmed)")
      expect(saved.provisional_diagnosis).toBe("Suspected Biliary Colic")

      // Reload when editing preserves Provisional Diagnosis value cleanly
      const reloaded = await getIpdDischargeCard(clinicId, adm.id)
      expect(reloaded?.provisional_diagnosis).toBe("Suspected Biliary Colic")
      const editHtml = renderToString(
        <DischargePage
          go={vi.fn()}
          patient={patient}
          admission={{ ...adm, status: "DISCHARGED", discharge_card_id: saved.id }}
          initialDischarge={reloaded}
          clinicId={clinicId}
          onFinalized={vi.fn()}
        />,
      )
      expect(editHtml).toContain("Suspected Biliary Colic")
      expect(editHtml).toContain("Calculous Cholecystitis (Confirmed)")

      // Updating Provisional Diagnosis updates it cleanly without overwriting Final Diagnosis
      const updated = await updateIpdDischargeCard({
        clinic_id: clinicId,
        admission_id: adm.id,
        discharge_date: "2026-12-10T12:00",
        final_diagnosis: "Calculous Cholecystitis (Confirmed)",
        provisional_diagnosis: "Acute Biliary Pancreatitis Ruled Out",
        treatment_summary: "Laparoscopic cholecystectomy",
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: "Soft low-fat diet",
        follow_up_recommendations: "Review after 7 days",
      })
      expect(updated.final_diagnosis).toBe("Calculous Cholecystitis (Confirmed)")
      expect(updated.provisional_diagnosis).toBe("Acute Biliary Pancreatitis Ruled Out")

      // Clearing Provisional Diagnosis omits it from DischargePreview
      const cleared = await updateIpdDischargeCard({
        clinic_id: clinicId,
        admission_id: adm.id,
        discharge_date: "2026-12-10T12:00",
        final_diagnosis: "Calculous Cholecystitis (Confirmed)",
        provisional_diagnosis: null,
        treatment_summary: "Laparoscopic cholecystectomy",
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: "Soft low-fat diet",
        follow_up_recommendations: "Review after 7 days",
      })
      const clearedPreview = renderToString(
        <DischargePreview
          go={vi.fn()}
          patient={patient}
          admission={adm}
          dischargeRecord={cleared}
          clinicId={clinicId}
          onEditDischarge={vi.fn()}
        />,
      )
      expect(clearedPreview).toContain("Calculous Cholecystitis (Confirmed)")
      expect(clearedPreview).not.toContain("Provisional Diagnosis")
    })
  })
})
