export interface ResolveUpdaterManifestOptions {
  pkgVersion: string
  bundleDir: string
  repo?: string
  refType?: string
  refName?: string
  ref?: string
}

export interface UpdaterManifestResult {
  manifest: {
    version: string
    notes: string
    pub_date: string
    platforms: Record<string, { signature: string; url: string }>
  }
  expectedExe: string
  expectedSig: string
  exePath: string
  sigPath: string
  outPath: string
  downloadUrl: string
  tag: string
}

export function resolveUpdaterManifest(
  options: ResolveUpdaterManifestOptions,
): UpdaterManifestResult
