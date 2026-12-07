import { useState, useEffect, useRef } from "react"
import { Building2, Upload, AlertCircle, Plus, Stethoscope } from "lucide-react"
import { Button, Field, TextInput, SelectInput } from "../common"

import {
  type DesktopSessionContext,
  type ClinicProfile,
  type DoctorProfile,
  getClinicProfile,
  saveClinicProfile,
  getDoctorProfile,
  saveDoctorProfile,
  getStoredClinicOwnerDoctor,
  saveClinicOwnerDoctor,
} from "../../desktop/desktop-bridge"

export interface SettingsProfileProps {
  title: string
  description?: string
  clinic: boolean
  desktopSession?: DesktopSessionContext | null
  onSave?: (handler: () => Promise<boolean>) => void
  onProfileLoaded?: (profile: ClinicProfile) => void
}

export function SettingsProfile({
  title,
  description,
  clinic,
  desktopSession,
  onSave,
  onProfileLoaded,
}: SettingsProfileProps) {
  const doctorName = desktopSession?.doctor_name || ""
  const doctorInitials = doctorName
    ? doctorName
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .slice(0, 2)
        .join("")
        .toUpperCase()
    : "DR"

  // Clinic profile form state
  const [clinicName, setClinicName] = useState(
    desktopSession?.clinic_id ? `Clinic ${desktopSession.clinic_id}` : "",
  )
  const [clinicSlug, setClinicSlug] = useState("")
  const [clinicPhone, setClinicPhone] = useState("")
  const [address, setAddress] = useState("")
  const [city, setCity] = useState("")
  const [stateVal, setStateVal] = useState("")
  const [postalCode, setPostalCode] = useState("")
  const [countryVal, setCountryVal] = useState("India")
  const [clinicEmail, setClinicEmail] = useState(
    desktopSession?.doctor_email || "",
  )
  const [locationLink, setLocationLink] = useState("")
  const [ownerDoctorName, setOwnerDoctorName] = useState("")

  // Doctor profile form state
  const [docFullName, setDocFullName] = useState(
    desktopSession?.doctor_name || "",
  )
  const [docGender, setDocGender] = useState("Male")
  const [docQualification, setDocQualification] = useState("")
  const [docRegistrationNumber, setDocRegistrationNumber] = useState("")
  const [docMobile, setDocMobile] = useState("")
  const [docEmail, setDocEmail] = useState(desktopSession?.doctor_email || "")

  // Co-Doctors / Consultants state (supports multiple co-doctors, name & qualifications only)
  const [coDoctors, setCoDoctors] = useState<
    Array<{ id: string; name: string; qualification: string }>
  >([])

  const handleAddCoDoctor = () => {
    setCoDoctors((prev) => [
      ...prev,
      {
        id: `codoc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: "",
        qualification: "",
      },
    ])
  }

  const handleUpdateCoDoctor = (
    id: string,
    field: "name" | "qualification",
    value: string,
  ) => {
    setCoDoctors((prev) =>
      prev.map((doc) => (doc.id === id ? { ...doc, [field]: value } : doc)),
    )
  }

  const handleRemoveCoDoctor = (id: string) => {
    setCoDoctors((prev) => prev.filter((doc) => doc.id !== id))
  }

  // File upload state for Doctor Photo & Clinic Logo
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [fileError, setFileError] = useState("")

  const [doctorPhoto, setDoctorPhoto] = useState<string | null>(() => {
    if (typeof window === "undefined" || !window.localStorage) return null
    return (
      (desktopSession?.doctor_id &&
        window.localStorage.getItem(
          `cliniqo_doctor_photo_${desktopSession.doctor_id}`,
        )) ||
      window.localStorage.getItem("cliniqo_doctor_photo") ||
      null
    )
  })

  const [clinicLogo, setClinicLogo] = useState<string | null>(() => {
    if (typeof window === "undefined" || !window.localStorage) return null
    return (
      (desktopSession?.clinic_id &&
        window.localStorage.getItem(
          `cliniqo_clinic_logo_${desktopSession.clinic_id}`,
        )) ||
      window.localStorage.getItem("cliniqo_clinic_logo") ||
      null
    )
  })

  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) return
    if (desktopSession?.doctor_id) {
      const stored = window.localStorage.getItem(
        `cliniqo_doctor_photo_${desktopSession.doctor_id}`,
      )
      if (stored) setDoctorPhoto(stored)
    }
  }, [desktopSession?.doctor_id])

  useEffect(() => {
    if (typeof window === "undefined" || !window.localStorage) return
    if (desktopSession?.clinic_id) {
      const stored = window.localStorage.getItem(
        `cliniqo_clinic_logo_${desktopSession.clinic_id}`,
      )
      if (stored) setClinicLogo(stored)
    }
  }, [desktopSession?.clinic_id])

  const handleFileSelect = (file?: File) => {
    if (!file) return
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setFileError("Upload a PNG or JPG image.")
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setFileError("Image must be smaller than 2 MB.")
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result)
      if (clinic) {
        setClinicLogo(dataUrl)
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.setItem("cliniqo_clinic_logo", dataUrl)
          if (desktopSession?.clinic_id) {
            window.localStorage.setItem(
              `cliniqo_clinic_logo_${desktopSession.clinic_id}`,
              dataUrl,
            )
          }
        }
        if (typeof window !== "undefined") {
          try {
            window.dispatchEvent(
              new CustomEvent("cliniqo:profile-updated", {
                detail: { type: "clinic-logo", logo: dataUrl },
              }),
            )
          } catch {}
        }
      } else {
        setDoctorPhoto(dataUrl)
        if (typeof window !== "undefined" && window.localStorage) {
          window.localStorage.setItem("cliniqo_doctor_photo", dataUrl)
          if (desktopSession?.doctor_id) {
            window.localStorage.setItem(
              `cliniqo_doctor_photo_${desktopSession.doctor_id}`,
              dataUrl,
            )
          }
        }
        if (typeof window !== "undefined") {
          try {
            window.dispatchEvent(
              new CustomEvent("cliniqo:profile-updated", {
                detail: { type: "doctor-photo", photo: dataUrl },
              }),
            )
          } catch {}
        }
      }
      setFileError("")
    }
    reader.onerror = () =>
      setFileError("We couldn’t read that image. Please try another file.")
    reader.readAsDataURL(file)
  }

  const handleRemoveImage = () => {
    if (clinic) {
      setClinicLogo(null)
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem("cliniqo_clinic_logo")
        if (desktopSession?.clinic_id) {
          window.localStorage.removeItem(
            `cliniqo_clinic_logo_${desktopSession.clinic_id}`,
          )
        }
      }
      if (typeof window !== "undefined") {
        try {
          window.dispatchEvent(
            new CustomEvent("cliniqo:profile-updated", {
              detail: { type: "clinic-logo", logo: null },
            }),
          )
        } catch {}
      }
    } else {
      setDoctorPhoto(null)
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem("cliniqo_doctor_photo")
        if (desktopSession?.doctor_id) {
          window.localStorage.removeItem(
            `cliniqo_doctor_photo_${desktopSession.doctor_id}`,
          )
        }
      }
      if (typeof window !== "undefined") {
        try {
          window.dispatchEvent(
            new CustomEvent("cliniqo:profile-updated", {
              detail: { type: "doctor-photo", photo: null },
            }),
          )
        } catch {}
      }
    }
    setFileError("")
  }

  useEffect(() => {
    if (clinic || !desktopSession?.doctor_id) return
    getDoctorProfile(desktopSession.doctor_id).then((profile) => {
      if (profile) {
        if (profile.full_name) setDocFullName(profile.full_name)
        if (profile.gender) setDocGender(profile.gender)
        if (profile.qualification) setDocQualification(profile.qualification)
        if (profile.registration_number)
          setDocRegistrationNumber(profile.registration_number)
        if (profile.phone) setDocMobile(profile.phone)
        if (profile.email) setDocEmail(profile.email)
        if (profile.co_doctors?.length) {
          setCoDoctors(
            profile.co_doctors.map((cd, i) => ({
              id: cd.id || `codoc-${i}-${Date.now()}`,
              name: cd.name || "",
              qualification: cd.qualification || "",
            })),
          )
        } else if (profile.co_doctor_name?.trim()) {
          setCoDoctors([
            {
              id: `codoc-0-${Date.now()}`,
              name: profile.co_doctor_name.trim(),
              qualification: profile.co_doctor_qualification?.trim() || "",
            },
          ])
        } else {
          setCoDoctors([])
        }
      }
    })
  }, [clinic, desktopSession?.doctor_id])

  useEffect(() => {
    if (clinic || !onSave) return
    onSave(async () => {
      if (!desktopSession?.doctor_id) return true
      try {
        const cleanedCoDoctors = coDoctors
          .filter(
            (doc) =>
              doc.name.trim().length > 0 || doc.qualification.trim().length > 0,
          )
          .map((doc) => ({
            name: doc.name.trim(),
            qualification: doc.qualification.trim(),
          }))

        const firstCoDoc = cleanedCoDoctors[0]

        const saved = await saveDoctorProfile({
          doctor_id: desktopSession.doctor_id,
          full_name: docFullName.trim() || desktopSession.doctor_name,
          email: docEmail.trim() || desktopSession.doctor_email,
          phone: docMobile.trim(),
          qualification: docQualification.trim(),
          registration_number: docRegistrationNumber.trim(),
          gender: docGender || "Male",
          co_doctor_name: firstCoDoc?.name || null,
          co_doctor_qualification: firstCoDoc?.qualification || null,
          co_doctor_registration_number: null,
          co_doctors: cleanedCoDoctors.length > 0 ? cleanedCoDoctors : null,
          co_doctors_json:
            cleanedCoDoctors.length > 0
              ? JSON.stringify(cleanedCoDoctors)
              : null,
        })
        if (
          saved &&
          desktopSession.clinic_id &&
          (!desktopSession.role ||
            desktopSession.role.toUpperCase() === "OWNER")
        ) {
          saveClinicOwnerDoctor(desktopSession.clinic_id, {
            doctor_id: saved.doctor_id,
            full_name: saved.full_name,
            qualification: saved.qualification || null,
            registration_number: saved.registration_number || null,
          })
        }
        return saved !== null
      } catch (err) {
        console.error("Failed to save doctor profile:", err)
        return false
      }
    })
  }, [
    clinic,
    onSave,
    desktopSession?.doctor_id,
    desktopSession?.doctor_name,
    desktopSession?.doctor_email,
    docFullName,
    docGender,
    docQualification,
    docRegistrationNumber,
    docMobile,
    docEmail,
    coDoctors,
  ])

  useEffect(() => {
    if (!clinic || !desktopSession?.clinic_id) return
    getClinicProfile(desktopSession.clinic_id).then((profile) => {
      if (profile) {
        if (profile.name) setClinicName(profile.name)
        if (profile.slug) setClinicSlug(profile.slug)
        if (profile.phone) setClinicPhone(profile.phone)
        if (profile.email) setClinicEmail(profile.email)
        if (profile.street) setAddress(profile.street)
        if (profile.city) setCity(profile.city)
        if (profile.state) setStateVal(profile.state)
        if (profile.postal_code) setPostalCode(profile.postal_code)
        if (profile.country) setCountryVal(profile.country)
        if (profile.location_link) setLocationLink(profile.location_link)
        if (profile.owner_doctor_name) {
          setOwnerDoctorName(profile.owner_doctor_name)
        }
        if (onProfileLoaded) onProfileLoaded(profile)
      }
      if (!profile?.owner_doctor_name) {
        const storedOwner = getStoredClinicOwnerDoctor(desktopSession.clinic_id)
        if (storedOwner?.full_name) {
          setOwnerDoctorName(storedOwner.full_name)
        } else if (
          (!desktopSession.role ||
            desktopSession.role.toUpperCase() === "OWNER") &&
          desktopSession.doctor_id
        ) {
          getDoctorProfile(desktopSession.doctor_id).then((doc) => {
            const fallbackName =
              doc?.full_name?.trim() || desktopSession.doctor_name?.trim() || ""
            if (fallbackName) setOwnerDoctorName(fallbackName)
          })
        }
      }
    })
  }, [
    clinic,
    desktopSession?.clinic_id,
    desktopSession?.doctor_id,
    desktopSession?.doctor_name,
    desktopSession?.role,
    onProfileLoaded,
  ])

  useEffect(() => {
    if (!clinic || !onSave) return
    onSave(async () => {
      if (!desktopSession?.clinic_id) return true
      try {
        const saved = await saveClinicProfile({
          clinic_id: desktopSession.clinic_id,
          name:
            clinicName.trim() ||
            (desktopSession?.clinic_id
              ? `Clinic ${desktopSession.clinic_id}`
              : ""),
          slug: clinicSlug.trim(),
          phone: clinicPhone.trim(),
          email: clinicEmail.trim() || desktopSession.doctor_email || "",
          street: address.trim(),
          city: city.trim(),
          state: stateVal.trim(),
          postal_code: postalCode.trim(),
          country: countryVal.trim() || "India",
          location_link: locationLink.trim(),
          owner_doctor_name: ownerDoctorName.trim() || null,
        })
        return saved !== null
      } catch (err) {
        console.error("Failed to save clinic profile:", err)
        return false
      }
    })
  }, [
    clinic,
    onSave,
    desktopSession?.clinic_id,
    desktopSession?.doctor_email,
    clinicName,
    clinicSlug,
    clinicPhone,
    clinicEmail,
    address,
    city,
    stateVal,
    postalCode,
    countryVal,
    locationLink,
    ownerDoctorName,
  ])

  return (
    <section className="settings-section">
      <div className="settings-title">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      <div className="photo-upload">
        <span
          className={clinic ? "clinic-logo-placeholder" : "photo-placeholder"}
        >
          {clinic ? (
            clinicLogo ? (
              <img src={clinicLogo} alt="Clinic logo" />
            ) : (
              <Building2 size={24} />
            )
          ) : doctorPhoto ? (
            <img src={doctorPhoto} alt="Doctor profile" />
          ) : (
            doctorInitials
          )}
        </span>
        <div>
          <strong>{clinic ? "Clinic logo" : "Profile photo"}</strong>
          <p>PNG or JPG, up to 2 MB</p>
        </div>
        <input
          ref={fileInputRef}
          className="sr-only"
          type="file"
          accept="image/png,image/jpeg"
          onChange={(event) => {
            handleFileSelect(event.target.files?.[0])
            event.target.value = ""
          }}
        />
        {(clinic ? clinicLogo : doctorPhoto) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleRemoveImage}
          >
            Remove
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          icon={Upload}
          onClick={() => fileInputRef.current?.click()}
        >
          {(clinic ? clinicLogo : doctorPhoto) ? "Replace" : "Upload"}
        </Button>
      </div>
      {fileError && (
        <div className="photo-upload-error" role="alert">
          <AlertCircle size={15} />
          {fileError}
        </div>
      )}
      <div className="form-grid two">
        {clinic ? (
          <>
            <Field label="Clinic name">
              <TextInput
                value={clinicName}
                onChange={(e) => setClinicName(e.target.value)}
                placeholder="Enter clinic or hospital name"
              />
            </Field>
            <Field label="Clinic phone">
              <TextInput
                value={clinicPhone}
                onChange={(e) => setClinicPhone(e.target.value)}
                placeholder="+91 00000 00000"
              />
            </Field>
            <Field label="Address" className="full">
              <TextInput
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Enter clinic street address"
              />
            </Field>
            <Field label="City">
              <TextInput
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="City"
              />
            </Field>
            <Field label="State">
              <TextInput
                value={stateVal}
                onChange={(e) => setStateVal(e.target.value)}
                placeholder="State"
              />
            </Field>
            <Field label="PIN code">
              <TextInput
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
                placeholder="Postal / PIN code"
              />
            </Field>
            <Field label="Email">
              <TextInput
                value={clinicEmail}
                onChange={(e) => setClinicEmail(e.target.value)}
                placeholder="care@clinic.com"
              />
            </Field>
            <Field label="Location link" className="full">
              <TextInput
                value={locationLink}
                onChange={(e) => setLocationLink(e.target.value)}
                placeholder="Add Google Maps link"
              />
            </Field>
            <Field label="Clinic owner doctor" className="full">
              <TextInput
                value={ownerDoctorName}
                onChange={(e) => setOwnerDoctorName(e.target.value)}
                placeholder="e.g. Dr. Rajesh Sharma"
              />
            </Field>
          </>
        ) : (
          <>
            <Field label="Full name">
              <TextInput
                value={docFullName}
                onChange={(e) => setDocFullName(e.target.value)}
                placeholder="Enter your full name"
              />
            </Field>
            <Field label="Gender">
              <SelectInput
                value={docGender}
                onChange={(e) => setDocGender(e.target.value)}
                style={{ height: "40px" }}
              >
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Non-binary">Non-binary</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </SelectInput>
            </Field>
            <Field label="Qualifications">
              <TextInput
                value={docQualification}
                onChange={(e) => setDocQualification(e.target.value)}
                placeholder="e.g. MBBS, MD"
              />
            </Field>
            <Field label="Registration number">
              <TextInput
                value={docRegistrationNumber}
                onChange={(e) => setDocRegistrationNumber(e.target.value)}
                placeholder="e.g. MMC 2024/01/1234"
              />
            </Field>
            <Field label="Phone">
              <TextInput
                value={docMobile}
                onChange={(e) => setDocMobile(e.target.value)}
                placeholder="+91 00000 00000"
              />
            </Field>
            <Field label="Email">
              <TextInput
                value={docEmail}
                onChange={(e) => setDocEmail(e.target.value)}
                placeholder="doctor@clinic.com"
              />
            </Field>

            {coDoctors.length === 0 ? (
              <div
                className="full"
                style={{
                  marginTop: "8px",
                  paddingTop: "16px",
                  borderTop: "1px solid var(--border-subtle, #e2e8f0)",
                }}
              >
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={Plus}
                  onClick={handleAddCoDoctor}
                >
                  Add Co-Doctor / Consultant
                </Button>
              </div>
            ) : (
              <div
                className="full"
                style={{
                  marginTop: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingTop: "10px",
                    borderTop: "1px solid var(--border-subtle, #e2e8f0)",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      fontSize: "13.5px",
                      fontWeight: 700,
                      color: "var(--color-primary-text, #0f172a)",
                    }}
                  >
                    <Stethoscope size={16} className="text-teal-600" />
                    <span>Co-Doctors / Consultants ({coDoctors.length})</span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={Plus}
                    onClick={handleAddCoDoctor}
                  >
                    Add Another
                  </Button>
                </div>

                {coDoctors.map((doc, idx) => (
                  <div
                    key={doc.id}
                    style={{
                      position: "relative",
                      padding: "16px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-subtle, #e2e8f0)",
                      background: "var(--bg-card-subtle, #f8fafc)",
                    }}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      style={{
                        position: "absolute",
                        top: "8px",
                        right: "10px",
                        color: "#ef4444",
                        fontSize: "12px",
                        zIndex: 1,
                      }}
                      onClick={() => handleRemoveCoDoctor(doc.id)}
                    >
                      Remove
                    </Button>
                    <div className="form-grid two">
                      <Field label="Co-Doctor / Consultant name">
                        <TextInput
                          value={doc.name}
                          onChange={(e) =>
                            handleUpdateCoDoctor(doc.id, "name", e.target.value)
                          }
                          placeholder="e.g. Dr. Jane Smith"
                        />
                      </Field>
                      <Field label="Qualifications">
                        <TextInput
                          value={doc.qualification}
                          onChange={(e) =>
                            handleUpdateCoDoctor(
                              doc.id,
                              "qualification",
                              e.target.value,
                            )
                          }
                          placeholder="e.g. MS, DNB (Surgery)"
                        />
                      </Field>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}

export default SettingsProfile
