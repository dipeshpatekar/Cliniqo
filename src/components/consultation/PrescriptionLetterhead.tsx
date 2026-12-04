import { useMemo } from "react"
import { HeartPulse } from "lucide-react"
import type {
  ClinicProfile,
  DesktopSessionContext,
  DoctorProfile,
  CoDoctorEntry,
} from "../../desktop/desktop-bridge"
import { cn } from "../../utils/cn"
import { formatDoctorDisplayName } from "../patients/ipdHelpers"

export interface PrescriptionLetterheadProps {
  bannerVisible: boolean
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
  collapseHiddenElements?: boolean
}

export function PrescriptionLetterhead({
  bannerVisible,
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
  collapseHiddenElements = false,
}: PrescriptionLetterheadProps) {
  const rawDoctorName =
    doctorNameOverride?.trim() ||
    doctorProfile?.full_name ||
    desktopSession?.doctor_name ||
    "Doctor"
  const displayedDoctorName = formatDoctorPrefix
    ? formatDoctorDisplayName(rawDoctorName)
    : rawDoctorName
  const displayedQualification =
    doctorQualificationOverride?.trim() ||
    doctorProfile?.qualification ||
    "Registered Medical Practitioner"
  const displayedRegistration =
    doctorRegistrationOverride?.trim() ||
    doctorProfile?.registration_number ||
    ""

  const coDoctorsList: Array<{ name: string; qualification?: string }> = useMemo(() => {
    if (coDoctorsOverride?.length) {
      return coDoctorsOverride.filter((d) => d.name?.trim())
    }
    if (doctorProfile?.co_doctors?.length) {
      return doctorProfile.co_doctors.filter((d) => d.name?.trim())
    }
    const legacyName =
      coDoctorNameOverride?.trim() || doctorProfile?.co_doctor_name?.trim() || ""
    if (legacyName) {
      return [
        {
          name: legacyName,
          qualification:
            coDoctorQualificationOverride?.trim() ||
            doctorProfile?.co_doctor_qualification?.trim() ||
            "",
        },
      ]
    }
    return []
  }, [
    coDoctorsOverride,
    doctorProfile?.co_doctors,
    doctorProfile?.co_doctor_name,
    doctorProfile?.co_doctor_qualification,
    coDoctorNameOverride,
    coDoctorQualificationOverride,
  ])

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
                  Mob: {clinicProfile.phone}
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
            <strong>{displayedDoctorName}</strong>
            <span>{displayedQualification}</span>
            {displayedRegistration && (
              <span>Reg. No: {displayedRegistration}</span>
            )}
            {doctorProfile?.phone && <span>Ph: {doctorProfile.phone}</span>}

            {coDoctorsList.map((cd, idx) => {
              const name = formatDoctorPrefix
                ? formatDoctorDisplayName(cd.name)
                : cd.name
              return (
                <div key={idx} className="rx-co-doctor">
                  <strong>{name}</strong>
                  {cd.qualification && <span>{cd.qualification}</span>}
                </div>
              )
            })}
          </div>
        </header>
      )}
    </div>
  )
}

export default PrescriptionLetterhead
