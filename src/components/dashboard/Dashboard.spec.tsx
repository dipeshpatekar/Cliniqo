import { describe, it, expect, vi, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { renderToString } from "react-dom/server"
import {
  Dashboard,
  filterQuickActionPatients,
  resolvePatientActiveAdmissionForDischarge,
} from "./Dashboard"
import { PatientForm } from "../patients/PatientForm"
import {
  admitPatientToIpd,
  dischargeIpdPatient,
  finalizeLocalInvoice,
  getBrowserActiveIpdCount,
  getIpdDischargeCard,
  getNextInvoiceNumber,
  getPatientIpdAdmissions,
  getLocalInvoices,
  saveLocalInvoice,
} from "../../desktop/desktop-bridge"
import type { Patient } from "../../types"

describe("Dashboard Patient Creation & Real-Time Visibility", () => {
  const initialPatient: Patient = {
    id: "PT-001",
    displayId: "PT-001",
    name: "Aarav Sharma",
    initials: "AS",
    age: 32,
    gender: "Male",
    phone: "9876543210",
    lastVisit: "2026-10-15",
    allergies: [],
    conditions: ["Hypertension"],
  }

  const newlyAddedPatient: Patient = {
    id: "PT-002",
    displayId: "PT-002",
    name: "Priya Nair",
    initials: "PN",
    age: 28,
    gender: "Female",
    phone: "9811223344",
    lastVisit: "No visits yet",
    allergies: ["Penicillin"],
    conditions: [],
  }

  it("updates patient records count and displays newly added patient immediately", () => {
    // 1. Initial render with 1 patient
    const html1 = renderToString(
      <Dashboard
        go={vi.fn()}
        patients={[initialPatient]}
        onOpenPatient={vi.fn()}
      />,
    )

    // Patient record stat should be 1
    expect(html1).toContain("Patient records")
    expect(html1).toContain("<strong>1</strong>")
    expect(html1).toContain("Aarav Sharma")

    // 2. Simulate patient creation: rerender with both patients (newly added first)
    const rawHtml2 = renderToString(
      <Dashboard
        go={vi.fn()}
        patients={[newlyAddedPatient, initialPatient]}
        onOpenPatient={vi.fn()}
      />,
    )
    const html2 = rawHtml2.replace(/<!-- -->/g, "")

    // Updated patient count must immediately reflect 2
    expect(html2).toContain("<strong>2</strong>")

    // Panel title must say "Recent patients" when no consultations exist
    expect(html2).toContain("Recent patients")

    // Newly added patient must be displayed with OPD status (no generic activity text)
    const recentListHtml = html2.slice(
      html2.indexOf('class="consultation-list"'),
      html2.indexOf('class="side-stack"'),
    )
    expect(recentListHtml).toContain("Priya Nair")
    expect(recentListHtml).toContain("PT-002 · 28 yrs")
    expect(recentListHtml).not.toContain("Newly registered patient")
    expect(recentListHtml).not.toContain("New Patient")
    expect(recentListHtml).not.toContain("Recorded visit")
    expect(recentListHtml).toContain(">OPD<")
    expect(recentListHtml).toContain("Recently added")
  })

  it("renders empty state only when patient array is completely empty", () => {
    const html = renderToString(
      <Dashboard go={vi.fn()} patients={[]} onOpenPatient={vi.fn()} />,
    )

    expect(html).toContain("No patients or consultations recorded yet.")
    expect(html).toContain("<strong>0</strong>")
    expect(html).toContain("OPD today")
    expect(html).not.toContain("Recorded conditions")
  })

  it("renders visible global patient search input in top-right header next to Add Patient button", () => {
    const rawHtml = renderToString(
      <Dashboard
        go={vi.fn()}
        patients={[initialPatient]}
        onOpenPatient={vi.fn()}
      />,
    )
    const html = rawHtml.replace(/<!-- -->/g, "")

    // Verify search input is present
    expect(html).toContain('id="global-patient-search"')
    expect(html).toContain("Search patient")
    expect(html).toContain("global-patient-search-bar")
    expect(html).toContain("Add patient")

    // Verify the search input appears immediately before Add patient in header-actions
    const searchIdx = html.indexOf("global-patient-search-container")
    const addPatientIdx = html.indexOf("Add patient")
    expect(searchIdx).toBeGreaterThan(0)
    expect(addPatientIdx).toBeGreaterThan(searchIdx)

    // Verify the old search icon button is removed
    expect(html).not.toContain('title="Search patients (Ctrl+K)"')
  })

  it("renders IPD care status once per recent patient row without duplicate text", () => {
    const dischargedIpdPatient: Patient = {
      ...initialPatient,
      id: "PT-IPD-1",
      displayId: "AAA-0028",
      name: "tggt gt",
      initials: "TG",
      uhid: "HMS-MUM-2026-000003",
      ipdStatus: "DISCHARGED",
      lastVisit: "2026-11-29T16:32:00",
    }

    const admittedIpdPatient: Patient = {
      ...initialPatient,
      id: "PT-IPD-2",
      displayId: "AAA-0029",
      name: "Active Admitted",
      initials: "AA",
      uhid: "HMS-MUM-2026-000004",
      ipdStatus: "UNDER_TREATMENT",
      lastVisit: "2026-11-29T17:00:00",
    }

    const rawHtml = renderToString(
      <Dashboard
        go={vi.fn()}
        patients={[dischargedIpdPatient, admittedIpdPatient]}
        onOpenPatient={vi.fn()}
      />,
    )
    const html = rawHtml.replace(/<!-- -->/g, "")

    expect(html.match(/ipd-discharged-pill"/g)).toHaveLength(1)
    expect(html.match(/ipd-admitted-pill"/g)).toHaveLength(1)
    expect(html).toContain(">IPD<")
    expect(html).toContain(">Discharged<")
    expect(html).toContain(">Admitted<")
    expect(html).not.toContain("Recorded visit")
    expect(html).not.toContain("Inpatient admission")
  })

  describe("Quick Actions (Discharge Card, Make Bill, Admit New Patient)", () => {
    beforeEach(() => {
      const store = new Map<string, string>()
      ;(globalThis as any).window = {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v)
          },
          removeItem: (k: string) => {
            store.delete(k)
          },
        },
      }
    })

    it("replaces legacy Quick Actions with Discharge Card, Make Bill, and Admit New Patient", () => {
      const html = renderToString(
        <Dashboard go={vi.fn()} patients={[initialPatient]} onOpenPatient={vi.fn()} />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain('data-testid="quick-action-discharge-card"')
      expect(html).toContain("Discharge Card")
      expect(html).toContain('data-testid="quick-action-make-bill"')
      expect(html).toContain("Make Bill")
      expect(html).toContain('data-testid="quick-action-admit-patient"')
      expect(html).toContain("Admit New Patient")

      expect(html).not.toContain("Add a new patient")
      expect(html).not.toContain("Find a patient")
    })

    it("Discharge Card search filters strictly to active admitted IPD patients, resolves admission end-to-end, and prevents duplicate discharge", async () => {
      const clinicId = "clinic-qa-dsc"
      const opdPat: Patient = {
        ...initialPatient,
        id: "pat-opd-1",
        displayId: "AAA-0101",
        name: "OPD Only Patient",
      }
      const dischargedPat: Patient = {
        ...initialPatient,
        id: "pat-ipd-discharged",
        displayId: "AAA-0102",
        name: "Already Discharged",
        ipdStatus: "DISCHARGED",
        uhid: "HMS-2026-0102",
      }
      const activePat: Patient = {
        ...initialPatient,
        id: "pat-ipd-active",
        displayId: "AAA-0103",
        name: "Rohan Deshmukh",
        phone: "9822011223",
      }

      const activeAdmission = await admitPatientToIpd({
        clinic_id: clinicId,
        patient_id: activePat.id,
        admission_date: "2026-12-05T10:00",
        admission_reason: "Acute fever",
        diagnosis: "Dengue fever",
        attending_doctor_name: "Dr. Meera Joshi",
        department: "General Medicine",
        ward: "General Ward",
        room: "101",
        bed: "B-1",
      })

      // Browser store summary dynamically surfaces active IPD status & UHID
      const dischargeMatchesAll = filterQuickActionPatients(
        [opdPat, dischargedPat, activePat],
        "discharge",
        "",
        clinicId,
      )
      expect(dischargeMatchesAll.map((p) => p.id)).toEqual([activePat.id])
      expect(dischargeMatchesAll[0].uhid).toBe(activeAdmission.uhid)

      // Search by UHID or phone works accurately and handles empty misses
      expect(
        filterQuickActionPatients(
          [opdPat, dischargedPat, activePat],
          "discharge",
          activeAdmission.uhid,
          clinicId,
        ).map((p) => p.id),
      ).toEqual([activePat.id])
      expect(
        filterQuickActionPatients(
          [opdPat, dischargedPat, activePat],
          "discharge",
          "9822011223",
          clinicId,
        ).map((p) => p.id),
      ).toEqual([activePat.id])
      expect(
        filterQuickActionPatients(
          [opdPat, dischargedPat, activePat],
          "discharge",
          "non-existent-query",
          clinicId,
        ),
      ).toEqual([])

      // Modal markup shows active IPD patient only and never allows creating patients/admissions
      const modalHtml = renderToString(
        <Dashboard
          go={vi.fn()}
          patients={[opdPat, dischargedPat, activePat]}
          onOpenPatient={vi.fn()}
          desktopSession={{ clinic_id: clinicId } as any}
          initialQuickActionMode="discharge"
        />,
      ).replace(/<!-- -->/g, "")
      const modalOnlyHtml = modalHtml.slice(
        modalHtml.indexOf('data-testid="quick-action-search-dialog-discharge"'),
      )
      expect(modalHtml).toContain("Select Patient for Discharge Card")
      expect(modalHtml).not.toContain(
        "Search existing patients with an active IPD admission.",
      )
      expect(modalOnlyHtml).toContain('class="search-box"')
      expect(modalOnlyHtml).toContain("height:410px")
      expect(modalOnlyHtml).toContain("Rohan Deshmukh")
      expect(modalOnlyHtml).not.toContain("OPD Only Patient")
      expect(modalOnlyHtml).not.toContain("Already Discharged")
      expect(modalOnlyHtml).not.toContain("Add new patient")

      // Resolution selects the active admission and fails safely for non-active patients
      const opdRes = await resolvePatientActiveAdmissionForDischarge(
        clinicId,
        opdPat.id,
      )
      expect(opdRes.ok).toBe(false)
      const activeRes = await resolvePatientActiveAdmissionForDischarge(
        clinicId,
        activePat.id,
      )
      expect(activeRes.ok).toBe(true)
      if (activeRes.ok) {
        expect(activeRes.admission.id).toBe(activeAdmission.id)
      }

      // Finalizing discharge updates status, history, and blocks duplicate discharge
      const dischargeCard = await dischargeIpdPatient({
        clinic_id: clinicId,
        admission_id: activeAdmission.id,
        discharge_date: "2026-12-07T11:00",
        final_diagnosis: "Dengue fever (Recovered)",
        treatment_summary: "IV fluids and antipyretics",
        procedures: [],
        discharge_medicines: [],
        discharge_instructions: "Oral hydration",
        follow_up_recommendations: "Follow up in 5 days",
        attending_doctor_name: activeAdmission.attending_doctor_name,
      })
      expect(dischargeCard.admission_id).toBe(activeAdmission.id)

      const admissionsAfter = await getPatientIpdAdmissions(clinicId, activePat.id)
      expect(admissionsAfter[0].status).toBe("DISCHARGED")
      expect(admissionsAfter[0].has_discharge_card).toBe(true)
      const fetchedCard = await getIpdDischargeCard(clinicId, activeAdmission.id)
      expect(fetchedCard?.id).toBe(dischargeCard.id)

      // Patient disappears from active discharge search and duplicate resolution is blocked
      expect(
        filterQuickActionPatients(
          [opdPat, dischargedPat, activePat],
          "discharge",
          "",
          clinicId,
        ),
      ).toEqual([])
      const dupRes = await resolvePatientActiveAdmissionForDischarge(
        clinicId,
        activePat.id,
      )
      expect(dupRes.ok).toBe(false)
    })

    it("Make Bill searches existing patients only and preserves invoice numbering, payment status, and history", async () => {
      const clinicId = "web-clinic"
      const patients = [initialPatient, newlyAddedPatient]

      expect(
        filterQuickActionPatients(patients, "bill", "priya", clinicId).map(
          (p) => p.id,
        ),
      ).toEqual([newlyAddedPatient.id])
      expect(
        filterQuickActionPatients(patients, "bill", "missing", clinicId),
      ).toEqual([])

      const billModalHtml = renderToString(
        <Dashboard
          go={vi.fn()}
          patients={patients}
          onOpenPatient={vi.fn()}
          desktopSession={{ clinic_id: clinicId } as any}
          initialQuickActionMode="bill"
        />,
      ).replace(/<!-- -->/g, "")
      expect(billModalHtml).toContain("Select Patient for Bill")
      expect(billModalHtml).not.toContain(
        "Search and select an existing patient to create a bill.",
      )
      expect(billModalHtml).toContain('class="search-box"')
      expect(billModalHtml).toContain("height:410px")
      expect(billModalHtml).toContain("Aarav Sharma")
      expect(billModalHtml).toContain("Priya Nair")
      expect(billModalHtml).not.toContain("Add new patient")

      const invoiceNumber = await getNextInvoiceNumber(clinicId)
      expect(invoiceNumber).toMatch(/^INV-\d{4}-\d{4}$/)

      const savedId = await saveLocalInvoice({
        clinic_id: clinicId,
        patient_id: newlyAddedPatient.id,
        invoice_number: invoiceNumber,
        invoice_date: "2026-12-07",
        payment_status: "PAID",
        amount_paid_paise: 80000,
        discount_paise: 0,
        tax_rate_percent: 0,
        items: [
          {
            category: "Professional Charges",
            description: "Consultation fee",
            quantity: 1,
            unit_price_paise: 80000,
            total_paise: 80000,
          },
        ],
      })
      expect(savedId).toBeTruthy()
      const finalized = await finalizeLocalInvoice(clinicId, savedId!)
      expect(finalized?.patient_id).toBe(newlyAddedPatient.id)
      expect(finalized?.invoice_number).toBe(invoiceNumber)
      expect(finalized?.payment_status).toBe("PAID")

      const history = await getLocalInvoices(clinicId, newlyAddedPatient.id)
      expect(history).toHaveLength(1)
      expect(history[0].invoice_number).toBe(invoiceNumber)
      expect(history[0].status).toBe("FINALIZED")
    })

    it("Admit New Patient opens PatientForm with IPD preselected without premature admission creation", () => {
      const clinicId = "clinic-qa-admit"
      expect(getBrowserActiveIpdCount(clinicId)).toBe(0)

      const formHtml = renderToString(
        <PatientForm
          go={vi.fn()}
          onSave={vi.fn()}
          onReviewPatient={vi.fn()}
          patient={null}
          patients={[initialPatient]}
          nextPatientId="AAA-0099"
          desktopSession={{ clinic_id: clinicId } as any}
          initialCareType="IPD"
        />,
      ).replace(/<!-- -->/g, "")

      expect(formHtml).toContain("IPD Admission Details")
      expect(formHtml).toContain("Department")
      expect(formHtml).toContain("Ward")
      expect(formHtml).toContain("Incharge Dr.")
      expect(getBrowserActiveIpdCount(clinicId)).toBe(0)
    })

    it("matches Quick Actions typography to Recent Patients and scales action icons proportionally", () => {
      const html = renderToString(
        <Dashboard go={vi.fn()} patients={[initialPatient]} onOpenPatient={vi.fn()} />,
      ).replace(/<!-- -->/g, "")

      const quickActionsHtml = html.slice(
        html.indexOf('<section class="panel action-panel">'),
        html.indexOf('<section class="panel delivery-panel">'),
      )
      expect(quickActionsHtml).toContain('width="21" height="21"')
      expect(quickActionsHtml).not.toContain('width="19" height="19"')

      const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8")
      expect(css).toMatch(/\.patient-cell\s+strong\s*\{\s*font-size:\s*var\(--font-size-body-sm\);/)
      expect(css).toMatch(/\.action-panel\s+strong\s*\{[^}]*font-size:\s*var\(--font-size-body-sm\);/)
      expect(css).toMatch(/\.action-panel\s*>\s*button\s*>\s*span\s*\{[^}]*width:\s*36px;\s*height:\s*36px;/)
      expect(css).not.toMatch(/\.action-panel\s+strong\s*\{\s*font-size:\s*11px;/)
    })

    it("excludes deleted patients from Dashboard recent lists and refreshes via refreshTrigger", () => {
      const afterDeleteHtml = renderToString(
        <Dashboard
          go={vi.fn()}
          patients={[newlyAddedPatient]}
          refreshTrigger={2}
          onOpenPatient={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")

      expect(afterDeleteHtml).toContain("Priya Nair")
      expect(afterDeleteHtml).not.toContain("Aarav Sharma")

      const dashboardSrc = readFileSync(
        resolve(process.cwd(), "src/components/dashboard/Dashboard.tsx"),
        "utf8",
      )
      expect(dashboardSrc).toContain("refreshTrigger?: number")
      expect(dashboardSrc).toMatch(/},\s*\[desktopSession\?\.clinic_id,\s*todayIso,\s*refreshTrigger,\s*patients\.length\]\)/)
      expect(dashboardSrc).toContain("patientLookup.has(c.patient_id)")
    })
  })
})
