import { describe, it, expect, vi } from "vitest"
import { renderToString } from "react-dom/server"
import { AttendingDoctorSelect } from "./AttendingDoctorSelect"
import {
  getAvailableAttendingDoctors,
  type AttendingDoctorOption,
} from "./ipdHelpers"

describe("AttendingDoctorSelect", () => {
  const mockOptions: AttendingDoctorOption[] = [
    {
      name: "Dr. Dilip Bambale",
      role: "Primary Doctor (RMO)",
      qualification: "MD Medicine",
      registrationNumber: "MMC-44891",
      isPrimary: true,
    },
    {
      name: "Dr. Jane Smith",
      role: "Co-Doctor / Consultant",
      qualification: "MS, DNB (Surgery)",
      isPrimary: false,
    },
    {
      name: "Dr. Arvind Rao",
      role: "Co-Doctor / Consultant",
      qualification: "MD, DM (Cardiology)",
      isPrimary: false,
    },
  ]

  it("renders input with the current value and placeholder", () => {
    const html = renderToString(
      <AttendingDoctorSelect
        value="Dr. Dilip Bambale"
        onChange={vi.fn()}
        options={mockOptions}
        placeholder="Registered doctor name"
      />,
    )

    expect(html).toContain('value="Dr. Dilip Bambale"')
    expect(html).toContain('placeholder="Registered doctor name"')
    expect(html).toContain('role="combobox"')
    expect(html).toContain("doctor-combobox")
  })

  it("renders with custom placeholder and disabled state", () => {
    const html = renderToString(
      <AttendingDoctorSelect
        value="Dr. Jane Smith"
        onChange={vi.fn()}
        options={mockOptions}
        placeholder="Select attending physician"
        disabled={true}
      />,
    )

    expect(html).toContain('value="Dr. Jane Smith"')
    expect(html).toContain('placeholder="Select attending physician"')
    expect(html).toContain("disabled")
  })

  it("getAvailableAttendingDoctors correctly extracts primary doctor and co-doctors", async () => {
    // Test with mock desktop session and localStorage
    const mockSession = {
      doctor_id: "doc_101",
      doctor_name: "Dr. Ramesh Joshi",
      clinic_id: "clinic_mum_1",
    } as any

    const originalLocalStorage = globalThis.localStorage
    const store: Record<string, string> = {
      cliniqo_doctor_profile_doc_101: JSON.stringify({
        full_name: "Dr. Ramesh Joshi",
        qualification: "MBBS, MD (General Medicine)",
        registration_number: "MMC 2018/02/1001",
        co_doctors: [
          { name: "Dr. Sunita Deshmukh", qualification: "MS (General Surgery)" },
          { name: "Dr. Vikram Kulkarni", qualification: "MD (Pediatrics)" },
        ],
      }),
    }

    // Mock localStorage
    // @ts-ignore
    globalThis.localStorage = {
      getItem: (key: string) => store[key] || null,
      setItem: (key: string, value: string) => {
        store[key] = value
      },
      removeItem: (key: string) => {
        delete store[key]
      },
      clear: () => {},
      key: (i: number) => Object.keys(store)[i] || null,
      length: Object.keys(store).length,
    }

    try {
      const doctors = await getAvailableAttendingDoctors(mockSession)
      expect(doctors.length).toBe(3)

      // Primary doctor
      expect(doctors[0].name).toBe("Dr. Ramesh Joshi")
      expect(doctors[0].role).toBe("Primary Doctor (RMO)")
      expect(doctors[0].isPrimary).toBe(true)
      expect(doctors[0].qualification).toBe("MBBS, MD (General Medicine)")

      // Co-doctors
      expect(doctors[1].name).toBe("Dr. Sunita Deshmukh")
      expect(doctors[1].role).toBe("Co-Doctor / Consultant")
      expect(doctors[1].isPrimary).toBe(false)
      expect(doctors[1].qualification).toBe("MS (General Surgery)")

      expect(doctors[2].name).toBe("Dr. Vikram Kulkarni")
      expect(doctors[2].role).toBe("Co-Doctor / Consultant")
      expect(doctors[2].isPrimary).toBe(false)
      expect(doctors[2].qualification).toBe("MD (Pediatrics)")
    } finally {
      // @ts-ignore
      globalThis.localStorage = originalLocalStorage
    }
  })

  it("getAvailableAttendingDoctors handles empty co-doctors cleanly", async () => {
    const mockSession = {
      doctor_id: "doc_solo",
      doctor_name: "Dr. Solo Practitioner",
      clinic_id: "clinic_solo",
    } as any

    const doctors = await getAvailableAttendingDoctors(mockSession)
    expect(doctors.length).toBeGreaterThanOrEqual(1)
    expect(doctors[0].name).toBe("Dr. Solo Practitioner")
    expect(doctors[0].isPrimary).toBe(true)
  })
})
