import { useEffect, useState } from "react"
import { ClipboardList, ExternalLink } from "lucide-react"
import type { Page } from "../../types"
import { cn } from "../../utils/cn"
import { Button, Field, TextArea, TextInput } from "../common"
import {
  loadDischargeClinicConfig,
  saveDischargeClinicConfig,
  type DischargeClinicConfig,
} from "../patients/ipdHelpers"

export interface DischargeLayoutSettingsProps {
  go: (page: Page) => void
  clinicId?: string | null
}

export function DischargeLayoutSettings({
  go,
  clinicId,
}: DischargeLayoutSettingsProps) {
  const [config, setConfig] = useState<DischargeClinicConfig>(() =>
    loadDischargeClinicConfig(clinicId),
  )

  useEffect(() => {
    setConfig(loadDischargeClinicConfig(clinicId))
  }, [clinicId])

  const updateConfig = (patch: Partial<DischargeClinicConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch }
      saveDischargeClinicConfig(clinicId, next)
      return next
    })
  }

  return (
    <section className="settings-section">
      <div className="settings-title">
        <h2>Discharge Card</h2>
      </div>

      <div
        className="settings-toggle-list"
        role="group"
        aria-label="Discharge card printed visibility"
        style={{ marginBottom: "20px" }}
      >
        {(
          [
            {
              key: "showEmergencyContact",
              label: "Emergency Contact Number",
            },
            {
              key: "showEmergencyWarning",
              label: "Emergency Warning Message",
            },
          ] as {
            key: "showEmergencyContact" | "showEmergencyWarning"
            label: string
          }[]
        ).map(({ key, label }) => {
          const enabled = Boolean(config[key])
          return (
            <button
              key={key}
              type="button"
              className="settings-toggle-row"
              role="switch"
              aria-checked={enabled}
              aria-label={`Toggle ${label}`}
              onClick={() => updateConfig({ [key]: !enabled })}
            >
              <div className="settings-toggle-info">
                <span className="settings-toggle-label">{label}</span>
              </div>
              <div className="settings-toggle-control">
                <span className={cn("settings-toggle-state", enabled && "on")}>
                  {enabled ? "SHOW" : "HIDE"}
                </span>
                <span
                  className={cn("toggle-switch", enabled && "active")}
                  aria-hidden="true"
                >
                  <span />
                </span>
              </div>
            </button>
          )
        })}
      </div>

      <div className="form-grid two" style={{ marginBottom: "18px" }}>
        <Field label="Emergency Contact Number">
          <TextInput
            value={config.emergencyContactNumber}
            onChange={(e) =>
              updateConfig({ emergencyContactNumber: e.target.value })
            }
            placeholder="e.g. +91 91460 62047"
          />
        </Field>
        <Field label="Emergency Warning Message" className="full">
          <TextArea
            rows={2}
            value={config.emergencyWarningMessage}
            onChange={(e) =>
              updateConfig({ emergencyWarningMessage: e.target.value })
            }
            placeholder="If you experience any warning symptoms, contact the hospital emergency desk immediately."
          />
        </Field>
      </div>

      <div className="layout-preview">
        <ClipboardList size={28} />
        <div>
          <strong>A4 discharge card</strong>
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon={ExternalLink}
          onClick={() => go("discharge-preview")}
        >
          Preview Discharge Card
        </Button>
      </div>
    </section>
  )
}

export default DischargeLayoutSettings
