import { describe, it, expect, vi, beforeEach } from "vitest"
import React from "react"
import fs from "node:fs"
import path from "node:path"
import { renderToString } from "react-dom/server"
import { SyncSettings } from "./components/settings/SyncSettings"
import * as desktopBridge from "./desktop/desktop-bridge"
import { executePrescriptionRevision } from "./routing/prescriptionRouting"
import type { LocalPrescriptionRecord } from "./desktop/desktop-bridge"

describe("Cliniqo Auto-Updater Two-Phase UI & Prescription Revision Draft Isolation", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const storage: Record<string, string> = {}
    const target = new EventTarget()
    ;(target as any).localStorage = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, val: string) => {
        storage[key] = val
      },
      removeItem: (key: string) => {
        delete storage[key]
      },
      clear: () => {
        for (const k in storage) delete storage[k]
      },
    }
    ;(globalThis as any).window = target
  })

  it("SyncSettings renders without crashing and exposes separate Download & Verify -> Update Now flow", () => {
    const html = renderToString(<SyncSettings />)
    expect(html).toContain("Application Updates")
    expect(html).toContain("Check for Updates")

    const syncSettingsSource = fs.readFileSync(
      path.resolve("src/components/settings/SyncSettings.tsx"),
      "utf8",
    )
    // Settings must never immediately call downloadAndLaunchUpdate (which skips Update Now confirmation & closes immediately)
    expect(syncSettingsSource).not.toContain("downloadAndLaunchUpdate")
    // Must use separated downloadAndVerifyUpdate -> ready-to-install -> Update Now -> installStagedUpdate
    expect(syncSettingsSource).toContain("downloadAndVerifyUpdate")
    expect(syncSettingsSource).toContain("installStagedUpdate")
    expect(syncSettingsSource).toContain("Download & Verify")
    expect(syncSettingsSource).toContain("Update Now")
    expect(syncSettingsSource).toContain("getUpdaterState")
    expect(syncSettingsSource).toContain("onUpdaterState")
  })

  it("App.tsx Dashboard and Settings share authoritative updater state without auto-closing after download", () => {
    const appSource = fs.readFileSync(path.resolve("src/App.tsx"), "utf8")
    expect(appSource).toContain("getUpdaterState")
    expect(appSource).toContain("onUpdaterState")
    expect(appSource).toContain("handleDownloadAppUpdate")
    expect(appSource).toContain("handleTriggerStartupUpdate")
    expect(appSource).toContain('updaterState?.stage === "ready-to-install"')
    // Download handler in App.tsx must not automatically chain installStagedUpdate
    const dlHandlerMatch = appSource.match(
      /const handleDownloadAppUpdate[\s\S]*?downloadAndVerifyUpdate[\s\S]*?\}\s*,\s*\[/,
    )
    expect(dlHandlerMatch).not.toBeNull()
    expect(dlHandlerMatch![0]).not.toContain("installStagedUpdate")
  })

  it("Revising an existing finalized prescription never creates or triggers a consultation DRAFT", async () => {
    const draftSpy = vi.spyOn(desktopBridge, "saveLocalConsultationDraft")
    const saveConsultSpy = vi.spyOn(desktopBridge, "saveLocalConsultation")

    const activeRecord: LocalPrescriptionRecord = {
      id: "rx_hist_1",
      server_id: null,
      clinic_id: "clinic_1",
      patient_id: "pat_1",
      consultation_id: "consult_fin_1",
      doctor_id: "doc_1",
      prescription_number: "RX-2026-0001",
      revision_number: 1,
      status: "ACTIVE",
      items_json: JSON.stringify([
        {
          id: 1,
          formulation: "Tablet",
          name: "Paracetamol",
          strength: "500 mg",
          dose: "1 Tab",
          frequency: "BID",
          duration: "3 Days",
          food: "After Food",
          route: "Oral",
          directions: "Swallow whole",
        },
      ]),
      sync_status: "PENDING",
      server_version: 0,
      local_version: 1,
      created_at: "2026-11-28T09:00:00Z",
      updated_at: "2026-11-28T09:00:00Z",
    }

    const reviseSpy = vi
      .spyOn(desktopBridge, "reviseLocalPrescription")
      .mockResolvedValue("rx_hist_2")
    vi.spyOn(desktopBridge, "getLocalPrescriptions").mockResolvedValue([
      { ...activeRecord, status: "SUPERSEDED" },
      {
        ...activeRecord,
        id: "rx_hist_2",
        consultation_id: "consult_fin_2",
        revision_number: 2,
        status: "ACTIVE",
      },
    ])

    const revised = await executePrescriptionRevision({
      currentRecord: activeRecord,
      clinicId: "clinic_1",
      patientId: "pat_1",
      medicines: JSON.parse(activeRecord.items_json!),
      reasonForRevision: "Updated strength",
      newConsultationSnapshot: {
        consultation_date: "2026-11-28T10:30",
        chief_complaint: "Fever",
        diagnosis: "Viral pyrexia",
        clinical_snapshot_json: JSON.stringify({ vitals: { temperature: "100.4" } }),
      },
      reviseBridge: desktopBridge.reviseLocalPrescription,
      fetchPrescriptionsBridge: desktopBridge.getLocalPrescriptions,
    })

    expect(revised.revision_number).toBe(2)
    expect(revised.status).toBe("ACTIVE")
    expect(reviseSpy).toHaveBeenCalledTimes(1)
    expect(draftSpy).not.toHaveBeenCalled()
    expect(saveConsultSpy).not.toHaveBeenCalled()

    // Also verify App.tsx isolates historical Patient Info revisions from active consultation draft state
    const appSource = fs.readFileSync(path.resolve("src/App.tsx"), "utf8")
    const viewHistBlock = appSource.match(
      /const viewHistoricalPrescription = async [\s\S]*?go\("preview"\)/,
    )
    expect(viewHistBlock).not.toBeNull()
    expect(viewHistBlock![0]).toContain("setActiveConsultationPrescriptionRecord(null)")
    expect(viewHistBlock![0]).toContain("setActiveDraftConsultationId(null)")

    const reviseBlock = appSource.match(
      /const handleRevisePrescription = async [\s\S]*?executePrescriptionRevision\([\s\S]*?if \(viewingHistoricalPrescription\) \{[\s\S]*?\}/,
    )
    expect(reviseBlock).not.toBeNull()
    expect(reviseBlock![0]).toContain("setActiveConsultationPrescriptionRecord(null)")
    expect(reviseBlock![0]).toContain("setActiveDraftConsultationId(null)")
    expect(reviseBlock![0]).not.toContain("saveLocalConsultation(")
    expect(reviseBlock![0]).not.toContain("saveLocalConsultationDraft(")
  })

  it("SyncSettings maintains balanced horizontal Auto-Backup controls and aligned action buttons", () => {
    // Enable simulated desktop environment so Automatic Local Backups & Rotation renders in SSR
    ;(globalThis.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
    const html = renderToString(<SyncSettings />)

    expect(html).toContain("Export Backup Now")
    expect(html).toContain("Select Backup File")
    expect(html).toContain("Automatic Local Backups &amp; Rotation")
    expect(html).toContain("Run Auto-Backup Now")
    expect(html).toContain("Verify DB Integrity")
    expect(html).toContain("Enable automatic local backups")
    expect(html).toContain("Auto-backup frequency")
    expect(html).toContain("Auto-backup retention")
    expect(html).toContain("Check for Updates")

    const syncSettingsSource = fs.readFileSync(
      path.resolve("src/components/settings/SyncSettings.tsx"),
      "utf8",
    )
    // Section divider avoids excessive double padding whitespace between Backup and Updates sections
    expect(syncSettingsSource).toContain("divide-y divide-slate-200/80")
    // Primary/secondary card action buttons align identically with consistent width & shrink behavior
    const matchedActionWidths = syncSettingsSource.match(/sm:min-w-\[188px\]/g) || []
    expect(matchedActionWidths.length).toBe(3)
    // Auto-backup controls row uses balanced flex-wrap (not cramped grid-cols-3) with uniform h-8 selects
    expect(syncSettingsSource).not.toContain("sm:grid-cols-3")
    expect(syncSettingsSource).toContain(
      "flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5",
    )
    const uniformSelectHeights = syncSettingsSource.match(/className="h-8 w-\[/g) || []
    expect(uniformSelectHeights.length).toBe(2)

    delete (globalThis.window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  })
})
