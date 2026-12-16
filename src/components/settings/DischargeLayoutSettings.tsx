import { useEffect, useRef, useState } from "react"
import {
  AlertCircle,
  ClipboardList,
  ExternalLink,
  ImageIcon,
  PencilLine,
  Upload,
} from "lucide-react"
import {
  loadDischargeLayoutPreferences,
  saveDischargeLayoutPreferences,
  type DischargeLayoutPreferences,
  type Page,
} from "../../types"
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
  layout?: DischargeLayoutPreferences
  onLayoutChange?: (patch: Partial<DischargeLayoutPreferences>) => void
}

export function DischargeLayoutSettings({
  go,
  clinicId,
  layout,
  onLayoutChange,
}: DischargeLayoutSettingsProps) {
  const [config, setConfig] = useState<DischargeClinicConfig>(() =>
    loadDischargeClinicConfig(clinicId),
  )
  const [localLayout, setLocalLayout] = useState<DischargeLayoutPreferences>(() =>
    loadDischargeLayoutPreferences(clinicId || undefined),
  )
  const bannerInputRef = useRef<HTMLInputElement | null>(null)
  const signatureInputRef = useRef<HTMLInputElement | null>(null)
  const [uploadError, setUploadError] = useState("")
  const [signatureError, setSignatureError] = useState("")

  useEffect(() => {
    setConfig(loadDischargeClinicConfig(clinicId))
    setLocalLayout(loadDischargeLayoutPreferences(clinicId || undefined))
  }, [clinicId])

  const activeLayout = layout ?? localLayout

  const updateConfig = (patch: Partial<DischargeClinicConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch }
      saveDischargeClinicConfig(clinicId, next)
      return next
    })
  }

  const updateLayout = (patch: Partial<DischargeLayoutPreferences>) => {
    if (onLayoutChange) {
      onLayoutChange(patch)
    }
    setLocalLayout((prev) => {
      const next = { ...(layout ?? prev), ...patch }
      if (!onLayoutChange) {
        saveDischargeLayoutPreferences(next, clinicId || undefined)
      }
      return next
    })
  }

  const uploadBanner = (file?: File) => {
    if (!file) return
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setUploadError("Upload a PNG or JPG image.")
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setUploadError("Banner image must be smaller than 5 MB.")
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      updateLayout({
        bannerImage: { src: String(reader.result), name: file.name },
        bannerVisible: true,
      })
      setUploadError("")
    }
    reader.onerror = () =>
      setUploadError("We couldn’t read that image. Please try another file.")
    reader.readAsDataURL(file)
  }

  const uploadSignature = (file?: File) => {
    if (!file) return
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setSignatureError("Upload a PNG or JPG image.")
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setSignatureError("Signature image must be smaller than 2 MB.")
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      updateLayout({
        signatureImage: { src: String(reader.result), name: file.name },
      })
      setSignatureError("")
    }
    reader.onerror = () =>
      setSignatureError("We couldn’t read that image. Please try another file.")
    reader.readAsDataURL(file)
  }

  return (
    <section className="settings-section">
      <div className="settings-title">
        <h2>Discharge Card</h2>
      </div>

      <div
        className="settings-toggle-list"
        role="group"
        aria-label="Discharge card visibility"
        style={{ marginBottom: "20px" }}
      >
        {(
          [
            {
              key: "bannerVisible",
              label: "Show discharge card banner",
              enabled: activeLayout.bannerVisible,
              onToggle: () =>
                updateLayout({ bannerVisible: !activeLayout.bannerVisible }),
            },
            {
              key: "showDoctorName",
              label: "Show doctor name on banner",
              enabled: activeLayout.showDoctorName !== false,
              onToggle: () =>
                updateLayout({ showDoctorName: activeLayout.showDoctorName === false }),
            },
            {
              key: "showBannerOnSubsequentPages",
              label: "Show banner on subsequent pages",
              enabled: Boolean(activeLayout.showBannerOnSubsequentPages),
              onToggle: () =>
                updateLayout({
                  showBannerOnSubsequentPages:
                    !activeLayout.showBannerOnSubsequentPages,
                }),
            },
            {
              key: "showClinicLogo",
              label: "Show clinic logo",
              enabled: activeLayout.showClinicLogo,
              onToggle: () =>
                updateLayout({ showClinicLogo: !activeLayout.showClinicLogo }),
            },
            {
              key: "showClinicEmail",
              label: "Show clinic email",
              enabled: activeLayout.showClinicEmail,
              onToggle: () =>
                updateLayout({
                  showClinicEmail: !activeLayout.showClinicEmail,
                }),
            },
            {
              key: "showAllergyWarning",
              label: "Include allergy warning",
              enabled: activeLayout.showAllergyWarning,
              onToggle: () =>
                updateLayout({
                  showAllergyWarning: !activeLayout.showAllergyWarning,
                }),
            },
            {
              key: "showEmergencyContact",
              label: "Emergency Contact Number",
              enabled: Boolean(config.showEmergencyContact),
              onToggle: () =>
                updateConfig({
                  showEmergencyContact: !Boolean(config.showEmergencyContact),
                }),
            },
            {
              key: "showEmergencyWarning",
              label: "Emergency Warning Message",
              enabled: Boolean(config.showEmergencyWarning),
              onToggle: () =>
                updateConfig({
                  showEmergencyWarning: !Boolean(config.showEmergencyWarning),
                }),
            },
          ]
        ).map(({ key, label, enabled, onToggle }) => (
          <button
            key={key}
            type="button"
            className="settings-toggle-row"
            role="switch"
            aria-checked={enabled}
            aria-label={`Toggle ${label}`}
            onClick={onToggle}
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
        ))}
      </div>

      <h3 className="subsection-title">Custom banner image</h3>
      <div
        className={cn(
          "banner-upload-card",
          !activeLayout.bannerVisible && "banner-muted",
        )}
      >
        <div className="banner-thumbnail">
          {activeLayout.bannerImage ? (
            <img src={activeLayout.bannerImage.src} alt="" />
          ) : (
            <ImageIcon size={24} />
          )}
        </div>
        <div className="banner-upload-copy">
          <strong>
            {activeLayout.bannerImage
              ? activeLayout.bannerImage.name
              : "Use your own discharge banner"}
          </strong>
          <p>
            {activeLayout.bannerImage
              ? "Custom banner will replace the default clinic header."
              : "PNG or JPG · Recommended 1600 × 300 px · Up to 5 MB"}
          </p>
        </div>
        <input
          ref={bannerInputRef}
          className="sr-only"
          type="file"
          accept="image/png,image/jpeg"
          onChange={(event) => {
            uploadBanner(event.target.files?.[0])
            event.target.value = ""
          }}
        />
        {activeLayout.bannerImage && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => updateLayout({ bannerImage: null })}
          >
            Remove
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          icon={Upload}
          onClick={() => bannerInputRef.current?.click()}
        >
          {activeLayout.bannerImage ? "Replace" : "Upload banner"}
        </Button>
      </div>
      {uploadError && (
        <div className="banner-upload-error" role="alert">
          <AlertCircle size={15} />
          {uploadError}
        </div>
      )}
      {!activeLayout.bannerVisible && (
        <p className="banner-hidden-note">
          <AlertCircle size={14} /> Banner is hidden. Uploads are saved and will
          appear when you turn it back on.
        </p>
      )}

      <h3 className="subsection-title">Doctor’s signature</h3>
      <div className="banner-upload-card">
        <div className="signature-thumbnail">
          {activeLayout.signatureImage ? (
            <img src={activeLayout.signatureImage.src} alt="" />
          ) : (
            <PencilLine size={24} />
          )}
        </div>
        <div className="banner-upload-copy">
          <strong>
            {activeLayout.signatureImage
              ? activeLayout.signatureImage.name
              : "Upload doctor’s signature"}
          </strong>
          <p>
            {activeLayout.signatureImage
              ? "Signature will appear above the doctor’s name."
              : "Transparent PNG recommended · JPG supported · Up to 2 MB"}
          </p>
        </div>
        <input
          ref={signatureInputRef}
          className="sr-only"
          type="file"
          accept="image/png,image/jpeg"
          onChange={(event) => {
            uploadSignature(event.target.files?.[0])
            event.target.value = ""
          }}
        />
        {activeLayout.signatureImage && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => updateLayout({ signatureImage: null })}
          >
            Remove
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          icon={Upload}
          onClick={() => signatureInputRef.current?.click()}
        >
          {activeLayout.signatureImage ? "Replace" : "Upload signature"}
        </Button>
      </div>
      {signatureError && (
        <div className="banner-upload-error" role="alert">
          <AlertCircle size={15} />
          {signatureError}
        </div>
      )}

      <div className="top-spacing-control">
        <div className="top-spacing-header">
          <div>
            <strong>Top page spacing</strong>
          </div>
          <div className="top-spacing-badge">
            <span>{activeLayout.topSpacingMm} mm</span>
            {activeLayout.topSpacingMm > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => updateLayout({ topSpacingMm: 0 })}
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
            value={activeLayout.topSpacingMm}
            onChange={(e) =>
              updateLayout({ topSpacingMm: Number(e.target.value) })
            }
            className="top-spacing-slider"
            aria-label="Discharge card top page spacing in millimeters"
          />
          <span className="slider-bound">60 mm</span>
        </div>
      </div>

      <div className="form-grid two" style={{ marginTop: "20px", marginBottom: "18px" }}>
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
