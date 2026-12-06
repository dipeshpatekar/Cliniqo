export function performPrescriptionPrintOnly(e?: {
  preventDefault?: () => void
}) {
  e?.preventDefault?.()
  if (typeof window !== "undefined") {
    window.print()
  }
}
