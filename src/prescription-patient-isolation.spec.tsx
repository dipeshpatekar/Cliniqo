import { describe, it, expect, vi, beforeEach } from "vitest"
import React from "react"
import fs from "node:fs"
import path from "node:path"
import { renderToString } from "react-dom/server"
import {
  doesRecordBelongToPatient,
  generateConsultationUuid,
  allocateNextBrowserRxNumber,
  executePrescriptionRevision,
} from "./routing/prescriptionRouting"
import Consultation from "./components/consultation/Consultation"
import { createEmptyConsultationData, defaultClinicalLibrary, type Patient, type Vitals } from "./types"
import type { DesktopSessionContext, LocalPrescriptionRecord } from "./desktop/desktop-bridge"

describe("CRITICAL DATA INTEGRITY – Frontend Prescription Patient Isolation", () => {
  const storage: Record<string, string> = {}

  beforeEach(() => {
    vi.restoreAllMocks()
    for (const k in storage) delete storage[k]
    storage["cliniqo-theme"] = "light"
    const target = new EventTarget()
    ;(target as any).localStorage = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, val: string) => {
        storage[key] = val
      },
      removeItem: (key: string) => {
        delete storage[key]
      },
      clear: () => {
        for (const k in storage) delete storage[k]
      },
    }
    ;(target as any).scrollTo = vi.fn()
    ;(target as any).print = vi.fn()
    ;(globalThis as any).window = target
    ;(globalThis as any).document = {
      documentElement: { classList: { toggle: vi.fn() } },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
  })

  const patientA: Patient = {
    id: "pat-uuid-a",
    displayId: "AAA-0316",
    patientCode: "AAA-0316",
    name: "PATIENT ALPHA",
    initials: "PA",
    age: 34,
    gender: "Female",
    phone: "9810000001",
    lastVisit: "Today",
    allergies: ["Sulfa"],
    conditions: [],
  }

  const patientB: Patient = {
    id: "pat-uuid-b",
    displayId: "AAA-0317",
    patientCode: "AAA-0317",
    name: "RAVINDRA PATIL",
    initials: "RP",
    age: 42,
    gender: "Male",
    phone: "9810000002",
    lastVisit: "Today",
    allergies: ["Sulfa"],
    conditions: [],
  }

  const session: DesktopSessionContext = {
    doctor_id: "doc-1",
    clinic_id: "clinic-iso-1",
    role: "DOCTOR",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    is_offline: true,
    doctor_name: "Dr. Rao",
    doctor_email: "rao@cliniqo.test",
    clinic_name: "Cliniqo Clinic",
  }

  const emptyVitals: Vitals = {
    systolic: "",
    diastolic: "",
    heartRate: "",
    spo2: "",
    temperature: "",
    height: "",
    weight: "",
  }

  it("1. doesRecordBelongToPatient strictly isolates Patient A and Patient B (RAVINDRA PATIL / AAA-0317)", () => {
    expect(doesRecordBelongToPatient(patientA.id, patientA)).toBe(true)
    expect(doesRecordBelongToPatient(patientA.displayId, patientA)).toBe(true)
    expect(doesRecordBelongToPatient(patientB.id, patientB)).toBe(true)
    expect(doesRecordBelongToPatient("AAA-0317", patientB)).toBe(true)

    expect(doesRecordBelongToPatient(patientA.id, patientB)).toBe(false)
    expect(doesRecordBelongToPatient("AAA-0316", patientB)).toBe(false)
    expect(doesRecordBelongToPatient(patientB.id, patientA)).toBe(false)
    expect(doesRecordBelongToPatient("", patientB)).toBe(false)
    expect(doesRecordBelongToPatient(patientB.id, { id: "PT-INIT" })).toBe(false)
  })

  it("2. Sequential browser RX allocator & consultation UUID generator never collide under back-to-back calls", () => {
    const rxNumbers = new Set<string>()
    const consultUuids = new Set<string>()
    for (let i = 0; i < 25; i++) {
      rxNumbers.add(allocateNextBrowserRxNumber("clinic-iso-1"))
      consultUuids.add(generateConsultationUuid())
    }
    expect(rxNumbers.size).toBe(25)
    expect(consultUuids.size).toBe(25)
    const year = new Date().getFullYear()
    expect(rxNumbers.has(`RX-${year}-0001`)).toBe(true)
    expect(rxNumbers.has(`RX-${year}-0025`)).toBe(true)
  })

  it("3. executePrescriptionRevision rejects cross-patient or cross-clinic revision attempts before invoking IPC bridge", async () => {
    const patientARecord: LocalPrescriptionRecord = {
      id: "rx-uuid-patient-a",
      server_id: null,
      clinic_id: "clinic-iso-1",
      consultation_id: "cons-uuid-patient-a",
      patient_id: patientA.id,
      doctor_id: "doc-1",
      prescription_number: "RX-2026-0001",
      revision_number: 1,
      status: "ACTIVE",
      items_json: JSON.stringify([]),
      sync_status: "PENDING",
      server_version: 0,
      local_version: 1,
      created_at: "2026-11-29T10:00:00Z",
    }

    const reviseSpy = vi.fn()
    const fetchSpy = vi.fn()

    await expect(
      executePrescriptionRevision({
        currentRecord: patientARecord,
        clinicId: "clinic-iso-1",
        patientId: patientB.id,
        medicines: [
          {
            id: 1,
            name: "Paracetamol",
            formulation: "Tablet",
            strength: "650 mg",
            dose: "1 tab",
            route: "Oral",
            frequency: "BD",
            duration: "5 days",
            food: "After food",
            directions: "",
          },
        ],
        reviseBridge: reviseSpy as any,
        fetchPrescriptionsBridge: fetchSpy as any,
      }),
    ).rejects.toThrow(/Ownership mismatch/)

    expect(reviseSpy).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()

    await expect(
      executePrescriptionRevision({
        currentRecord: patientARecord,
        clinicId: "clinic-other",
        patientId: patientA.id,
        medicines: [
          {
            id: 1,
            name: "Paracetamol",
            formulation: "Tablet",
            strength: "650 mg",
            dose: "1 tab",
            route: "Oral",
            frequency: "BD",
            duration: "5 days",
            food: "After food",
            directions: "",
          },
        ],
        reviseBridge: reviseSpy as any,
        fetchPrescriptionsBridge: fetchSpy as any,
      }),
    ).rejects.toThrow(/different clinic/)
  })

  it("4. Consultation renders cleanly for RAVINDRA PATIL (AAA-0317) and ignores foreign Patient A activePrescriptionRecord", () => {
    const foreignPatientARx: LocalPrescriptionRecord = {
      id: "rx-foreign-a",
      server_id: null,
      clinic_id: session.clinic_id,
      consultation_id: "cons-foreign-a",
      patient_id: patientA.id,
      doctor_id: session.doctor_id,
      prescription_number: "RX-2026-0999",
      revision_number: 1,
      status: "ACTIVE",
      items_json: "[]",
      sync_status: "PENDING",
      server_version: 0,
      local_version: 1,
      created_at: "2026-11-29T10:00:00Z",
    }

    const html = renderToString(
      <Consultation
        go={vi.fn()}
        patient={patientB}
        clinicalLibrary={defaultClinicalLibrary}
        vitals={emptyVitals}
        onVitalsChange={vi.fn()}
        data={createEmptyConsultationData()}
        onDataChange={vi.fn()}
        desktopSession={session}
        activePrescriptionRecord={foreignPatientARx}
      />,
    )

    expect(html).toContain("RAVINDRA PATIL")
    expect(html).toContain("AAA-0317")
    expect(html).not.toContain("RX-2026-0999")
  })

  it("5. App.tsx & Consultation.tsx enforce session reset, key remounting, autosave sequence isolation, and safe RX numbers", () => {
    const appSource = fs.readFileSync(path.resolve("src/App.tsx"), "utf8")
    const consultSource = fs.readFileSync(
      path.resolve("src/components/consultation/Consultation.tsx"),
      "utf8",
    )

    // App resets active prescription state when starting consultation from patient save or switching to consultation
    expect(appSource).toContain("setActiveConsultationPrescriptionRecord(null)")
    expect(appSource).toContain("doesRecordBelongToPatient(")
    expect(appSource).toContain('key={`consult-${selectedPatient.id}-${activeDraftConsultationId || "new"}`}')
    expect(appSource).toContain("void startConsultation(selectedPatient)")

    // Consultation protects async autosave/finalize boundaries against patient switches and eliminates Date.now().slice(-6)
    expect(consultSource).toContain("patientIdRef.current !== targetPatientId")
    expect(consultSource).toContain("allocateNextBrowserRxNumber")
    expect(consultSource).toContain("generateConsultationUuid")
    expect(consultSource).not.toContain("Date.now().toString().slice(-6)")
    expect(consultSource).not.toContain("Math.floor(100000 + Math.random() * 900000)")
  })

  it("6. Rejects stale/unowned localStorage draft recovery and placeholder patient keys", () => {
    const consultSource = fs.readFileSync(
      path.resolve("src/components/consultation/Consultation.tsx"),
      "utf8",
    )
    expect(consultSource).toContain("const patientMatches = parsed?.patientId === patient.id")
    expect(consultSource).toContain("const patientMatches = parsed.patientId === patient.id")
    expect(consultSource).not.toContain("!parsed?.patientId || parsed.patientId === patient.id")
    expect(consultSource).not.toContain("!parsed.patientId || parsed.patientId === patient.id")

    expect(doesRecordBelongToPatient("PT-INIT", { id: "PT-INIT", displayId: "PT-INIT" })).toBe(false)
    expect(doesRecordBelongToPatient("—", { id: patientB.id, displayId: "—" })).toBe(false)
    expect(doesRecordBelongToPatient("PT-INIT", { id: patientB.id, displayId: "PT-INIT" })).toBe(false)
  })
})
