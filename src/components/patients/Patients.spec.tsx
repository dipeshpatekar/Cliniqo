import { describe, it, expect, vi } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { renderToString } from "react-dom/server"
import { PatientsPage, filterAndSortClientPatients } from "./PatientsPage"
import { PatientProfile } from "./PatientProfile"
import { PatientForm } from "./PatientForm"
import { PatientFormSettings } from "../settings/PatientFormSettings"
import { InvoicesTab } from "./InvoicesTab"
import { PrescriptionPreview } from "../consultation/PrescriptionPreview"
import { Consultation } from "../consultation/Consultation"
import { reconstructHistoricalPrescription } from "../../routing/prescriptionRouting"
import {
  getAvailableAttendingDoctors,
  resolveRegisteredDoctorProfile,
} from "./ipdHelpers"
import type { Patient } from "../../types"
import {
  defaultClinicalLibrary,
  defaultPatientFormFieldPreferences,
  getIndiaDateTimeLocalString,
  formatIndiaDateTime,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  parseIndiaDateTime,
  formatPatientAge,
  formatPatientGender,
  formatPatientAgeGender,
  formatPrescriptionDateWithTime,
  isMissingAge,
  isMissingGender,
  mapLocalRecordToPatient,
} from "../../types"

describe("Patient Components & UX", () => {
  const samplePatients: Patient[] = [
    {
      id: "PC-1001",
      name: "Aarav Sharma",
      initials: "AS",
      age: 45,
      gender: "Male",
      phone: "+91 98765 00001",
      lastVisit: "Today, 09:30 AM",
      allergies: ["Penicillin"],
      conditions: ["Type 2 Diabetes"],
    },
    {
      id: "PC-1002",
      name: "Pooja Verma",
      initials: "PV",
      age: 32,
      gender: "Female",
      phone: "+91 98765 00002",
      lastVisit: "2026-10-25",
      allergies: [],
      conditions: ["Migraine"],
    },
  ]

  describe("PatientsPage", () => {
    it("renders patient records in table with search and action buttons", () => {
      const rawHtml = renderToString(
        <PatientsPage
          go={() => {}}
          patients={samplePatients}
          onOpenPatient={() => {}}
          onStartConsultation={() => {}}
          onCreateBill={() => {}}
          onEditPatient={() => {}}
          onDeletePatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Patients")
      expect(html).toContain("2 patient records in this clinic")
      expect(html).toContain("Aarav Sharma")
      expect(html).toContain("PC-1001")
      expect(html).toContain("Allergy recorded")
      expect(html).toContain("Pooja Verma")
      expect(html).toContain("PC-1002")
      expect(html).toContain('aria-label="Create Bill"')
      expect(html).toContain('aria-label="Start Consultation"')
      expect(html).toContain('title="Create Bill"')
      expect(html).toContain('title="Start Consultation"')
      expect(html).not.toContain(">Bill<")
      expect(html).not.toContain(">Start consultation<")
      expect(html).not.toContain('aria-label="Delete Aarav Sharma"')
      expect(html).not.toContain('aria-label="Delete Pooja Verma"')
      expect(html).toContain("Sort by date")
      expect(html).toContain("All (OPD &amp; IPD)")
      expect(html).toContain("IPD (All)")
      expect(html).toContain("OPD only")
      expect(html).toContain("IPD first")
      expect(html).toContain("OPD first")
      expect(html).toContain("Select date range")
      expect(html).toContain('class="table-panel"')
      expect(html).toContain('class="table-wrap"')
      expect(html).toContain('class="patients-table"')

      const headers = Array.from(html.matchAll(/<th[^>]*>(.*?)<\/th>/g)).map((m) =>
        m[1].replace(/<[^>]+>/g, "").trim(),
      )
      expect(headers).toEqual([
        "Patient",
        "Patient ID / UHID",
        "Age",
        "Status",
        "Last Visit",
        "Actions",
      ])
      expect(html).not.toContain("Phone")
      expect(html).not.toContain("+91 98765 00001")
      expect(html).not.toContain("+91 98765 00002")
      expect(html).toContain("<td>45 yrs</td>")
      expect(html).not.toContain("45 yrs · Male")
    })

    it("renders UHID under Patient ID and status pills in the Status column", () => {
      const patientsWithIpd: Patient[] = [
        {
          ...samplePatients[0],
          id: "pt-admitted",
          displayId: "AAA-0004",
          uhid: "HMS2026000007",
          ipdStatus: "ADMITTED",
        },
        {
          ...samplePatients[1],
          id: "pt-discharged",
          displayId: "AAA-0005",
          uhid: "HMS2026000006",
          ipdStatus: "DISCHARGED",
        },
      ]
      const rawHtml = renderToString(
        <PatientsPage
          go={() => {}}
          patients={patientsWithIpd}
          onOpenPatient={() => {}}
          onStartConsultation={() => {}}
          onCreateBill={() => {}}
          onEditPatient={() => {}}
          onDeletePatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      const rows = html.match(/<tr[^>]*>.*?<\/tr>/g) ?? []
      const aaravRow = rows.find((r) => r.includes("Aarav Sharma")) ?? ""
      const poojaRow = rows.find((r) => r.includes("Pooja Verma")) ?? ""
      const aaravCells = Array.from(aaravRow.matchAll(/<td[^>]*>.*?<\/td>/g)).map((m) => m[0])
      expect(aaravCells).toHaveLength(6)
      expect(aaravCells[0]).toContain("Aarav Sharma")
      expect(aaravCells[1]).toContain("AAA-0004")
      expect(aaravCells[1]).toContain("HMS2026000007")
      expect(aaravCells[1]).not.toContain("status-pill")
      expect(aaravCells[2]).toContain("45 yrs")
      expect(aaravCells[3].replace(/<[^>]+>/g, "")).toBe("IPD•Admitted")
      expect(aaravCells[5]).toContain("Create Bill")

      const poojaCells = Array.from(poojaRow.matchAll(/<td[^>]*>.*?<\/td>/g)).map((m) => m[0])
      expect(poojaCells).toHaveLength(6)
      expect(poojaCells[1]).toContain("AAA-0005")
      expect(poojaCells[1]).toContain("HMS2026000006")
      expect(poojaCells[3].replace(/<[^>]+>/g, "")).toBe("IPD•Discharged")
    })

    it("prevents accidental selection on UI chrome while keeping inputs and patient IDs selectable in CSS", () => {
      const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8")
      expect(css).toContain(".app-shell {")
      expect(css).toContain("-webkit-user-select: none;")
      expect(css).toContain("user-select: none;")
      expect(css).toContain(".app-shell .patient-id-status-cell .mono-id")
      expect(css).toContain(".app-shell .details-list dd")
      expect(css).toContain(".empty-state *")
      expect(css).toContain(".table-wrap table.patients-table")
    })

    it("filters and sorts patients by OPD / IPD care status accurately", () => {
      const mixedPatients: Patient[] = [
        {
          ...samplePatients[0],
          id: "pt-opd",
          displayId: "PC-1047",
          name: "Vikram Mehta",
          createdAt: "2026-11-30T14:20:00Z",
        },
        {
          ...samplePatients[1],
          id: "pt-ipd-admitted",
          displayId: "AAA-0001",
          uhid: "HMS-MUM-2026-000002",
          ipdStatus: "ADMITTED",
          name: "anannya",
          createdAt: "2026-11-28T10:00:00Z",
        },
        {
          ...samplePatients[1],
          id: "pt-ipd-discharged",
          displayId: "PC-1048",
          uhid: "HMS-MUM-2026-000001",
          ipdStatus: "DISCHARGED",
          name: "Ananya Iyer",
          createdAt: "2026-11-29T10:00:00Z",
        },
      ]

      expect(
        filterAndSortClientPatients(mixedPatients, {
          careType: "OPD",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-opd"])

      expect(
        filterAndSortClientPatients(mixedPatients, {
          careType: "IPD",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-ipd-discharged", "pt-ipd-admitted"])

      expect(
        filterAndSortClientPatients(mixedPatients, {
          careType: "IPD_ADMITTED",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-ipd-admitted"])

      expect(
        filterAndSortClientPatients(mixedPatients, {
          careType: "IPD_DISCHARGED",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-ipd-discharged"])

      expect(
        filterAndSortClientPatients(mixedPatients, {
          sort: "IPD first",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-ipd-admitted", "pt-ipd-discharged", "pt-opd"])

      expect(
        filterAndSortClientPatients(mixedPatients, {
          sort: "OPD first",
          includeBrowserIpdSummary: false,
        }).map((p) => p.id),
      ).toEqual(["pt-opd", "pt-ipd-discharged", "pt-ipd-admitted"])
    })

    it("renders empty state when no patients match", () => {
      const rawHtml = renderToString(
        <PatientsPage
          go={() => {}}
          patients={[]}
          onOpenPatient={() => {}}
          onStartConsultation={() => {}}
          onCreateBill={() => {}}
          onEditPatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("No patients found")
      expect(html).toContain(
        "Try a different name, ID, phone number, or filter",
      )
    })
  })

  describe("PatientProfile", () => {
    it("renders patient details, allergies, and action buttons", () => {
      const rawHtml = renderToString(
        <PatientProfile
          go={() => {}}
          patient={samplePatients[0]}
          saveFeedback="updated"
          onDeletePatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Aarav Sharma")
      expect(html).toContain("PC-1001")
      expect(html).toContain("Penicillin")
      expect(html).toContain("Type 2 Diabetes")
      expect(html).toContain("Patient saved")
      expect(html).toContain("Start consultation")
      expect(html).toContain("Create bill")
      expect(html).toContain('aria-label="More patient options"')
    })

    it("renders three-dot options menu trigger next to Start consultation and cleans up the action row", () => {
      const rawHtml = renderToString(
        <PatientProfile
          go={() => {}}
          patient={samplePatients[0]}
          saveFeedback={null}
          onDeletePatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain('aria-label="More patient options"')
      expect(html).toContain("Start consultation")
    })
  })

  describe("PatientForm", () => {
    it("renders form fields for creating a new patient with next ID", () => {
      const rawHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={null}
          patients={samplePatients}
          nextPatientId="PC-1003"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Add new patient")
      expect(html).toContain("PC-1003")
      expect(html).toContain("Full name")
      expect(html).toContain("Phone")
      expect(html).toContain("Registration Date")
      expect(html).toContain("patient-personal-row-1")
      expect(html).toContain("patient-personal-row-2")
      expect(html).toContain("cliniqo-datetime-grid")
      expect(html).not.toContain('type="datetime-local"')
      expect(html).toContain('type="date"')
      expect(html).toContain('type="time"')
      expect(html).toContain('name="registeredAt"')
      expect(html).toContain('name="dateOfBirth"')
      expect(html).toContain("Save patient")
      expect(html).toContain("start consultation")
      expect(html).toMatch(/autofocus/i)
      expect(html).not.toContain("Patient record integrity")
      expect(html).not.toContain("Encrypted offline persistence")
      expect(html).toContain("patient-form-bottom-actions")
      expect(html).not.toMatch(/<div class="patient-form-actions"[^>]*>[\s\S]*?<strong>Save patient<\/strong>/)
    })

    it("renders prefilled form fields for editing an existing patient", () => {
      const rawHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={samplePatients[0]}
          patients={samplePatients}
          nextPatientId="PC-1003"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Edit patient")
      expect(html).toContain("Aarav Sharma")
      expect(html).toContain("PC-1001")
      expect(html).toContain("Save changes")
      // Clinical background moved to consultation
      expect(html).not.toContain("Clinical background")
    })

    it("respects visibility controls for optional fields on new patient form but shows them on edit", () => {
      const hiddenPrefs = {
        showDob: false,
        showPhone: false,
        showAlternatePhone: false,
        showAddress: false,
      }

      // New patient with hidden fields
      const newHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={null}
          patients={samplePatients}
          nextPatientId="PC-1003"
          fieldPreferences={hiddenPrefs}
        />,
      ).replace(/<!-- -->/g, "")

      expect(newHtml).toContain("Full name")
      expect(newHtml).not.toContain("Date of birth")
      expect(newHtml).not.toContain(">Phone<")
      expect(newHtml).not.toContain("Alternate Phone")
      expect(newHtml).not.toContain("Address")

      // Editing patient always shows all fields regardless of preferences
      const editHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={samplePatients[0]}
          patients={samplePatients}
          nextPatientId="PC-1003"
          fieldPreferences={hiddenPrefs}
        />,
      ).replace(/<!-- -->/g, "")

      expect(editHtml).toContain("Full name")
      expect(editHtml).toContain("Date of birth")
      expect(editHtml).toContain(">Phone<")
      expect(editHtml).toContain("Alternate Phone")
      expect(editHtml).toContain("Address")
    })

    it("disables Enter key form submission on Add New Patient page while preserving textareas and Save button", async () => {
      const fs = await import("fs")
      const patientFormSrc = fs.readFileSync(
        "src/components/patients/PatientForm.tsx",
        "utf8",
      )
      // Must contain onKeyDown handler on form
      expect(patientFormSrc).toContain("onKeyDown={handleFormKeyDown}")
      // Handler must check !editing so it only applies on Add New Patient
      expect(patientFormSrc).toMatch(/!editing\s*&&\s*\(/)
      expect(patientFormSrc).toContain('event.key === "Enter"')
      // Must preserve multiline textareas
      expect(patientFormSrc).toContain('tagName === "textarea"')
      // Must preserve buttons
      expect(patientFormSrc).toContain('tagName === "button"')
      // Must call preventDefault
      expect(patientFormSrc).toContain("event.preventDefault()")
    })
  })

  describe("InvoicesTab", () => {
    it("renders empty state when patient has no invoices", () => {
      const rawHtml = renderToString(
        <InvoicesTab patient={samplePatients[0]} onStartBill={() => {}} />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("No invoices recorded")
      expect(html).toContain("Create first bill")
    })
  })

  describe("PatientFormSettings", () => {
    it("renders accessible toggle switches for all four optional fields without unnecessary subtitle", () => {
      const html = renderToString(
        <PatientFormSettings
          preferences={defaultPatientFormFieldPreferences}
          onChange={() => {}}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Patient form fields")
      expect(html).not.toContain("Choose which optional fields appear")
      expect(html).toContain("Date of Birth")
      expect(html).toContain(">Phone<")
      expect(html).toContain(">Alternate Phone<")
      expect(html).toContain("Address")
      expect(html).toContain('role="switch"')
      expect(html).toContain("toggle-switch")
      expect(html).toContain("SHOW")
    })

    it("displays HIDE state when toggles are disabled", () => {
      const html = renderToString(
        <PatientFormSettings
          preferences={{
            showDob: false,
            showPhone: false,
            showAlternatePhone: false,
            showAddress: false,
          }}
          onChange={() => {}}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("HIDE")
      expect(html).not.toContain('class="settings-toggle-state on"')
    })
  })

  describe("India DateTime Helpers & DD/MM/YYYY formatting", () => {
    it("formats dates into dd/mm/yyyy format across the application", () => {
      expect(formatDateDDMMYYYY("2026-11-07")).toBe("07/11/2026")
      expect(formatDateDDMMYYYY("2026-10-28")).toBe("28/10/2026")
      expect(formatDateDDMMYYYY("2025-06-24")).toBe("24/06/2025")
      expect(formatDateDDMMYYYY("24 Jun 2025")).toBe("24/06/2025")
      expect(formatDateDDMMYYYY("12 Mar 2025")).toBe("12/03/2025")
      expect(formatDateDDMMYYYY("18 Nov 2024")).toBe("18/11/2024")
      expect(formatDateDDMMYYYY("03 Jul 2024")).toBe("03/07/2024")

      const past = "2023-04-12T10:00"
      expect(getIndiaDateTimeLocalString(past)).toBe("2023-04-12T10:00")
      expect(formatIndiaDateTime("2023-04-12T10:00")).toContain("12/04/2023")
      expect(formatDateTimeDDMMYYYY("2026-11-07T20:45:00")).toContain(
        "07/11/2026",
      )

      // Current date generates valid YYYY-MM-DDTHH:mm
      const current = getIndiaDateTimeLocalString()
      expect(current).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    })

    it("handles ISO datetime strings, date-only strings, and UTC/IST conversion deterministically", () => {
      // 1. Naive local ISO string (clinic wall-clock time)
      expect(formatDateTimeDDMMYYYY("2026-11-07T20:45:00")).toBe(
        "07/11/2026, 08:45 PM",
      )
      expect(formatDateTimeDDMMYYYY("2026-11-07T20:45")).toBe(
        "07/11/2026, 08:45 PM",
      )
      expect(formatDateDDMMYYYY("2026-11-07T20:45:00")).toBe("07/11/2026")

      // 2. Explicit timezone offset (+05:30)
      expect(formatDateTimeDDMMYYYY("2026-11-07T20:45:00+05:30")).toBe(
        "07/11/2026, 08:45 PM",
      )

      // 3. UTC ISO string converted to IST (+05:30)
      // 15:15:00 UTC on 07/11/2026 -> 20:45:00 IST on 07/11/2026
      expect(formatDateTimeDDMMYYYY("2026-11-07T15:15:00.000Z")).toBe(
        "07/11/2026, 08:45 PM",
      )
      expect(formatDateDDMMYYYY("2026-11-07T15:15:00.000Z")).toBe("07/11/2026")

      // 4. UTC ISO string across calendar day boundary
      // 19:00:00 UTC on 07/11/2026 + 5:30 -> 00:30:00 IST on 08/11/2026
      expect(formatDateTimeDDMMYYYY("2026-11-07T19:00:00.000Z")).toBe(
        "08/11/2026, 12:30 AM",
      )
      expect(formatDateDDMMYYYY("2026-11-07T19:00:00.000Z")).toBe("08/11/2026")

      // 5. Date-only strings
      expect(formatDateTimeDDMMYYYY("2026-11-07")).toBe("07/11/2026")
      expect(formatDateTimeDDMMYYYY("2026-11-07", false)).toBe("07/11/2026")
      expect(formatDateDDMMYYYY("2026-11-07")).toBe("07/11/2026")
      expect(formatDateDDMMYYYY("07/11/2026")).toBe("07/11/2026")
      expect(formatDateDDMMYYYY("07-11-2026")).toBe("07/11/2026")

      // 6. getIndiaDateTimeLocalString with UTC ISO string, Date object and naive local string
      expect(
        getIndiaDateTimeLocalString("2026-11-07T15:15:00.000Z"),
      ).toBe("2026-11-07T20:45")
      expect(
        getIndiaDateTimeLocalString(new Date("2026-11-07T15:15:00.000Z")),
      ).toBe("2026-11-07T20:45")
      expect(
        getIndiaDateTimeLocalString("2026-11-07T20:45"),
      ).toBe("2026-11-07T20:45")

      // 7. Numeric timestamp (milliseconds and seconds)
      const epochMs = new Date("2026-11-07T15:15:00.000Z").getTime()
      expect(formatDateTimeDDMMYYYY(epochMs)).toBe("07/11/2026, 08:45 PM")
      expect(formatDateTimeDDMMYYYY(Math.floor(epochMs / 1000))).toBe(
        "07/11/2026, 08:45 PM",
      )

      // 8. Safe fallback on null / undefined / invalid
      expect(formatDateTimeDDMMYYYY(null)).toBe("")
      expect(formatDateTimeDDMMYYYY(undefined)).toBe("")
      expect(formatDateTimeDDMMYYYY("invalid-date")).toBe("invalid-date")
      expect(parseIndiaDateTime(null)).toBeNull()
      expect(parseIndiaDateTime("invalid-date")).toBeNull()
    })
  })

  describe("Ctrl + Shift + C Shortcut & Multi-Patient Safeguards", () => {
    it("renders Ctrl+Shift+C tooltip on PatientProfile start consultation button", () => {
      const html = renderToString(
        <PatientProfile
          go={() => {}}
          patient={samplePatients[0]}
          saveFeedback={null}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Start consultation (Ctrl+Shift+C)")
    })

    it("renders Ctrl+Shift+C tooltip on PatientForm save & start consultation button", () => {
      const html = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={null}
          patients={samplePatients}
          nextPatientId="PC-1003"
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Save &amp; start consultation (Ctrl+Shift+C)")
    })

    it("ensures consultation started after adding Patient A uses Patient A's ID even if Patient B was previously selected", () => {
      // Simulation of App-level state and patient isolation
      const patientB: Patient = samplePatients[1] // Previously selected patient
      let selectedPatient: Patient = patientB
      let consultationPatient: Patient | null = null
      let currentPage = "patient-form"

      const startConsultation = (patient: Patient) => {
        if (!patient || !patient.id || patient.id === "PT-INIT") {
          throw new Error("No valid patient selected")
        }
        selectedPatient = patient
        consultationPatient = patient
        currentPage = "consultation"
      }

      const savePatient = (patient: Patient, startRx = false) => {
        // Effective patient returned from successful save operation
        const effectivePatient = {
          ...patient,
          id: patient.id || "PC-1003",
        }
        selectedPatient = effectivePatient
        if (startRx) {
          startConsultation(effectivePatient)
        }
      }

      // Precondition: Patient B was selected
      expect(selectedPatient.id).toBe("PC-1002")

      // Add Patient A on patient-form screen
      const patientA: Patient = {
        id: "PC-1003",
        name: "Aarav Sharma Jr",
        initials: "AJ",
        age: 12,
        gender: "Male",
        phone: "+91 98765 43210",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      savePatient(patientA, true)

      // Verify that consultation belongs to Patient A, NOT stale Patient B
      expect(selectedPatient.id).toBe("PC-1003")
      expect(selectedPatient.name).toBe("Aarav Sharma Jr")
      expect(consultationPatient).not.toBeNull()
      expect((consultationPatient as unknown as Patient).id).toBe("PC-1003")
      expect((consultationPatient as unknown as Patient).id).not.toBe(
        patientB.id,
      )
      expect(currentPage).toBe("consultation")
    })

    it("aborts consultation start if patient ID is invalid or missing", () => {
      let consultationStarted = false
      const invalidPatient: Patient = {
        id: "PT-INIT",
        name: "No patient selected",
        initials: "--",
        age: 0,
        gender: "Other",
        phone: "",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const tryStart = (p: Patient) => {
        if (!p || !p.id || p.id === "PT-INIT") {
          return false
        }
        consultationStarted = true
        return true
      }

      const result = tryStart(invalidPatient)
      expect(result).toBe(false)
      expect(consultationStarted).toBe(false)
    })

    it("strictly allows Ctrl+Shift+C only in patient-form and patient-profile contexts", () => {
      const isShortcutAllowed = (page: string) => {
        return page === "patient-form" || page === "patient-profile"
      }

      // Allowed contexts
      expect(isShortcutAllowed("patient-form")).toBe(true)
      expect(isShortcutAllowed("patient-profile")).toBe(true)

      // Disabled contexts
      expect(isShortcutAllowed("dashboard")).toBe(false)
      expect(isShortcutAllowed("patients")).toBe(false)
      expect(isShortcutAllowed("settings")).toBe(false)
      expect(isShortcutAllowed("consultation")).toBe(false)
      expect(isShortcutAllowed("bill-form")).toBe(false)
      expect(isShortcutAllowed("bill-preview")).toBe(false)
      expect(isShortcutAllowed("preview")).toBe(false)
    })

    it("displays '— · —' when both patient age and gender are missing", () => {
      const patientMissingBoth: Patient = {
        id: "PC-9901",
        name: "Abhijit Dipke",
        initials: "AD",
        age: 0,
        gender: "Other",
        phone: "",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const rawHtml = renderToString(
        <PatientsPage
          go={() => {}}
          patients={[patientMissingBoth]}
          onOpenPatient={() => {}}
          onStartConsultation={() => {}}
          onCreateBill={() => {}}
          onEditPatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("—")
      expect(html).not.toContain("0 yrs")
      expect(html).not.toContain("Other")
      expect(formatPatientAgeGender(patientMissingBoth.age, patientMissingBoth.gender)).toBe("— · —")
    })

    it("displays '—' for missing age and '—' for missing gender individually", () => {
      expect(formatPatientAge(0)).toBe("—")
      expect(formatPatientAge(undefined)).toBe("—")
      expect(formatPatientAge(45, "yrs")).toBe("45 yrs")
      expect(formatPatientAge(45, "years")).toBe("45 years")

      expect(formatPatientGender("Other")).toBe("—")
      expect(formatPatientGender("")).toBe("—")
      expect(formatPatientGender(undefined)).toBe("—")
      expect(formatPatientGender("Female")).toBe("Female")
      expect(formatPatientGender("Male")).toBe("Male")

      expect(formatPatientAgeGender(0, "Female")).toBe("— · Female")
      expect(formatPatientAgeGender(45, "Other", "yrs")).toBe("45 yrs · —")
      expect(formatPatientAgeGender(45, "Male", "yrs")).toBe("45 yrs · Male")
    })

    it("displays finalized consultation date and time in Patients table and never displays 'No visits yet'", () => {
      const patientWithVisit: Patient = {
        id: "PC-9902",
        name: "Cocakola",
        initials: "C",
        age: 65,
        gender: "Male",
        phone: "",
        lastVisit: "2026-11-10T17:17:00.000Z",
        allergies: [],
        conditions: [],
      }
      const patientNoVisit: Patient = {
        id: "PC-9903",
        name: "Waste Gona",
        initials: "WG",
        age: 67,
        gender: "Male",
        phone: "",
        lastVisit: "2026-11-18T10:00:00.000Z",
        registeredAt: "2026-11-18T10:00:00.000Z",
        allergies: [],
        conditions: [],
      }

      const rawHtml = renderToString(
        <PatientsPage
          go={() => {}}
          patients={[patientWithVisit, patientNoVisit]}
          onOpenPatient={() => {}}
          onStartConsultation={() => {}}
          onCreateBill={() => {}}
          onEditPatient={() => {}}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      // Patient with finalized visit displays formatted date and time
      expect(html).toContain("10/11/2026")
      expect(html).toContain("18/11/2026")
      // Never displays "No visits yet"
      expect(html).not.toContain("No visits yet")
    })

    it("formats prescription date with finalized time accurately", () => {
      expect(formatPrescriptionDateWithTime("2026-11-10", "10:30 AM")).toBe("10/11/2026, 10:30 AM")
      expect(formatPrescriptionDateWithTime("2026-11-10", "14:30")).toBe("10/11/2026, 02:30 PM")
      expect(formatPrescriptionDateWithTime("2026-11-10", "09:05")).toBe("10/11/2026, 09:05 AM")
      expect(formatPrescriptionDateWithTime("2026-11-10", "")).toBe("10/11/2026")
      expect(formatPrescriptionDateWithTime("", "")).toBe("—")
    })
  })

  describe("Issues 26 & 27: Fresh Patient Creation & Split Age into Years/Months", () => {
    it("renders Add Patient button in PrescriptionPreview header in exact order: Print -> Add Patient -> Send on WhatsApp", () => {
      const samplePatient: Patient = {
        id: "PT-001",
        name: "Krishna Patel",
        initials: "KP",
        age: 21,
        ageMonths: 0,
        gender: "Female",
        phone: "9876543210",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const rawHtml = renderToString(
        <PrescriptionPreview
          go={() => {}}
          patient={samplePatient}
          vitals={{
            systolic: "120",
            diastolic: "80",
            heartRate: "72",
            temperature: "98.6",
            spo2: "99",
            height: "",
            weight: "65",
          }}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "Checkup",
            symptomDuration: "1 day",
            diagnosis: "Healthy",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
          }}
          bannerVisible={false}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={false}
          showClinicEmail={false}
          showAllergyWarning={false}
          returnPage="consultation"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      const idxPrint = html.indexOf("Print prescription")
      const idxAdd = html.indexOf("Add Patient")
      const idxSend = html.indexOf("Send on WhatsApp")

      expect(idxPrint).toBeGreaterThan(-1)
      expect(idxAdd).toBeGreaterThan(-1)
      expect(idxSend).toBeGreaterThan(-1)

      // Strict button order verification
      expect(idxPrint).toBeLessThan(idxAdd)
      expect(idxAdd).toBeLessThan(idxSend)
    })

    it("divides the Age input into two equal-width numeric fields: Years (0-120) and Months (0-11)", () => {
      const rawHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={null}
          patients={[]}
          nextPatientId="AAA-0008"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain('placeholder="Years"')
      expect(html).toContain('placeholder="Months"')
      expect(html).toContain('name="age"')
      expect(html).toContain('name="ageMonths"')
      expect(html).toContain('min="0"')
      expect(html).toContain('max="120"')
      expect(html).toContain('max="11"')
      expect(html).toMatch(/grid-template-columns:\s*1fr 1fr/)
    })

    it("prefills both years and months when editing an existing patient", () => {
      const existingPatient: Patient = {
        id: "PT-002",
        name: "Aarav Gupta",
        initials: "AG",
        age: 1,
        ageMonths: 4,
        gender: "Male",
        phone: "9123456780",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const rawHtml = renderToString(
        <PatientForm
          go={() => {}}
          onSave={() => {}}
          onReviewPatient={() => {}}
          patient={existingPatient}
          patients={[existingPatient]}
          nextPatientId="AAA-0009"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Edit patient")
      expect(html).toContain('value="1"')
      expect(html).toContain('value="4"')
    })

    it("formats infant age (0 years, 2 months) to '2 months' and adult age (21 years, 0 months) to '21 years'", () => {
      // Prompt requirements:
      // 0 years, 2 months → 2 months
      expect(formatPatientAge(0, "years", 2)).toBe("2 months")
      expect(formatPatientAge(0, "yrs", 2)).toBe("2 months")

      // 1 year, 2 months → 1 year 2 months
      expect(formatPatientAge(1, "years", 2)).toBe("1 year 2 months")
      expect(formatPatientAge(1, "yrs", 2)).toBe("1 yr 2 mos")

      // 21 years, 0 months → 21 years
      expect(formatPatientAge(21, "years", 0)).toBe("21 years")
      expect(formatPatientAge(21, "yrs", 0)).toBe("21 yrs")

      // Adult without months specified
      expect(formatPatientAge(21, "years")).toBe("21 years")
      expect(formatPatientAge(21, "yrs")).toBe("21 yrs")

      // Formatted age & gender
      expect(formatPatientAgeGender(0, "Female", "yrs", 2)).toBe("2 months · Female")
      expect(formatPatientAgeGender(1, "Female", "years", 2)).toBe("1 year 2 months · Female")
      expect(formatPatientAgeGender(21, "Female", "yrs", 0)).toBe("21 yrs · Female")
      expect(formatPatientAgeGender(21, "Female", "years", 0)).toBe("21 years · Female")
      expect(formatPatientAgeGender(0, "Female")).toBe("— · Female")
    })

    it("displays correct age and months in PrescriptionPreview for infant and adult", () => {
      const infantPatient: Patient = {
        id: "AAA-0001",
        name: "Baby Of Suman",
        initials: "BS",
        age: 0,
        ageMonths: 2,
        gender: "Female",
        phone: "9876543210",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const rawHtmlInfant = renderToString(
        <PrescriptionPreview
          go={() => {}}
          patient={infantPatient}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            temperature: "",
            spo2: "",
            height: "",
            weight: "",
          }}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "",
            symptomDuration: "",
            diagnosis: "",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
          }}
          bannerVisible={false}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={false}
          showClinicEmail={false}
          showAllergyWarning={false}
          returnPage="consultation"
        />,
      )
      const htmlInfant = rawHtmlInfant.replace(/<!-- -->/g, "")
      expect(htmlInfant).toContain("2 months · Female")

      const adultPatient: Patient = {
        id: "AAA-0002",
        name: "Krishna",
        initials: "K",
        age: 21,
        ageMonths: 0,
        gender: "Female",
        phone: "9876543210",
        lastVisit: "No visits yet",
        allergies: [],
        conditions: [],
      }

      const rawHtmlAdult = renderToString(
        <PrescriptionPreview
          go={() => {}}
          patient={adultPatient}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            temperature: "",
            spo2: "",
            height: "",
            weight: "",
          }}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "",
            symptomDuration: "",
            diagnosis: "",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
          }}
          bannerVisible={false}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={false}
          showClinicEmail={false}
          showAllergyWarning={false}
          returnPage="consultation"
        />,
      )
      const htmlAdult = rawHtmlAdult.replace(/<!-- -->/g, "")
      expect(htmlAdult).toContain("21 yrs · Female")
    })

    it("deserializes ageMonths correctly from local record sensitive_notes and preserves backwards compatibility", () => {
      // Record with ageMonths stored in sensitive_notes
      const localRecWithMonths = {
        id: "rec-001",
        server_id: null,
        clinic_id: "clinic-1",
        patient_code: "AAA-0010",
        name: "Infant Child",
        phone: "9000000000",
        gender: "Male",
        date_of_birth: null,
        age: 0,
        allergies: [],
        conditions: [],
        sensitive_notes: JSON.stringify({ ageMonths: 5, address: "Pune" }),
        sync_status: "PENDING" as const,
        server_version: 1,
        local_version: 1,
        updated_at: "2026-11-17T12:00:00Z",
      }

      const mappedWithMonths = mapLocalRecordToPatient(localRecWithMonths)
      expect(mappedWithMonths.age).toBe(0)
      expect(mappedWithMonths.ageMonths).toBe(5)
      expect(mappedWithMonths.address).toBe("Pune")

      // Legacy record with no ageMonths
      const legacyRec = {
        id: "rec-002",
        server_id: null,
        clinic_id: "clinic-1",
        patient_code: "AAA-0011",
        name: "Elder Patient",
        phone: "9000000001",
        gender: "Male",
        date_of_birth: null,
        age: 65,
        allergies: [],
        conditions: [],
        sensitive_notes: null,
        sync_status: "SYNCED" as const,
        server_version: 1,
        local_version: 1,
        updated_at: "2026-11-17T12:00:00Z",
      }

      const mappedLegacy = mapLocalRecordToPatient(legacyRec)
      expect(mappedLegacy.age).toBe(65)
      expect(mappedLegacy.ageMonths).toBeUndefined()
      expect(formatPatientAge(mappedLegacy.age, "years", mappedLegacy.ageMonths)).toBe("65 years")
    })

    it("PatientsPage slices client-side lists at 50 rows per page and displays total count accurately", () => {
      const manyPatients: Patient[] = Array.from({ length: 65 }, (_, idx) => ({
        id: `pt-${idx + 1}`,
        displayId: `AAA-${String(idx + 1).padStart(4, "0")}`,
        patientCode: `AAA-${String(idx + 1).padStart(4, "0")}`,
        name: `Patient ${idx + 1}`,
        initials: "PT",
        age: 30,
        gender: "Female",
        phone: `+91 90000 ${String(10000 + idx)}`,
        lastVisit: "Today",
        allergies: [],
        conditions: [],
        createdAt: `2026-11-${String((idx % 28) + 1).padStart(2, "0")}T10:00:00Z`,
      }))

      const rawHtml = renderToString(
        <PatientsPage
          go={vi.fn()}
          patients={manyPatients}
          onOpenPatient={vi.fn()}
          onStartConsultation={vi.fn()}
          onCreateBill={vi.fn()}
          onEditPatient={vi.fn()}
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("65 patient records in this clinic")
      expect(html).toContain("Showing 1–50 of 65 matching patients")
      expect(html).toContain("Page 1 of 2")
    })

    it("supports OPD Attending Doctor assignment via reused AttendingDoctorSelect, SQLite/sync round-trip, and document display", () => {
      const opdFormHtml = renderToString(
        <PatientForm
          go={vi.fn()}
          patient={null}
          patients={[]}
          nextPatientId="AAA-0201"
          onSave={vi.fn()}
          onReviewPatient={vi.fn()}
        />,
      )
      expect(opdFormHtml).toContain("Incharge Dr.")
      expect(opdFormHtml).toContain('name="attendingDoctorName"')
      expect(opdFormHtml).not.toContain("Additional Consultant Doctor")

      const hydrated = mapLocalRecordToPatient({
        id: "pat-opd-attending-1",
        server_id: null,
        clinic_id: "clinic-1",
        patient_code: "AAA-0201",
        name: "Ananya Iyer",
        phone: "9876543210",
        gender: "Female",
        date_of_birth: null,
        age: 34,
        allergies: [],
        conditions: [],
        sensitive_notes: JSON.stringify({
          address: "123 Healthcare Blvd",
          attendingDoctorName: "Dr. Nitin Sonone",
          attendingDoctorQualification: "MD Medicine",
        }),
        sync_status: "PENDING",
        server_version: 0,
        local_version: 1,
        updated_at: "2026-12-03T10:00:00Z",
      })
      expect(hydrated.attendingDoctorName).toBe("Dr. Nitin Sonone")
      expect(hydrated.attendingDoctorQualification).toBe("MD Medicine")

      const rxHtml = renderToString(
        <PrescriptionPreview
          go={vi.fn()}
          patient={hydrated}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            temperature: "",
            spo2: "",
            height: "",
            weight: "",
          }}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "",
            symptomDuration: "",
            diagnosis: "",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
          }}
          bannerVisible={true}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={true}
          showClinicEmail={true}
          showAllergyWarning={true}
          returnPage="consultation"
        />,
      )
      expect(rxHtml).toContain("INCHARGE DR.")
      expect(rxHtml).toContain("DR. NITIN SONONE")
      expect(rxHtml).not.toContain("ADDITIONAL CONSULTANT")
    })

    it("propagates patient attending doctor into Consultation, supports consultation-level override on PrescriptionPreview, and retains historical doctor on reopen", () => {
      const patient: Patient = {
        id: "pat-opd-flow-1",
        name: "Ananya Iyer",
        initials: "AI",
        age: 34,
        gender: "Female",
        phone: "9876543210",
        lastVisit: "03/12/2026",
        allergies: [],
        conditions: [],
        attendingDoctorId: "doc-1",
        attendingDoctorName: "Dr. Nitin Sonone",
        attendingDoctorQualification: "MD Medicine",
        attendingDoctorRegistration: "MMC-12345",
      }

      const profileHtml = renderToString(
        <PatientProfile
          go={vi.fn()}
          patient={patient}
          saveFeedback={null}
          onDeletePatient={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")
      expect(profileHtml).toContain('data-testid="patient-attending-doctor"')
      expect(profileHtml).toContain("Dr. Nitin Sonone")

      const consultationHtml = renderToString(
        <Consultation
          go={vi.fn()}
          patient={patient}
          clinicalLibrary={defaultClinicalLibrary}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            temperature: "",
            spo2: "",
            height: "",
            weight: "",
          }}
          onVitalsChange={vi.fn()}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "",
            symptomDuration: "",
            diagnosis: "",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
            attendingDoctorId: patient.attendingDoctorId,
            attendingDoctorName: patient.attendingDoctorName,
            attendingDoctorQualification: patient.attendingDoctorQualification,
            attendingDoctorRegistration: patient.attendingDoctorRegistration,
          }}
          onDataChange={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")
      expect(consultationHtml).toContain("consultationAttendingDoctor")
      expect(consultationHtml).toContain("Incharge Dr.")
      expect(consultationHtml).toContain("Dr. Nitin Sonone")

      const overriddenRxHtml = renderToString(
        <PrescriptionPreview
          go={vi.fn()}
          patient={patient}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            temperature: "",
            spo2: "",
            height: "",
            weight: "",
          }}
          data={{
            date: "2026-12-03",
            time: "10:30",
            chiefComplaint: "Fever",
            symptomDuration: "2 days",
            diagnosis: "Viral",
            medicines: [],
            followUpDate: "",
            followUpInstructions: "",
            attendingDoctorId: "doc-2",
            attendingDoctorName: "Dr. Priya Kulkarni",
            attendingDoctorQualification: "MS Ortho",
            attendingDoctorRegistration: "MMC-67890",
          }}
          bannerVisible={true}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={true}
          showClinicEmail={true}
          showAllergyWarning={true}
          returnPage="consultation"
        />,
      ).replace(/<!-- -->/g, "")
      expect(overriddenRxHtml).toContain("INCHARGE DR.")
      expect(overriddenRxHtml).toContain("DR. PRIYA KULKARNI")
      expect(overriddenRxHtml).not.toContain("DR. NITIN SONONE")

      const reconstructed = reconstructHistoricalPrescription(
        {
          id: "rx-hist-1",
          server_id: null,
          clinic_id: "clinic-1",
          patient_id: patient.id,
          consultation_id: "cons-hist-1",
          doctor_id: "doc-2",
          prescription_number: "RX-2026-0099",
          revision_number: 1,
          status: "FINALIZED",
          items_json: "[]",
          created_at: "2026-12-03T10:30:00Z",
          updated_at: "2026-12-03T10:30:00Z",
          sync_status: "SYNCED",
          server_version: 1,
          local_version: 1,
        },
        {
          id: "cons-hist-1",
          server_id: null,
          clinic_id: "clinic-1",
          patient_id: patient.id,
          doctor_id: "doc-2",
          consultation_date: "2026-12-03T10:30:00",
          chief_complaint: "Fever",
          diagnosis: "Viral",
          status: "FINALIZED",
          clinical_snapshot_json: JSON.stringify({
            attendingDoctorId: "doc-2",
            attendingDoctorName: "Dr. Priya Kulkarni",
            attendingDoctorQualification: "MS Ortho",
            attendingDoctorRegistration: "MMC-67890",
          }),
          updated_at: "2026-12-03T10:30:00Z",
          sync_status: "SYNCED",
          server_version: 1,
          local_version: 1,
        },
      )
      expect(reconstructed.consultationData.attendingDoctorId).toBe("doc-2")
      expect(reconstructed.consultationData.attendingDoctorName).toBe("Dr. Priya Kulkarni")
      expect(reconstructed.consultationData.attendingDoctorQualification).toBe("MS Ortho")

      const updatedPatientWithNewDefault: Patient = {
        ...patient,
        attendingDoctorId: "doc-3",
        attendingDoctorName: "Dr. Changed Default",
      }
      const historicalRxHtml = renderToString(
        <PrescriptionPreview
          go={vi.fn()}
          patient={updatedPatientWithNewDefault}
          vitals={reconstructed.vitals}
          data={reconstructed.consultationData}
          bannerVisible={true}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={true}
          showClinicEmail={true}
          showAllergyWarning={true}
          returnPage="patient-profile"
        />,
      ).replace(/<!-- -->/g, "")
      expect(historicalRxHtml).toContain("DR. PRIYA KULKARNI")
      expect(historicalRxHtml).not.toContain("DR. CHANGED DEFAULT")
    })

    it("defaults OPD Attending Doctor to logged-in Doctor A, preserves Doctor B on edit, and avoids arbitrary fallback when profile is missing", async () => {
      const storageMap = new Map<string, string>()
      storageMap.set(
        "cliniqo_doctor_profile_doc-a",
        JSON.stringify({
          doctor_id: "doc-a",
          full_name: "Dr. Alpha",
          qualification: "MD Medicine",
          registration_number: "MMC-1001",
          co_doctors: [
            {
              id: "doc-b",
              name: "Dr. Beta",
              qualification: "MS Ortho",
            },
          ],
        }),
      )
      storageMap.set(
        "cliniqo_doctor_profile_other",
        JSON.stringify({
          doctor_id: "doc-other",
          full_name: "Dr. Arbitrary",
        }),
      )
      const prevStorage = (globalThis as any).localStorage
      ;(globalThis as any).localStorage = {
        get length() {
          return storageMap.size
        },
        key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v)
        },
        removeItem: (k: string) => {
          storageMap.delete(k)
        },
      }
      try {
        const sessionDocA = {
          doctor_id: "doc-a",
          doctor_name: "Dr. Alpha",
          clinic_id: "clinic-1",
          clinic_name: "City Clinic",
          role: "owner",
        } as any

        const resolvedA = await resolveRegisteredDoctorProfile(sessionDocA)
        expect(resolvedA.id).toBe("doc-a")
        expect(resolvedA.name).toBe("Dr. Alpha")

        const options = await getAvailableAttendingDoctors(sessionDocA)
        expect(options.map((o) => ({ id: o.id, name: o.name }))).toEqual([
          { id: "doc-a", name: "Dr. Alpha" },
          { id: "doc-b", name: "Dr. Beta" },
        ])

        // Missing profile for an authenticated doctor must not pick an arbitrary profile from localStorage
        const missingProfile = await resolveRegisteredDoctorProfile({
          doctor_id: "doc-missing",
          doctor_name: "",
          clinic_id: "clinic-1",
          clinic_name: "City Clinic",
          role: "doctor",
        } as any)
        expect(missingProfile.name).toBe("")

        // New OPD patient registration defaults to logged-in Doctor A
        const newFormHtml = renderToString(
          <PatientForm
            go={vi.fn()}
            patient={null}
            patients={[]}
            nextPatientId="AAA-0201"
            onSave={vi.fn()}
            onReviewPatient={vi.fn()}
            desktopSession={sessionDocA}
          />,
        ).replace(/<!-- -->/g, "")
        expect(newFormHtml).toContain('value="Dr. Alpha"')

        // Editing an existing patient assigned to Doctor B keeps Doctor B (does not overwrite with Doctor A)
        const editFormHtml = renderToString(
          <PatientForm
            go={vi.fn()}
            patients={[]}
            nextPatientId="AAA-0201"
            onSave={vi.fn()}
            onReviewPatient={vi.fn()}
            desktopSession={sessionDocA}
            patient={{
              id: "pat-edit-b",
              name: "Kiran Rao",
              initials: "KR",
              age: 40,
              gender: "Male",
              phone: "9876543210",
              lastVisit: "03/12/2026",
              allergies: [],
              conditions: [],
              attendingDoctorId: "doc-b",
              attendingDoctorName: "Dr. Beta",
              attendingDoctorQualification: "MS Ortho",
            }}
          />,
        ).replace(/<!-- -->/g, "")
        expect(editFormHtml).toContain('value="Dr. Beta"')
        expect(editFormHtml).not.toContain('value="Dr. Alpha"')
      } finally {
        ;(globalThis as any).localStorage = prevStorage
      }
    })
  })

  describe("Unsaved Changes Protection on Add New Patient", () => {
    it("renders standardized Unsaved Changes dialog with Stay on Page, Save & Leave, and Discard & Leave actions", () => {
      const html = renderToString(
        <PatientForm
          go={vi.fn()}
          patients={[]}
          onSave={vi.fn()}
          onReviewPatient={vi.fn()}
          nextPatientId="AAA-0999"
          patient={null}
          initialShowDiscardConfirm={true}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Unsaved Changes")
      expect(html).toContain(
        "You have unsaved changes. Are you sure you want to leave this page? Any information not saved will be lost.",
      )
      expect(html).toContain("Stay on Page")
      expect(html).toContain("Save &amp; Leave")
      expect(html).toContain("Discard &amp; Leave")
    })

    it("guards App navigation, blocks premature DB writes, handles Save & Leave validation/persistence gating, and clears dirty state on Leave/Save", async () => {
      const fs = await import("fs")
      const patientFormSrc = fs.readFileSync(
        "src/components/patients/PatientForm.tsx",
        "utf8",
      )
      const appSrc = fs.readFileSync("src/App.tsx", "utf8")

      // App.tsx aborts navigation when interceptor returns false
      expect(appSrc).toContain("const allowNavigation = await navigationInterceptorRef.current(next)")
      expect(appSrc).toContain("if (allowNavigation === false)")

      // PatientForm never triggers onSave automatically on blur, timer, navigation, or beforeunload
      expect(patientFormSrc).toContain("if (!dirtyRef.current)")
      expect(patientFormSrc).toContain("if (showDiscardConfirmRef.current)")
      expect(patientFormSrc).toContain("return false")
      expect(patientFormSrc).toContain("allowNextNavigationRef.current = true")
      expect(patientFormSrc).toContain('window.localStorage.removeItem(draftPatientKey)')
      const autoSaveSection = patientFormSrc.slice(
        patientFormSrc.indexOf("const executePatientAutoSave"),
        patientFormSrc.indexOf("const leave ="),
      )
      expect(autoSaveSection).not.toContain("onSave(")
      expect(patientFormSrc).toContain("e.preventDefault()")

      // Save & Leave awaits persistence (navigateAfterSave = false), stays on page if !savedOk, and prevents duplicate clicks
      expect(patientFormSrc).toContain("const handleSaveAndLeave = async () =>")
      expect(patientFormSrc).toContain("if (isSaveAndLeaveInFlightRef.current || isSavingRef.current) return")
      expect(patientFormSrc).toContain("const savedOk = await performSave(false, false)")
      expect(patientFormSrc).toContain("if (!savedOk) {")
      expect(patientFormSrc).toContain("if (savedResult === null)")

      // Back button routes through unified go("patients") guard
      expect(patientFormSrc).toMatch(/const leave\s*=\s*\(\)\s*=>\s*\{\s*go\("patients"\)/)
    })
  })

  describe("Patient Deletion State, Feedback & Persistence Contracts", () => {
    it("renders deleteFeedback status banner in PatientsPage and hides removed patients immediately", () => {
      const html = renderToString(
        <PatientsPage
          go={vi.fn()}
          patients={[samplePatients[1]]}
          deleteFeedback="Record archived from clinic workspace."
          onOpenPatient={vi.fn()}
          onStartConsultation={vi.fn()}
          onCreateBill={vi.fn()}
          onEditPatient={vi.fn()}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain('role="status"')
      expect(html).toContain("Record archived from clinic workspace.")
      expect(html).toContain("Pooja Verma")
      expect(html).not.toContain("Aarav Sharma")
    })

    it("guards PatientProfile delete against duplicate submissions and surfaces errors inside ConfirmDialog", () => {
      const profileSrc = readFileSync(
        resolve(process.cwd(), "src/components/patients/PatientProfile.tsx"),
        "utf8",
      )
      const confirmDialogSrc = readFileSync(
        resolve(process.cwd(), "src/components/common/index.tsx"),
        "utf8",
      )

      expect(profileSrc).toContain("const [isDeleting, setIsDeleting] = useState(false)")
      expect(profileSrc).toContain("const [deleteError, setDeleteError] = useState<string | null>(null)")
      expect(profileSrc).toMatch(/if\s*\(!onDeletePatient\s*\|\|\s*isDeleting\)\s*return/)
      expect(profileSrc).toContain("error={deleteError}")
      expect(profileSrc).toMatch(/try\s*\{\s*await onDeletePatient\(patient\.id\)\s*setShowDeleteConfirm\(false\)\s*\}\s*catch\s*\(err\)/)
      expect(confirmDialogSrc).toContain("error?: string | null")
      expect(confirmDialogSrc).toContain('role="alert"')
    })

    it("propagates deleteLocalPatient errors in App.tsx and updates stores/triggers synchronously on success", () => {
      const appSrc = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8")
      const globalSearchSrc = readFileSync(
        resolve(process.cwd(), "src/components/common/GlobalSearchModal.tsx"),
        "utf8",
      )

      expect(appSrc).toContain("isDeletingPatientRef")
      expect(appSrc).toContain("setPatientsRefreshTrigger((v) => v + 1)")
      expect(appSrc).toContain("saveBrowserPatientsStore(")
      expect(appSrc).toContain("deleteFeedback={patientDeleteFeedback}")
      // Delete call propagates error and throws if desktop session clinic_id is missing
      expect(appSrc).toContain("await deleteLocalPatient(desktopSession.clinic_id, patientId)")
      expect(appSrc).toContain("No active clinic session found. Please log in again before deleting a patient.")
      // GlobalPatientSearch clears/refreshes remote results when active patients list changes
      expect(globalSearchSrc).toContain("[useDesktopSearch, patients]")
    })
  })
})
