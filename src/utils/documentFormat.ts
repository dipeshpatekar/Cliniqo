/**
 * Formats patient-identifying text (name, address, age/gender label) in uppercase
 * at the document presentation layer without mutating stored patient records.
 */
export function formatDocumentPatientText(value?: string | null): string {
  const trimmed = (value || "").trim()
  return trimmed ? trimmed.toUpperCase() : ""
}
