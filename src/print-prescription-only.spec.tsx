import { describe, it, expect, vi, beforeEach } from "vitest"
import React from "react"
import fs from "node:fs"
import path from "node:path"
import { renderToString } from "react-dom/server"
import { PrescriptionPreview } from "./components/consultation/PrescriptionPreview"
import { performPrescriptionPrintOnly } from "./components/consultation/prescriptionPrint"
import { Consultation } from "./components/consultation/Consultation"
import * as desktopBridge from "./desktop/desktop-bridge"
import {
  defaultClinicalLibrary,
  type ConsultationData,
  type Patient,
  type Vitals,
} from "./types"
import type {
  DesktopSessionContext,
  LocalPrescriptionRecord,
} from "./desktop/desktop-bridge"

describe("Cliniqo — Print Prescription Strict Print-Only Behavior & No-Draft Regression", () => {
  const samplePatient: Patient = {
    id: "pat_print_1",
    displayId: "PT-0010",
    patientCode: "PT-0010",
    name: "Asha Kulkarni",
    initials: "AK",
    age: 34,
    gender: "Female",
    phone: "9876543210",
    lastVisit: "2026-11-28T09:30:00Z",
    allergies: [],
    conditions: ["Migraine"],
  }

  const sampleVitals: Vitals = {
    systolic: "118",
    diastolic: "76",
    heartRate: "72",
    spo2: "99",
    temperature: "98.4",
    height: "162",
    weight: "58",
  }

  const sampleData: ConsultationData = {
    date: "2026-11-28",
    time: "09:30 AM",
    chiefComplaint: "Throbbing headache",
    symptomDuration: "2 days",
    diagnosis: "Migraine",
    medicines: [
      {
        id: 1,
        formulation: "Tablet",
        name: "Sumatriptan",
        strength: "50 mg",
        dose: "1 Tab",
        frequency: "As needed",
        duration: "5 Days",
        food: "After food",
        route: "Oral",
        directions: "Take at onset",
      },
    ],
    followUpDate: "2026-12-05",
    followUpInstructions: "Avoid bright light triggers",
    allergies: [],
    conditions: ["Migraine"],
  }

  const finalizedRx: LocalPrescriptionRecord = {
    id: "rx_fin_print_1",
    server_id: null,
    clinic_id: "clinic_print_1",
    patient_id: "pat_print_1",
    consultation_id: "consult_fin_print_1",
    doctor_id: "doc_print_1",
    prescription_number: "RX-2026-0010",
    revision_number: 1,
    status: "ACTIVE",
    reason_for_revision: null,
    items_json: JSON.stringify(sampleData.medicines),
    sync_status: "LOCAL_ONLY",
    server_version: 0,
    local_version: 1,
    created_at: "2026-11-28T09:35:00Z",
    updated_at: "2026-11-28T09:35:00Z",
  }

  const session: DesktopSessionContext = {
    doctor_id: "doc_print_1",
    clinic_id: "clinic_print_1",
    doctor_name: "Dr. R. Mehta",
    doctor_email: "mehta@cliniqo.test",
    role: "DOCTOR",
    expires_at: 9999999999,
    is_offline: false,
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    const store: Record<string, string> = {}
    const winObj = new EventTarget() as any
    winObj.localStorage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = String(v)
      },
      removeItem: (k: string) => {
        delete store[k]
      },
      clear: () => {
        for (const k in store) delete store[k]
      },
    }
    winObj.print = vi.fn()
    ;(globalThis as any).window = winObj
  })

  it("1. Print Prescription opens the print dialog cleanly without calling any consultation, draft, finalize, revision, or sync persistence APIs", () => {
    const draftSpy = vi.spyOn(desktopBridge, "saveLocalConsultationDraft")
    const saveConsultSpy = vi.spyOn(desktopBridge, "saveLocalConsultation")
    const updateConsultSpy = vi.spyOn(desktopBridge, "updateLocalConsultation")
    const finalizeSpy = vi.spyOn(
      desktopBridge,
      "finalizeConsultationWithPrescription",
    )
    const saveRxSpy = vi.spyOn(desktopBridge, "saveLocalPrescription")
    const updateRxSpy = vi.spyOn(desktopBridge, "updateLocalPrescription")
    const reviseRxSpy = vi.spyOn(desktopBridge, "reviseLocalPrescription")

    const eventMock = { preventDefault: vi.fn() }
    performPrescriptionPrintOnly(eventMock)

    expect(eventMock.preventDefault).toHaveBeenCalledTimes(1)
    expect((globalThis as any).window.print).toHaveBeenCalledTimes(1)
    expect(draftSpy).not.toHaveBeenCalled()
    expect(saveConsultSpy).not.toHaveBeenCalled()
    expect(updateConsultSpy).not.toHaveBeenCalled()
    expect(finalizeSpy).not.toHaveBeenCalled()
    expect(saveRxSpy).not.toHaveBeenCalled()
    expect(updateRxSpy).not.toHaveBeenCalled()
    expect(reviseRxSpy).not.toHaveBeenCalled()
    expect(
      (globalThis as any).window.localStorage.getItem(
        `cliniqo_draft_consultation_${session.clinic_id}_${samplePatient.id}`,
      ),
    ).toBeNull()
  })

  it("2. Finalized and historical prescription previews render Print Prescription cleanly without invoking persistence", () => {
    const draftSpy = vi.spyOn(desktopBridge, "saveLocalConsultationDraft")
    const finalizeSpy = vi.spyOn(
      desktopBridge,
      "finalizeConsultationWithPrescription",
    )
    const goSpy = vi.fn()

    // Newly finalized prescription preview
    const finalizedHtml = renderToString(
      <PrescriptionPreview
        go={goSpy}
        patient={samplePatient}
        vitals={sampleVitals}
        data={{ ...sampleData, prescriptionNumber: finalizedRx.prescription_number }}
        bannerVisible={false}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={false}
        showClinicEmail={false}
        showAllergyWarning={false}
        returnPage="patient-profile"
        desktopSession={session}
        prescriptionRecord={finalizedRx}
        isHistorical={false}
        isNewlyFinalized={true}
      />,
    ).replace(/<!-- -->/g, "")

    expect(finalizedHtml).toContain("Print prescription")
    expect(finalizedHtml).toContain("RX-2026-0010")
    expect(finalizedHtml).toContain("Sumatriptan")

    // Historical prescription preview opened from Patient Info
    const historicalHtml = renderToString(
      <PrescriptionPreview
        go={goSpy}
        patient={samplePatient}
        vitals={sampleVitals}
        data={{ ...sampleData, prescriptionNumber: finalizedRx.prescription_number }}
        bannerVisible={false}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={false}
        showClinicEmail={false}
        showAllergyWarning={false}
        returnPage="patient-profile"
        desktopSession={session}
        prescriptionRecord={{ ...finalizedRx, revision_number: 2 }}
        isHistorical={true}
        isNewlyFinalized={false}
      />,
    ).replace(/<!-- -->/g, "")

    expect(historicalHtml).toContain("Print prescription")
    expect(historicalHtml).toContain("Revision 2")
    expect(historicalHtml).toContain("Read-only historical record")

    // Printing after rendering leaves consultation/draft/prescription state untouched
    performPrescriptionPrintOnly()
    expect((globalThis as any).window.print).toHaveBeenCalledTimes(1)
    expect(draftSpy).not.toHaveBeenCalled()
    expect(finalizeSpy).not.toHaveBeenCalled()
    expect(goSpy).not.toHaveBeenCalled()
  })

  it("3. PrescriptionPreview source guarantees Print Prescription and Ctrl+P perform print-only with no duplicate print calls or draft/DB persistence", () => {
    const previewSrc = fs.readFileSync(
      path.resolve("src/components/consultation/PrescriptionPreview.tsx"),
      "utf8",
    )

    // No consultation draft or DB persistence calls anywhere in PrescriptionPreview
    expect(previewSrc).not.toContain("saveLocalConsultation")
    expect(previewSrc).not.toContain("saveLocalConsultationDraft")
    expect(previewSrc).not.toContain("finalizeConsultationWithPrescription")
    expect(previewSrc).not.toContain("reviseLocalPrescription")
    expect(previewSrc).not.toContain("updateLocalConsultation")

    // Ctrl+P shortcut on PrescriptionPreview respects e.defaultPrevented so App+Preview never print twice
    expect(previewSrc).toContain("if (e.defaultPrevented) return")
    expect(previewSrc).toContain("performPrescriptionPrintOnly")

    // App.tsx routes Ctrl+P on preview exclusively to print-prescription
    const appSrc = fs.readFileSync(path.resolve("src/App.tsx"), "utf8")
    expect(appSrc).toMatch(
      /if\s*\(\s*page\s*===\s*"preview"\s*\)\s*\{\s*dispatchShortcutEvent\("print-prescription"\)\s*return\s*\}/,
    )
  })

  it("4. Consultation guards post-finalization autosave hooks while preserving normal new consultation and explicit Save Draft workflows", () => {
    const consultSrc = fs.readFileSync(
      path.resolve("src/components/consultation/Consultation.tsx"),
      "utf8",
    )

    // Post-finalization autosave guard blocks timers, blur, navigation, visibilitychange, and beforeunload
    expect(consultSrc).toContain("finalizedSessionRef.current !== null")
    expect(consultSrc).toContain("finalizedSessionRef.current === null")

    // Normal consultation page still renders explicit Save Draft button and handler cleanly
    const html = renderToString(
      <Consultation
        go={() => {}}
        patient={samplePatient}
        clinicalLibrary={defaultClinicalLibrary}
        vitals={sampleVitals}
        onVitalsChange={() => {}}
        data={sampleData}
        onDataChange={() => {}}
        desktopSession={session}
      />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain("Update local draft")
    expect(html).toContain('title="Save draft (Ctrl+S)"')
    expect(html).toContain("Finalize prescription")
  })
})
