/**
 * Formats patient-identifying text (name, address, age/gender label) in uppercase
 * at the document presentation layer without mutating stored patient records.
 */
export function formatDocumentPatientText(value?: string | null): string {
  const trimmed = (value || "").trim()
  return trimmed ? trimmed.toUpperCase() : ""
}
import { formatPatientAgeGender } from "../types"
export function formatAvailablePatientAgeGender(
  age?: number | null,
  gender?: string | null,
  ageUnit: "yrs" | "years" = "yrs",
  ageMonths?: number | null,
): string {
  return formatPatientAgeGender(age, gender, ageUnit, ageMonths)
    .replace(/^—\s*·\s*—$/, "")
    .replace(/^—\s*·\s*/, "")
    .replace(/\s*·\s*—$/, "")
}
