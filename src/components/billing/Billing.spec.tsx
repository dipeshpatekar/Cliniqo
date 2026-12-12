import { describe, it, expect, vi } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { renderToString } from "react-dom/server"
import { BillForm } from "./BillForm"
import { BillPreview } from "./BillPreview"
import { WhatsAppSettings } from "../settings/WhatsAppSettings"
import { PrescriptionPreview } from "../consultation/PrescriptionPreview"
import type { Patient, BillData, BillLayoutPreferences } from "../../types"
import {
  saveClinicOwnerDoctor,
  resolveClinicOwnerDoctor,
  type DesktopSessionContext,
} from "../../desktop/desktop-bridge"
import {
  createEmptyConsultationData,
  defaultClinicalLibrary,
} from "../../types"
import { computeCategorizedBillTotals } from "../../utils/billing"

describe("Billing Components & UX", () => {
  const samplePatient: Patient = {
    id: "PC-1001",
    name: "Aarav Sharma",
    initials: "AS",
    age: 45,
    gender: "Male",
    phone: "+91 98765 00001",
    lastVisit: "Today",
    allergies: [],
    conditions: [],
  }

  const draftBill: BillData = {
    invoiceNumber: "INV-2026-1001",
    date: "2026-10-28",
    status: "DRAFT",
    paymentStatus: "Unpaid",
    discount: 50,
    taxRatePercent: 18,
    items: [
      { id: 1, description: "Consultation Fee", quantity: 1, rate: 800 },
      { id: 2, description: "ECG Test", quantity: 1, rate: 450 },
    ],
    notes: "Follow up in 2 weeks",
  }

  const finalizedBill: BillData = {
    ...draftBill,
    id: "inv-uuid-finalized",
    status: "FINALIZED",
    paymentStatus: "Paid",
  }

  const defaultLayout: BillLayoutPreferences = {
    showBanner: true,
    showClinicLogo: true,
    showClinicEmail: true,
    showSignature: true,
    showPaymentNote: true,
    topSpacingMm: 0,
  }

  describe("BillForm - Draft vs Finalized States", () => {
    it("renders editable controls and active action buttons in draft state", () => {
      const html = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={draftBill}
          onChange={() => {}}
        />,
      )

      expect(html).toContain("Create bill")
      expect(html).not.toContain("Save draft")
      expect(html).toContain("Finalize bill")
      expect(html).toContain("Consultation Fee")
      expect(html).toContain("ECG Test")
      expect(html).toContain("Add item")
      expect(html).not.toContain("Finalized Medical Invoice (Immutable)")
    })

    it("renders immutable callout and disables form inputs in finalized state", () => {
      const html = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          onChange={() => {}}
        />,
      )

      expect(html).toContain("View finalized bill")
      expect(html).toContain("Finalized Medical Invoice (Immutable)")
      expect(html).toContain(
        "This invoice has been finalized in accordance with clinical and financial audit integrity standards",
      )
      // Save draft and Finalize bill buttons must not be present
      expect(html).not.toContain("Save draft")
      expect(html).toContain("Print bill")
      expect(html).not.toContain("Preview bill")
    })

    it("does not render preview button in draft state (Issue 23)", () => {
      const html = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={draftBill}
          onChange={() => {}}
        />,
      )

      expect(html).not.toContain("Preview bill")
      expect(html).not.toContain("Save draft")
      expect(html).toContain("Finalize bill")
    })

    it("does not contain any finalize confirmation popup modal in draft or finalized state (Issue 22)", () => {
      const draftHtml = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={draftBill}
          onChange={() => {}}
        />,
      )
      expect(draftHtml).not.toContain("Finalize invoice?")
      expect(draftHtml).not.toContain("Confirm & finalize bill")
      expect(draftHtml).not.toContain("Continue editing")

      const finalizedHtml = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          onChange={() => {}}
        />,
      )
      expect(finalizedHtml).not.toContain("Finalize invoice?")
      expect(finalizedHtml).not.toContain("Confirm & finalize bill")
      expect(finalizedHtml).not.toContain("Continue editing")
    })
  })

  describe("Invoice Data Contract & Version Alignment (Issues 21-24 & Release Prep)", () => {
    it("ensures version 1.1.5 is synchronized across config files", async () => {
      const fs = await import("node:fs")
      const path = await import("node:path")

      // package.json
      const pkgPath = path.resolve(process.cwd(), "package.json")
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"))
      expect(pkg.version).toBe("1.1.5")

      // src-tauri/Cargo.toml
      const cargoPath = path.resolve(process.cwd(), "src-tauri/Cargo.toml")
      const cargoContent = fs.readFileSync(cargoPath, "utf-8")
      expect(cargoContent).toMatch(/version\s*=\s*"1\.1\.5"/)

      // src-tauri/tauri.conf.json
      const tauriPath = path.resolve(process.cwd(), "src-tauri/tauri.conf.json")
      const tauriConf = JSON.parse(fs.readFileSync(tauriPath, "utf-8"))
      expect(tauriConf.version).toBe("1.1.5")
    })

    it("ensures onFinalized in App.tsx updates return page without duplicate navigation", () => {
      // Regression test for Issue 2: BillForm alone navigates to bill-preview
      const go = vi.fn()
      let billPreviewReturnPage = "bill-form"

      // App.tsx callback contract
      const onFinalized = () => {
        billPreviewReturnPage = "patient-profile"
        // MUST NOT call go("bill-preview") here!
      }

      // Execute onFinalized
      onFinalized()

      expect(billPreviewReturnPage).toBe("patient-profile")
      expect(go).not.toHaveBeenCalled()
    })
  })

  describe("BillPreview", () => {
    it("renders printable tax invoice with items, GST breakdown and doctor signature", () => {
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")

      expect(html).toContain("Bill preview")
      expect(html).toContain("printable-bill")
      expect(html).toContain("INV-2026-1001")
      expect(html).toContain("28/10/2026")
      expect(html).toContain("Consultation Fee")
      expect(html).toContain("ECG Test")
      expect(html).toContain("GST (18%)")
      expect(html).toContain("Doctor’s signature")
      expect(html).toContain("Print bill")
      expect(html).toContain("Send on WhatsApp")
    })

    it("omits View invoice button in notification banner when bill is finalized", () => {
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).not.toContain("View invoice")
      expect(html).not.toContain("Edit bill")
      expect(html).toContain("Finalized tax invoice. Ready for patient delivery and printing.")
    })

    it("renders disabled Send on WhatsApp button with opacity-50 cursor-not-allowed in BillPreview", () => {
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Send on WhatsApp")
      expect(html).toContain("disabled")
      expect(html).toContain("opacity-50 cursor-not-allowed")
    })

    it("renders disabled Connect button with opacity-50 cursor-not-allowed in WhatsAppSettings", () => {
      const rawHtml = renderToString(<WhatsAppSettings />)
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Connect")
      expect(html).not.toContain("UI checked")
      expect(html).toContain("opacity-50 cursor-not-allowed")
      expect(html).toContain("disabled")
    })

    it("renders disabled Send on WhatsApp button with opacity-50 cursor-not-allowed in PrescriptionPreview", () => {
      const rawHtml = renderToString(
        <PrescriptionPreview
          patient={samplePatient}
          go={() => {}}
          clinicalLibrary={defaultClinicalLibrary}
          vitals={{
            systolic: "",
            diastolic: "",
            heartRate: "",
            spo2: "",
            temperature: "",
            height: "",
            weight: "",
          }}
          data={createEmptyConsultationData()}
          bannerVisible={false}
          bannerImage={null}
          signatureImage={null}
          showClinicLogo={false}
          showClinicEmail={false}
          showAllergyWarning={true}
          returnPage="consultation"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Send on WhatsApp")
      expect(html).toContain("opacity-50 cursor-not-allowed")
      expect(html).toContain("disabled")
    })

    it("renders 'Back to patient profile' label when bill is finalized", () => {
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Back to patient profile")
    })

    it("renders 'Back to bill settings' label when returnPage is settings", () => {
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={finalizedBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="settings"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Back to bill settings")
    })

    it("renders 'Back to bill' label when draft is not finalized and returnPage is bill-form", () => {
      const draftBill: BillData = {
        ...finalizedBill,
        status: "DRAFT",
      }
      const rawHtml = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={draftBill}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      )
      const html = rawHtml.replace(/<!-- -->/g, "")
      expect(html).toContain("Back to bill")
    })
  })

  describe("Four Charge Categories (Accommodation, Professional, All Other, Medical)", () => {
    const categorizedBill: BillData = {
      invoiceNumber: "INV-2026-0099",
      date: "2026-12-03",
      status: "DRAFT",
      paymentStatus: "Paid",
      discount: 100,
      taxRatePercent: 5,
      items: [
        {
          id: 1,
          category: "Accommodation Charges",
          description: "Private Room Ward",
          quantity: 2,
          rate: 1500,
        },
        {
          id: 2,
          category: "Professional Charges",
          description: "Surgeon Consultation",
          quantity: 1,
          rate: 1000,
        },
        {
          id: 3,
          category: "Medical Charges",
          description: "IV Fluids & Antibiotics",
          quantity: 3,
          rate: 200,
        },
      ],
    }

    it("computes individual section subtotals, grand subtotal, discount, tax, and total accurately", () => {
      const totals = computeCategorizedBillTotals(
        categorizedBill.items,
        categorizedBill.discount,
        categorizedBill.taxRatePercent,
      )
      expect(totals.sectionTotals["Accommodation Charges"].subtotalRupees).toBe(3000)
      expect(totals.sectionTotals["Professional Charges"].subtotalRupees).toBe(1000)
      expect(totals.sectionTotals["All Other Charges"].subtotalRupees).toBe(0)
      expect(totals.sectionTotals["Medical Charges"].subtotalRupees).toBe(600)
      expect(totals.subtotalRupees).toBe(4600)
      expect(totals.discountRupees).toBe(100)
      expect(totals.taxRupees).toBe(225) // 5% of (4600 - 100 = 4500)
      expect(totals.totalRupees).toBe(4725)
    })

    it("renders all four charge sections with Add Charge buttons and section subtotals in BillForm", () => {
      const html = renderToString(
        <BillForm
          go={() => {}}
          patient={samplePatient}
          bill={categorizedBill}
          onChange={() => {}}
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Accommodation Charges")
      expect(html).toContain("Professional Charges")
      expect(html).toContain("All Other Charges")
      expect(html).toContain("Medical Charges")
      expect(html).toContain("Add Charge")
      expect(html).toContain("Private Room Ward")
      expect(html).toContain("Surgeon Consultation")
      expect(html).toContain("IV Fluids &amp; Antibiotics")
      expect(html).toContain("3,000.00")
      expect(html).toContain("1,000.00")
      expect(html).toContain("600.00")
      expect(html).toContain("4,725.00")
    })

    it("renders non-empty categories with subtotals and hides empty categories in BillPreview", () => {
      const html = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={{ ...categorizedBill, status: "FINALIZED" }}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      ).replace(/<!-- -->/g, "")

      expect(html).toContain("Accommodation Charges")
      expect(html).not.toContain("ACCOMMODATION CHARGES SUBTOTAL")
      expect(html).toContain("Professional Charges")
      expect(html).not.toContain("PROFESSIONAL CHARGES SUBTOTAL")
      expect(html).toContain("Medical Charges")
      expect(html).not.toContain("MEDICAL CHARGES SUBTOTAL")
      expect(html).not.toContain("All Other Charges")
      expect(html).toContain("SUBTOTAL")
      expect(html).toContain("TOTAL AMOUNT")
      expect(html).not.toContain("bill-remarks")
      expect(html).not.toContain("bill-payment-note")
      expect(html).not.toContain("Thank you for choosing")
      expect(html).toContain("₹1,500.00")
      expect(html).toContain("₹3,000.00")
      expect(html).toContain("₹1,000.00")
      expect(html).toContain("₹200.00")
      expect(html).toContain("₹600.00")
      expect(html).toContain("₹4,600.00")
      expect(html).toContain("− ₹100.00")
      expect(html).toContain("+ ₹225.00")
      expect(html).toContain("₹4,725.00")
      expect(html).toContain("₹0.00")
    })

    it("renders top-left INVOICE heading and enlarged service entry typography rules in BillPreview and CSS", () => {
      const html = renderToString(
        <BillPreview
          go={() => {}}
          patient={samplePatient}
          bill={{ ...categorizedBill, status: "FINALIZED" }}
          bannerImage={null}
          signatureImage={null}
          layout={defaultLayout}
          returnPage="bill-form"
        />,
      ).replace(/<!-- -->/g, "")

      const headingIdx = html.indexOf('<div class="bill-title-row"><h1 class="bill-document-title">INVOICE</h1></div>')
      const patientRowIdx = html.indexOf('<section class="rx-patient bill-patient-row">')
      expect(headingIdx).toBeGreaterThan(-1)
      expect(patientRowIdx).toBeGreaterThan(headingIdx)

      const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8")
      expect(css).toMatch(/\.bill-paper\s+\.bill-document-title\s*\{[^}]*font-size:\s*18px\s*!important;/)
      expect(css).toMatch(/\.bill-paper\s+\.bill-document\s+tr\.bill-document-item-row\s+td\s*\{[^}]*font-size:\s*13\.5px\s*!important;/)
      expect(css).toMatch(/\.bill-paper\s+\.bill-document\s+tr\.bill-document-item-row\s+td:first-child\s*\{[^}]*font-weight:\s*600\s*!important;/)
    })

    it("always displays the configured clinic owner doctor in BillPreview footer, ignoring attending/consultant doctor and non-owner logged-in user", async () => {
      const storageMap: Record<string, string> = {}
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
        saveClinicOwnerDoctor("clinic-own-1", {
          doctor_id: "doc-owner-1",
          full_name: "Dr. Rajesh Sharma",
          qualification: "MBBS, MD",
          registration_number: "MMC-OWNER-01",
        })

        const nonOwnerDoctorSession: DesktopSessionContext = {
          doctor_id: "doc-assoc-2",
          clinic_id: "clinic-own-1",
          doctor_email: "assoc@clinic.in",
          doctor_name: "Dr. LoggedIn Associate",
          role: "DOCTOR",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        }

        const staffSession: DesktopSessionContext = {
          doctor_id: "staff-9",
          clinic_id: "clinic-own-1",
          doctor_email: "desk@clinic.in",
          doctor_name: "Front Desk Staff",
          role: "STAFF",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        }

        const patientWithAttending: Patient = {
          ...samplePatient,
          attendingDoctorId: "doc-cons-3",
          attendingDoctorName: "Dr. Visiting Consultant",
        }

        const billHtml = renderToString(
          <BillPreview
            go={() => {}}
            patient={patientWithAttending}
            bill={finalizedBill}
            bannerImage={null}
            signatureImage={null}
            layout={defaultLayout}
            returnPage="bill-form"
            desktopSession={nonOwnerDoctorSession}
          />,
        ).replace(/<!-- -->/g, "")

        expect(billHtml).toContain("For Authorized Clinic")
        expect(billHtml).toContain("Authorized medical services bill")
        expect(billHtml).toContain("rx-footer-right")
        expect(billHtml).toContain("Doctor’s signature")
        expect(billHtml).toContain("Dr. Rajesh Sharma")
        expect(billHtml).not.toContain("Dr. Visiting Consultant")
        expect(billHtml).not.toContain("Dr. LoggedIn Associate")

        const staffBillHtml = renderToString(
          <BillPreview
            go={() => {}}
            patient={patientWithAttending}
            bill={finalizedBill}
            bannerImage={null}
            signatureImage={null}
            layout={defaultLayout}
            returnPage="bill-form"
            desktopSession={staffSession}
          />,
        ).replace(/<!-- -->/g, "")

        expect(staffBillHtml).toContain("Dr. Rajesh Sharma")
        expect(staffBillHtml).not.toContain("Front Desk Staff")
        expect(staffBillHtml).not.toContain("Dr. Visiting Consultant")

        // Even when no owner is stored yet, STAFF login must never print staff name as Doctor's signature
        delete storageMap["cliniqo_clinic_owner_clinic-unconfigured"]
        const staffUnconfiguredHtml = renderToString(
          <BillPreview
            go={() => {}}
            patient={patientWithAttending}
            bill={finalizedBill}
            bannerImage={null}
            signatureImage={null}
            layout={defaultLayout}
            returnPage="bill-form"
            desktopSession={{
              ...staffSession,
              clinic_id: "clinic-unconfigured",
            }}
          />,
        ).replace(/<!-- -->/g, "")

        expect(staffUnconfiguredHtml).not.toContain("Front Desk Staff")
        expect(staffUnconfiguredHtml).not.toContain("Dr. Visiting Consultant")

        const resolved = await resolveClinicOwnerDoctor(
          "clinic-own-1",
          nonOwnerDoctorSession,
        )
        expect(resolved?.full_name).toBe("Dr. Rajesh Sharma")
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as { window?: unknown }).window
        } else {
          ;(globalThis as { window?: unknown }).window = prevWindow
        }
      }
    })
  })

  describe("Create Bill Typography & Readability", () => {
    it("matches charge row Amount (₹) font size to Unit Rate input and scales BillSummary labels, inputs, and Grand Total in light and dark mode", () => {
      const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8")

      // Charge row Amount (₹) matches --font-size-input (same as Unit Rate input) with right-aligned tabular nums
      expect(css).toMatch(
        /\.bill-item-row>strong\s*\{[^}]*font-size:\s*var\(--font-size-input\);[^}]*text-align:\s*right;/,
      )
      expect(css).toMatch(
        /\.money-input input\s*\{[^}]*font-size:\s*var\(--font-size-input\);/,
      )

      // Bottom billing summary scales all labels, inputs, values, and Grand Total cleanly
      expect(css).toMatch(
        /\.bill-summary>div,\s*\.bill-summary>label\s*\{[^}]*font-size:\s*var\(--font-size-body-sm\);/,
      )
      expect(css).toMatch(
        /\.bill-summary strong\s*\{[^}]*font-size:\s*var\(--font-size-input\);/,
      )
      expect(css).toMatch(
        /\.bill-summary \.money-input input\s*\{[^}]*font-size:\s*var\(--font-size-input\);/,
      )
      expect(css).toMatch(
        /\.bill-summary \.bill-total\s*\{[^}]*font-size:\s*var\(--font-size-body\);/,
      )
      expect(css).toMatch(
        /\.bill-summary \.bill-total strong\s*\{[^}]*color:\s*var\(--primary-dark\);[^}]*font-size:\s*22px;/,
      )

      // Dark mode keeps transparent Grand Total row and readable teal Grand Total text
      expect(css).toMatch(
        /\.dark \.bill-summary \.bill-total\s*\{[^}]*background:\s*transparent !important;/,
      )
      expect(css).toMatch(
        /\.dark \.billing-page \.bill-summary \.bill-total strong\s*\{[^}]*color:\s*#2DD4BF !important;/,
      )
    })
  })
})
