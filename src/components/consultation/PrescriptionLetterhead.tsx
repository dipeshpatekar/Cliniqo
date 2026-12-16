import { HeartPulse } from "lucide-react"
import type {
  ClinicProfile,
  DesktopSessionContext,
  DoctorProfile,
} from "../../desktop/desktop-bridge"
import { cn } from "../../utils/cn"
import { formatDoctorDisplayName } from "../patients/ipdHelpers"

export interface PrescriptionLetterheadProps {
  bannerVisible: boolean
  showDoctorName?: boolean
  bannerImage: { src: string; name: string } | null
  showClinicLogo: boolean
  showClinicEmail: boolean
  clinicLogo: string | null
  clinicProfile: ClinicProfile | null
  doctorProfile: DoctorProfile | null
  desktopSession?: DesktopSessionContext | null
  doctorNameOverride?: string | null
  doctorQualificationOverride?: string | null
  doctorRegistrationOverride?: string | null
  coDoctorNameOverride?: string | null
  coDoctorQualificationOverride?: string | null
  coDoctorRegistrationOverride?: string | null
  coDoctorsOverride?: Array<{ name: string; qualification?: string }> | null
  formatDoctorPrefix?: boolean
  uppercaseDoctorName?: boolean
  collapseHiddenElements?: boolean
}

export function PrescriptionLetterhead({
  bannerVisible,
  showDoctorName = true,
  bannerImage,
  showClinicLogo,
  showClinicEmail,
  clinicLogo,
  clinicProfile,
  doctorProfile,
  desktopSession,
  doctorNameOverride,
  doctorQualificationOverride,
  doctorRegistrationOverride,
  coDoctorNameOverride,
  coDoctorQualificationOverride,
  coDoctorRegistrationOverride,
  coDoctorsOverride,
  formatDoctorPrefix = false,
  uppercaseDoctorName = false,
  collapseHiddenElements = false,
}: PrescriptionLetterheadProps) {
  const explicitDoctorName =
    doctorNameOverride?.trim() ||
    doctorProfile?.full_name?.trim() ||
    desktopSession?.doctor_name?.trim() ||
    ""
  const rawDoctorName = explicitDoctorName || "Doctor"
  const prefixedDoctorName =
    formatDoctorPrefix && explicitDoctorName
      ? formatDoctorDisplayName(rawDoctorName)
      : rawDoctorName
  const displayedDoctorName = uppercaseDoctorName
    ? prefixedDoctorName.toUpperCase()
    : prefixedDoctorName
  const displayedQualification =
    doctorQualificationOverride?.trim() ||
    doctorProfile?.qualification ||
    "Registered Medical Practitioner"
  const displayedRegistration =
    doctorRegistrationOverride?.trim() ||
    doctorProfile?.registration_number ||
    ""

  if (collapseHiddenElements && !bannerVisible) {
    return null
  }

  return (
    <div
      className={cn(
        "rx-banner-slot",
        collapseHiddenElements && !bannerImage && "dsc-banner-slot-auto",
        !bannerVisible && "rx-content-hidden",
      )}
    >
      {bannerImage ? (
        <div className="rx-custom-banner">
          <img src={bannerImage.src} alt="Clinic prescription banner" />
        </div>
      ) : (
        <header className="rx-header">
          <div className="rx-clinic">
            {(!collapseHiddenElements || showClinicLogo) && (
              <span
                className={cn(
                  "rx-logo",
                  !showClinicLogo && "rx-content-hidden",
                )}
              >
                {clinicLogo ? (
                  <img
                    src={clinicLogo}
                    alt="Clinic logo"
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "contain",
                      borderRadius: "4px",
                    }}
                  />
                ) : (
                  <HeartPulse size={24} />
                )}
              </span>
            )}
            <div>
              <h2>
                {clinicProfile?.name ||
                  (desktopSession?.clinic_id
                    ? `Clinic ${desktopSession.clinic_id}`
                    : "Medical Clinic")}
              </h2>
              <p>
                {[
                  clinicProfile?.street,
                  clinicProfile?.city,
                  clinicProfile?.state,
                  clinicProfile?.postal_code,
                ]
                  .filter(Boolean)
                  .join(", ") ||
                  (desktopSession?.clinic_id
                    ? "Registered Healthcare Facility"
                    : "Local Clinic Workspace")}
              </p>
              {clinicProfile?.phone && (
                <p
                  style={{
                    fontSize: "12px",
                    color: "#0f172a",
                  }}
                >
                  Phone: {clinicProfile.phone}
                </p>
              )}
              {(clinicProfile?.email || desktopSession?.doctor_email) &&
                (!collapseHiddenElements || showClinicEmail) && (
                  <p>
                    <span
                      className={cn(
                        !showClinicEmail && "rx-content-hidden",
                      )}
                    >
                      Email: {clinicProfile?.email || desktopSession?.doctor_email}
                    </span>
                  </p>
                )}
            </div>
          </div>
          <div className="rx-doctor">
            {showDoctorName && <strong>{displayedDoctorName}</strong>}
            <span>{displayedQualification}</span>
            {displayedRegistration && (
              <span>Reg. No: {displayedRegistration}</span>
            )}
            {doctorProfile?.phone && <span>Phone: {doctorProfile.phone}</span>}
          </div>
        </header>
      )}
    </div>
  )
}

export default PrescriptionLetterhead
