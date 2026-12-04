import { formatMedicineDose } from "../../types"
import { cn } from "../../utils/cn"

export interface PrintableMedicineRow {
  id?: string | number
  formulation?: string | null
  name?: string | null
  strength?: string | null
  dose?: string | null
  frequency?: string | null
  route?: string | null
  food?: string | null
  directions?: string | null
  duration?: string | null
}

export interface PrescriptionMedicinesTableProps {
  medicines: PrintableMedicineRow[]
  showRxSymbol?: boolean
  itemsError?: string | null
  emptyTitle?: string
  emptySubtitle?: string
  compact?: boolean
}

export function PrescriptionMedicinesTable({
  medicines,
  showRxSymbol = true,
  itemsError = null,
  emptyTitle = "No medicines added.",
  emptySubtitle = "Medicine fields remain blank until entered by the doctor.",
  compact = false,
}: PrescriptionMedicinesTableProps) {
  return (
    <section
      className={cn(
        "rx-medicines",
        medicines.length > 0 && "has-data",
        compact && "rx-medicines-compact",
      )}
    >
      {showRxSymbol && <div className="rx-symbol">℞</div>}
      <table>
        <thead>
          <tr>
            <th style={{ width: "42px" }}>SR.</th>
            <th>MEDICINE</th>
            <th>DOSE &amp; FREQUENCY</th>
            <th>INSTRUCTIONS</th>
            <th>DURATION</th>
          </tr>
        </thead>
        <tbody>
          {itemsError ? (
            <tr>
              <td colSpan={5}>
                <div
                  className="rx-empty"
                  style={{
                    border: "1px dashed var(--danger, #ef4444)",
                    backgroundColor: "#fef2f2",
                    color: "#991b1b",
                    padding: "16px",
                    borderRadius: "8px",
                  }}
                >
                  <strong
                    style={{
                      display: "block",
                      color: "#b91c1c",
                      marginBottom: "4px",
                    }}
                  >
                    Unable to load medicines
                  </strong>
                  <span style={{ color: "#7f1d1d" }}>{itemsError}</span>
                </div>
              </td>
            </tr>
          ) : medicines.length > 0 ? (
            medicines.map((medicine, medIndex) => {
              const doseLabel = medicine.dose?.trim()
                ? formatMedicineDose(
                    medicine.dose.trim(),
                    medicine.formulation || "",
                  )
                : ""
              const doseFreqParts = [
                doseLabel,
                medicine.frequency?.trim(),
                medicine.route?.trim(),
              ].filter(Boolean)
              const instructionParts = [
                medicine.food?.trim(),
                medicine.directions?.trim(),
              ].filter(Boolean)

              return (
                <tr key={medicine.id ?? medIndex}>
                  <td>{medIndex + 1})</td>
                  <td>
                    <strong className="rx-med-name">
                      {medicine.formulation
                        ? `${medicine.formulation} · `
                        : ""}
                      {medicine.name || "Unnamed medicine"}
                    </strong>
                    {medicine.strength && (
                      <span className="rx-med-strength">
                        {medicine.strength}
                      </span>
                    )}
                  </td>
                  <td>{doseFreqParts.join(" · ") || "—"}</td>
                  <td>{instructionParts.join(" · ") || "—"}</td>
                  <td>{medicine.duration?.trim() || "—"}</td>
                </tr>
              )
            })
          ) : (
            <tr>
              <td colSpan={5}>
                <div className="rx-empty">
                  <strong>{emptyTitle}</strong>
                  <span>{emptySubtitle}</span>
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  )
}

export default PrescriptionMedicinesTable
