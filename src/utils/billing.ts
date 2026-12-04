import {
  BILL_CHARGE_CATEGORIES,
  type BillChargeCategory,
  type Medicine,
} from "../types"

export function normalizeBillItemCategory(
  category?: string | null,
): BillChargeCategory {
  const normalized = (category || "").trim().toLowerCase()
  const matched = BILL_CHARGE_CATEGORIES.find(
    (c) => c.toLowerCase() === normalized,
  )
  return matched || "All Other Charges"
}

export function computeCategorizedBillTotals(
  items: Array<{ category?: string | null; quantity: number; rate: number }>,
  discountRupees: number = 0,
  taxRatePercent: number = 0,
) {
  const sectionTotals = Object.fromEntries(
    BILL_CHARGE_CATEGORIES.map((category) => {
      const catItems = items.filter(
        (item) => normalizeBillItemCategory(item.category) === category,
      )
      const catCalc = computeBillTotals(catItems, 0, 0)
      return [
        category,
        {
          subtotalPaise: catCalc.subtotalPaise,
          subtotalRupees: catCalc.subtotalRupees,
          itemCount: catItems.length,
        },
      ]
    }),
  ) as Record<
    BillChargeCategory,
    { subtotalPaise: number; subtotalRupees: number; itemCount: number }
  >

  return {
    ...computeBillTotals(items, discountRupees, taxRatePercent),
    sectionTotals,
  }
}

export function computeBillTotals(
  items: Array<{ quantity: number; rate: number }>,
  discountRupees: number = 0,
  taxRatePercent: number = 0,
) {
  const subtotalPaise = items.reduce((sum, item) => {
    const qty = Math.max(1, Math.floor(Number(item.quantity) || 1))
    const ratePaise = Math.max(0, Math.round((Number(item.rate) || 0) * 100))
    return sum + qty * ratePaise
  }, 0)

  const rawDiscountPaise = Math.max(
    0,
    Math.round((Number(discountRupees) || 0) * 100),
  )
  const discountPaise = Math.min(subtotalPaise, rawDiscountPaise)
  const taxablePaise = subtotalPaise - discountPaise
  const ratePct = Math.max(0, Math.min(100, Number(taxRatePercent) || 0))
  const taxPaise = Math.round((taxablePaise * ratePct) / 100)
  const totalPaise = taxablePaise + taxPaise

  return {
    subtotalPaise,
    discountPaise,
    taxRatePercent: ratePct,
    taxPaise,
    totalPaise,
    subtotalRupees: subtotalPaise / 100,
    discountRupees: discountPaise / 100,
    taxRupees: taxPaise / 100,
    totalRupees: totalPaise / 100,
  }
}

export function isMedicineEmpty(med?: Partial<Medicine> | null): boolean {
  if (!med) return true
  const name = (med.name || "").trim()
  const formulation = (med.formulation || "").trim()
  const dose = (med.dose != null ? String(med.dose) : "").trim()
  const strength = (med.strength || "").trim()
  const route = (med.route || "").trim()
  const directions = (med.directions || "").trim()
  const frequency = (med.frequency || "").trim()
  const duration = (med.duration || "").trim()
  return !name && !formulation && !dose && !strength && !route && !directions && !frequency && !duration
}

export function validateMedicineFormulation(
  med: Partial<Medicine>,
): { valid: boolean; error?: string } {
  if (!med) {
    return { valid: false, error: "Medicine data is missing" }
  }
  const formulation = (med.formulation || "").trim()
  if (!formulation) {
    return { valid: false, error: "Formulation is required" }
  }
  const name = (med.name || "").trim()
  if (!name) {
    return { valid: false, error: "Medicine name is required" }
  }

  const dose = med.dose != null ? String(med.dose).trim() : ""
  const frequency = med.frequency != null ? String(med.frequency).trim() : ""
  const duration = med.duration != null ? String(med.duration).trim() : ""
  const route = med.route != null ? String(med.route).trim() : ""
  const directions = med.directions != null ? String(med.directions).trim() : ""

  const f = formulation.toLowerCase()

  if (f.includes("injection")) {
    if (!route) {
      return {
        valid: false,
        error: "Route (IV, IM, SC, ID) required for injection",
      }
    }
    if (!dose) {
      return { valid: false, error: "Dose required for injection" }
    }
  } else if (
    f.includes("cream") ||
    f.includes("ointment") ||
    f.includes("gel") ||
    f.includes("lotion") ||
    f.includes("topical")
  ) {
    if (!directions) {
      return {
        valid: false,
        error: "Application instructions required for topical",
      }
    }
    if (!frequency) {
      return { valid: false, error: "Frequency required for topical" }
    }
    if (!duration) {
      return { valid: false, error: "Duration required for topical" }
    }
  } else if (f.includes("drop")) {
    if (!dose) {
      return { valid: false, error: "Dose (drops) required" }
    }
    if (!frequency) {
      return { valid: false, error: "Frequency required" }
    }
    if (!duration) {
      return { valid: false, error: "Duration required" }
    }
  } else if (f.includes("inhaler")) {
    if (!dose) {
      return { valid: false, error: "Dose (puffs) required" }
    }
    if (!frequency) {
      return { valid: false, error: "Frequency required" }
    }
    if (!duration) {
      return { valid: false, error: "Duration required" }
    }
  } else {
    // Tablets, Capsules, Syrups, Suspensions
    if (!dose) {
      return { valid: false, error: "Dose required" }
    }
    if (!frequency) {
      return { valid: false, error: "Frequency required" }
    }
    if (!duration) {
      return { valid: false, error: "Duration required" }
    }
  }

  return { valid: true }
}

const ONES = [
  "",
  "ONE",
  "TWO",
  "THREE",
  "FOUR",
  "FIVE",
  "SIX",
  "SEVEN",
  "EIGHT",
  "NINE",
  "TEN",
  "ELEVEN",
  "TWELVE",
  "THIRTEEN",
  "FOURTEEN",
  "FIFTEEN",
  "SIXTEEN",
  "SEVENTEEN",
  "EIGHTEEN",
  "NINETEEN",
]

const TENS = [
  "",
  "",
  "TWENTY",
  "THIRTY",
  "FORTY",
  "FIFTY",
  "SIXTY",
  "SEVENTY",
  "EIGHTY",
  "NINETY",
]

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n] || ""
  const t = Math.floor(n / 10)
  const o = n % 10
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t]
}

function integerToIndianWords(num: number): string {
  if (num === 0) return "ZERO"
  const parts: string[] = []
  const crore = Math.floor(num / 10000000)
  let rem = num % 10000000
  const lakh = Math.floor(rem / 100000)
  rem %= 100000
  const thousand = Math.floor(rem / 1000)
  rem %= 1000
  const hundred = Math.floor(rem / 100)
  const rest = rem % 100

  if (crore) parts.push(`${integerToIndianWords(crore)} CRORE`)
  if (lakh) parts.push(`${twoDigitsToWords(lakh)} LAKH`)
  if (thousand) parts.push(`${twoDigitsToWords(thousand)} THOUSAND`)
  if (hundred) parts.push(`${ONES[hundred]} HUNDRED`)
  if (rest) parts.push(twoDigitsToWords(rest))
  return parts.join(" ").trim()
}

export function numberToIndianWords(amountRupees: number): string {
  if (!Number.isFinite(amountRupees) || amountRupees < 0) return "ZERO ONLY"
  const roundedPaise = Math.round(amountRupees * 100)
  const rupees = Math.floor(roundedPaise / 100)
  const paise = roundedPaise % 100
  const rupeeWords = `${integerToIndianWords(rupees)} RUPEES`
  if (paise > 0) {
    return `${rupeeWords} AND ${twoDigitsToWords(paise)} PAISE ONLY`
  }
  return `${rupeeWords} ONLY`
}
