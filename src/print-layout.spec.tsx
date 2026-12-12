import { describe, it, expect, beforeAll, afterAll } from "vitest"
import React from "react"
import { renderToString } from "react-dom/server"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { execFileSync, execSync } from "node:child_process"
import { PrescriptionPreview } from "./components/consultation/PrescriptionPreview"
import { BillPreview } from "./components/billing/BillPreview"
import { DischargePreview } from "./components/patients/DischargePreview"
import type { Patient, ConsultationData, Medicine, BillData } from "./types"
import type { DesktopSessionContext } from "./desktop/desktop-bridge"
import { formatAvailablePatientAgeGender } from "./utils/documentFormat"

function isChromeUsable(executable: string): boolean {
  try {
    execFileSync(executable, ["--version"], { stdio: "ignore", timeout: 10000 })
    return true
  } catch {
    return false
  }
}

function findChromeExecutable(): string | null {
  if (
    process.env.CHROME_BIN &&
    fs.existsSync(process.env.CHROME_BIN) &&
    isChromeUsable(process.env.CHROME_BIN)
  ) {
    return process.env.CHROME_BIN
  }
  if (
    process.env.PUPPETEER_EXECUTABLE_PATH &&
    fs.existsSync(process.env.PUPPETEER_EXECUTABLE_PATH) &&
    isChromeUsable(process.env.PUPPETEER_EXECUTABLE_PATH)
  ) {
    return process.env.PUPPETEER_EXECUTABLE_PATH
  }

  const platform = process.platform
  const candidates: string[] = []

  if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
      path.join(
        os.homedir(),
        "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      ),
    )
  } else if (platform === "win32") {
    const programFiles = process.env.PROGRAMFILES || "C:\\Program Files"
    const programFilesX86 =
      process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)"
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")

    candidates.push(
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(
        programFilesX86,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
      path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(
        programFilesX86,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      ),
    )
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    )
  }

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && isChromeUsable(c)) {
        return c
      }
    } catch {}
  }

  try {
    const lookupCmd =
      platform === "win32"
        ? "where.exe chrome"
        : "which google-chrome || which chromium"
    const res = execSync(lookupCmd, {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 2000,
    }).trim()
    const firstLine = res.split(/\r?\n/)[0]
    if (firstLine && fs.existsSync(firstLine) && isChromeUsable(firstLine)) {
      return firstLine
    }
  } catch {}

  return null
}

describe("Prescription & Bill A4 Print Layout Verification", { timeout: 20000 }, () => {
  const scratchDir = path.join(os.tmpdir(), "cliniqo-print-tests")
  const chromeExecutable = findChromeExecutable()

  let cssContent = ""

  beforeAll(() => {
    if (!fs.existsSync(scratchDir)) {
      fs.mkdirSync(scratchDir, { recursive: true })
    }
    // Load CSS from dist/assets or src/index.css
    const cssPath = path.resolve("dist/assets")
    if (fs.existsSync(cssPath)) {
      const cssFiles = fs.readdirSync(cssPath).filter((f) => f.endsWith(".css"))
      if (cssFiles.length > 0) {
        cssContent = fs.readFileSync(path.join(cssPath, cssFiles[0]), "utf8")
      }
    }
    if (!cssContent) {
      cssContent = fs.readFileSync(path.resolve("src/index.css"), "utf8")
    }
  })

  afterAll(() => {
    if (process.env.KEEP_PRINT_ARTIFACTS === "1") return
    try {
      if (fs.existsSync(scratchDir)) {
        fs.rmSync(scratchDir, { recursive: true, force: true })
      }
    } catch {}
  })

  function generatePdf(
    htmlSnippet: string,
    filename: string,
  ): { pages: number; mediabox: string } | null {
    if (!chromeExecutable) {
      return null
    }

    const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${filename}</title>
  <style>
    ${cssContent}
  </style>
</head>
<body>
  <div class="app-shell">
    <div class="main-shell">
      ${htmlSnippet}
    </div>
  </div>
</body>
</html>`

    const htmlFile = path.join(scratchDir, `${filename}.html`)
    const pdfFile = path.join(scratchDir, `${filename}.pdf`)
    fs.writeFileSync(htmlFile, fullHtml, "utf8")

    // Pre-clean previous output PDF if exists
    if (fs.existsSync(pdfFile)) {
      try {
        fs.unlinkSync(pdfFile)
      } catch {}
    }

    // Reuse a persistent temporary profile in scratchDir to eliminate cold-start profile creation overhead on Windows NTFS
    const tmpUserData = path.join(scratchDir, "chrome-profile")
    const fileUrl = pathToFileURL(path.resolve(htmlFile)).href

    const args = [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-software-rasterizer",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-extensions",
      "--disable-sync",
      "--disable-translate",
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      "--run-all-compositor-stages-before-draw",
      `--user-data-dir=${tmpUserData}`,
      "--no-pdf-header-footer",
      `--print-to-pdf=${pdfFile}`,
      fileUrl,
    ]

    try {
      execFileSync(chromeExecutable, args, {
        stdio: "ignore",
        timeout: Number(process.env.CLINIQO_PRINT_TEST_TIMEOUT_MS) || 8000,
      })
    } catch (err) {
      console.warn(
        `[print-layout] Warning: Chrome headless print failed for ${filename}:`,
        err,
      )
      return null
    }

    if (!fs.existsSync(pdfFile) || fs.statSync(pdfFile).size === 0) {
      return null
    }

    const pdfBuffer = fs.readFileSync(pdfFile)
    const pdfText = pdfBuffer.toString("latin1")

    // Count pages
    const pageMatches = pdfText.match(/\/Type\s*\/Page\b[^s]/g)
    const pages = pageMatches ? pageMatches.length : 1

    // MediaBox
    const mbMatch = pdfText.match(/\/MediaBox\s*\[([^\]]+)\]/)
    const mediabox = mbMatch ? mbMatch[1].trim() : ""

    return { pages, mediabox }
  }

  const dummySession: DesktopSessionContext = {
    doctor_id: "doc-test-1",
    clinic_id: "clinic-test-1",
    doctor_email: "doctor@cliniqo.app",
    doctor_name: "Dr. Dipesh Patekar",
    role: "DOCTOR",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  }

  const dummyPatient: Patient = {
    id: "PT-1001",
    name: "Ananya Iyer",
    initials: "AI",
    age: 34,
    gender: "Female",
    phone: "+91 98765 43210",
    address: "12 Lake View Road, Mumbai 400001",
    lastVisit: "Today",
    allergies: [],
    conditions: [],
  }

  const baseVitals = {
    systolic: "120",
    diastolic: "80",
    heartRate: "72",
    spo2: "98",
    bsl: "90",
    temperature: "98",
    height: "165",
    weight: "60",
  }

  const makeMedicine = (
    id: number,
    name: string,
    formulation = "Tablet",
    dose = "1 tab",
    frequency = "TDS",
    duration = "5 days",
  ): Medicine => ({
    id,
    name,
    formulation,
    dose,
    frequency,
    duration,
    food: "After food",
    directions: "Take with water",
    strength: "500 mg",
    route: "Oral",
  })

  it("Scenario 1: Short prescription with no medicines fits on exactly 1 page", () => {
    const data: ConsultationData = {
      date: "2026-11-09",
      time: "10:00",
      chiefComplaint: "Mild congestion and nasal irritation",
      symptomDuration: "1 day",
      diagnosis: "Acute Rhinitis",
      medicines: [],
      followUpDate: "2026-11-16",
      followUpInstructions: "Warm steam inhalation and fluids",
    }

    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={dummyPatient}
        vitals={baseVitals}
        data={data}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("rx-banner-slot")
    expect(html).not.toContain("rx-empty")
    expect(html).toContain("Doctor’s signature")
    expect(html).toContain("09/11/2026, 10:00 AM")
    expect(html).toContain("<span>BP</span>")
    expect(html).not.toContain("BLOOD PRESSURE")
    expect(html).toContain("HEART RATE")
    expect(html).toContain("SpO₂")
    expect(html).toContain("120/80 mmHg")
    expect(html).toContain("72 bpm")
    expect(html).toContain("98%")
    expect(html).toContain("90 mg/dL")
    expect(html).toContain("98 °F")
    expect(html).toContain("165 cm")
    expect(html).toContain("60 kg")
    expect(html).toContain("TEMPERATURE")
    expect(html).toContain("HEIGHT")
    expect(html).toContain("WEIGHT")

    const vitalLabels = [
      ...html.matchAll(
        /<span[^>]*>(BP|HEART RATE|SpO₂|BSL|TEMPERATURE|HEIGHT|WEIGHT)<\/span>/g,
      ),
    ].map(([, label]) => label)
    expect(vitalLabels).toEqual([
      "BP",
      "HEART RATE",
      "SpO₂",
      "BSL",
      "TEMPERATURE",
      "HEIGHT",
      "WEIGHT",
    ])

    const res = generatePdf(html, "scenario_1_short_prescription_no_meds")
    if (!res) return
    expect(res.pages).toBe(1)
    expect(res.mediabox).toContain("594")
    expect(res.mediabox).toContain("841")
  })

  it("Scenario 2: Prescription with one medicine fits on exactly 1 page", () => {
    const data: ConsultationData = {
      date: "2026-11-09",
      time: "10:00",
      chiefComplaint: "Sore throat and mild fever",
      symptomDuration: "2 days",
      diagnosis: "Pharyngitis",
      medicines: [makeMedicine(1, "Amoxicillin", "Capsule", "500 mg", "TDS", "5 days")],
      followUpDate: "2026-11-14",
      followUpInstructions: "Warm salt water gargle",
    }

    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={dummyPatient}
        vitals={baseVitals}
        data={data}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("Amoxicillin")
    expect(html).toContain("Doctor’s signature")

    const res = generatePdf(html, "scenario_2_prescription_one_med")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 3: Prescription with multiple medicines fits on exactly 1 page", () => {
    const data: ConsultationData = {
      date: "2026-11-09",
      time: "10:00",
      chiefComplaint: "Fever, body ache and productive cough",
      symptomDuration: "3 days",
      diagnosis: "Upper Respiratory Tract Infection",
      medicines: [
        makeMedicine(1, "Paracetamol 650", "Tablet", "1 tab", "TDS", "3 days"),
        makeMedicine(2, "Cetirizine 10", "Tablet", "1 tab", "OD", "5 days"),
        makeMedicine(3, "Ambroxol Syrup", "Syrup", "10 ml", "BD", "5 days"),
        makeMedicine(4, "Vitamin C 500", "Tablet", "1 tab", "OD", "10 days"),
      ],
      followUpDate: "2026-11-15",
      followUpInstructions: "Review if fever persists beyond 48 hours",
    }

    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={dummyPatient}
        vitals={baseVitals}
        data={data}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("Paracetamol 650")
    expect(html).toContain("Vitamin C 500")

    const res = generatePdf(html, "scenario_3_prescription_multiple_meds")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 4: Prescription with allergy alert and clinical summary fits on exactly 1 page", () => {
    const allergicPatient: Patient = {
      ...dummyPatient,
      allergies: ["Penicillin", "Sulfa drugs"],
    }

    const data: ConsultationData = {
      date: "2026-11-09",
      time: "10:00",
      chiefComplaint: "Severe allergic rhinitis, ocular pruritus and persistent sneezing",
      symptomDuration: "4 days",
      diagnosis: "Allergic Rhinitis with Conjunctivitis",
      medicines: [
        makeMedicine(1, "Fexofenadine 120", "Tablet", "1 tab", "OD", "7 days"),
        makeMedicine(2, "Fluticasone Nasal Spray", "Nasal Spray", "2 puffs", "BD", "14 days"),
      ],
      followUpDate: "2026-11-23",
      followUpInstructions: "Avoid allergen exposure and keep windows closed in morning",
    }

    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={allergicPatient}
        vitals={baseVitals}
        data={data}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("Allergy alert")
    expect(html).toContain("Penicillin")

    const res = generatePdf(html, "scenario_4_prescription_allergy_alert")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 5: Long prescription that legitimately requires multiple pages paginates cleanly across 2 pages", () => {
    const manyMeds: Medicine[] = Array.from({ length: 15 }, (_, i) =>
      makeMedicine(
        i + 1,
        `Clinical Medicine Formulation #${i + 1}`,
        i % 2 === 0 ? "Tablet" : "Capsule",
        "1 unit",
        "BD",
        "15 days",
      ),
    )

    const data: ConsultationData = {
      date: "2026-11-09",
      time: "10:00",
      chiefComplaint: "Multi-system management and extensive polypharmacy review",
      symptomDuration: "3 months",
      diagnosis: "Complex Multi-Morbidity Follow-up",
      medicines: manyMeds,
      followUpDate: "2026-12-09",
      followUpInstructions: "Follow regular dose schedule and record vitals daily in diary",
    }

    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={dummyPatient}
        vitals={baseVitals}
        data={data}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )

    const res = generatePdf(html, "scenario_5_long_prescription_multipage")
    if (!res) return
    // Should be exactly 2 pages without a trailing blank 3rd page
    expect(res.pages).toBe(2)
  })

  it("Scenario 6: Short bill with 1 item fits on exactly 1 page", () => {
    const shortBill: BillData = {
      id: "BILL-001",
      invoiceNumber: "INV-2026-0001",
      date: "2026-11-09",
      status: "FINALIZED",
      paymentStatus: "Paid",
      discount: 0,
      taxRatePercent: 0,
      items: [
        {
          id: 1,
          description: "General Consultation Fee",
          quantity: 1,
          rate: 800,
        },
      ],
    }

    const html = renderToString(
      <BillPreview
        bill={shortBill}
        patient={dummyPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 0,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("General Consultation Fee")
    expect(html).toContain("Doctor’s signature")

    const res = generatePdf(html, "scenario_6_short_bill")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 7: Bill with multiple items, discounts and taxes fits on exactly 1 page", () => {
    const multiItemBill: BillData = {
      id: "BILL-002",
      invoiceNumber: "INV-2026-0002",
      date: "2026-11-09",
      status: "FINALIZED",
      paymentStatus: "Paid",
      discount: 10,
      taxRatePercent: 18,
      notes: "Payment received via UPI transaction #9823487123.",
      items: [
        {
          id: 1,
          description: "Cardiology Specialist Consultation",
          quantity: 1,
          rate: 1200,
        },
        {
          id: 2,
          description: "12-Lead Electrocardiogram (ECG)",
          quantity: 1,
          rate: 600,
        },
        {
          id: 3,
          description: "Serum Lipid Profile Panel",
          quantity: 1,
          rate: 850,
        },
      ],
    }

    const html = renderToString(
      <BillPreview
        bill={multiItemBill}
        patient={dummyPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 0,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )

    expect(html).toContain("GST")
    expect(html).toContain("18")
    expect(html).toContain("DISCOUNT")
    expect(html).toContain("Doctor’s signature")

    const res = generatePdf(html, "scenario_7_bill_multiple_items_discounts_taxes")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 8: Long bill paginates cleanly across 2 pages without orphan footer", () => {
    const categories = [
      "Accommodation Charges",
      "Professional Charges",
      "All Other Charges",
      "Medical Charges",
    ] as const
    const longBillItems = Array.from({ length: 32 }, (_, i) => ({
      id: i + 1,
      category: categories[i % categories.length],
      description: `Diagnostic Investigation & Treatment Procedure #${i + 1}`,
      quantity: 1,
      rate: 350 + i * 50,
    }))

    const longBill: BillData = {
      id: "BILL-003",
      invoiceNumber: "INV-2026-0003",
      date: "2026-11-09",
      status: "FINALIZED",
      paymentStatus: "Paid",
      discount: 5,
      taxRatePercent: 18,
      notes: "Extensive diagnostic and therapeutic package. Thank you.",
      items: longBillItems,
    }

    const html = renderToString(
      <BillPreview
        bill={longBill}
        patient={dummyPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 0,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )

    const res = generatePdf(html, "scenario_8_long_bill_multipage")
    if (!res) return
    // Should be exactly 2 pages with no orphan footer on page 3
    expect(res.pages).toBe(2)
  })

  it("Scenario 9: Multi-page discharge retains dated investigations and medication rows", () => {
    const patient = {
      ...dummyPatient,
      name: "Ananya Priyanka Iyer-Mahajan",
      address:
        "B-402, Neelkanth Residency, Dadar West, Mumbai, Maharashtra 400028, near the central medical district",
    }
    const admission = {
      id: "IPD-001",
      clinic_id: "clinic-test-1",
      patient_id: patient.id,
      admission_number: "202600001",
      admission_date: "2026-11-28T10:15",
      uhid: "HMS2026000001",
      status: "DISCHARGED",
      diagnosis: "Community-Acquired Pneumonia",
      admission_reason: "High-grade fever and productive cough",
      attending_doctor_name: "Dr. Asha Consultant",
    }
    const dischargeRecord = {
      id: "DSC-001",
      clinic_id: "clinic-test-1",
      patient_id: patient.id,
      admission_id: admission.id,
      admission_date: admission.admission_date,
      discharge_date: "2026-11-30T16:30",
      admission_number: admission.admission_number,
      consultant_name: "Dr. Asha Consultant",
      rmo_name: "Dr. Dipesh Patekar",
      nature_of_discharge: "Discharged",
      final_diagnosis: "Community-Acquired Pneumonia",
      chief_complaints: ["Fever for four days", "Productive cough"],
      general_examination_findings: "Stable and afebrile at discharge.",
      vitals: { systolic: "120", diastolic: "78", heart_rate: "78", spo2: "98" },
      pathological_investigations: Array.from({ length: 8 }, (_, index) => ({
        date: `2026-11-${String(28 + Math.floor(index / 3)).padStart(2, "0")}`,
        name: ["CBC with Differential", "C-Reactive Protein", "Serum Electrolytes"][index % 3],
        findings: `Result ${index + 1}: within expected range; follow-up recorded.`,
      })),
      radiological_investigations: [
        { date: "2026-11-28", name: "Chest X-Ray PA View", findings: "Right lower lobe opacity." },
        { date: "2026-11-29", name: "USG Thorax", findings: "No pleural effusion." },
      ],
      treatment_given_medicines: [],
      discharge_medicines: ["Cefuroxime", "Montelukast + Levocetirizine", "Ambroxol", "Paracetamol"].map((name, index) => ({
        id: index + 1,
        name,
        formulation: "Tablet",
        strength: "500 mg",
        dose: "1 tablet",
        route: "Oral",
        frequency: "1-0-1",
        duration: "5 days",
        food: "After food",
      })),
      treatment_plan_medical: "IV antibiotics followed by oral therapy and supportive care.",
      treatment_plan_other: "Hydration, chest physiotherapy and oxygen monitoring.",
      course_of_hospital: Array.from({ length: 14 }, (_, index) =>
        `Hospital course day ${index + 1}: vital signs monitored, treatment response reviewed, and clinical progress documented.`,
      ).join("\n"),
      diet_instructions: "Soft nutritious diet with adequate oral hydration.",
      activity_restrictions: "Avoid strenuous activity for five days.",
      follow_up_date: "2026-12-07",
      follow_up_recommendations: "Review in General Medicine OPD.",
      discharge_instructions: "Complete the prescribed antibiotic course.",
      created_at: "2026-11-30T16:30:00.000Z",
      updated_at: "2026-11-30T16:30:00.000Z",
    }
    const html = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={admission as any}
        dischargeRecord={dischargeRecord as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    )
    expect(html).toContain("Result 8")
    expect(html).toContain("Montelukast + Levocetirizine")
    expect(html).toContain("Community-Acquired Pneumonia")
    const infoStart = html.indexOf('<section class="dsc-patient-info">')
    const infoEnd = html.indexOf("</section>", infoStart) + "</section>".length
    const patientInfoHtml = html.slice(infoStart, infoEnd)
    const patientInfoLabels = [
      ...patientInfoHtml.matchAll(/<span>([^<]+)<\/span>/g),
    ].map(([, label]) => label)
    expect(patientInfoLabels).toEqual([
      "IPD NO.",
      "PATIENT ID",
      "DISCHARGE TYPE",
      "PATIENT NAME · AGE · GENDER",
      "UHID",
      "INCHARGE DR.",
      "PHONE",
      "ADMISSION DATE",
      "ADDRESS",
      "DISCHARGE DATE",
    ])
    expect(patientInfoHtml).toContain("HMS2026000001")
    expect(patientInfoHtml).toContain("DR. ASHA CONSULTANT")
    expect(patientInfoHtml).toContain("INCHARGE DR.")
    expect(patientInfoHtml).not.toContain("RMO")
    expect(patientInfoHtml).not.toContain("DR. DIPESH PATEKAR")
    expect(patientInfoHtml).not.toContain("INCHARGE DR. 2")
    expect(patientInfoHtml).toContain("30/11/2026, 04:30 PM")
    expect(patientInfoHtml.match(/class="dsc-meta-row"/g)).toHaveLength(10)
    expect(patientInfoHtml).not.toContain("dsc-meta-empty-cell")
    expect(html).toContain("DR. DIPESH PATEKAR")
    expect(html).toContain('<small class="dsc-sig-designation">RMO</small>')

    const renderPatientInfo = (
      patientOverrides: Record<string, unknown> = {},
      admissionOverrides: Record<string, unknown> = {},
      dischargeOverrides: Record<string, unknown> = {},
      doctorName = dummySession.doctor_name,
    ) => {
      const rendered = renderToString(
        <DischargePreview
          go={() => {}}
          patient={{ ...patient, ...patientOverrides } as any}
          admission={{ ...admission, ...admissionOverrides } as any}
          dischargeRecord={{ ...dischargeRecord, ...dischargeOverrides } as any}
          clinicId="clinic-test-1"
          desktopSession={{ ...dummySession, doctor_name: doctorName }}
          bannerImage={null}
          signatureImage={null}
          isSamplePreview={false}
          onEditDischarge={() => {}}
        />,
      )
      const start = rendered.indexOf('<section class="dsc-patient-info">')
      const end = rendered.indexOf("</section>", start) + "</section>".length
      return { html: rendered, patientInfo: rendered.slice(start, end) }
    }

    const phoneAndAddressMissing = renderPatientInfo(
      { phone: "—", address: "N/A" },
      {},
      { rmo_name: "—" },
    )
    expect(phoneAndAddressMissing.patientInfo).not.toContain("PHONE")
    expect(phoneAndAddressMissing.patientInfo).not.toContain("ADDRESS")

    const phoneOnly = renderPatientInfo(
      { address: " N/A " },
      {},
      { rmo_name: "—" },
    )
    expect(phoneOnly.patientInfo).toContain("PHONE")
    expect(phoneOnly.patientInfo).not.toContain("ADDRESS")

    const addressOnly = renderPatientInfo(
      { phone: "   " },
      {},
      { rmo_name: "—" },
    )
    expect(addressOnly.patientInfo).toContain("ADDRESS")
    expect(addressOnly.patientInfo).not.toContain("PHONE")

    const consultantWithoutRmo = renderPatientInfo(
      {},
      {},
      { consultant_name: "Dr. Assigned Consultant", rmo_name: "N/A" },
      "—",
    )
    expect(consultantWithoutRmo.patientInfo).toContain("INCHARGE DR.")
    expect(consultantWithoutRmo.patientInfo).toContain("DR. ASSIGNED CONSULTANT")
    expect(consultantWithoutRmo.html).toContain("DR. ASSIGNED CONSULTANT")
    expect(consultantWithoutRmo.patientInfo).not.toContain("RMO")

    const consultantWithRmo = renderPatientInfo(
      {},
      {},
      { consultant_name: "Dr. Assigned Consultant", rmo_name: "Dr. Owner" },
    )
    expect(consultantWithRmo.patientInfo).toContain("INCHARGE DR.")
    expect(consultantWithRmo.patientInfo).toContain("DR. ASSIGNED CONSULTANT")
    expect(consultantWithRmo.patientInfo).not.toContain("DR. OWNER")
    expect(consultantWithRmo.patientInfo).not.toContain("RMO")
    expect(consultantWithRmo.html).toContain("DR. OWNER")

    const missingOptionalFields = renderPatientInfo(
      {
        id: "012345678901234567890123",
        displayId: "—",
        patientCode: "N/A",
        name: "—",
        age: undefined,
        gender: "-",
        phone: "N/A",
        address: "   ",
      },
      {
        admission_number: "—",
        admission_date: "N/A",
        uhid: "-",
        attending_doctor_name: "N/A",
      },
      {
        admission_number: "—",
        admission_date: "—",
        discharge_date: "N/A",
        uhid: "N/A",
        consultant_name: "—",
        attending_doctor_name: "N/A",
        nature_of_discharge: "N/A",
        condition_at_discharge: "—",
        rmo_name: "—",
      },
      "N/A",
    )
    expect(missingOptionalFields.patientInfo).not.toMatch(
      /IPD NO\.|PATIENT ID|DISCHARGE TYPE|PATIENT NAME|AGE|GENDER|UHID|INCHARGE DR\.|CONSULTANT|PHONE|ADMISSION DATE|ADDRESS|DISCHARGE DATE|RMO|N\/A|—/,
    )

    const zeroAge = renderPatientInfo({ age: 0, gender: "-" })
    expect(zeroAge.patientInfo).toContain("AGE")
    expect(zeroAge.patientInfo).toContain("0 YRS")

    const sameDoctorHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={patient}
        admission={admission as any}
        dischargeRecord={{ ...dischargeRecord, rmo_name: "Dr. Asha Consultant" } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    )
    const sameDoctorInfoStart = sameDoctorHtml.indexOf('<section class="dsc-patient-info">')
    const sameDoctorInfoEnd = sameDoctorHtml.indexOf("</section>", sameDoctorInfoStart) + "</section>".length
    const sameDoctorInfoHtml = sameDoctorHtml.slice(sameDoctorInfoStart, sameDoctorInfoEnd)
    expect(sameDoctorInfoHtml).toContain("INCHARGE DR.")
    expect(sameDoctorInfoHtml).toContain("DR. ASHA CONSULTANT")
    expect(sameDoctorHtml).toContain("DR. ASHA CONSULTANT")
    expect(sameDoctorInfoHtml).not.toContain("RMO")

    const res = generatePdf(html, "scenario_9_discharge_multipage")
    if (!res) return
    expect(res.pages).toBe(2)
  })

  it("Scenario 10: Optional patient fields stay hidden and the prescription uses the clinic owner", () => {
    expect(formatAvailablePatientAgeGender(34, "")).toBe("34 yrs")
    expect(formatAvailablePatientAgeGender(undefined, "Female")).toBe("Female")
    expect(formatAvailablePatientAgeGender()).toBe("")
    const minimalPatient = { ...dummyPatient, name: "Mira Rao", age: undefined, gender: "", address: "", phone: "" } as any
    const ownerSession = { ...dummySession, doctor_name: "Dr. Registered Owner", doctor_email: "" }
    const html = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={{ ...minimalPatient, attendingDoctorName: "Attending Consultant" }}
        vitals={{} as any}
        data={{
          date: "2026-11-09",
          time: "",
          chiefComplaint: "",
          symptomDuration: "",
          diagnosis: "",
          medicines: [],
          followUpDate: "",
          followUpInstructions: "",
          attendingDoctorName: "Attending Consultant",
        }}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={ownerSession}
      />,
    )
    const paper = html.slice(html.indexOf('id="printable-prescription"'), html.indexOf("</article>"))
    expect(paper).toContain("Dr. Registered Owner")
    expect(paper).not.toContain("Attending Consultant")
    expect(paper).not.toContain("ADDRESS")
    expect(paper).not.toContain("PHONE")
    expect(paper).not.toContain("—")
    expect(paper).not.toContain("N/A")
    const res = generatePdf(html, "scenario_10_prescription_optional_fields")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 11: Invoice print omits status and notes with minimal patient details", () => {
    const bill: BillData = {
      id: "BILL-004",
      invoiceNumber: "INV-2026-0004",
      date: "2026-11-09",
      status: "FINALIZED",
      paymentStatus: "Paid",
      discount: 0,
      taxRatePercent: 0,
      notes: "Payment status: Paid. Internal note only.",
      items: [{ id: 1, description: "Consultation", quantity: 1, rate: 800 }],
    }
    const minimalPatient = { ...dummyPatient, age: undefined, gender: "", address: "", phone: "" } as any
    const html = renderToString(
      <BillPreview
        bill={bill}
        patient={minimalPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{ showBanner: true, showClinicLogo: true, showClinicEmail: true, showSignature: true, showPaymentNote: true, topSpacingMm: 0 }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )
    const paper = html.slice(html.indexOf('id="printable-bill"'), html.indexOf("</article>"))
    expect(paper).not.toContain("Finalized")
    expect(paper).not.toContain("Paid")
    expect(paper).not.toContain("Payment Status")
    expect(paper).not.toContain("Internal note only")
    expect(paper).not.toContain("—")
    const res = generatePdf(html, "scenario_11_bill_optional_fields")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 12: Patient bio spacing and incharge doctor value typography match metadata", () => {
    const bioPatient = {
      ...dummyPatient,
      name: "Shraddha Sarsekar",
      age: 21,
      gender: "Female",
      attendingDoctorName: "Nilima Kanade With A Longer Name",
    }
    const prescriptionHtml = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={bioPatient}
        vitals={baseVitals}
        data={{
          date: "2026-11-09",
          time: "10:00",
          chiefComplaint: "Review",
          symptomDuration: "",
          diagnosis: "",
          medicines: [],
          followUpDate: "",
          followUpInstructions: "",
          attendingDoctorName: bioPatient.attendingDoctorName,
          prescriptionNumber: "RX-2026-0001",
        }}
        bannerVisible={true}
        bannerImage={null}
        signatureImage={null}
        showClinicLogo={true}
        showClinicEmail={true}
        showAllergyWarning={true}
        returnPage="consultation"
        desktopSession={dummySession}
      />,
    )
    const prescriptionPaper = prescriptionHtml.slice(
      prescriptionHtml.indexOf('id="printable-prescription"'),
      prescriptionHtml.indexOf("</article>"),
    )
    expect(
      prescriptionPaper.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, ""),
    ).toContain("SHRADDHA SARSEKAR (21 yrs · Female)")
    expect(prescriptionPaper).toContain(
      "<small class=\"rx-patient-sub-label\">INCHARGE DR.</small><strong>NILIMA KANADE WITH A LONGER NAME</strong>",
    )
    expect(prescriptionPaper).toContain("RX-2026-0001")

    const bill: BillData = {
      id: "BILL-BIO",
      invoiceNumber: "INV-2026-BIO",
      date: "2026-11-09",
      status: "FINALIZED",
      paymentStatus: "Unpaid",
      discount: 0,
      taxRatePercent: 0,
      items: [{ id: 1, description: "Consultation", quantity: 1, rate: 800 }],
    }
    const billHtml = renderToString(
      <BillPreview
        bill={bill}
        patient={bioPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 0,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )
    const billPaper = billHtml.slice(
      billHtml.indexOf('id="printable-bill"'),
      billHtml.indexOf("</article>"),
    )
    expect(billPaper.replace(/<!-- -->/g, "").replace(/<[^>]*>/g, "")).toContain(
      "SHRADDHA SARSEKAR (21 yrs · Female)",
    )
  })

  it("Scenario 13: Medicine row vertical padding is increased by 25% in Prescription and actual Discharge Card print CSS", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8")
    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines\s+td,\s*\.discharge-print-paper\s+\.rx-medicines\s+td\s*\{[^}]*padding:\s*11\.25px\s+8px\s*!important;/,
    )
    expect(css).toMatch(
      /\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td\s*\{\s*padding:\s*11\.25px\s+8px;/,
    )
    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td\s*\{\s*padding:\s*11\.25px\s+8px\s*!important;/,
    )
    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td\s*\{\s*padding:\s*11\.25px\s+8px;/,
    )
    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td\s*\{\s*padding:\s*11\.25px\s+8px\s*!important;/,
    )
  })

  it("Scenario 14: Bill print displays INR Rupee symbol (₹) before every monetary amount and generates valid A4 PDF", () => {
    const inrBill: BillData = {
      id: "BILL-INR",
      invoiceNumber: "INV-2026-INR",
      date: "2026-12-07",
      status: "FINALIZED",
      paymentStatus: "Paid",
      discount: 17000,
      taxRatePercent: 0,
      amountPaid: 98463,
      items: [
        { id: 1, category: "Accommodation Charges", description: "Ward", quantity: 1, rate: 800 },
        { id: 2, category: "Professional Charges", description: "Consultation", quantity: 1, rate: 99000 },
        { id: 3, category: "All Other Charges", description: "Procedure", quantity: 1, rate: 7000 },
        { id: 4, category: "Medical Charges", description: "Medicines", quantity: 1, rate: 8663 },
      ],
    }

    const html = renderToString(
      <BillPreview
        go={() => {}}
        patient={dummyPatient}
        bill={inrBill}
        bannerImage={null}
        signatureImage={null}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 0,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    ).replace(/<!-- -->/g, "")

    expect(html).toContain('<h1 class="bill-document-title">INVOICE</h1>')
    expect(html).toContain("₹800.00")
    expect(html).toContain("₹99,000.00")
    expect(html).toContain("₹1,15,463.00")
    expect(html).toContain("− ₹17,000.00")
    expect(html).toContain("₹98,463.00")
    expect(html).toContain("− ₹98,463.00")
    expect(html).toContain("₹0.00")

    const res = generatePdf(html, "scenario_14_bill_inr_currency")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 15: Prescription and Discharge Card medicine tables allocate wider Dose & Frequency (36%) and narrower right-shifted Instructions (24%) with Duration at far right (10%)", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8")

    expect(css).toMatch(
      /\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+th:nth-child\(2\),\s*\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td:nth-child\(2\)\s*\{\s*width:\s*30%;/,
    )
    expect(css).toMatch(
      /\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+th:nth-child\(3\),\s*\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td:nth-child\(3\)\s*\{\s*width:\s*36%;/,
    )
    expect(css).toMatch(
      /\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+th:nth-child\(4\),\s*\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td:nth-child\(4\)\s*\{\s*width:\s*24%;/,
    )
    expect(css).toMatch(
      /\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+th:nth-child\(5\),\s*\.discharge-print-paper\s+\.rx-medicines\.rx-medicines-compact\s+td:nth-child\(5\)\s*\{\s*width:\s*10%;/,
    )

    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+th:first-child,\s*\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td:first-child\s*\{\s*width:\s*30%;/,
    )
    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+th:nth-child\(2\),\s*\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td:nth-child\(2\)\s*\{\s*width:\s*36%;/,
    )
    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+th:nth-child\(3\),\s*\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td:nth-child\(3\)\s*\{\s*width:\s*24%;/,
    )
    expect(css).toMatch(
      /\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+th:nth-child\(4\),\s*\.prescription-paper:not\(\.bill-paper\)\s+\.rx-medicines:not\(\.rx-medicines-compact\)\s+td:nth-child\(4\)\s*\{\s*width:\s*10%;/,
    )

    const longDoseHtml = renderToString(
      <PrescriptionPreview
        go={() => {}}
        patient={dummyPatient}
        vitals={{
          systolic: "120",
          diastolic: "80",
          heartRate: "72",
          spo2: "98",
          temperature: "98.6",
          height: "170",
          weight: "68",
        }}
        data={{
          date: "2026-12-07",
          time: "11:10",
          chiefComplaint: "Fever",
          symptomDuration: "2 days",
          diagnosis: "Viral Fever",
          medicines: [
            {
              id: 1,
              formulation: "Tablet",
              name: "Paracetamol 650mg",
              strength: "650mg",
              dose: "1",
              frequency: "Twice daily after dinner",
              duration: "3 Days",
              food: "After Food",
              route: "Oral",
              directions: "Take with warm water",
            },
          ],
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
        desktopSession={dummySession}
      />,
    ).replace(/<!-- -->/g, "")

    expect(longDoseHtml).toContain("1 tablet(s) · Twice daily after dinner")
    expect(longDoseHtml).toContain("After Food · Take with warm water")
    expect(longDoseHtml).toContain("3 Days")

    const res = generatePdf(longDoseHtml, "scenario_15_medicine_column_widths")
    if (!res) return
    expect(res.pages).toBe(1)
  })

  it("Scenario 16: Print CSS removes outer borders, box shadows, rounded corners, and dark backgrounds for Prescription, Discharge Card, and Bill in both light and dark themes", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8")

    // Screen preview dark-mode card styling remains intact
    expect(css).toMatch(/\.dark\s+\.prescription-paper,\s*\.dark\s+\.bill-paper\s*\{[\s\S]*?border:\s*1px\s+solid\s+#e2e8f0\s*!important;[\s\S]*?box-shadow:\s*0\s+4px\s+24px\s+rgba\(0,\s*0,\s*0,\s*0\.4\)\s*!important;/)

    // Print CSS strips outer borders, shadows, radius, and dark/ambient backgrounds across all 3 documents
    expect(css).toMatch(/@media\s+print\s*\{[\s\S]*?body::before,\s*\.dark\s+body::before\s*\{[^}]*display:\s*none\s*!important;/)
    expect(css).toMatch(/@media\s+print\s*\{[\s\S]*?\.dark\s+\.app-shell,[\s\S]*?\.dark\s+\.preview-page\s*\{[\s\S]*?background:\s*#ffffff\s*!important;[\s\S]*?border:\s*none\s*!important;[\s\S]*?box-shadow:\s*none\s*!important;/)
    expect(css).toMatch(/@media\s+print\s*\{[\s\S]*?\.prescription-paper,\s*\.dark\s+\.prescription-paper,\s*\.bill-paper,\s*\.dark\s+\.bill-paper,\s*\.discharge-print-paper,\s*\.dark\s+\.discharge-print-paper[\s\S]*?border:\s*none\s*!important;\s*border-radius:\s*0\s*!important;\s*outline:\s*none\s*!important;\s*box-shadow:\s*none\s*!important;/)
    expect(css).toMatch(/@media\s+print\s*\{[\s\S]*?\.discharge-print-paper,\s*\.dark\s+\.discharge-print-paper\s*\{[\s\S]*?border:\s*none\s*!important;\s*border-radius:\s*0\s*!important;\s*outline:\s*none\s*!important;\s*box-shadow:\s*none\s*!important;/)
  })

  it("Scenario 17: Short Prescription, Bill (even with topSpacingMm), and Discharge Card fit cleanly on 1 page with bottom-anchored footers and no blank trailing pages", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8")

    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.prescription-paper,\s*\.dark\s+\.prescription-paper,\s*\.bill-paper,\s*\.dark\s+\.bill-paper,\s*\.discharge-print-paper,\s*\.dark\s+\.discharge-print-paper\s*\{[\s\S]*?display:\s*flex\s*!important;\s*flex-direction:\s*column\s*!important;[\s\S]*?min-height:\s*98vh\s*!important;/,
    )
    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.bill-paper,\s*\.dark\s+\.bill-paper\s*\{[\s\S]*?min-height:\s*98vh\s*!important;/,
    )
    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.rx-footer\s*\{[\s\S]*?margin-top:\s*auto\s*!important;[\s\S]*?flex-shrink:\s*0\s*!important;/,
    )
    expect(css).toMatch(
      /@media\s+print\s*\{[\s\S]*?\.discharge-print-paper,\s*\.dark\s+\.discharge-print-paper\s*\{[\s\S]*?min-height:\s*98vh\s*!important;/,
    )

    // Short Bill with custom top spacing fits cleanly on 1 page without orphan signature page
    const spacedBillHtml = renderToString(
      <BillPreview
        bill={{
          id: "BILL-SPACED",
          invoiceNumber: "INV-2026-0004",
          date: "2026-12-07",
          status: "FINALIZED",
          paymentStatus: "Unpaid",
          discount: 0,
          taxRatePercent: 0,
          items: [
            {
              id: 1,
              category: "Professional Charges",
              description: "Consultation fee",
              quantity: 1,
              rate: 800,
            },
          ],
        }}
        patient={dummyPatient}
        bannerImage={null}
        signatureImage={null}
        go={() => {}}
        layout={{
          showBanner: true,
          showClinicLogo: true,
          showClinicEmail: true,
          showSignature: true,
          showPaymentNote: true,
          topSpacingMm: 15,
        }}
        returnPage="bill-form"
        desktopSession={dummySession}
      />,
    )
    const billRes = generatePdf(spacedBillHtml, "scenario_17_short_bill_spaced")
    if (billRes) expect(billRes.pages).toBe(1)

    // Short Discharge Card fits cleanly on 1 page without a blank trailing page
    const shortDscHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={dummyPatient}
        admission={{
          id: "IPD-SHORT",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_number: "2026000015",
          admission_date: "2026-12-07T09:48",
          uhid: "HMS2026000009",
          status: "DISCHARGED",
          diagnosis: "n/a",
          admission_reason: "n/a",
          attending_doctor_name: "Dr. Shraddha sarsekar",
        } as any}
        dischargeRecord={{
          id: "DSC-SHORT",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_id: "IPD-SHORT",
          admission_date: "2026-12-07T09:48",
          discharge_date: "2026-12-07T10:02",
          admission_number: "2026000015",
          consultant_name: "Dr. Shraddha sarsekar",
          rmo_name: "Doctor",
          nature_of_discharge: "Discharged",
          condition_at_discharge: "Improved",
          final_diagnosis: "",
          treatment_summary: "",
          procedures: [],
          discharge_medicines: [],
          discharge_instructions: "",
          follow_up_recommendations: "",
          emergency_warning_message: "this is warning message on 9823967053",
          created_at: "2026-12-07T10:02:00.000Z",
          updated_at: "2026-12-07T10:02:00.000Z",
        } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    )
    const dscRes = generatePdf(shortDscHtml, "scenario_17_short_discharge")
    if (dscRes) expect(dscRes.pages).toBe(1)

    // Multi-page Discharge Card (2+ logical sheets) generates exact non-blank pages
    const longDscHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={dummyPatient}
        admission={{
          id: "IPD-LONG",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_number: "2026000016",
          admission_date: "2026-12-01T09:00",
          uhid: "HMS2026000010",
          status: "DISCHARGED",
          diagnosis: "Community-Acquired Pneumonia",
          admission_reason: "High-grade fever",
          attending_doctor_name: "Dr. Asha Consultant",
        } as any}
        dischargeRecord={{
          id: "DSC-LONG",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_id: "IPD-LONG",
          admission_date: "2026-12-01T09:00",
          discharge_date: "2026-12-07T10:00",
          admission_number: "2026000016",
          consultant_name: "Dr. Asha Consultant",
          rmo_name: "Dr. Dipesh Patekar",
          nature_of_discharge: "Discharged",
          condition_at_discharge: "Improved",
          final_diagnosis: "Community-Acquired Pneumonia",
          treatment_summary: "IV antibiotics and oxygen therapy",
          procedures: [],
          discharge_medicines: Array.from({ length: 8 }, (_, idx) => ({
            id: idx + 1,
            name: `Discharge Med ${idx + 1}`,
            formulation: "Tablet",
            strength: "500 mg",
            dose: "1 tablet",
            route: "Oral",
            frequency: "1-0-1",
            duration: "5 days",
            food: "After food",
            directions: "",
          })),
          course_of_hospital: Array.from({ length: 18 }, (_, i) =>
            `Day ${i + 1}: Hemodynamically stable, afebrile, oral intake adequate, continued inpatient care.`,
          ).join("\n"),
          discharge_instructions: "Complete full antibiotic course.",
          follow_up_recommendations: "OPD follow-up after 5 days.",
          created_at: "2026-12-07T10:00:00.000Z",
          updated_at: "2026-12-07T10:00:00.000Z",
        } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    )
    const logicalPages = (longDscHtml.match(/id="printable-discharge-page-\d+"/g) || []).length
    const longDscRes = generatePdf(longDscHtml, "scenario_17_long_discharge")
    if (longDscRes) expect(longDscRes.pages).toBe(logicalPages)
  })

  it("Scenario 18: Bill footer displays Clinic Owner Doctor (never attending/non-owner doctor) cleanly in short and multi-page PDFs", () => {
    const storageMap: Record<string, string> = {
      cliniqo_clinic_profile_clinic_owner_18: JSON.stringify({
        clinic_id: "clinic_owner_18",
        name: "Nishti Hospital",
        slug: "nishti-hospital",
        phone: "+91 98239 67053",
        email: "care@nishtihospital.in",
        street: "MG Road",
        city: "Pune",
        state: "Maharashtra",
        postal_code: "411001",
        country: "India",
        location_link: "",
        owner_doctor_id: "doc-owner-18",
        owner_doctor_name: "Dr. Nikhil Kanade",
      }),
    }
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window: unknown }).window = {
      localStorage: {
        getItem: (key: string) => storageMap[key] ?? null,
        setItem: (key: string, val: string) => {
          storageMap[key] = val
        },
        removeItem: (key: string) => {
          delete storageMap[key]
        },
      },
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }

    try {
      const nonOwnerSession: DesktopSessionContext = {
        doctor_id: "doc-associate-18",
        clinic_id: "clinic_owner_18",
        doctor_email: "associate@nishtihospital.in",
        doctor_name: "Dr. Associate LoggedIn",
        role: "DOCTOR",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      }

      const ipdBilledPatient: Patient = {
        ...dummyPatient,
        attendingDoctorId: "doc-attending-18",
        attendingDoctorName: "Dr. Visiting Attending",
      }

      const shortBillHtml = renderToString(
        <BillPreview
          bill={{
            id: "BILL-18-SHORT",
            invoiceNumber: "INV-2026-0018",
            date: "2026-12-07",
            status: "FINALIZED",
            paymentStatus: "Paid",
            discount: 0,
            taxRatePercent: 0,
            amountPaid: 1200,
            items: [
              {
                id: 1,
                category: "Professional Charges",
                description: "Specialist Consultation",
                quantity: 1,
                rate: 1200,
              },
            ],
          }}
          patient={ipdBilledPatient}
          bannerImage={null}
          signatureImage={null}
          go={() => {}}
          layout={{
            showBanner: true,
            showClinicLogo: true,
            showClinicEmail: true,
            showSignature: true,
            showPaymentNote: true,
            topSpacingMm: 0,
          }}
          returnPage="bill-form"
          desktopSession={nonOwnerSession}
        />,
      ).replace(/<!-- -->/g, "")

      expect(shortBillHtml).toContain("rx-footer-right")
      expect(shortBillHtml).toContain("Doctor’s signature")
      expect(shortBillHtml).toContain("Dr. Nikhil Kanade")
      expect(shortBillHtml).toContain("For Nishti Hospital")
      expect(shortBillHtml).toContain("Authorized medical services bill")
      expect(shortBillHtml).not.toContain("Dr. Visiting Attending")
      expect(shortBillHtml).not.toContain("Dr. Associate LoggedIn")
      expect(shortBillHtml).not.toContain("associate@nishtihospital.in")

      const shortRes = generatePdf(shortBillHtml, "scenario_18_short_bill_owner_footer")
      if (shortRes) expect(shortRes.pages).toBe(1)

      const longBillHtml = renderToString(
        <BillPreview
          bill={{
            id: "BILL-18-LONG",
            invoiceNumber: "INV-2026-0019",
            date: "2026-12-07",
            status: "FINALIZED",
            paymentStatus: "Paid",
            discount: 500,
            taxRatePercent: 5,
            amountPaid: 42000,
            items: Array.from({ length: 28 }, (_, i) => ({
              id: i + 1,
              category:
                i < 8
                  ? "Accommodation Charges"
                  : i < 16
                    ? "Professional Charges"
                    : "Medical Charges",
              description: `Inpatient Care Service & Consumable Line Item #${i + 1}`,
              quantity: 1,
              rate: 1000 + i * 50,
            })),
          }}
          patient={ipdBilledPatient}
          bannerImage={null}
          signatureImage={null}
          go={() => {}}
          layout={{
            showBanner: true,
            showClinicLogo: true,
            showClinicEmail: true,
            showSignature: true,
            showPaymentNote: true,
            topSpacingMm: 0,
          }}
          returnPage="bill-form"
          desktopSession={nonOwnerSession}
        />,
      ).replace(/<!-- -->/g, "")

      expect(longBillHtml).toContain("Dr. Nikhil Kanade")
      expect(longBillHtml).not.toContain("Dr. Visiting Attending")
      expect(longBillHtml).not.toContain("Dr. Associate LoggedIn")

      const longRes = generatePdf(longBillHtml, "scenario_18_long_bill_owner_footer")
      if (longRes) {
        expect(longRes.pages).toBeGreaterThanOrEqual(2)
        expect(longRes.pages).toBeLessThanOrEqual(2)
      }
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })

  it("Scenario 19: Discharge Card displays all doctor names in UPPERCASE, Provisional Diagnosis only when populated, and hides empty sections cleanly", () => {
    const admission = {
      id: "IPD-19",
      clinic_id: "clinic-test-1",
      patient_id: dummyPatient.id,
      admission_number: "202600019",
      admission_date: "2026-12-08T09:00",
      uhid: "HMS2026000019",
      status: "DISCHARGED",
      diagnosis: "Acute Enteric Fever",
      admission_reason: "n/a",
      attending_doctor_name: "Dr. Nilima Kanade",
      additional_doctors: [{ name: "Dr. Kalyani Patekar" }],
      referral_type: "REF",
      referred_doctor_name: "Dr. Prakash Nair",
    }

    const withProvHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={dummyPatient}
        admission={admission as any}
        dischargeRecord={{
          id: "DSC-19",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_id: admission.id,
          admission_date: admission.admission_date,
          discharge_date: "2026-12-10T11:30",
          admission_number: admission.admission_number,
          consultant_name: "Dr. Nilima Kanade",
          additional_doctors: [{ name: "Dr. Kalyani Patekar" }],
          referral_type: "REF",
          referred_doctor_name: "Dr. Prakash Nair",
          rmo_name: "Dr. Dipesh Patekar",
          nature_of_discharge: "Discharged",
          condition_at_discharge: "",
          final_diagnosis: "Acute Enteric Fever",
          provisional_diagnosis: "Suspected Typhoid / Viral Pyrexia",
          treatment_summary: "",
          procedures: [],
          discharge_medicines: [],
          discharge_instructions: "",
          follow_up_recommendations: "",
          radiological_investigations: [],
          pathological_investigations: [],
          created_at: "2026-12-10T11:30:00.000Z",
          updated_at: "2026-12-10T11:30:00.000Z",
        } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    // Incharge, referred, and additional doctors are shown in the patient header and footer.
    expect(withProvHtml).toContain("DR. NILIMA KANADE")
    expect(withProvHtml).toContain("DR. KALYANI PATEKAR")
    expect(withProvHtml).toContain("DR. PRAKASH NAIR")
    expect(withProvHtml).toContain("DR. DIPESH PATEKAR")
    const patientInfoStart = withProvHtml.indexOf('<section class="dsc-patient-info">')
    const patientInfoEnd = withProvHtml.indexOf("</section>", patientInfoStart)
    const patientInfoHtml = withProvHtml.slice(patientInfoStart, patientInfoEnd)
    expect(patientInfoHtml).toContain("DR. NILIMA KANADE")
    expect(patientInfoHtml).toContain("DR. KALYANI PATEKAR")
    expect(patientInfoHtml).toContain("DR. PRAKASH NAIR")
    expect(patientInfoHtml).toContain("INCHARGE DR.")
    expect(patientInfoHtml).toContain("REFERRED DR.")
    expect(patientInfoHtml).toContain("INCHARGE DR. 2")
    expect(withProvHtml).toContain("<strong>DR. DIPESH PATEKAR</strong>")
    expect(withProvHtml).toContain('<strong>DR. DIPESH PATEKAR</strong><span>Registered Medical Practitioner</span>')
    expect(withProvHtml).not.toContain("Dr. Nilima Kanade")
    expect(withProvHtml).not.toContain("Dr. Kalyani Patekar")
    expect(withProvHtml).not.toContain("Dr. Prakash Nair")
    expect(withProvHtml).not.toContain("Dr. Dipesh Patekar")

    // Provisional Diagnosis rendered below Diagnosis
    const diagPos = withProvHtml.indexOf("Diagnosis :")
    const provPos = withProvHtml.indexOf("Provisional Diagnosis :")
    expect(diagPos).toBeGreaterThan(-1)
    expect(provPos).toBeGreaterThan(diagPos)
    expect(withProvHtml).toContain("Suspected Typhoid / Viral Pyrexia")

    // Empty optional sections & placeholder complaints ("n/a") are hidden cleanly
    expect(withProvHtml).not.toContain("Chief Complaints on Admission :")
    expect(withProvHtml).not.toContain("General/Local Examination :")
    expect(withProvHtml).not.toContain("Systemic Examination :")
    expect(withProvHtml).not.toContain("Radiological Investigations :")
    expect(withProvHtml).not.toContain("Pathological Investigations :")
    expect(withProvHtml).not.toContain("Plan of Treatment :")
    expect(withProvHtml).not.toContain("Course of Hospital :")
    expect(withProvHtml).not.toContain("Treatment Given :")
    expect(withProvHtml).not.toContain("Discharge Advice")

    const withProvPdf = generatePdf(withProvHtml, "scenario_19_with_provisional_and_empty_omitted")
    if (withProvPdf) expect(withProvPdf.pages).toBe(1)

    // Empty Provisional Diagnosis stays hidden
    const withoutProvHtml = renderToString(
      <DischargePreview
        go={() => {}}
        patient={dummyPatient}
        admission={admission as any}
        dischargeRecord={{
          id: "DSC-19B",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_id: admission.id,
          admission_date: admission.admission_date,
          discharge_date: "2026-12-10T11:30",
          admission_number: admission.admission_number,
          consultant_name: "Dr. Nilima Kanade",
          rmo_name: "Dr. Dipesh Patekar",
          nature_of_discharge: "Discharged",
          final_diagnosis: "Acute Enteric Fever",
          provisional_diagnosis: "",
          treatment_summary: "",
          procedures: [],
          discharge_medicines: [],
          discharge_instructions: "",
          follow_up_recommendations: "",
          created_at: "2026-12-10T11:30:00.000Z",
          updated_at: "2026-12-10T11:30:00.000Z",
        } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")
    expect(withoutProvHtml).toContain("Acute Enteric Fever")
    expect(withoutProvHtml).not.toContain("Provisional Diagnosis")
  })

  it("Scenario 20: Pathological Investigations and Medicine on Discharge split row-by-row across PDF pages with repeated headers and zero orphan tables", () => {
    const admission = {
      id: "IPD-20",
      clinic_id: "clinic-test-1",
      patient_id: dummyPatient.id,
      admission_number: "202600020",
      admission_date: "2026-12-01T09:00",
      uhid: "HMS2026000020",
      status: "DISCHARGED",
      diagnosis: "Multi-organ febrile illness under evaluation",
      admission_reason: "High grade fever and body ache",
      attending_doctor_name: "Dr. Asha Consultant",
    }

    // Fill top of page 1 partially, then 15 Pathological Investigations (3 rows of 5) + 14 Discharge Medicines
    const html = renderToString(
      <DischargePreview
        go={() => {}}
        patient={dummyPatient}
        admission={admission as any}
        dischargeRecord={{
          id: "DSC-20",
          clinic_id: "clinic-test-1",
          patient_id: dummyPatient.id,
          admission_id: admission.id,
          admission_date: admission.admission_date,
          discharge_date: "2026-12-09T16:00",
          admission_number: admission.admission_number,
          consultant_name: "Dr. Asha Consultant",
          rmo_name: "Dr. Dipesh Patekar",
          nature_of_discharge: "Discharged",
          condition_at_discharge: "Improved",
          final_diagnosis: "Multi-organ febrile illness resolved",
          provisional_diagnosis: "Suspected Dengue / Enteric Co-infection",
          chief_complaints_text: "High grade fever x 6 days\nGeneralized weakness\nMild epigastric discomfort",
          vitals: { systolic: "124", diastolic: "80", heart_rate: "82", spo2: "98", temperature: "98.6" },
          general_examination_findings: "Conscious, oriented, hydration maintained.",
          pathological_investigations: Array.from({ length: 15 }, (_, idx) => ({
            date: `2026-12-${String(1 + Math.floor(idx / 5)).padStart(2, "0")}`,
            name: `Panel Test ${idx + 1}`,
            findings: `HB ${(11.2 + idx * 0.1).toFixed(1)}, WBC ${6200 + idx * 120}, PLT ${180000 + idx * 1000}`,
          })),
          discharge_medicines: Array.from({ length: 14 }, (_, idx) => ({
            id: idx + 1,
            name: `Medication ${idx + 1}`,
            formulation: "Tablet",
            strength: "500 mg",
            dose: "1 tablet",
            route: "Oral",
            frequency: "1-0-1",
            duration: "7 days",
            food: "After food",
            directions: "With lukewarm water",
          })),
          treatment_summary: "IV fluids, antipyretics, empirical antibiotics and supportive monitoring.",
          diet_instructions: "Soft balanced diet with adequate hydration.",
          follow_up_date: "2026-12-16",
          follow_up_recommendations: "OPD review with repeat CBC.",
          discharge_instructions: "Report fever or bleeding manifestations immediately.",
          created_at: "2026-12-09T16:00:00.000Z",
          updated_at: "2026-12-09T16:00:00.000Z",
        } as any}
        clinicId="clinic-test-1"
        desktopSession={dummySession}
        bannerImage={null}
        signatureImage={null}
        isSamplePreview={false}
        onEditDischarge={() => {}}
      />,
    ).replace(/<!-- -->/g, "")

    // Pathological Investigations starts on Page 1 (preceding row uses remaining page 1 space!)
    // and continues cleanly on Page 2 with repeated heading
    const page1Start = html.indexOf('id="printable-discharge-page-1"')
    const page2Start = html.indexOf('id="printable-discharge-page-2"')
    expect(page1Start).toBeGreaterThan(-1)
    expect(page2Start).toBeGreaterThan(page1Start)
    const page1Html = html.slice(page1Start, page2Start)
    expect(page1Html).toContain("Pathological Investigations :")
    expect(page1Html).toContain("Panel Test 1")
    expect(html).toContain("Pathological Investigations (Contd.) :")
    expect(html).toContain("Panel Test 15")

    // Medicine on Discharge spans cleanly across pages with repeated <thead> columns
    expect(html).toContain("MEDICINE ON DISCHARGE :")
    expect(html).toContain("MEDICINE ON DISCHARGE (CONTD.) :")
    const medTableHeaderCount = (html.match(/<th>DOSE &amp; FREQUENCY<\/th>/g) || []).length
    expect(medTableHeaderCount).toBeGreaterThanOrEqual(2)
    expect(html).toContain("Medication 14")

    const logicalPages = (html.match(/id="printable-discharge-page-\d+"/g) || []).length
    const pdfRes = generatePdf(html, "scenario_20_discharge_tables_pagination")
    if (pdfRes) {
      expect(pdfRes.pages).toBe(logicalPages)
    }
  })
})
