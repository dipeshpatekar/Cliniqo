import { useEffect, useMemo, useRef, useState } from "react"
import { AlertCircle, Pill, Plus, Trash2 } from "lucide-react"
import type {
  CatalogueItem,
  ClinicalLibrary,
  ClinicalMedicineDefinition,
  Medicine,
} from "../../types"
import {
  defaultClinicalLibrary,
  emptyMedicine,
  FORMULATION_LETTER_MAP,
  FORMULATION_SHORTCUTS,
  getDoseConfig,
  topicalFormulations,
} from "../../types"
import { isMedicineEmpty, validateMedicineFormulation } from "../../utils/billing"
import { FREQUENCY_NUMERIC_MAP } from "../../utils/keyboardShortcuts"
import {
  getCatalogueStrengths,
  getCatalogueSyncStatus,
  getLocalFormulary,
  isTauriDesktop,
  mapStockUnitToFormulation,
  searchCatalogue,
  type CatalogueSyncStatus,
  type DesktopSessionContext,
  type LocalFormularyItemRecord,
} from "../../desktop/desktop-bridge"
import {
  Button,
  Field,
  IconButton,
  SearchableOptionSelect,
  SelectInput,
  TextInput,
  type SearchOptionItem,
} from "../common"

export interface MedicineListEditorProps {
  medicines: Medicine[]
  onChange: (medicines: Medicine[]) => void
  clinicalLibrary?: ClinicalLibrary
  desktopSession?: DesktopSessionContext | null
  showValidationErrors?: boolean
  idPrefix?: string
  addButtonLabel?: string
  emptyText?: string
  addButtonPlacement?: "bottom-center" | "top-left"
  addButtonVariant?: "secondary" | "primary"
  showBottomAddButton?: boolean
  bottomAddButtonVariant?: "secondary" | "primary"
}

export function MedicineListEditor({
  medicines,
  onChange,
  clinicalLibrary = defaultClinicalLibrary,
  desktopSession,
  showValidationErrors = false,
  idPrefix = "med",
  addButtonLabel = "Add medicine",
  emptyText = "No medicines added",
  addButtonPlacement = "bottom-center",
  addButtonVariant = "secondary",
  showBottomAddButton = false,
  bottomAddButtonVariant,
}: MedicineListEditorProps) {
  const effectiveLibrary = clinicalLibrary || defaultClinicalLibrary
  const [localFormulary, setLocalFormulary] = useState<LocalFormularyItemRecord[]>([])
  const [catalogueSuggestions, setCatalogueSuggestions] = useState<
    Record<number, CatalogueItem[]>
  >({})
  const [catalogueStrengthsMap, setCatalogueStrengthsMap] = useState<
    Record<number, string[]>
  >({})
  const [catalogueSyncStatus, setCatalogueSyncStatus] =
    useState<CatalogueSyncStatus | null>(null)
  const searchDebounceTimers = useRef<
    Record<number, ReturnType<typeof setTimeout>>
  >({})

  useEffect(() => {
    let mounted = true
    if (isTauriDesktop() && desktopSession?.clinic_id) {
      getLocalFormulary(desktopSession.clinic_id)
        .then((items) => {
          if (mounted) setLocalFormulary(items)
        })
        .catch(() => {})
    }
    return () => {
      mounted = false
    }
  }, [desktopSession?.clinic_id])

  useEffect(() => {
    let mounted = true
    if (isTauriDesktop()) {
      getCatalogueSyncStatus()
        .then((st) => {
          if (mounted) setCatalogueSyncStatus(st)
        })
        .catch(() => {})
    }
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    return () => {
      Object.values(searchDebounceTimers.current).forEach((t) => clearTimeout(t))
    }
  }, [])

  const mergedDefinitions: ClinicalMedicineDefinition[] = useMemo(() => {
    const list = [...(effectiveLibrary?.MedicineDefinitions || [])]
    for (const item of localFormulary) {
      if (
        !list.some(
          (existing) =>
            existing.name.toLowerCase() === item.name.toLowerCase() &&
            existing.formulation === item.formulation,
        )
      ) {
        list.push({
          id: item.id,
          name: item.name,
          formulation: item.formulation,
          strength: item.strength || "",
          activeIngredient: item.active_ingredient || undefined,
          defaultDosage: item.default_dosage || undefined,
          defaultRoute: item.default_route || undefined,
          defaultFrequency: item.default_frequency || undefined,
          defaultDuration: item.default_duration || undefined,
          defaultInstructions: item.default_instructions || undefined,
        })
      }
    }
    return list
  }, [effectiveLibrary?.MedicineDefinitions, localFormulary])

  const updateMedicine = (id: number, key: keyof Medicine, value: string) => {
    onChange(
      medicines.map((row) => (row.id === id ? { ...row, [key]: value } : row)),
    )
  }

  const handleFormulationChange = (medicineId: number, newFormulation: string) => {
    setCatalogueSuggestions((prev) => ({ ...prev, [medicineId]: [] }))
    setCatalogueStrengthsMap((prev) => ({ ...prev, [medicineId]: [] }))

    const isNewInjection = newFormulation === "Injection"
    const isNewTopical = topicalFormulations.has(newFormulation)

    onChange(
      medicines.map((row) => {
        if (row.id !== medicineId) return row
        return {
          id: row.id,
          formulation: newFormulation,
          name: "",
          strength: "",
          dose: "",
          frequency: row.frequency,
          duration: row.duration,
          food: row.food,
          route: isNewInjection ? row.route : "",
          directions: isNewTopical ? row.directions : "",
          activeIngredient: "",
          sourceIdentifier: undefined,
          sourceProvenance: undefined,
          isCombination: undefined,
          isStrengthVerified: undefined,
          isCustom: undefined,
          brandName: undefined,
          genericName: undefined,
          productName: undefined,
          releaseType: undefined,
          manufacturer: undefined,
        }
      }),
    )

    if (newFormulation) {
      window.setTimeout(() => {
        const medInput = document.getElementById(`${idPrefix}-medicine-${medicineId}`)
        medInput?.focus()
      }, 50)
    }
  }

  const handleMedicineSearch = (
    medicineId: number,
    query: string,
    formulation?: string,
  ) => {
    onChange(
      medicines.map((row) =>
        row.id === medicineId
          ? {
              ...row,
              name: query,
              sourceIdentifier: undefined,
              sourceProvenance: undefined,
              isCombination: undefined,
              isStrengthVerified: undefined,
              isCustom: true,
            }
          : row,
      ),
    )

    const trimmed = query.trim()
    if (!trimmed) {
      setCatalogueSuggestions((prev) => ({ ...prev, [medicineId]: [] }))
      setCatalogueStrengthsMap((prev) => ({ ...prev, [medicineId]: [] }))
      return
    }

    if (searchDebounceTimers.current[medicineId]) {
      clearTimeout(searchDebounceTimers.current[medicineId])
    }

    searchDebounceTimers.current[medicineId] = setTimeout(() => {
      searchCatalogue(trimmed, undefined, 20, formulation)
        .then((res) => {
          setCatalogueSuggestions((prev) => ({
            ...prev,
            [medicineId]: res.items || [],
          }))
        })
        .catch(() => {})

      getCatalogueStrengths(trimmed, undefined, formulation)
        .then((res) => {
          setCatalogueStrengthsMap((prev) => ({
            ...prev,
            [medicineId]: res.strengths || [],
          }))
          if (res.strengths && res.strengths.length === 1) {
            updateMedicine(medicineId, "strength", res.strengths[0])
          }
        })
        .catch(() => {})
    }, 100)
  }

  const handleSelectMedicineOption = (
    medicineId: number,
    option: SearchOptionItem,
    formulation?: string,
  ) => {
    const catItem = option.meta as CatalogueItem | undefined

    if (catItem) {
      const isStock = catItem.sourceProvenance === "LOCAL_INVENTORY"
      const cleanName = catItem.productName || catItem.brandName || option.value
      const resolvedFormulation =
        formulation ||
        (catItem.dosageForm ? mapStockUnitToFormulation(catItem.dosageForm) : "") ||
        ""

      const singleStrength = isStock
        ? ""
        : catItem.strengths && catItem.strengths.length === 1
          ? catItem.rawStrengthSummary
          : catItem.rawStrengthSummary || ""

      const defaultDose =
        resolvedFormulation === "Tablet"
          ? "1 tablet"
          : resolvedFormulation === "Capsule"
            ? "1 capsule"
            : resolvedFormulation === "Syrup"
              ? "5 mL"
              : ""

      onChange(
        medicines.map((row) => {
          if (row.id !== medicineId) return row
          return {
            ...row,
            name: cleanName,
            formulation: resolvedFormulation || row.formulation,
            strength: singleStrength || row.strength,
            dose: row.dose || defaultDose,
            activeIngredient: catItem.genericName || row.activeIngredient,
            sourceIdentifier: catItem.id,
            sourceProvenance: catItem.sourceProvenance,
            isCombination: catItem.isCombination,
            isStrengthVerified: isStock ? false : Boolean(singleStrength),
            isCustom: catItem.sourceProvenance === "CLINICAL_LIBRARY",
            brandName: catItem.brandName,
            genericName: catItem.genericName,
            productName: catItem.productName,
            releaseType: catItem.releaseType,
            manufacturer: catItem.manufacturer,
          }
        }),
      )

      if (catItem.strengths && catItem.strengths.length > 0) {
        setCatalogueStrengthsMap((prev) => ({
          ...prev,
          [medicineId]: catItem.strengths.map((strength) => strength.rawStrength),
        }))
      } else {
        getCatalogueStrengths(cleanName, undefined, resolvedFormulation)
          .then((res) => {
            if (res.strengths && res.strengths.length > 0) {
              setCatalogueStrengthsMap((prev) => ({
                ...prev,
                [medicineId]: res.strengths,
              }))
              if (res.strengths.length === 1) {
                updateMedicine(medicineId, "strength", res.strengths[0])
              }
            }
          })
          .catch(() => {})
      }
      return
    }

    const defMatch = mergedDefinitions.find(
      (item) =>
        item.name.toLowerCase() === option.value.toLowerCase() &&
        (!formulation ||
          item.formulation.toLowerCase() === formulation.toLowerCase()),
    )

    if (defMatch) {
      onChange(
        medicines.map((row) => {
          if (row.id !== medicineId) return row
          return {
            ...row,
            name: defMatch.name,
            formulation: defMatch.formulation || row.formulation,
            strength: defMatch.strength || row.strength,
            dose: row.dose || defMatch.defaultDosage || "",
            route: row.route || defMatch.defaultRoute || "",
            frequency: row.frequency || defMatch.defaultFrequency || "",
            duration: row.duration || defMatch.defaultDuration || "",
            directions: row.directions || defMatch.defaultInstructions || "",
            activeIngredient: defMatch.activeIngredient || "",
            sourceIdentifier: defMatch.id,
            sourceProvenance: "CLINICAL_LIBRARY",
            isStrengthVerified: Boolean(defMatch.strength),
            isCustom: true,
          }
        }),
      )
    } else {
      onChange(
        medicines.map((row) =>
          row.id === medicineId
            ? {
                ...row,
                name: option.value,
                isCustom: true,
                isStrengthVerified: false,
              }
            : row,
        ),
      )
    }
  }

  const addMedicine = () => {
    const nextId = Math.max(...medicines.map((row) => row.id), 0) + 1
    onChange([...medicines, emptyMedicine(nextId)])
    window.setTimeout(() => {
      const el = document.getElementById(`${idPrefix}-formulation-${nextId}`)
      el?.focus()
    }, 60)
  }

  const removeMedicine = (id: number) => {
    onChange(medicines.filter((row) => row.id !== id))
  }

  const availableFrequencies =
    effectiveLibrary.Frequencies && effectiveLibrary.Frequencies.length > 0
      ? effectiveLibrary.Frequencies
      : defaultClinicalLibrary.Frequencies
  const defaultBadgeMap: Record<string, string> = {
    "Once daily": "1",
    "Twice daily": "2",
    "Three times daily": "3",
    "Four times daily": "4",
    "As needed": "5",
  }
  const frequencyOptions: SearchOptionItem[] = availableFrequencies.map(
    (freq, idx) => ({
      value: freq,
      label: freq,
      badge: defaultBadgeMap[freq] || String(idx + 1),
    }),
  )

  return (
    <div className="dsc-med-editor">
      {addButtonPlacement === "top-left" && (
        <div className="dsc-med-add-top">
          <Button
            type="button"
            size="sm"
            variant={addButtonVariant}
            icon={Plus}
            onClick={addMedicine}
          >
            {addButtonLabel}
          </Button>
        </div>
      )}

      {medicines.length === 0 ? (
        <div
          className={
            addButtonPlacement === "top-left"
              ? "empty-medicines-state dsc-med-empty-compact"
              : "empty-medicines-state"
          }
        >
          <Pill
            size={20}
            className={
              addButtonPlacement === "top-left"
                ? "text-teal-600 dark:text-teal-400"
                : "text-slate-400 mb-1"
            }
          />
          <p className="text-sm text-slate-500 dark:text-slate-400 m-0">
            {emptyText}
          </p>
        </div>
      ) : (
        <div className="medicines-container">
          {medicines.map((medicine, index) => {
            const doseConfig = getDoseConfig(medicine.formulation)
            const availableStrengths = catalogueStrengthsMap[medicine.id] || []
            const strengthOptions = [
              ...new Set([
                ...availableStrengths,
                ...effectiveLibrary.Strengths,
                ...(["Syrup", "Suspension"].includes(medicine.formulation)
                  ? ["125 mg/5 mL", "250 mg/5 mL"]
                  : []),
              ]),
            ]
            const doseOptions = [
              ...new Set([
                ...effectiveLibrary.Doses,
                ...(doseConfig.unit === "mL"
                  ? ["2.5", "5", "10", "15"]
                  : doseConfig.step === "0.5"
                    ? ["0.5", "1", "1.5", "2"]
                    : ["1", "2", "3", "4"]),
              ]),
            ]
            const validation = validateMedicineFormulation(medicine)

            const rowSuggestions: SearchOptionItem[] = [
              ...mergedDefinitions
                .filter(
                  (item) =>
                    !medicine.formulation ||
                    item.formulation.trim().toLowerCase() ===
                      medicine.formulation.trim().toLowerCase(),
                )
                .map((item) => ({
                  value: item.name,
                  label: item.name,
                  badge: "Formulary",
                  subtitle: item.activeIngredient,
                })),
              ...(catalogueSuggestions[medicine.id] || [])
                .filter((cat) => {
                  if (!medicine.formulation) return true
                  const mapped = cat.dosageForm
                    ? mapStockUnitToFormulation(cat.dosageForm) || cat.dosageForm
                    : ""
                  if (!mapped) return true
                  return (
                    mapped.trim().toLowerCase() ===
                    medicine.formulation.trim().toLowerCase()
                  )
                })
                .map((cat) => {
                  const isStock = cat.sourceProvenance === "LOCAL_INVENTORY"
                  const cleanName = cat.productName || cat.brandName || cat.name
                  const releaseBadge =
                    cat.releaseType && cat.releaseType !== "IMMEDIATE_RELEASE"
                      ? cat.releaseType
                          .replace("_RELEASE", "")
                          .replace("GASTRO_RESISTANT", "EC")
                          .replace("_", " ")
                      : null
                  const badgeText =
                    cat.sourceProvenance === "CLINICAL_LIBRARY"
                      ? "Clinic Library"
                      : isStock
                        ? "Pharmacy Stock"
                        : releaseBadge || (cat.isCombination ? "Combo" : cat.type)
                  const subtitleParts = [
                    cat.sourceProvenance === "CLINICAL_LIBRARY"
                      ? "Custom Clinic Import"
                      : null,
                    isStock
                      ? `Manufacturer: ${cat.manufacturer || "Unknown"}`
                      : cat.manufacturer,
                    isStock
                      ? `In Stock: ${cat.rawStrengthSummary || ""}`
                      : cat.productName || cat.genericName,
                  ].filter(Boolean)

                  return {
                    value: cleanName,
                    label: isStock ? cat.name : cleanName,
                    badge: badgeText || undefined,
                    subtitle: subtitleParts.join(" • ") || undefined,
                    meta: cat,
                  }
                }),
            ]

            return (
              <div className="medicine-card medicine-row" key={medicine.id}>
                <div className="medicine-card-body">
                  <div className="medicine-badge medicine-number">
                    {index + 1}
                  </div>
                  <div className="medicine-card-content">
                    <div className="medicine-row-primary">
                      <Field
                        label="Formulation"
                        className="med-col-formulation"
                      >
                        <SelectInput
                          id={`${idPrefix}-formulation-${medicine.id}`}
                          value={medicine.formulation}
                          style={{ width: "100%", height: "40px" }}
                          onChange={(event) =>
                            handleFormulationChange(
                              medicine.id,
                              event.target.value,
                            )
                          }
                          onKeyDown={(e) => {
                            if (!e.ctrlKey && !e.altKey && !e.metaKey) {
                              const shortcutKey = e.key.toLowerCase()
                              if (FORMULATION_SHORTCUTS[shortcutKey]) {
                                e.preventDefault()
                                handleFormulationChange(
                                  medicine.id,
                                  FORMULATION_SHORTCUTS[shortcutKey],
                                )
                              }
                            }
                          }}
                        >
                          <option value="">Select formulation</option>
                          {effectiveLibrary.Formulations.map((option) => (
                            <option key={option} value={option}>
                              {FORMULATION_LETTER_MAP[option]
                                ? `${option} (${FORMULATION_LETTER_MAP[option]})`
                                : option}
                            </option>
                          ))}
                        </SelectInput>
                      </Field>

                      <Field
                        label="Medicine name"
                        required
                        className="med-col-name"
                      >
                        <SearchableOptionSelect
                          id={`${idPrefix}-medicine-${medicine.id}`}
                          value={medicine.name}
                          options={rowSuggestions}
                          onChange={(value) =>
                            handleMedicineSearch(
                              medicine.id,
                              value,
                              medicine.formulation,
                            )
                          }
                          onSelectOption={(option) =>
                            handleSelectMedicineOption(
                              medicine.id,
                              option,
                              medicine.formulation,
                            )
                          }
                          placeholder="Search medicine"
                          ariaLabel="Search and select medicine"
                          emptyMessage={
                            catalogueSyncStatus?.status === "SYNCING" &&
                            (catalogueSyncStatus.downloadedCount ?? 0) === 0
                              ? "Catalogue is syncing in background... Continue typing to use custom name."
                              : "No matching medicine. Continue typing to use a custom name."
                          }
                        />
                      </Field>

                      {medicine.formulation ? (
                        <>
                          <Field label="Strength" className="med-col-strength">
                            <SearchableOptionSelect
                              id={`${idPrefix}-strength-${medicine.id}`}
                              value={medicine.strength}
                              options={strengthOptions}
                              onChange={(value) =>
                                updateMedicine(medicine.id, "strength", value)
                              }
                              placeholder="Search strength"
                              ariaLabel="Search and select strength"
                              emptyMessage="No matching strength. Continue typing to use a custom value."
                            />
                          </Field>

                          <Field label="Dose" className="med-col-dose">
                            <SearchableOptionSelect
                              id={`${idPrefix}-dose-${medicine.id}`}
                              value={medicine.dose}
                              options={doseOptions}
                              onChange={(value) =>
                                updateMedicine(medicine.id, "dose", value)
                              }
                              placeholder="Search dose"
                              ariaLabel="Search and select dose"
                              emptyMessage="No matching dose. Continue typing to use a custom value."
                            />
                          </Field>
                        </>
                      ) : null}
                    </div>

                    {medicine.formulation && (
                      <div className="medicine-row-secondary">
                        <Field label="Frequency">
                          <SearchableOptionSelect
                            id={`${idPrefix}-frequency-${medicine.id}`}
                            value={medicine.frequency}
                            options={frequencyOptions}
                            numericShortcuts={FREQUENCY_NUMERIC_MAP}
                            onChange={(value) =>
                              updateMedicine(medicine.id, "frequency", value)
                            }
                            placeholder="Search frequency"
                            ariaLabel="Search and select frequency"
                            emptyMessage="No matching frequency. Continue typing to use a custom value."
                          />
                        </Field>

                        <Field label="Duration">
                          <SearchableOptionSelect
                            id={`${idPrefix}-duration-${medicine.id}`}
                            value={medicine.duration}
                            options={effectiveLibrary.Durations}
                            onChange={(value) =>
                              updateMedicine(medicine.id, "duration", value)
                            }
                            placeholder="Search duration"
                            ariaLabel="Search and select duration"
                            emptyMessage="No matching duration. Continue typing to use a custom value."
                          />
                        </Field>

                        <Field label="Food instruction">
                          <SelectInput
                            value={medicine.food}
                            style={{ height: "40px" }}
                            onChange={(e) =>
                              updateMedicine(medicine.id, "food", e.target.value)
                            }
                          >
                            <option value="">Select</option>
                            {(effectiveLibrary.FoodInstructions &&
                            effectiveLibrary.FoodInstructions.length > 0
                              ? effectiveLibrary.FoodInstructions
                              : defaultClinicalLibrary.FoodInstructions
                            ).map((instruction) => (
                              <option key={instruction} value={instruction}>
                                {instruction}
                              </option>
                            ))}
                            <option>Not applicable</option>
                          </SelectInput>
                        </Field>

                        {medicine.formulation === "Injection" && (
                          <Field label="Route (Required)">
                            <SelectInput
                              value={medicine.route}
                              style={{ height: "40px" }}
                              onChange={(e) =>
                                updateMedicine(
                                  medicine.id,
                                  "route",
                                  e.target.value,
                                )
                              }
                            >
                              <option value="">Select route</option>
                              <option>Intravenous (IV)</option>
                              <option>Intramuscular (IM)</option>
                              <option>Subcutaneous (SC)</option>
                              <option>Intradermal (ID)</option>
                            </SelectInput>
                          </Field>
                        )}

                        {topicalFormulations.has(medicine.formulation) && (
                          <Field
                            label="Application instructions (Required)"
                            className="med-directions"
                          >
                            <TextInput
                              value={medicine.directions}
                              onChange={(e) =>
                                updateMedicine(
                                  medicine.id,
                                  "directions",
                                  e.target.value,
                                )
                              }
                              placeholder="Site, amount, and method of application"
                            />
                          </Field>
                        )}
                      </div>
                    )}
                  </div>

                  <IconButton
                    label={`Remove medicine ${index + 1}`}
                    onClick={() => removeMedicine(medicine.id)}
                    className="medicine-remove-btn"
                  >
                    <Trash2 size={17} />
                  </IconButton>
                </div>

                {showValidationErrors &&
                  !validation.valid &&
                  !isMedicineEmpty(medicine) && (
                    <div className="med-validation-warning">
                      <AlertCircle size={13} />
                      <span>{validation.error}</span>
                    </div>
                  )}
              </div>
            )
          })}
        </div>
      )}

      {(addButtonPlacement !== "top-left" || showBottomAddButton) && (
        <div className="add-medicine-divider-wrap flex justify-center items-center">
          <Button
            type="button"
            size="sm"
            variant={bottomAddButtonVariant ?? addButtonVariant}
            icon={Plus}
            onClick={addMedicine}
            className="consultation-add-medicine-between"
          >
            {addButtonLabel}
          </Button>
        </div>
      )}
    </div>
  )
}

export default MedicineListEditor
