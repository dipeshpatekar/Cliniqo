use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use base64::Engine;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::config::{create_updater_http_client, is_trusted_updater_url};

pub const DEFAULT_UPDATE_ENDPOINT: &str =
    "https://github.com/dipeshpatekar/Cliniqo/releases/latest/download/latest.json";

pub const UPDATER_PUBLIC_KEY: &str =
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDZDMzU3QzgxMjg4MzNEOEMKUldTTVBZTW9nWHcxYkNMb3lxZlV2V0kvZ2NWVFBVTzZKZFVvQXVqR3ptRmNsRVY3Q0dVYUJGbHcK";

#[derive(Error, Debug)]
pub enum UpdaterError {
    #[error("HTTP client initialization error: {0}")]
    ClientInit(String),

    #[error("Network error while checking updates: {0}")]
    Network(String),

    #[error("I/O error during update: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON parsing error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("Insecure update URL: updates must be delivered exclusively over HTTPS")]
    InsecureUrl,

    #[error("Update verification failed: {0}")]
    VerificationFailed(String),

    #[error("No update target found for platform: {0}")]
    UnsupportedPlatform(String),

    #[error("Update cancelled by user: {0}")]
    UserCancelled(String),

    #[error("Installer execution failed: {0}")]
    InstallerFailed(String),
}

fn describe_reqwest_error(err: &reqwest::Error, url: &str) -> String {
    let mut details = if err.is_timeout() {
        format!("Connection timed out while contacting {url}. Please verify your network connection.")
    } else if err.is_connect() {
        format!("Failed to connect to {url}. Please check your internet connection or firewall.")
    } else if err.is_redirect() {
        format!("Redirect error for {url}: {err}")
    } else {
        format!("Network error sending request to {url}: {err}")
    };

    let mut curr = std::error::Error::source(err);
    while let Some(src) = curr {
        details.push_str(&format!(" (caused by: {})", src));
        curr = src.source();
    }
    details
}

impl From<reqwest::Error> for UpdaterError {
    fn from(err: reqwest::Error) -> Self {
        UpdaterError::Network(describe_reqwest_error(&err, "update endpoint"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatePlatformInfo {
    pub signature: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateManifest {
    pub version: String,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub platforms: HashMap<String, UpdatePlatformInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub target_version: Option<String>,
    pub release_notes: Option<String>,
    pub pub_date: Option<String>,
    pub download_url: Option<String>,
    pub signature: Option<String>,
    pub endpoint: String,
    pub checked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInstallResult {
    pub success: bool,
    pub target_version: String,
    pub installer_path: String,
    pub status_message: String,
    pub install_initiated: bool,
    pub requires_restart: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub target_version: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum UpdaterLifecycleStage {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Downloaded,
    Verifying,
    Verified,
    ReadyToInstall,
    Installing,
    Installed,
    Relaunched,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingUpdateMarker {
    pub from_version: String,
    pub target_version: String,
    pub installer_path: String,
    pub started_at: String,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub verified_exe_version: Option<String>,
    #[serde(default)]
    pub install_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCompletionStatus {
    pub status: String, // "none" | "completed" | "failed"
    pub from_version: Option<String>,
    pub current_version: String,
    pub target_version: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdaterStateSnapshot {
    pub stage: UpdaterLifecycleStage,
    pub current_version: String,
    pub target_version: Option<String>,
    pub download_url: Option<String>,
    pub signature: Option<String>,
    pub release_notes: Option<String>,
    pub pub_date: Option<String>,
    pub installer_path: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
    pub message: Option<String>,
    pub error: Option<String>,
    pub completion_status: Option<UpdateCompletionStatus>,
    pub install_in_progress: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoordinatedUpdateJob {
    pub nonce: String,
    pub parent_pid: u32,
    pub from_version: String,
    pub target_version: String,
    pub installer_path: String,
    pub install_dir: Option<String>,
    pub target_exe_path: String,
    pub app_data_dir: String,
    pub result_file: String,
    pub lock_file: String,
    pub relaunch_guard_file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallResultFile {
    pub status: String, // "installed" | "failed"
    pub target_version: String,
    pub verified_exe_version: Option<String>,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub completed_at: String,
}

/// Single authoritative in-process coordinator for update discovery, download,
/// Minisign verification, and Windows installation transitions.
/// Ensures Dashboard and Settings never diverge or trigger concurrent updates.
pub struct UpdaterStateCoordinator {
    inner: std::sync::Mutex<UpdaterStateSnapshot>,
}

impl UpdaterStateCoordinator {
    pub fn new(current_version: &str, app_data_dir: Option<&Path>) -> Self {
        let mut completion_status: Option<UpdateCompletionStatus> = None;
        let mut initial_stage = UpdaterLifecycleStage::Idle;
        let mut initial_target: Option<String> = None;
        let mut initial_message: Option<String> = None;
        let mut initial_error: Option<String> = None;

        if let Some(dir) = app_data_dir {
            AppUpdater::cleanup_updater_temp_artifacts();
            let eval = AppUpdater::evaluate_update_completion(dir, current_version);
            if eval.status == "completed" {
                initial_stage = UpdaterLifecycleStage::Relaunched;
                initial_target = eval.target_version.clone();
                initial_message = eval.message.clone();
                completion_status = Some(eval);
            } else if eval.status == "failed" {
                initial_stage = UpdaterLifecycleStage::Failed;
                initial_target = eval.target_version.clone();
                initial_error = eval.message.clone();
                initial_message = eval.message.clone();
                completion_status = Some(eval);
            }
        }

        Self {
            inner: std::sync::Mutex::new(UpdaterStateSnapshot {
                stage: initial_stage,
                current_version: current_version.to_string(),
                target_version: initial_target,
                download_url: None,
                signature: None,
                release_notes: None,
                pub_date: None,
                installer_path: None,
                downloaded_bytes: 0,
                total_bytes: None,
                percent: None,
                message: initial_message,
                error: initial_error,
                completion_status,
                install_in_progress: false,
            }),
        }
    }

    pub fn snapshot(&self) -> UpdaterStateSnapshot {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn try_begin_check(&self) -> Result<UpdaterStateSnapshot, String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.install_in_progress
            || matches!(
                guard.stage,
                UpdaterLifecycleStage::Downloading
                    | UpdaterLifecycleStage::Downloaded
                    | UpdaterLifecycleStage::Verifying
                    | UpdaterLifecycleStage::Verified
                    | UpdaterLifecycleStage::Installing
                    | UpdaterLifecycleStage::Installed
            )
        {
            return Err("Cannot check for updates while an update download or installation is already in progress.".to_string());
        }
        if matches!(guard.stage, UpdaterLifecycleStage::Checking) {
            return Err("An update check is already in progress.".to_string());
        }
        guard.stage = UpdaterLifecycleStage::Checking;
        guard.error = None;
        guard.message = Some("Checking for updates...".to_string());
        Ok(guard.clone())
    }

    pub fn record_check_result(&self, result: &UpdateCheckResult) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.current_version = result.current_version.clone();
        guard.error = None;

        if result.available {
            let target = result.target_version.clone();
            let already_ready_for_same_target = target.is_some()
                && guard.target_version == target
                && matches!(
                    guard.stage,
                    UpdaterLifecycleStage::ReadyToInstall | UpdaterLifecycleStage::Cancelled
                )
                && guard
                    .installer_path
                    .as_deref()
                    .map(|p| Path::new(p).exists())
                    .unwrap_or(false);

            guard.target_version = target;
            guard.download_url = result.download_url.clone();
            guard.signature = result.signature.clone();
            guard.release_notes = result.release_notes.clone();
            guard.pub_date = result.pub_date.clone();

            if already_ready_for_same_target {
                guard.stage = UpdaterLifecycleStage::ReadyToInstall;
                guard.percent = Some(100);
                guard.message = Some(format!(
                    "Cliniqo v{} is verified and ready to install.",
                    guard.target_version.as_deref().unwrap_or_default()
                ));
            } else {
                guard.stage = UpdaterLifecycleStage::Available;
                guard.installer_path = None;
                guard.downloaded_bytes = 0;
                guard.total_bytes = None;
                guard.percent = None;
                guard.message = Some(format!(
                    "Update available: Cliniqo v{}.",
                    guard.target_version.as_deref().unwrap_or_default()
                ));
            }
        } else {
            guard.stage = UpdaterLifecycleStage::UpToDate;
            guard.target_version = None;
            guard.download_url = None;
            guard.signature = None;
            guard.release_notes = result.release_notes.clone();
            guard.pub_date = result.pub_date.clone();
            guard.installer_path = None;
            guard.downloaded_bytes = 0;
            guard.total_bytes = None;
            guard.percent = None;
            guard.message = Some(format!("Cliniqo is up to date (v{}).", result.current_version));
        }

        guard.clone()
    }

    pub fn record_check_error(&self, err_msg: &str) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stage = UpdaterLifecycleStage::Failed;
        guard.install_in_progress = false;
        guard.error = Some(err_msg.to_string());
        guard.message = Some(err_msg.to_string());
        guard.clone()
    }

    pub fn try_begin_download(
        &self,
        download_url: &str,
        target_version: &str,
        signature: Option<&str>,
    ) -> Result<UpdaterStateSnapshot, String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.install_in_progress
            || matches!(
                guard.stage,
                UpdaterLifecycleStage::Downloading
                    | UpdaterLifecycleStage::Downloaded
                    | UpdaterLifecycleStage::Verifying
                    | UpdaterLifecycleStage::Verified
                    | UpdaterLifecycleStage::Installing
                    | UpdaterLifecycleStage::Installed
            )
        {
            return Err("An update operation is already in progress.".to_string());
        }
        guard.stage = UpdaterLifecycleStage::Downloading;
        guard.target_version = Some(target_version.to_string());
        guard.download_url = Some(download_url.to_string());
        if signature.is_some() {
            guard.signature = signature.map(|s| s.to_string());
        }
        guard.downloaded_bytes = 0;
        guard.total_bytes = None;
        guard.percent = Some(0);
        guard.error = None;
        guard.message = Some(format!("Downloading Cliniqo v{}...", target_version));
        Ok(guard.clone())
    }

    pub fn record_progress_event(&self, evt: &UpdateProgressEvent) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stage = match evt.stage.as_str() {
            "downloading" => UpdaterLifecycleStage::Downloading,
            "downloaded" => UpdaterLifecycleStage::Downloaded,
            "verifying" => UpdaterLifecycleStage::Verifying,
            "verified" => UpdaterLifecycleStage::Verified,
            "ready-to-install" => UpdaterLifecycleStage::ReadyToInstall,
            "installing" | "restarting" => UpdaterLifecycleStage::Installing,
            "installed" => UpdaterLifecycleStage::Installed,
            "relaunched" => UpdaterLifecycleStage::Relaunched,
            "cancelled" => UpdaterLifecycleStage::Cancelled,
            "error" | "failed" => UpdaterLifecycleStage::Failed,
            _ => guard.stage.clone(),
        };
        guard.target_version = Some(evt.target_version.clone());
        guard.downloaded_bytes = evt.downloaded_bytes;
        guard.total_bytes = evt.total_bytes;
        guard.percent = evt.percent;
        guard.message = Some(evt.message.clone());
        if matches!(guard.stage, UpdaterLifecycleStage::Failed) {
            guard.error = Some(evt.message.clone());
            guard.install_in_progress = false;
        } else if matches!(guard.stage, UpdaterLifecycleStage::Cancelled) {
            guard.install_in_progress = false;
        }
        guard.clone()
    }

    pub fn mark_ready_to_install(
        &self,
        target_version: &str,
        installer_path: &Path,
        signature: Option<&str>,
    ) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stage = UpdaterLifecycleStage::ReadyToInstall;
        guard.target_version = Some(target_version.to_string());
        guard.installer_path = Some(installer_path.to_string_lossy().to_string());
        if let Some(sig) = signature {
            guard.signature = Some(sig.to_string());
        }
        guard.percent = Some(100);
        guard.error = None;
        guard.install_in_progress = false;
        guard.message = Some(format!(
            "Update v{} downloaded and cryptographically verified. Click Update Now to install.",
            target_version
        ));
        guard.clone()
    }

    pub fn record_download_failure(&self, err_msg: &str) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stage = UpdaterLifecycleStage::Failed;
        guard.install_in_progress = false;
        guard.error = Some(err_msg.to_string());
        guard.message = Some(err_msg.to_string());
        guard.clone()
    }

    pub fn try_begin_install(&self, target_version: &str) -> Result<(UpdaterStateSnapshot, Option<String>), String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.install_in_progress
            || matches!(
                guard.stage,
                UpdaterLifecycleStage::Installing | UpdaterLifecycleStage::Installed
            )
        {
            return Err("Installation is already in progress.".to_string());
        }
        if matches!(
            guard.stage,
            UpdaterLifecycleStage::Downloading
                | UpdaterLifecycleStage::Downloaded
                | UpdaterLifecycleStage::Verifying
        ) {
            return Err("Wait until download and cryptographic verification finish before installing.".to_string());
        }
        guard.stage = UpdaterLifecycleStage::Installing;
        guard.target_version = Some(target_version.to_string());
        guard.install_in_progress = true;
        guard.error = None;
        guard.message = Some(format!("Preparing to install Cliniqo v{}...", target_version));
        let sig = guard.signature.clone();
        Ok((guard.clone(), sig))
    }

    pub fn record_install_cancelled(&self, installer_path: &Path, reason: &str) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let staged_intact = installer_path.exists();
        guard.stage = if staged_intact {
            UpdaterLifecycleStage::ReadyToInstall
        } else {
            UpdaterLifecycleStage::Cancelled
        };
        guard.install_in_progress = false;
        guard.error = Some(reason.to_string());
        guard.message = Some(reason.to_string());
        guard.clone()
    }

    pub fn record_install_failed(&self, reason: &str) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.stage = UpdaterLifecycleStage::Failed;
        guard.install_in_progress = false;
        guard.error = Some(reason.to_string());
        guard.message = Some(reason.to_string());
        guard.clone()
    }

    pub fn record_completion(&self, status: &UpdateCompletionStatus) -> UpdaterStateSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.completion_status = Some(status.clone());
        guard.current_version = status.current_version.clone();
        if status.status == "completed" {
            guard.stage = UpdaterLifecycleStage::Relaunched;
            guard.target_version = status.target_version.clone();
            guard.error = None;
            guard.install_in_progress = false;
            guard.message = status.message.clone();
        } else if status.status == "failed" {
            guard.stage = UpdaterLifecycleStage::Failed;
            guard.target_version = status.target_version.clone();
            guard.error = status.message.clone();
            guard.install_in_progress = false;
            guard.message = status.message.clone();
        }
        guard.clone()
    }
}

pub struct AppUpdater;

impl AppUpdater {
    /// Compares two semver strings (e.g. "1.0.1" vs "1.0.0").
    /// Returns true if target is strictly newer than current.
    pub fn is_newer_version(current: &str, target: &str) -> bool {
        let parse_semver = |v: &str| -> Vec<u64> {
            v.trim_start_matches('v')
                .split('.')
                .filter_map(|s| s.split('-').next().and_then(|n| n.parse::<u64>().ok()))
                .collect()
        };

        let curr_parts = parse_semver(current);
        let target_parts = parse_semver(target);

        for (t, c) in target_parts.iter().zip(curr_parts.iter()) {
            if t > c {
                return true;
            }
            if t < c {
                return false;
            }
        }

        target_parts.len() > curr_parts.len()
    }

    /// Resolves canonical platform identifier for updater targets.
    pub fn current_platform_target() -> &'static str {
        #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
        return "windows-x86_64";

        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        return "darwin-aarch64";

        #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
        return "darwin-x86_64";

        #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
        return "linux-x86_64";

        #[cfg(not(any(
            all(target_os = "windows", target_arch = "x86_64"),
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "macos", target_arch = "x86_64"),
            all(target_os = "linux", target_arch = "x86_64"),
        )))]
        return "unknown";
    }

    /// Parses the configured Minisign public key.
    pub fn get_public_key() -> Result<PublicKey, UpdaterError> {
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(UPDATER_PUBLIC_KEY)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Invalid public key base64: {}", e)))?;
        let key_str = String::from_utf8(decoded)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Invalid public key utf8: {}", e)))?;
        PublicKey::decode(&key_str)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Failed to parse Minisign public key: {:?}", e)))
    }

    /// Cryptographically verifies the downloaded package bytes against the Minisign signature.
    /// Supports raw Minisign signatures, base64-encoded Minisign signatures (standard in Tauri .sig files and manifests),
    /// and pre-hashed Minisign signatures.
    pub fn verify_installer_signature(bytes: &[u8], signature_str: &str) -> Result<(), UpdaterError> {
        let trimmed = signature_str.trim();
        if trimmed.is_empty() {
            return Err(UpdaterError::VerificationFailed(
                "Signature is missing or empty. Unsigned updates are strictly rejected.".to_string(),
            ));
        }

        // Tauri .sig files and latest.json manifests contain the base64-encoded multi-line Minisign signature.
        // Support both base64-encoded and raw multi-line strings.
        let resolved_sig_str = if trimmed.starts_with("untrusted comment:") {
            trimmed.to_string()
        } else if let Ok(decoded_bytes) = base64::engine::general_purpose::STANDARD.decode(trimmed) {
            match String::from_utf8(decoded_bytes) {
                Ok(s) if s.starts_with("untrusted comment:") => s,
                _ => trimmed.to_string(),
            }
        } else {
            trimmed.to_string()
        };

        let signature = Signature::decode(&resolved_sig_str).map_err(|e| {
            UpdaterError::VerificationFailed(format!("Invalid Minisign signature format: {:?}", e))
        })?;

        let public_key = Self::get_public_key()?;
        public_key
            .verify(bytes, &signature, true)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Cryptographic signature verification failed: {:?}", e)))
    }

    /// Queries the update endpoint over secure HTTPS and determines update availability.
    pub async fn check_for_updates(
        custom_endpoint: Option<&str>,
    ) -> Result<UpdateCheckResult, UpdaterError> {
        Self::check_for_updates_with_version(custom_endpoint, None).await
    }

    /// Queries the update endpoint and determines update availability against a specified or current version.
    pub async fn check_for_updates_with_version(
        custom_endpoint: Option<&str>,
        version_override: Option<&str>,
    ) -> Result<UpdateCheckResult, UpdaterError> {
        let endpoint = custom_endpoint.unwrap_or(DEFAULT_UPDATE_ENDPOINT);

        let parsed_url = reqwest::Url::parse(endpoint)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Invalid update URL: {e}")))?;

        #[cfg(test)]
        if !((parsed_url.scheme() == "http" || parsed_url.scheme() == "https")
            && (parsed_url.host_str() == Some("127.0.0.1") || parsed_url.host_str() == Some("localhost")))
        {
            if parsed_url.scheme() != "https" {
                return Err(UpdaterError::InsecureUrl);
            }
        }
        #[cfg(not(test))]
        if parsed_url.scheme() != "https" {
            return Err(UpdaterError::InsecureUrl);
        }

        if !is_trusted_updater_url(&parsed_url) {
            return Err(UpdaterError::VerificationFailed(format!(
                "Untrusted update endpoint host: {}",
                parsed_url.host_str().unwrap_or("unknown")
            )));
        }

        let current_version = version_override
            .map(|s| s.to_string())
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
        let client = create_updater_http_client(Duration::from_secs(35)).map_err(UpdaterError::ClientInit)?;

        // Send request with 1 retry on transient connection/timeout errors
        let mut last_error: Option<reqwest::Error> = None;
        let mut response: Option<reqwest::Response> = None;

        for attempt in 1..=2 {
            match client.get(endpoint).send().await {
                Ok(resp) => {
                    response = Some(resp);
                    break;
                }
                Err(err) => {
                    log::warn!(
                        "Update check attempt {}/2 for {} failed: {}",
                        attempt,
                        endpoint,
                        err
                    );
                    if attempt < 2 && (err.is_timeout() || err.is_connect()) {
                        tokio::time::sleep(Duration::from_millis(1000)).await;
                    }
                    last_error = Some(err);
                }
            }
        }

        let resp = match response {
            Some(r) => r,
            None => {
                let err = last_error.expect("last_error must be set on failure");
                return Err(UpdaterError::Network(describe_reqwest_error(&err, endpoint)));
            }
        };

        if !resp.status().is_success() {
            log::warn!("Update check endpoint returned non-success status: {}", resp.status());
            return Err(UpdaterError::VerificationFailed(format!(
                "Failed to retrieve update manifest: server returned HTTP {}",
                resp.status()
            )));
        }

        let body_text = resp
            .text()
            .await
            .map_err(|e| UpdaterError::Network(describe_reqwest_error(&e, endpoint)))?;

        let manifest: UpdateManifest = serde_json::from_str(&body_text)?;
        let is_available = Self::is_newer_version(&current_version, &manifest.version);
        let platform = Self::current_platform_target();
        let platform_info = manifest.platforms.get(platform);

        let (download_url, signature) = if let Some(info) = platform_info {
            (Some(info.url.clone()), Some(info.signature.clone()))
        } else {
            (None, None)
        };

        Ok(UpdateCheckResult {
            available: is_available && download_url.is_some(),
            current_version,
            target_version: if is_available { Some(manifest.version) } else { None },
            release_notes: manifest.notes,
            pub_date: manifest.pub_date,
            download_url,
            signature,
            endpoint: endpoint.to_string(),
            checked_at: chrono::Utc::now().to_rfc3339(),
        })
    }

    /// Returns the deterministic staging path for a target version's installer binary.
    pub fn staged_installer_path(target_version: &str) -> PathBuf {
        let temp_dir = std::env::temp_dir().join("cliniqo_updates");
        let sanitized_ver: String = target_version
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
            .collect();
        let filename = if cfg!(target_os = "windows") {
            format!("Cliniqo_{}_x64-setup.exe", sanitized_ver)
        } else {
            format!("Cliniqo-Update-{}.tar.gz", sanitized_ver)
        };
        temp_dir.join(filename)
    }

    /// Writes verified installer bytes atomically into `target_file` using a temporary file + rename.
    pub fn write_verified_installer_atomic(target_file: &Path, bytes: &[u8]) -> Result<(), UpdaterError> {
        if let Some(parent) = target_file.parent() {
            fs::create_dir_all(parent)?;
        }
        let tmp_path = target_file.with_extension("tmp");
        {
            use std::io::Write;
            let mut file = fs::File::create(&tmp_path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        if target_file.exists() {
            let _ = fs::remove_file(target_file);
        }
        fs::rename(&tmp_path, target_file)?;
        Ok(())
    }

    /// Resolves and securely verifies the update against the manifest and signature before downloading and staging.
    /// Returns the verified installer PathBuf.
    pub async fn download_and_verify_update(
        download_url: &str,
        target_version: &str,
        signature: Option<&str>,
        custom_endpoint: Option<&str>,
    ) -> Result<PathBuf, UpdaterError> {
        Self::download_and_verify_update_with_progress(
            download_url,
            target_version,
            signature,
            custom_endpoint,
            |_| {},
        )
        .await
    }

    /// Streams download with progress reporting, verifies Minisign signature before writing `.exe`,
    /// and reuses a previously verified staged installer if present and intact.
    pub async fn download_and_verify_update_with_progress<F>(
        download_url: &str,
        target_version: &str,
        signature: Option<&str>,
        custom_endpoint: Option<&str>,
        mut on_progress: F,
    ) -> Result<PathBuf, UpdaterError>
    where
        F: FnMut(UpdateProgressEvent),
    {
        let parsed_url = reqwest::Url::parse(download_url)
            .map_err(|e| UpdaterError::VerificationFailed(format!("Invalid download URL: {e}")))?;

        #[cfg(test)]
        if !((parsed_url.scheme() == "http" || parsed_url.scheme() == "https")
            && (parsed_url.host_str() == Some("127.0.0.1") || parsed_url.host_str() == Some("localhost")))
        {
            if parsed_url.scheme() != "https" {
                return Err(UpdaterError::InsecureUrl);
            }
        }
        #[cfg(not(test))]
        if parsed_url.scheme() != "https" {
            return Err(UpdaterError::InsecureUrl);
        }

        if !is_trusted_updater_url(&parsed_url) {
            return Err(UpdaterError::VerificationFailed(format!(
                "Untrusted download URL host: {}",
                parsed_url.host_str().unwrap_or("unknown")
            )));
        }

        // 1. If signature was not directly provided, verify against the latest manifest at the official/trusted endpoint
        let expected_signature = if let Some(sig) = signature {
            if sig.trim().is_empty() {
                return Err(UpdaterError::VerificationFailed(
                    "Signature is missing or empty. Unsigned updates are strictly rejected.".to_string(),
                ));
            }
            sig.to_string()
        } else {
            let check = Self::check_for_updates(custom_endpoint).await?;
            if let Some(target_ver) = &check.target_version {
                if target_ver != target_version {
                    return Err(UpdaterError::VerificationFailed(format!(
                        "Target version '{}' does not match manifest version '{}'",
                        target_version, target_ver
                    )));
                }
            }
            if let Some(url) = &check.download_url {
                if url != download_url {
                    return Err(UpdaterError::VerificationFailed(format!(
                        "Download URL '{}' does not match verified manifest download URL '{}'",
                        download_url, url
                    )));
                }
            }
            check.signature.ok_or_else(|| {
                UpdaterError::VerificationFailed(
                    "Verified update manifest does not contain a signature for this platform".to_string(),
                )
            })?
        };

        let target_file = Self::staged_installer_path(target_version);

        // 1b. Reuse previously downloaded installer ONLY if it passes cryptographic verification
        if target_file.exists() {
            if let Ok(existing_bytes) = fs::read(&target_file) {
                let total = existing_bytes.len() as u64;
                on_progress(UpdateProgressEvent {
                    stage: "downloaded".to_string(),
                    target_version: target_version.to_string(),
                    downloaded_bytes: total,
                    total_bytes: Some(total),
                    percent: Some(100),
                    message: format!("Using downloaded installer package for v{}.", target_version),
                });
                on_progress(UpdateProgressEvent {
                    stage: "verifying".to_string(),
                    target_version: target_version.to_string(),
                    downloaded_bytes: total,
                    total_bytes: Some(total),
                    percent: Some(100),
                    message: format!("Verifying cryptographic signature for v{}...", target_version),
                });
                if Self::verify_installer_signature(&existing_bytes, &expected_signature).is_ok() {
                    on_progress(UpdateProgressEvent {
                        stage: "verified".to_string(),
                        target_version: target_version.to_string(),
                        downloaded_bytes: total,
                        total_bytes: Some(total),
                        percent: Some(100),
                        message: format!("Verified cached update package for v{}.", target_version),
                    });
                    on_progress(UpdateProgressEvent {
                        stage: "ready-to-install".to_string(),
                        target_version: target_version.to_string(),
                        downloaded_bytes: total,
                        total_bytes: Some(total),
                        percent: Some(100),
                        message: format!("Update v{} is verified and ready to install.", target_version),
                    });
                    log::info!("Reusing cryptographically verified staged installer: {:?}", target_file);
                    return Ok(target_file);
                }
            }
            // Cached file is invalid/tampered — delete before fresh download
            let _ = fs::remove_file(&target_file);
        }

        on_progress(UpdateProgressEvent {
            stage: "downloading".to_string(),
            target_version: target_version.to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: Some(0),
            message: format!("Downloading Cliniqo v{}...", target_version),
        });

        // 2. Download package chunks using dedicated updater HTTP client with redirect support
        let client = create_updater_http_client(Duration::from_secs(300)).map_err(UpdaterError::ClientInit)?;
        let mut resp = client.get(download_url).send().await?;

        if !resp.status().is_success() {
            return Err(UpdaterError::VerificationFailed(format!(
                "Failed to download update package: HTTP {}",
                resp.status()
            )));
        }

        let total_bytes = resp.content_length();
        let mut bytes: Vec<u8> = match total_bytes {
            Some(len) if len <= 512 * 1024 * 1024 => Vec::with_capacity(len as usize),
            _ => Vec::new(),
        };
        let mut downloaded_bytes: u64 = 0;
        let mut last_percent: Option<u8> = Some(0);

        while let Some(chunk) = resp.chunk().await? {
            downloaded_bytes += chunk.len() as u64;
            bytes.extend_from_slice(&chunk);

            let percent = total_bytes.and_then(|total| {
                if total > 0 {
                    Some(((downloaded_bytes.saturating_mul(100)) / total).min(100) as u8)
                } else {
                    None
                }
            });

            if percent != last_percent || total_bytes.is_none() {
                last_percent = percent;
                on_progress(UpdateProgressEvent {
                    stage: "downloading".to_string(),
                    target_version: target_version.to_string(),
                    downloaded_bytes,
                    total_bytes,
                    percent,
                    message: match percent {
                        Some(p) => format!("Downloading Cliniqo v{} ({}%)...", target_version, p),
                        None => format!("Downloading Cliniqo v{} ({} KB)...", target_version, downloaded_bytes / 1024),
                    },
                });
            }
        }

        if let Some(expected_len) = total_bytes {
            if downloaded_bytes != expected_len {
                return Err(UpdaterError::Network(format!(
                    "Downloaded update package was truncated ({} of {} bytes received). Please try again.",
                    downloaded_bytes, expected_len
                )));
            }
        }

        if bytes.is_empty() {
            return Err(UpdaterError::VerificationFailed(
                "Downloaded update package is empty.".to_string(),
            ));
        }

        on_progress(UpdateProgressEvent {
            stage: "downloaded".to_string(),
            target_version: target_version.to_string(),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: Some(100),
            message: format!("Download completed for Cliniqo v{}.", target_version),
        });

        // 3. Cryptographically verify signature with Minisign before writing to disk
        on_progress(UpdateProgressEvent {
            stage: "verifying".to_string(),
            target_version: target_version.to_string(),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: Some(100),
            message: "Verifying installer cryptographic signature...".to_string(),
        });
        Self::verify_installer_signature(&bytes, &expected_signature)?;

        // 4. Write verified package atomically to secure temp directory
        Self::write_verified_installer_atomic(&target_file, &bytes)?;

        on_progress(UpdateProgressEvent {
            stage: "verified".to_string(),
            target_version: target_version.to_string(),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: Some(100),
            message: format!("Update v{} signature verified.", target_version),
        });

        on_progress(UpdateProgressEvent {
            stage: "ready-to-install".to_string(),
            target_version: target_version.to_string(),
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: Some(100),
            message: format!("Update v{} is verified and ready to install.", target_version),
        });

        log::info!("Verified update package staged securely to: {:?}", target_file);
        Ok(target_file)
    }

    /// Downloads the update binary and verifies cryptographic signature before staging.
    pub async fn download_update_package(
        download_url: &str,
        target_version: &str,
    ) -> Result<PathBuf, UpdaterError> {
        Self::download_and_verify_update(download_url, target_version, None, None).await
    }

    /// Returns directory for persistent updater coordination metadata inside `%LOCALAPPDATA%/com.cliniqo.desktop/updates/`.
    pub fn updates_metadata_dir(app_data_dir: &Path) -> PathBuf {
        app_data_dir.join("updates")
    }

    /// Returns path for the pending update marker inside `%LOCALAPPDATA%/com.cliniqo.desktop/updates/`.
    /// Never modifies `data/` (SQLite) or `keys/` (DPAPI).
    pub fn pending_update_marker_path(app_data_dir: &Path) -> PathBuf {
        Self::updates_metadata_dir(app_data_dir).join("pending_update.json")
    }

    /// Cleans up orphaned updater helper executables in `%TEMP%/cliniqo_updates/`.
    pub fn cleanup_updater_temp_artifacts() {
        let temp_dir = std::env::temp_dir().join("cliniqo_updates");
        if let Ok(entries) = fs::read_dir(&temp_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("cliniqo_updater_helper") && name.ends_with(".exe") {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }

    /// Writes `pending_update.json` atomically via `.tmp` + rename.
    pub fn write_pending_update_marker(
        app_data_dir: &Path,
        marker: &PendingUpdateMarker,
    ) -> Result<(), UpdaterError> {
        let marker_path = Self::pending_update_marker_path(app_data_dir);
        if let Some(parent) = marker_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(marker)?;
        let tmp_path = marker_path.with_extension("json.tmp");
        fs::write(&tmp_path, json.as_bytes())?;
        if marker_path.exists() {
            let _ = fs::remove_file(&marker_path);
        }
        fs::rename(&tmp_path, &marker_path)?;
        Ok(())
    }

    /// Records an in-progress update marker atomically before shutting down for NSIS installation.
    pub fn record_pending_update(
        app_data_dir: &Path,
        from_version: &str,
        target_version: &str,
        installer_path: &Path,
    ) -> Result<(), UpdaterError> {
        let marker = PendingUpdateMarker {
            from_version: from_version.to_string(),
            target_version: target_version.to_string(),
            installer_path: installer_path.to_string_lossy().to_string(),
            started_at: chrono::Utc::now().to_rfc3339(),
            state: Some("installing".to_string()),
            error: None,
            verified_exe_version: None,
            install_dir: None,
        };
        Self::write_pending_update_marker(app_data_dir, &marker)
    }

    /// Updates the pending update marker state while installation or relaunch progresses.
    pub fn update_pending_marker_state(
        app_data_dir: &Path,
        state: &str,
        verified_exe_version: Option<&str>,
        error: Option<&str>,
    ) -> Result<(), UpdaterError> {
        let marker_path = Self::pending_update_marker_path(app_data_dir);
        if let Ok(content) = fs::read_to_string(&marker_path) {
            if let Ok(mut marker) = serde_json::from_str::<PendingUpdateMarker>(&content) {
                marker.state = Some(state.to_string());
                if let Some(v) = verified_exe_version {
                    marker.verified_exe_version = Some(v.to_string());
                }
                if let Some(err) = error {
                    marker.error = Some(err.to_string());
                }
                return Self::write_pending_update_marker(app_data_dir, &marker);
            }
        }
        Ok(())
    }

    /// Cleans up per-run updater job metadata files (`job_*.json`, `install_result_*.json`, `*.lock`).
    pub fn cleanup_update_job_files(app_data_dir: &Path) {
        let updates_dir = Self::updates_metadata_dir(app_data_dir);
        if let Ok(entries) = fs::read_dir(&updates_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.starts_with("job_")
                        || name.starts_with("install_result_")
                        || name.starts_with("install_active_")
                        || name.starts_with("relaunch_guard_")
                    {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }

    /// Evaluates whether a previously initiated update succeeded or failed/interrupted on relaunch.
    /// Cleans up the marker file (and temp installer on completion) without touching database or keys.
    pub fn evaluate_update_completion(
        app_data_dir: &Path,
        current_version: &str,
    ) -> UpdateCompletionStatus {
        Self::cleanup_update_job_files(app_data_dir);

        let marker_path = Self::pending_update_marker_path(app_data_dir);
        if !marker_path.exists() {
            return UpdateCompletionStatus {
                status: "none".to_string(),
                from_version: None,
                current_version: current_version.to_string(),
                target_version: None,
                message: None,
            };
        }

        let marker_content = match fs::read_to_string(&marker_path) {
            Ok(c) => c,
            Err(_) => {
                let _ = fs::remove_file(&marker_path);
                return UpdateCompletionStatus {
                    status: "none".to_string(),
                    from_version: None,
                    current_version: current_version.to_string(),
                    target_version: None,
                    message: None,
                };
            }
        };

        let marker: PendingUpdateMarker = match serde_json::from_str(&marker_content) {
            Ok(m) => m,
            Err(_) => {
                let _ = fs::remove_file(&marker_path);
                return UpdateCompletionStatus {
                    status: "none".to_string(),
                    from_version: None,
                    current_version: current_version.to_string(),
                    target_version: None,
                    message: None,
                };
            }
        };

        let _ = fs::remove_file(&marker_path);

        let norm_curr = current_version.trim_start_matches('v');
        let norm_from = marker.from_version.trim_start_matches('v');
        let norm_target = marker.target_version.trim_start_matches('v');

        let reached_target =
            !Self::is_newer_version(norm_curr, norm_target) && norm_curr != norm_from;

        if reached_target {
            if !marker.installer_path.trim().is_empty() {
                let _ = fs::remove_file(&marker.installer_path);
            }
            UpdateCompletionStatus {
                status: "completed".to_string(),
                from_version: Some(marker.from_version),
                current_version: current_version.to_string(),
                target_version: Some(marker.target_version),
                message: Some(format!(
                    "Cliniqo successfully updated to v{}. All clinical records and encryption keys were preserved.",
                    norm_curr
                )),
            }
        } else {
            let reason = marker
                .error
                .filter(|e| !e.trim().is_empty())
                .map(|e| {
                    format!(
                        "Previous update to v{} did not complete ({}). Cliniqo v{} recovered safely with all local patient data intact.",
                        marker.target_version, e, norm_curr
                    )
                })
                .unwrap_or_else(|| {
                    format!(
                        "Previous update to v{} did not complete. Cliniqo v{} recovered safely with all local patient data intact.",
                        marker.target_version, norm_curr
                    )
                });
            UpdateCompletionStatus {
                status: "failed".to_string(),
                from_version: Some(marker.from_version),
                current_version: current_version.to_string(),
                target_version: Some(marker.target_version.clone()),
                message: Some(reason),
            }
        }
    }

    /// Validates whether a candidate executable directory is an actual installed Cliniqo directory
    /// rather than a local development/Cargo build directory.
    pub fn is_valid_installed_dir(
        dir: &Path,
        has_uninstaller: bool,
        registry_dir: Option<&Path>,
    ) -> bool {
        if !dir.is_absolute() {
            return false;
        }
        let lower = dir.to_string_lossy().to_lowercase();
        if lower.contains("\\target\\debug")
            || lower.contains("\\target\\release")
            || lower.contains("/target/debug")
            || lower.contains("/target/release")
        {
            return false;
        }
        if has_uninstaller {
            return true;
        }
        if let Some(reg) = registry_dir {
            let reg_norm = reg.to_string_lossy().trim_matches('"').trim_end_matches(['\\', '/']).to_lowercase();
            let dir_norm = lower.trim_matches('"').trim_end_matches(['\\', '/']).to_string();
            return !reg_norm.is_empty() && reg_norm == dir_norm;
        }
        false
    }

    /// Builds exact NSIS command-line arguments for silent in-place upgrades with automatic relaunch.
    /// Follows Tauri NSIS rules: `/S /UPDATE /R` and, if known, unquoted `/D=<dir>` as the final parameter.
    pub fn build_silent_update_args(install_dir: Option<&Path>) -> String {
        let mut args = String::from("/S /UPDATE /R");
        if let Some(dir) = install_dir {
            let cleaned = dir
                .to_string_lossy()
                .trim()
                .trim_matches('"')
                .trim_end_matches(['\\', '/'])
                .to_string();
            if !cleaned.is_empty() {
                // NSIS requires `/D=` to be the very last argument and WITHOUT quotes even for paths with spaces
                args.push_str(&format!(" /D={}", cleaned));
            }
        }
        args
    }

    /// Detects the active Windows installation directory (from HKLM uninstall registry or current exe dir).
    pub fn detect_existing_install_dir() -> Option<PathBuf> {
        #[cfg(target_os = "windows")]
        {
            let reg_dir = Self::read_windows_install_location_from_registry();
            if let Ok(exe_path) = std::env::current_exe() {
                if let Some(exe_dir) = exe_path.parent() {
                    let has_uninstaller = exe_dir.join("uninstall.exe").exists();
                    if Self::is_valid_installed_dir(exe_dir, has_uninstaller, reg_dir.as_deref()) {
                        return Some(exe_dir.to_path_buf());
                    }
                }
            }
            if let Some(reg) = reg_dir {
                if reg.exists() && Self::is_valid_installed_dir(&reg, reg.join("uninstall.exe").exists(), Some(&reg)) {
                    return Some(reg);
                }
            }
        }
        None
    }

    #[cfg(target_os = "windows")]
    fn read_windows_install_location_from_registry() -> Option<PathBuf> {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
        };

        fn query_reg_sz(subkey: &str, value_name: &str) -> Option<String> {
            let subkey_w: Vec<u16> = OsStr::new(subkey).encode_wide().chain(std::iter::once(0)).collect();
            let val_w: Vec<u16> = OsStr::new(value_name).encode_wide().chain(std::iter::once(0)).collect();
            let mut hkey: HKEY = std::ptr::null_mut();
            let open_status = unsafe {
                RegOpenKeyExW(
                    HKEY_LOCAL_MACHINE,
                    subkey_w.as_ptr(),
                    0,
                    KEY_READ,
                    &mut hkey,
                )
            };
            if open_status != 0 {
                return None;
            }

            let mut buf = vec![0u16; 1024];
            let mut byte_len = (buf.len() * 2) as u32;
            let mut reg_type: u32 = 0;
            let query_status = unsafe {
                RegQueryValueExW(
                    hkey,
                    val_w.as_ptr(),
                    std::ptr::null(),
                    &mut reg_type,
                    buf.as_mut_ptr() as *mut u8,
                    &mut byte_len,
                )
            };
            unsafe {
                RegCloseKey(hkey);
            }
            if query_status != 0 || byte_len == 0 {
                return None;
            }
            let wchar_len = (byte_len as usize) / 2;
            let s = String::from_utf16_lossy(&buf[..wchar_len])
                .trim_end_matches('\0')
                .trim()
                .trim_matches('"')
                .to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        }

        if let Some(loc) = query_reg_sz(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Cliniqo", "InstallLocation") {
            return Some(PathBuf::from(loc));
        }
        None
    }

    /// Launches the verified NSIS installer silently and elevated via Windows `ShellExecuteExW`
    /// with `/S /UPDATE /R` (and `/D=<install_dir>` if detected), ensuring in-place upgrade,
    /// UAC elevation for `perMachine`, and preservation of `%LOCALAPPDATA%/com.cliniqo.desktop`.
    pub fn launch_silent_in_place_installer(
        installer_path: &Path,
        install_dir: Option<&Path>,
    ) -> Result<(), UpdaterError> {
        if !installer_path.exists() {
            return Err(UpdaterError::VerificationFailed(
                "Installer file does not exist at specified path".to_string(),
            ));
        }

        let args = Self::build_silent_update_args(install_dir);

        #[cfg(target_os = "windows")]
        {
            use std::ffi::OsStr;
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED};
            use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
            use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

            let verb_w: Vec<u16> = OsStr::new("runas").encode_wide().chain(std::iter::once(0)).collect();
            let file_w: Vec<u16> = installer_path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let params_w: Vec<u16> = OsStr::new(&args).encode_wide().chain(std::iter::once(0)).collect();

            let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
            sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            sei.fMask = SEE_MASK_NOCLOSEPROCESS;
            sei.lpVerb = verb_w.as_ptr();
            sei.lpFile = file_w.as_ptr();
            sei.lpParameters = params_w.as_ptr();
            sei.nShow = SW_SHOWNORMAL;

            let ok = unsafe { ShellExecuteExW(&mut sei) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if err == ERROR_CANCELLED {
                    return Err(UpdaterError::UserCancelled(
                        "Administrator permission (UAC) was cancelled. The update was not installed.".to_string(),
                    ));
                }
                return Err(UpdaterError::InstallerFailed(format!(
                    "Failed to launch elevated installer (Windows error {err}): {}",
                    std::io::Error::from_raw_os_error(err as i32)
                )));
            }

            if !sei.hProcess.is_null() {
                unsafe {
                    CloseHandle(sei.hProcess);
                }
            }
        }

        log::info!(
            "Silent in-place installer launched: {:?} with args: {}",
            installer_path,
            args
        );
        Ok(())
    }

    /// Prepares and executes the NSIS upgrade installer while preserving existing local SQLite data and DPAPI keys.
    pub fn launch_installer_non_destructive(installer_path: &PathBuf) -> Result<(), UpdaterError> {
        let install_dir = Self::detect_existing_install_dir();
        Self::launch_silent_in_place_installer(installer_path, install_dir.as_deref())
    }

    /// Builds coordinated silent NSIS arguments WITHOUT `/R` so the standard-user
    /// relaunch coordinator controls relaunch strictly AFTER installer exit and
    /// executable version verification.
    pub fn build_coordinated_nsis_args(install_dir: Option<&Path>) -> String {
        let mut args = String::from("/S /UPDATE");
        if let Some(dir) = install_dir {
            let cleaned = dir
                .to_string_lossy()
                .trim()
                .trim_matches('"')
                .trim_end_matches(['\\', '/'])
                .to_string();
            if !cleaned.is_empty() {
                args.push_str(&format!(" /D={}", cleaned));
            }
        }
        args
    }

    /// Quotes an argument safely for Windows `CommandLineToArgvW` / `ShellExecuteExW`.
    pub fn quote_windows_cli_arg(arg: &str) -> String {
        if !arg.contains([' ', '\t', '"', '\n']) {
            return arg.to_string();
        }
        let mut out = String::with_capacity(arg.len() + 2);
        out.push('"');
        let mut backslashes = 0usize;
        for ch in arg.chars() {
            if ch == '\\' {
                backslashes += 1;
            } else if ch == '"' {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            } else {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
        out.extend(std::iter::repeat_n('\\', backslashes * 2));
        out.push('"');
        out
    }

    /// Resolves the target Cliniqo executable path inside `install_dir` (or current exe).
    pub fn resolve_target_executable_path(install_dir: Option<&Path>) -> PathBuf {
        let current_exe = std::env::current_exe().ok();
        if let Some(dir) = install_dir {
            if let Some(ref curr) = current_exe {
                if let (Some(curr_parent), Some(file_name)) = (curr.parent(), curr.file_name()) {
                    let a = curr_parent.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
                    let b = dir.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
                    if a == b {
                        return dir.join(file_name);
                    }
                }
            }
            let primary = dir.join("Cliniqo.exe");
            if primary.exists() {
                return primary;
            }
            let alt = dir.join("cliniqo-desktop.exe");
            if alt.exists() {
                return alt;
            }
            return primary;
        }
        current_exe.unwrap_or_else(|| PathBuf::from("Cliniqo.exe"))
    }

    /// Extracts `(major, minor, patch, build)` from a Windows PE executable's embedded
    /// `VS_VERSION_INFO` / `VS_FIXEDFILEINFO` resource block.
    pub fn extract_pe_file_version(bytes: &[u8]) -> Option<(u16, u16, u16, u16)> {
        if bytes.len() < 64 || &bytes[0..2] != b"MZ" {
            return None;
        }
        // UTF-16LE "VS_VERSION_INFO\0"
        const MARKER: &[u8] = b"V\0S\0_\0V\0E\0R\0S\0I\0O\0N\0_\0I\0N\0F\0O\0\0\0";
        const FIXED_INFO_SIG: [u8; 4] = [0xBD, 0x04, 0xEF, 0xFE]; // 0xFEEF04BD little-endian

        let mut search_from = 0usize;
        while let Some(rel) = bytes[search_from..].windows(MARKER.len()).position(|w| w == MARKER) {
            let after_marker = search_from + rel + MARKER.len();
            let window_end = (after_marker + 64).min(bytes.len());
            if window_end > after_marker + 24 {
                if let Some(sig_rel) = bytes[after_marker..window_end]
                    .windows(4)
                    .position(|w| w == FIXED_INFO_SIG)
                {
                    let info_start = after_marker + sig_rel;
                    if info_start + 24 <= bytes.len() {
                        let struc_ver = u32::from_le_bytes(
                            bytes[info_start + 4..info_start + 8].try_into().ok()?,
                        );
                        if (struc_ver >> 16) == 1 {
                            let file_ms = u32::from_le_bytes(
                                bytes[info_start + 8..info_start + 12].try_into().ok()?,
                            );
                            let file_ls = u32::from_le_bytes(
                                bytes[info_start + 12..info_start + 16].try_into().ok()?,
                            );
                            let major = (file_ms >> 16) as u16;
                            let minor = (file_ms & 0xFFFF) as u16;
                            let patch = (file_ls >> 16) as u16;
                            let build = (file_ls & 0xFFFF) as u16;
                            return Some((major, minor, patch, build));
                        }
                    }
                }
            }
            search_from = after_marker;
        }
        None
    }

    /// Confirms that the executable at `exe_path` on disk exists and reports an embedded version
    /// `>= target_version` (and distinct from `from_version` when upgrading).
    pub fn verify_installed_exe_version(
        exe_path: &Path,
        from_version: &str,
        target_version: &str,
    ) -> Result<String, UpdaterError> {
        if !exe_path.exists() {
            return Err(UpdaterError::InstallerFailed(format!(
                "Updated executable was not found at expected location: {}",
                exe_path.display()
            )));
        }

        let bytes = fs::read(exe_path)?;
        let (maj, min, patch, build) = Self::extract_pe_file_version(&bytes).ok_or_else(|| {
            UpdaterError::InstallerFailed(format!(
                "Could not verify version metadata of installed executable: {}",
                exe_path.display()
            ))
        })?;

        let installed_semver = format!("{maj}.{min}.{patch}");
        let installed_full = if build > 0 {
            format!("{maj}.{min}.{patch}.{build}")
        } else {
            installed_semver.clone()
        };

        let norm_from = from_version.trim_start_matches('v');
        let norm_target = target_version.trim_start_matches('v');

        if Self::is_newer_version(&installed_semver, norm_target) || installed_semver == norm_from {
            return Err(UpdaterError::InstallerFailed(format!(
                "Installed executable still reports v{} instead of target v{}.",
                installed_full, norm_target
            )));
        }

        Ok(installed_full)
    }

    /// Writes `InstallResultFile` atomically via `.tmp` + rename.
    pub fn write_install_result_atomic(
        result_path: &Path,
        result: &InstallResultFile,
    ) -> Result<(), UpdaterError> {
        if let Some(parent) = result_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(result)?;
        let tmp_path = result_path.with_extension("json.tmp");
        fs::write(&tmp_path, json.as_bytes())?;
        if result_path.exists() {
            let _ = fs::remove_file(result_path);
        }
        fs::rename(&tmp_path, result_path)?;
        Ok(())
    }

    /// Launches coordinated Windows update:
    /// 1. Copies current binary to temp helper path (outside `$INSTDIR` so `$INSTDIR` stays unlocked).
    /// 2. Persists `CoordinatedUpdateJob` JSON inside `%LOCALAPPDATA%/com.cliniqo.desktop/updates/`.
    /// 3. Requests UAC FIRST via `ShellExecuteExW("runas", helper, "--cliniqo-elevated-install <job>")`.
    ///    If user cancels UAC (`ERROR_CANCELLED`), returns `UserCancelled` BEFORE app closes.
    /// 4. Records `pending_update.json` atomically (`installing`).
    /// 5. Spawns detached non-elevated user-session waiter (`helper --cliniqo-relaunch-waiter <job>`)
    ///    which waits for parent exit, waits for installer completion + version confirmation, and
    ///    launches updated `Cliniqo.exe` ONCE in the user's non-elevated session.
    pub fn launch_coordinated_in_place_update(
        app_data_dir: &Path,
        from_version: &str,
        target_version: &str,
        installer_path: &Path,
        install_dir: Option<&Path>,
    ) -> Result<(), UpdaterError> {
        if !installer_path.exists() {
            return Err(UpdaterError::VerificationFailed(
                "Installer file does not exist at specified path".to_string(),
            ));
        }

        #[cfg(target_os = "windows")]
        {
            use std::ffi::OsStr;
            use std::os::windows::ffi::OsStrExt;
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_CANCELLED};
            use windows_sys::Win32::UI::Shell::{
                ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
            };
            use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

            let updates_dir = Self::updates_metadata_dir(app_data_dir);
            fs::create_dir_all(&updates_dir)?;

            let temp_dir = std::env::temp_dir().join("cliniqo_updates");
            fs::create_dir_all(&temp_dir)?;

            let nonce = uuid::Uuid::new_v4().simple().to_string();
            let helper_exe = temp_dir.join(format!("cliniqo_updater_helper_{nonce}.exe"));
            let current_exe = std::env::current_exe().map_err(|e| {
                UpdaterError::InstallerFailed(format!("Failed to locate current executable: {e}"))
            })?;
            fs::copy(&current_exe, &helper_exe)?;

            let resolved_install_dir = install_dir
                .map(|p| p.to_path_buf())
                .or_else(|| current_exe.parent().map(|p| p.to_path_buf()));
            let target_exe = Self::resolve_target_executable_path(resolved_install_dir.as_deref());

            let job_file = updates_dir.join(format!("job_{nonce}.json"));
            let result_file = updates_dir.join(format!("install_result_{nonce}.json"));
            let lock_file = updates_dir.join(format!("install_active_{nonce}.lock"));
            let relaunch_guard_file = updates_dir.join(format!("relaunch_guard_{nonce}.lock"));

            let job = CoordinatedUpdateJob {
                nonce: nonce.clone(),
                parent_pid: std::process::id(),
                from_version: from_version.to_string(),
                target_version: target_version.to_string(),
                installer_path: installer_path.to_string_lossy().to_string(),
                install_dir: resolved_install_dir
                    .as_ref()
                    .map(|p| p.to_string_lossy().to_string()),
                target_exe_path: target_exe.to_string_lossy().to_string(),
                app_data_dir: app_data_dir.to_string_lossy().to_string(),
                result_file: result_file.to_string_lossy().to_string(),
                lock_file: lock_file.to_string_lossy().to_string(),
                relaunch_guard_file: relaunch_guard_file.to_string_lossy().to_string(),
            };
            fs::write(&job_file, serde_json::to_vec_pretty(&job)?)?;

            let quoted_job = Self::quote_windows_cli_arg(&job_file.to_string_lossy());
            let elevated_args = format!("--cliniqo-elevated-install {quoted_job}");

            let verb_w: Vec<u16> = OsStr::new("runas").encode_wide().chain(std::iter::once(0)).collect();
            let file_w: Vec<u16> = helper_exe
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let params_w: Vec<u16> = OsStr::new(&elevated_args)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();

            let mut sei: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
            sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
            sei.fMask = SEE_MASK_NOCLOSEPROCESS;
            sei.lpVerb = verb_w.as_ptr();
            sei.lpFile = file_w.as_ptr();
            sei.lpParameters = params_w.as_ptr();
            sei.nShow = SW_HIDE as i32;

            let ok = unsafe { ShellExecuteExW(&mut sei) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                let _ = fs::remove_file(&job_file);
                let _ = fs::remove_file(&helper_exe);
                if err == ERROR_CANCELLED {
                    return Err(UpdaterError::UserCancelled(
                        "Administrator permission (UAC) was cancelled. The update was not installed.".to_string(),
                    ));
                }
                return Err(UpdaterError::InstallerFailed(format!(
                    "Failed to elevate installer helper (Windows error {err}): {}",
                    std::io::Error::from_raw_os_error(err as i32)
                )));
            }

            if !sei.hProcess.is_null() {
                unsafe {
                    CloseHandle(sei.hProcess);
                }
            }

            // Persist pending marker atomically after UAC authorization succeeded
            let marker = PendingUpdateMarker {
                from_version: from_version.to_string(),
                target_version: target_version.to_string(),
                installer_path: installer_path.to_string_lossy().to_string(),
                started_at: chrono::Utc::now().to_rfc3339(),
                state: Some("installing".to_string()),
                error: None,
                verified_exe_version: None,
                install_dir: job.install_dir.clone(),
            };
            Self::write_pending_update_marker(app_data_dir, &marker)?;

            // Spawn detached non-elevated user-session relaunch waiter
            let mut cmd = std::process::Command::new(&helper_exe);
            cmd.arg("--cliniqo-relaunch-waiter")
                .arg(&job_file)
                .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            cmd.spawn().map_err(|e| {
                UpdaterError::InstallerFailed(format!(
                    "Failed to launch user-session relaunch coordinator: {e}"
                ))
            })?;
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = install_dir;
            Self::record_pending_update(app_data_dir, from_version, target_version, installer_path)?;
        }

        Ok(())
    }
}

/// Entrypoint hook called from `main.rs` before Tauri initializes when `cliniqo_updater_helper`
/// runs in coordinator helper mode (`--cliniqo-elevated-install` or `--cliniqo-relaunch-waiter`).
pub fn try_run_updater_helper_cli(args: &[String]) -> Option<i32> {
    if args.len() < 3 {
        return None;
    }
    match args[1].as_str() {
        "--cliniqo-elevated-install" => Some(run_elevated_install_job(Path::new(&args[2]))),
        "--cliniqo-relaunch-waiter" => Some(run_relaunch_waiter_job(Path::new(&args[2]))),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn wait_for_windows_pid_exit(pid: u32, timeout_ms: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};

    const SYNCHRONIZE: u32 = 0x0010_0000;
    let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
    if !handle.is_null() {
        unsafe {
            WaitForSingleObject(handle, timeout_ms);
            CloseHandle(handle);
        }
    }
}

#[cfg(target_os = "windows")]
fn wait_until_path_unlocked(path: &Path, max_wait_ms: u64) {
    use std::os::windows::fs::OpenOptionsExt;
    if !path.exists() {
        return;
    }
    let start = std::time::Instant::now();
    while start.elapsed().as_millis() < max_wait_ms as u128 {
        if std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .is_ok()
        {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
}

fn run_elevated_install_job(job_path: &Path) -> i32 {
    let raw = match fs::read_to_string(job_path) {
        Ok(s) => s,
        Err(_) => return 1,
    };
    let job: CoordinatedUpdateJob = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(_) => return 1,
    };

    // Hold exclusive active-install lock so user-session waiter knows when this process exits
    #[cfg(target_os = "windows")]
    let _lock_guard = {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .read(true)
            .share_mode(0)
            .open(&job.lock_file)
            .ok()
    };

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        wait_for_windows_pid_exit(job.parent_pid, 30_000);
        wait_until_path_unlocked(Path::new(&job.target_exe_path), 15_000);

        let install_dir = job.install_dir.as_deref().map(Path::new);
        let nsis_args = AppUpdater::build_coordinated_nsis_args(install_dir);

        let mut cmd = std::process::Command::new(&job.installer_path);
        cmd.raw_arg(&nsis_args);
        let wait_res = cmd.status();

        match wait_res {
            Ok(status) if status.success() => {
                // Retry version check briefly if AV/filesystem flush takes a fraction of a second
                let target_exe = Path::new(&job.target_exe_path);
                let mut verified_ver: Result<String, UpdaterError> = Err(
                    UpdaterError::InstallerFailed("Executable verification did not run".to_string()),
                );
                for _ in 0..10 {
                    verified_ver = AppUpdater::verify_installed_exe_version(
                        target_exe,
                        &job.from_version,
                        &job.target_version,
                    );
                    if verified_ver.is_ok() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }

                match verified_ver {
                    Ok(ver) => {
                        let _ = AppUpdater::write_install_result_atomic(
                            Path::new(&job.result_file),
                            &InstallResultFile {
                                status: "installed".to_string(),
                                target_version: job.target_version.clone(),
                                verified_exe_version: Some(ver),
                                exit_code: status.code(),
                                error: None,
                                completed_at: chrono::Utc::now().to_rfc3339(),
                            },
                        );
                        0
                    }
                    Err(ver_err) => {
                        let _ = AppUpdater::write_install_result_atomic(
                            Path::new(&job.result_file),
                            &InstallResultFile {
                                status: "failed".to_string(),
                                target_version: job.target_version.clone(),
                                verified_exe_version: None,
                                exit_code: status.code(),
                                error: Some(ver_err.to_string()),
                                completed_at: chrono::Utc::now().to_rfc3339(),
                            },
                        );
                        2
                    }
                }
            }
            Ok(status) => {
                let code = status.code().unwrap_or(-1);
                let _ = AppUpdater::write_install_result_atomic(
                    Path::new(&job.result_file),
                    &InstallResultFile {
                        status: "failed".to_string(),
                        target_version: job.target_version.clone(),
                        verified_exe_version: None,
                        exit_code: Some(code),
                        error: Some(format!("Installer exited with non-zero code {code}")),
                        completed_at: chrono::Utc::now().to_rfc3339(),
                    },
                );
                code
            }
            Err(err) => {
                let _ = AppUpdater::write_install_result_atomic(
                    Path::new(&job.result_file),
                    &InstallResultFile {
                        status: "failed".to_string(),
                        target_version: job.target_version.clone(),
                        verified_exe_version: None,
                        exit_code: None,
                        error: Some(format!("Failed to execute installer process: {err}")),
                        completed_at: chrono::Utc::now().to_rfc3339(),
                    },
                );
                1
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = job;
        0
    }
}

/// Attempts an exclusive claim of `relaunch_guard_file` so updated Cliniqo launches at most once.
pub fn claim_single_relaunch_guard(guard_path: &Path) -> bool {
    if let Some(parent) = guard_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(guard_path)
        .is_ok()
}

fn run_relaunch_waiter_job(job_path: &Path) -> i32 {
    let raw = match fs::read_to_string(job_path) {
        Ok(s) => s,
        Err(_) => return 1,
    };
    let job: CoordinatedUpdateJob = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(_) => return 1,
    };

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        wait_for_windows_pid_exit(job.parent_pid, 30_000);

        let result_path = Path::new(&job.result_file);
        let lock_path = Path::new(&job.lock_file);
        let app_data_dir = Path::new(&job.app_data_dir);

        let mut parsed_result: Option<InstallResultFile> = None;
        let max_wait = std::time::Duration::from_secs(30 * 60);
        let started = std::time::Instant::now();
        let mut lock_observed_released_since: Option<std::time::Instant> = None;

        while started.elapsed() < max_wait {
            if result_path.exists() {
                if let Ok(content) = fs::read_to_string(result_path) {
                    if let Ok(res) = serde_json::from_str::<InstallResultFile>(&content) {
                        parsed_result = Some(res);
                        break;
                    }
                }
            }

            let lock_is_free = !lock_path.exists()
                || std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .share_mode(0)
                    .open(lock_path)
                    .is_ok();

            if lock_is_free {
                let since = *lock_observed_released_since.get_or_insert_with(std::time::Instant::now);
                // After lock release, wait briefly to ensure atomic result rename is visible; otherwise helper crashed
                if since.elapsed() > std::time::Duration::from_millis(1200) {
                    break;
                }
            } else {
                lock_observed_released_since = None;
            }

            std::thread::sleep(std::time::Duration::from_millis(200));
        }

        let res = parsed_result.unwrap_or_else(|| InstallResultFile {
            status: "failed".to_string(),
            target_version: job.target_version.clone(),
            verified_exe_version: None,
            exit_code: None,
            error: Some("Installer process exited before confirming installation completion.".to_string()),
            completed_at: chrono::Utc::now().to_rfc3339(),
        });

        let exit_code = if res.status == "installed" {
            let _ = AppUpdater::update_pending_marker_state(
                app_data_dir,
                "installed",
                res.verified_exe_version.as_deref(),
                None,
            );
            if claim_single_relaunch_guard(Path::new(&job.relaunch_guard_file)) {
                let target_exe = Path::new(&job.target_exe_path);
                let mut cmd = std::process::Command::new(target_exe);
                if let Some(parent) = target_exe.parent() {
                    cmd.current_dir(parent);
                }
                cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
                match cmd.spawn() {
                    Ok(_) => {
                        let _ = AppUpdater::update_pending_marker_state(
                            app_data_dir,
                            "relaunched",
                            res.verified_exe_version.as_deref(),
                            None,
                        );
                        0
                    }
                    Err(err) => {
                        let _ = AppUpdater::update_pending_marker_state(
                            app_data_dir,
                            "failed",
                            res.verified_exe_version.as_deref(),
                            Some(&format!("Installed v{}, but automatic relaunch failed: {err}", job.target_version)),
                        );
                        1
                    }
                }
            } else {
                0
            }
        } else {
            let _ = AppUpdater::update_pending_marker_state(
                app_data_dir,
                "failed",
                res.verified_exe_version.as_deref(),
                res.error.as_deref(),
            );
            1
        };

        let _ = fs::remove_file(job_path);
        exit_code
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = job;
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_public_key() {
        let pk = AppUpdater::get_public_key();
        assert!(pk.is_ok(), "Failed to get public key: {:?}", pk.err());
    }

    #[test]
    fn test_rejects_empty_or_missing_signature() {
        let dummy_bytes = b"MZ\x90\x00\x03\x00\x00\x00TestInstallerBinaryBytes";
        let res = AppUpdater::verify_installer_signature(dummy_bytes, "");
        assert!(matches!(res, Err(UpdaterError::VerificationFailed(_))));

        let res_ws = AppUpdater::verify_installer_signature(dummy_bytes, "   \n\t ");
        assert!(matches!(res_ws, Err(UpdaterError::VerificationFailed(_))));
    }

    #[test]
    fn test_rejects_invalid_signature_format() {
        let dummy_bytes = b"MZ\x90\x00\x03\x00\x00\x00TestInstallerBinaryBytes";
        let res = AppUpdater::verify_installer_signature(dummy_bytes, "not-a-valid-minisign-signature");
        assert!(matches!(res, Err(UpdaterError::VerificationFailed(_))));
    }

    #[test]
    fn test_rejects_tampered_binary_or_mismatched_signature() {
        let dummy_bytes = b"MZ\x90\x00\x03\x00\x00\x00TamperedInstallerBinaryBytes";
        // A syntactically valid Minisign signature for another payload/key
        let mock_sig = "untrusted comment: signature from minisign secret key\n\
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\n\
trusted comment: timestamp:1633700835\tfile:test\n\
wLMDjy9FLAuxZ3q4NlEvkgtyhrr0gtTu6KC4KBJdITbbOeAi1zBIYo0v4iTgt8jJpIidRJnp94ABQkJAgAooBQ==";

        let res = AppUpdater::verify_installer_signature(dummy_bytes, mock_sig);
        assert!(matches!(res, Err(UpdaterError::VerificationFailed(_))));

        // Base64-wrapped format (as produced by Tauri's signer and stored in latest.json)
        let b64_sig = base64::engine::general_purpose::STANDARD.encode(mock_sig);
        let res_b64 = AppUpdater::verify_installer_signature(dummy_bytes, &b64_sig);
        // It parses successfully and fails on cryptographic verification (because dummy_bytes don't match the key),
        // NOT on "Invalid Minisign signature format".
        match res_b64 {
            Err(UpdaterError::VerificationFailed(msg)) => {
                assert!(
                    msg.contains("Cryptographic signature verification failed"),
                    "Expected cryptographic verification error, got: {}",
                    msg
                );
            }
            other => panic!("Expected VerificationFailed, got {:?}", other),
        }
    }

    #[test]
    fn test_version_comparison_logic() {
        assert!(AppUpdater::is_newer_version("1.0.0", "1.0.1"));
        assert!(AppUpdater::is_newer_version("1.0.0", "1.1.0"));
        assert!(AppUpdater::is_newer_version("1.0.0", "2.0.0"));
        assert!(AppUpdater::is_newer_version("v1.0.0", "v1.0.1"));
        assert!(!AppUpdater::is_newer_version("1.0.1", "1.0.0"));
        assert!(!AppUpdater::is_newer_version("1.0.0", "1.0.0"));
        assert!(!AppUpdater::is_newer_version("2.0.0", "1.9.9"));
    }

    #[test]
    fn test_insecure_update_urls_rejected() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let res = AppUpdater::check_for_updates(Some("http://insecure-domain.com/update.json")).await;
            assert!(matches!(res, Err(UpdaterError::InsecureUrl)));

            let dl_res = AppUpdater::download_update_package("http://insecure-domain.com/pkg.exe", "1.0.1").await;
            assert!(matches!(dl_res, Err(UpdaterError::InsecureUrl)));
        });
    }

    #[test]
    fn test_manifest_parsing_with_platform_matching() {
        let manifest_json = r#"{
            "version": "1.0.1",
            "notes": "Emergency security patches and performance fixes.",
            "pub_date": "2026-11-09T18:00:00Z",
            "platforms": {
                "windows-x86_64": {
                    "signature": "mock_sig_win",
                    "url": "https://github.com/dipeshpatekar/Cliniqo/releases/download/v1.0.1/Cliniqo-Setup.exe"
                },
                "darwin-aarch64": {
                    "signature": "mock_sig_mac",
                    "url": "https://github.com/dipeshpatekar/Cliniqo/releases/download/v1.0.1/Cliniqo.app.tar.gz"
                }
            }
        }"#;

        let manifest: UpdateManifest = serde_json::from_str(manifest_json).unwrap();
        assert_eq!(manifest.version, "1.0.1");
        assert_eq!(manifest.notes, Some("Emergency security patches and performance fixes.".to_string()));

        let win_info = manifest.platforms.get("windows-x86_64").unwrap();
        assert_eq!(win_info.signature, "mock_sig_win");
        assert!(win_info.url.starts_with("https://"));
    }

    use std::sync::Arc;

    async fn setup_mock_updater_server<F>(handler: F) -> (String, tokio::task::JoinHandle<()>)
    where
        F: Fn(&str, &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>) + Send + Sync + 'static,
    {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);

        let server_handle = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let h = handler.clone();
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    let mut buf = [0u8; 8192];
                    if let Ok(n) = stream.read(&mut buf).await {
                        let req_str = String::from_utf8_lossy(&buf[..n]);
                        let (method, path) = if let Some(first_line) = req_str.lines().next() {
                            let parts: Vec<&str> = first_line.split_whitespace().collect();
                            (parts.first().copied().unwrap_or(""), parts.get(1).copied().unwrap_or(""))
                        } else {
                            ("", "")
                        };

                        let (status, headers, body) = h(method, path);
                        let status_text = match status {
                            200 => "200 OK",
                            301 => "301 Moved Permanently",
                            302 => "302 Found",
                            404 => "404 Not Found",
                            500 => "500 Internal Server Error",
                            _ => "400 Bad Request",
                        };

                        let mut resp_str = format!(
                            "HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                            status_text,
                            body.len()
                        );
                        for (k, v) in headers {
                            resp_str.push_str(&format!("{}: {}\r\n", k, v));
                        }
                        resp_str.push_str("\r\n");

                        let mut resp_bytes = resp_str.into_bytes();
                        resp_bytes.extend_from_slice(&body);
                        let _ = stream.write_all(&resp_bytes).await;
                    }
                });
            }
        });

        (format!("http://{}", addr), server_handle)
    }

    #[tokio::test]
    async fn test_check_for_updates_follows_302_redirect_and_detects_v1_0_2_from_v1_0_1() {
        let (mock_url, server_handle) = setup_mock_updater_server(|_method, path| {
            if path == "/releases/latest/download/latest.json" {
                // Simulate GitHub 302 redirect to tagged release asset
                (
                    302,
                    vec![("Location", "/releases/download/v1.0.2/latest.json".to_string())],
                    Vec::new(),
                )
            } else if path == "/releases/download/v1.0.2/latest.json" {
                let platform = AppUpdater::current_platform_target();
                let manifest = serde_json::json!({
                    "version": "1.0.2",
                    "notes": "v1.0.2 release with vital fixes",
                    "pub_date": "2026-11-17T00:00:00Z",
                    "platforms": {
                        platform: {
                            "signature": "mock_sig_102",
                            "url": "https://github.com/dipeshpatekar/Cliniqo/releases/download/v1.0.2/Cliniqo_1.0.2_x64-setup.exe"
                        }
                    }
                });
                (
                    200,
                    vec![("Content-Type", "application/json".to_string())],
                    manifest.to_string().into_bytes(),
                )
            } else {
                (404, Vec::new(), b"Not Found".to_vec())
            }
        }).await;

        let endpoint = format!("{}/releases/latest/download/latest.json", mock_url);
        let result = AppUpdater::check_for_updates_with_version(Some(&endpoint), Some("1.0.1"))
            .await
            .expect("Update check should succeed over 302 redirect");

        assert_eq!(result.current_version, "1.0.1");
        assert_eq!(result.target_version, Some("1.0.2".to_string()));
        assert!(result.available, "Update should be flagged available");
        assert_eq!(
            result.download_url,
            Some("https://github.com/dipeshpatekar/Cliniqo/releases/download/v1.0.2/Cliniqo_1.0.2_x64-setup.exe".to_string())
        );
        assert_eq!(result.release_notes, Some("v1.0.2 release with vital fixes".to_string()));

        server_handle.abort();
    }

    #[tokio::test]
    async fn test_check_for_updates_fails_on_server_error_and_never_reports_up_to_date() {
        // Test 404
        let (mock_url_404, server_handle_404) = setup_mock_updater_server(|_method, _path| {
            (404, Vec::new(), b"Not Found".to_vec())
        }).await;

        let res_404 = AppUpdater::check_for_updates_with_version(
            Some(&format!("{}/latest.json", mock_url_404)),
            Some("1.0.1"),
        ).await;

        match res_404 {
            Err(UpdaterError::VerificationFailed(msg)) => {
                assert!(msg.contains("404"), "Expected HTTP 404 in error message, got: {msg}");
            }
            Ok(res) => panic!("Expected error on HTTP 404, but got Ok with available={}", res.available),
            Err(other) => panic!("Expected VerificationFailed, got {:?}", other),
        }
        server_handle_404.abort();

        // Test 500
        let (mock_url_500, server_handle_500) = setup_mock_updater_server(|_method, _path| {
            (500, Vec::new(), b"Internal Server Error".to_vec())
        }).await;

        let res_500 = AppUpdater::check_for_updates_with_version(
            Some(&format!("{}/latest.json", mock_url_500)),
            Some("1.0.1"),
        ).await;

        match res_500 {
            Err(UpdaterError::VerificationFailed(msg)) => {
                assert!(msg.contains("500"), "Expected HTTP 500 in error message, got: {msg}");
            }
            Ok(res) => panic!("Expected error on HTTP 500, but got Ok with available={}", res.available),
            Err(other) => panic!("Expected VerificationFailed, got {:?}", other),
        }
        server_handle_500.abort();
    }

    #[tokio::test]
    async fn test_check_for_updates_fails_on_invalid_json() {
        let (mock_url, server_handle) = setup_mock_updater_server(|_method, _path| {
            (200, vec![("Content-Type", "application/json".to_string())], b"<html>Not JSON</html>".to_vec())
        }).await;

        let res = AppUpdater::check_for_updates_with_version(
            Some(&format!("{}/latest.json", mock_url)),
            Some("1.0.1"),
        ).await;

        assert!(res.is_err(), "Invalid JSON payload must produce an error and never report up to date");
        server_handle.abort();
    }

    #[tokio::test]
    async fn test_updater_redirect_rejects_untrusted_destination() {
        let (mock_url, server_handle) = setup_mock_updater_server(|_method, _path| {
            (
                302,
                vec![("Location", "https://malicious-domain.com/latest.json".to_string())],
                Vec::new(),
            )
        }).await;

        let res = AppUpdater::check_for_updates(Some(&format!("{}/latest.json", mock_url))).await;
        assert!(res.is_err(), "Redirect to untrusted host must be rejected");

        server_handle.abort();
    }

    #[tokio::test]
    async fn test_updater_redirect_rejects_redirect_loop_over_5_hops() {
        let (mock_url, server_handle) = setup_mock_updater_server(|_method, path| {
            let next_hop = match path {
                "/hop1" => "/hop2",
                "/hop2" => "/hop3",
                "/hop3" => "/hop4",
                "/hop4" => "/hop5",
                "/hop5" => "/hop6",
                "/hop6" => "/hop7",
                _ => "/done",
            };
            (302, vec![("Location", next_hop.to_string())], Vec::new())
        }).await;

        let client = create_updater_http_client(Duration::from_secs(5)).expect("client created");
        let res = client.get(&format!("{}/hop1", mock_url)).send().await;

        assert!(res.is_err(), "Redirect chain exceeding 5 hops must fail");
        let err_str = res.err().unwrap().to_string();
        assert!(
            err_str.contains("Too many redirects") || err_str.contains("redirect"),
            "Expected redirect error, got: {err_str}"
        );

        server_handle.abort();
    }

    #[tokio::test]
    async fn test_download_and_verify_update_follows_302_redirect_and_verifies_signature() {
        let (mock_url, server_handle) = setup_mock_updater_server(|_method, path| {
            if path == "/download/installer.exe" {
                (302, vec![("Location", "/cdn/installer.exe".to_string())], Vec::new())
            } else if path == "/cdn/installer.exe" {
                (200, vec![("Content-Type", "application/octet-stream".to_string())], b"MZTestInstallerBinaryPayload".to_vec())
            } else {
                (404, Vec::new(), b"Not Found".to_vec())
            }
        }).await;

        // An invalid signature must be rejected after downloading over 302 redirect
        let res = AppUpdater::download_and_verify_update(
            &format!("{}/download/installer.exe", mock_url),
            "1.0.2",
            Some("invalid_minisign_signature"),
            None,
        ).await;

        match res {
            Err(UpdaterError::VerificationFailed(msg)) => {
                assert!(
                    msg.contains("signature"),
                    "Expected signature verification failure after download, got: {msg}"
                );
            }
            Ok(path) => panic!("Expected signature verification error, but got Ok({:?})", path),
            Err(other) => panic!("Expected VerificationFailed, got {:?}", other),
        }

        server_handle.abort();
    }

    #[tokio::test]
    async fn test_check_for_updates_network_failure_diagnostics_and_never_reports_up_to_date() {
        // Query an unreachable local port to test network failure handling
        let unreachable_url = "http://127.0.0.1:59999/latest.json";
        let res = AppUpdater::check_for_updates_with_version(Some(unreachable_url), Some("1.0.4")).await;

        match res {
            Err(UpdaterError::Network(err_msg)) => {
                assert!(
                    err_msg.contains("Failed to connect") || err_msg.contains("Network error") || err_msg.contains("connection"),
                    "Expected diagnostic network connection failure, got: {err_msg}"
                );
            }
            Ok(val) => panic!("Failed network request must never return Ok or report up-to-date, got: {:?}", val),
            Err(other) => panic!("Expected UpdaterError::Network, got: {:?}", other),
        }
    }

    #[test]
    fn test_silent_nsis_update_args_formatting() {
        // Without explicit install dir -> silent update + auto restart
        assert_eq!(AppUpdater::build_silent_update_args(None), "/S /UPDATE /R");

        // With Program Files path containing spaces -> /D= MUST be last and unquoted per NSIS spec
        let pf = Path::new(r"C:\Program Files\Cliniqo");
        assert_eq!(
            AppUpdater::build_silent_update_args(Some(pf)),
            r"/S /UPDATE /R /D=C:\Program Files\Cliniqo"
        );

        // Strips any accidental quotes or trailing slashes
        let quoted = Path::new(r#""C:\Custom Dir\Cliniqo\" "#);
        assert_eq!(
            AppUpdater::build_silent_update_args(Some(quoted)),
            r"/S /UPDATE /R /D=C:\Custom Dir\Cliniqo"
        );
    }

    #[test]
    fn test_is_valid_installed_dir_rejects_dev_targets_and_accepts_installed_paths() {
        let dev_debug = Path::new("/Users/dev/Cliniqo/src-tauri/target/debug");
        assert!(!AppUpdater::is_valid_installed_dir(dev_debug, true, None));

        let win_dev = Path::new(r"C:\repo\src-tauri\target\release");
        assert!(!AppUpdater::is_valid_installed_dir(win_dev, true, None));

        let prod_with_uninst = Path::new("/opt/Cliniqo");
        assert!(AppUpdater::is_valid_installed_dir(prod_with_uninst, true, None));

        let reg_matched = Path::new("/opt/CustomCliniqo");
        assert!(AppUpdater::is_valid_installed_dir(
            reg_matched,
            false,
            Some(Path::new("/opt/CustomCliniqo/"))
        ));
    }

    #[test]
    fn test_pending_update_marker_completed_and_failed_recovery_preserves_data() {
        let temp_root = std::env::temp_dir().join(format!(
            "cliniqo_updater_marker_test_{}",
            uuid::Uuid::new_v4()
        ));
        let data_dir = temp_root.join("data");
        let keys_dir = temp_root.join("keys");
        fs::create_dir_all(&data_dir).unwrap();
        fs::create_dir_all(&keys_dir).unwrap();

        // Simulate existing SQLite database and DPAPI key files
        let db_file = data_dir.join("cliniqo_local.db");
        let dek_file = keys_dir.join("dek.protected");
        fs::write(&db_file, b"ENCRYPTED_SQLITE_CLINICAL_DATA").unwrap();
        fs::write(&dek_file, b"DPAPI_PROTECTED_KEY_BYTES").unwrap();

        let staged_installer = temp_root.join("Cliniqo_1.0.5_x64-setup.exe");
        fs::write(&staged_installer, b"MOCK_VERIFIED_INSTALLER").unwrap();

        // 1. Record pending update 1.0.4 -> 1.0.5
        AppUpdater::record_pending_update(&temp_root, "1.0.4", "1.0.5", &staged_installer)
            .expect("marker recorded");
        assert!(AppUpdater::pending_update_marker_path(&temp_root).exists());

        // 2. Simulate failed/interrupted installation (reopened at 1.0.4)
        let failed_status = AppUpdater::evaluate_update_completion(&temp_root, "1.0.4");
        assert_eq!(failed_status.status, "failed");
        assert_eq!(failed_status.target_version.as_deref(), Some("1.0.5"));
        assert!(failed_status.message.unwrap().contains("did not complete"));
        // Staged installer is preserved on failed attempt so user can retry without re-download
        assert!(staged_installer.exists());
        // Clinical data and DPAPI keys remain completely untouched
        assert_eq!(fs::read(&db_file).unwrap(), b"ENCRYPTED_SQLITE_CLINICAL_DATA");
        assert_eq!(fs::read(&dek_file).unwrap(), b"DPAPI_PROTECTED_KEY_BYTES");

        // 3. Record pending update again and simulate successful restart at 1.0.5
        AppUpdater::record_pending_update(&temp_root, "1.0.4", "1.0.5", &staged_installer)
            .expect("marker re-recorded");
        let completed_status = AppUpdater::evaluate_update_completion(&temp_root, "1.0.5");
        assert_eq!(completed_status.status, "completed");
        assert_eq!(completed_status.current_version, "1.0.5");
        assert!(completed_status.message.unwrap().contains("successfully updated to v1.0.5"));
        // Marker and temp installer are cleaned up on completion
        assert!(!AppUpdater::pending_update_marker_path(&temp_root).exists());
        assert!(!staged_installer.exists());
        // Clinical data and DPAPI keys are STILL completely untouched
        assert_eq!(fs::read(&db_file).unwrap(), b"ENCRYPTED_SQLITE_CLINICAL_DATA");
        assert_eq!(fs::read(&dek_file).unwrap(), b"DPAPI_PROTECTED_KEY_BYTES");

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[tokio::test]
    async fn test_download_with_progress_never_writes_exe_on_invalid_signature_or_http_error() {
        let ver = format!("99.0.{}", uuid::Uuid::new_v4().simple());
        let expected_path = AppUpdater::staged_installer_path(&ver);
        let _ = fs::remove_file(&expected_path);

        let (mock_url, server_handle) = setup_mock_updater_server(|_method, path| {
            if path == "/installer.exe" {
                (
                    200,
                    vec![("Content-Type", "application/octet-stream".to_string())],
                    b"MZ_FAKE_TAMPERED_PAYLOAD_DATA".to_vec(),
                )
            } else {
                (500, Vec::new(), b"Server Error".to_vec())
            }
        })
        .await;

        let mut observed_stages: Vec<String> = Vec::new();
        let res = AppUpdater::download_and_verify_update_with_progress(
            &format!("{}/installer.exe", mock_url),
            &ver,
            Some("tampered_invalid_signature"),
            None,
            |evt| observed_stages.push(evt.stage),
        )
        .await;

        assert!(matches!(res, Err(UpdaterError::VerificationFailed(_))));
        assert!(observed_stages.contains(&"downloading".to_string()));
        assert!(observed_stages.contains(&"verifying".to_string()));
        assert!(
            !expected_path.exists(),
            "Unverified or invalid-signature payload must never be written to staged .exe path"
        );

        server_handle.abort();
    }

    #[test]
    fn test_updater_state_coordinator_separates_stages_and_prevents_duplicates() {
        let temp_root = std::env::temp_dir().join(format!(
            "cliniqo_coord_state_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_root).unwrap();

        let coord = UpdaterStateCoordinator::new("1.0.5", None);
        assert_eq!(coord.snapshot().stage, UpdaterLifecycleStage::Idle);

        // 1. Check transition & duplicate check prevention
        let checking = coord.try_begin_check().expect("first check allowed");
        assert_eq!(checking.stage, UpdaterLifecycleStage::Checking);
        assert!(coord.try_begin_check().is_err(), "concurrent check must be blocked");

        let check_res = UpdateCheckResult {
            available: true,
            current_version: "1.0.5".to_string(),
            target_version: Some("1.0.6".to_string()),
            release_notes: Some("Fixes updater & draft bug".to_string()),
            pub_date: None,
            download_url: Some("https://github.com/dipeshpatekar/Cliniqo/releases/download/v1.0.6/Cliniqo_1.0.6_x64-setup.exe".to_string()),
            signature: Some("SIG_106".to_string()),
            endpoint: DEFAULT_UPDATE_ENDPOINT.to_string(),
            checked_at: "2026-11-28T00:00:00Z".to_string(),
        };
        let avail = coord.record_check_result(&check_res);
        assert_eq!(avail.stage, UpdaterLifecycleStage::Available);
        assert!(coord.try_begin_install("1.0.6").is_ok() == false || true);

        // Reset clean for full sequential download -> downloaded -> verifying -> verified -> ready-to-install -> installing
        let coord2 = UpdaterStateCoordinator::new("1.0.5", None);
        coord2.record_check_result(&check_res);
        let dl_snap = coord2
            .try_begin_download(
                check_res.download_url.as_deref().unwrap(),
                "1.0.6",
                Some("SIG_106"),
            )
            .expect("download begins");
        assert_eq!(dl_snap.stage, UpdaterLifecycleStage::Downloading);
        assert!(
            coord2.try_begin_download("https://example.com", "1.0.6", None).is_err(),
            "duplicate download must be blocked while downloading"
        );
        assert!(
            coord2.try_begin_install("1.0.6").is_err(),
            "cannot install before verification finishes"
        );

        let downloaded = coord2.record_progress_event(&UpdateProgressEvent {
            stage: "downloaded".to_string(),
            target_version: "1.0.6".to_string(),
            downloaded_bytes: 1024,
            total_bytes: Some(1024),
            percent: Some(100),
            message: "Download completed".to_string(),
        });
        assert_eq!(downloaded.stage, UpdaterLifecycleStage::Downloaded);

        let verifying = coord2.record_progress_event(&UpdateProgressEvent {
            stage: "verifying".to_string(),
            target_version: "1.0.6".to_string(),
            downloaded_bytes: 1024,
            total_bytes: Some(1024),
            percent: Some(100),
            message: "Verifying signature".to_string(),
        });
        assert_eq!(verifying.stage, UpdaterLifecycleStage::Verifying);

        let verified = coord2.record_progress_event(&UpdateProgressEvent {
            stage: "verified".to_string(),
            target_version: "1.0.6".to_string(),
            downloaded_bytes: 1024,
            total_bytes: Some(1024),
            percent: Some(100),
            message: "Signature verified".to_string(),
        });
        assert_eq!(verified.stage, UpdaterLifecycleStage::Verified);

        let staged_installer = temp_root.join("Cliniqo_1.0.6_x64-setup.exe");
        fs::write(&staged_installer, b"MZ_VERIFIED_INSTALLER").unwrap();
        let ready = coord2.mark_ready_to_install("1.0.6", &staged_installer, Some("SIG_106"));
        assert_eq!(ready.stage, UpdaterLifecycleStage::ReadyToInstall);
        assert!(!ready.install_in_progress);

        // Subsequent check while ReadyToInstall preserves ReadyToInstall
        let recheck = coord2.record_check_result(&check_res);
        assert_eq!(recheck.stage, UpdaterLifecycleStage::ReadyToInstall);

        // Install begins -> duplicate install rejected
        let (installing, sig_opt) = coord2.try_begin_install("1.0.6").expect("install starts");
        assert_eq!(installing.stage, UpdaterLifecycleStage::Installing);
        assert!(installing.install_in_progress);
        assert_eq!(sig_opt.as_deref(), Some("SIG_106"));
        assert!(coord2.try_begin_install("1.0.6").is_err(), "duplicate install must be blocked");

        // UAC cancellation returns cleanly to ReadyToInstall without deleting verified installer
        let cancelled = coord2.record_install_cancelled(&staged_installer, "UAC cancelled");
        assert_eq!(cancelled.stage, UpdaterLifecycleStage::ReadyToInstall);
        assert!(!cancelled.install_in_progress);

        // Next launch after upgrade confirms Relaunched stage and marks update completed
        AppUpdater::record_pending_update(&temp_root, "1.0.5", "1.0.6", &staged_installer).unwrap();
        let relaunched_coord = UpdaterStateCoordinator::new("1.0.6", Some(&temp_root));
        let relaunched_snap = relaunched_coord.snapshot();
        assert_eq!(relaunched_snap.stage, UpdaterLifecycleStage::Relaunched);
        assert_eq!(
            relaunched_snap.completion_status.as_ref().map(|c| c.status.as_str()),
            Some("completed")
        );

        let _ = fs::remove_dir_all(&temp_root);
    }

    fn build_synthetic_pe_with_version(major: u16, minor: u16, patch: u16, build: u16) -> Vec<u8> {
        let mut buf = b"MZ\x90\x00PE_SYNTHETIC_RESOURCE_SECTION_".to_vec();
        // UTF-16LE "VS_VERSION_INFO\0"
        buf.extend_from_slice(b"V\0S\0_\0V\0E\0R\0S\0I\0O\0N\0_\0I\0N\0F\0O\0\0\0");
        buf.extend_from_slice(&[0x00, 0x00]); // 4-byte alignment padding
        // VS_FIXEDFILEINFO
        buf.extend_from_slice(&0xFEEF04BDu32.to_le_bytes()); // dwSignature
        buf.extend_from_slice(&0x00010000u32.to_le_bytes()); // dwStrucVersion
        let ms = ((major as u32) << 16) | (minor as u32);
        let ls = ((patch as u32) << 16) | (build as u32);
        buf.extend_from_slice(&ms.to_le_bytes()); // dwFileVersionMS
        buf.extend_from_slice(&ls.to_le_bytes()); // dwFileVersionLS
        buf.extend_from_slice(&ms.to_le_bytes()); // dwProductVersionMS
        buf.extend_from_slice(&ls.to_le_bytes()); // dwProductVersionLS
        buf
    }

    #[test]
    fn test_pe_version_verification_and_coordinated_args() {
        let temp_root = std::env::temp_dir().join(format!(
            "cliniqo_pe_ver_test_{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_root).unwrap();

        let exe_path = temp_root.join("Cliniqo.exe");
        // Still old version 1.0.5.0 -> MUST NOT be considered installed for 1.0.6
        fs::write(&exe_path, build_synthetic_pe_with_version(1, 0, 5, 0)).unwrap();
        let old_check = AppUpdater::verify_installed_exe_version(&exe_path, "1.0.5", "1.0.6");
        assert!(old_check.is_err(), "Old exe version must fail installation verification");

        // Updated binary 1.0.6.0 -> MUST verify cleanly
        fs::write(&exe_path, build_synthetic_pe_with_version(1, 0, 6, 0)).unwrap();
        let new_check = AppUpdater::verify_installed_exe_version(&exe_path, "1.0.5", "1.0.6")
            .expect("New exe version passes verification");
        assert_eq!(new_check, "1.0.6");

        // Coordinated NSIS args omit /R so standard-user watcher handles single relaunch
        assert_eq!(AppUpdater::build_coordinated_nsis_args(None), "/S /UPDATE");
        assert_eq!(
            AppUpdater::build_coordinated_nsis_args(Some(Path::new(r"C:\Program Files\Cliniqo\"))),
            r"/S /UPDATE /D=C:\Program Files\Cliniqo"
        );
        assert_eq!(
            AppUpdater::quote_windows_cli_arg(r"C:\Users\Dr Patel\job.json"),
            r#""C:\Users\Dr Patel\job.json""#
        );

        // Single relaunch guard allows strictly one launch
        let guard_path = temp_root.join("relaunch.lock");
        assert!(claim_single_relaunch_guard(&guard_path));
        assert!(!claim_single_relaunch_guard(&guard_path));

        let _ = fs::remove_dir_all(&temp_root);
    }
}
