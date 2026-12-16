import { ReceiptIndianRupee, ExternalLink } from "lucide-react"
import type { Page, BillLayoutPreferences } from "../../types"
import { cn } from "../../utils/cn"
import { Button } from "../common"

export interface BillLayoutSettingsProps {
  go: (page: Page) => void
  layout: BillLayoutPreferences
  onChange: (layout: BillLayoutPreferences) => void
  bannerImage: { src: string; name: string } | null
  signatureImage: { src: string; name: string } | null
}

export function BillLayoutSettings({
  go,
  layout,
  onChange,
  bannerImage,
  signatureImage,
}: BillLayoutSettingsProps) {
  const update = (key: keyof BillLayoutPreferences, visible: boolean) =>
    onChange({ ...layout, [key]: visible })

  return (
    <section className="settings-section">
      <div className="settings-title">
        <h2>Bill layout</h2>
      </div>
      <div
        className="settings-toggle-list"
        role="group"
        aria-label="Bill layout visibility"
      >
        {(
          [
            { key: "showBanner", label: "Show bill banner" },
            { key: "showDoctorName", label: "Show doctor name on banner" },
            { key: "showClinicLogo", label: "Show clinic logo" },
            { key: "showClinicEmail", label: "Show clinic email" },
            { key: "showSignature", label: "Show doctor’s signature" },
            { key: "showPaymentNote", label: "Show payment note" },
          ] as { key: keyof BillLayoutPreferences; label: string }[]
        ).map(({ key, label }) => {
          const enabled =
            key === "showDoctorName"
              ? layout.showDoctorName !== false
              : Boolean(layout[key])
          return (
            <button
              key={key}
              type="button"
              className="settings-toggle-row"
              role="switch"
              aria-checked={enabled}
              aria-label={`Toggle ${label}`}
              onClick={() => update(key, !enabled)}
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

      <div className="top-spacing-control">
        <div className="top-spacing-header">
          <div>
            <strong>Top page spacing</strong>
          </div>
          <div className="top-spacing-badge">
            <span>{layout.topSpacingMm || 0} mm</span>
            {(layout.topSpacingMm || 0) > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange({ ...layout, topSpacingMm: 0 })}
              >
                Reset to default
              </Button>
            )}
          </div>
        </div>
        <div className="top-spacing-slider-row">
          <span className="slider-bound">0 mm</span>
          <input
            type="range"
            min={0}
            max={60}
            step={1}
            value={layout.topSpacingMm || 0}
            onChange={(e) =>
              onChange({ ...layout, topSpacingMm: Number(e.target.value) })
            }
            className="top-spacing-slider"
            aria-label="Bill top page spacing in millimeters"
          />
          <span className="slider-bound">60 mm</span>
        </div>
      </div>

      <div className="info-callout">
        <ReceiptIndianRupee size={17} />
        <p>
          Bill layout uses the{" "}
          {bannerImage ? "custom clinic banner" : "default clinic banner"} and{" "}
          {signatureImage
            ? "uploaded doctor’s signature"
            : "standard signature footer"}{" "}
          configured in Prescription layout. Hidden items keep their space, so
          the bill structure does not shift.
        </p>
      </div>
      <div className="layout-preview">
        <ReceiptIndianRupee size={28} />
        <div>
          <strong>A4 patient bill</strong>
          <p>
            {layout.showBanner ? "Clinic banner" : "Banner hidden"} · Itemized
            charges ·{" "}
            {layout.showSignature ? "Signature footer" : "Signature hidden"}
          </p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          icon={ExternalLink}
          onClick={() => go("bill-preview")}
        >
          Preview sample
        </Button>
      </div>
    </section>
  )
}

export default BillLayoutSettings
