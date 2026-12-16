use semver::Version;
use std::process::Command;
use std::sync::Arc;
use tauri::{Manager, State};

use crate::core::{
    central_repo,
    error::AppError,
    file_manager,
    legacy_migration::{
        self, LegacyInstallInfo, LegacyMigrationOptions, LegacyMigrationResult,
    },
    log_sanitize, proxy, scenario_service,
    skill_store::SkillStore,
    skillssh_api,
};

#[derive(serde::Serialize)]
pub struct AppUpdateInfo {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_url: String,
}

#[tauri::command]
pub async fn get_settings(
    key: String,
    store: State<'_, Arc<SkillStore>>,
) -> Result<Option<String>, AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.get_setting(&key).map_err(AppError::db))
        .await?
}

/// Diagnostic-only: let the frontend write a named startup event with elapsed
/// milliseconds into the backend log file. Used to correlate WebView2 boot,
/// first paint, and refreshAppData timing with Rust-side startup logs when
/// debugging slow launches (see issue #153).
///
/// `label` is sanitized (control chars stripped, capped at 64 chars) so a
/// buggy or malicious caller cannot inject newlines that would corrupt the
/// log file layout.
#[tauri::command]
pub fn log_startup_event(label: String, elapsed_ms: u64) {
    let sanitized: String = label
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    let display = if sanitized.is_empty() {
        "(empty)".to_string()
    } else {
        sanitized
    };
    log::info!("frontend startup: {display} {elapsed_ms} ms");
}

const SYNC_MODE_KEY: &str = "sync_mode";

/// Whether `set_settings` must read the stored value before overwriting it.
fn needs_previous_value(key: &str) -> bool {
    key == SYNC_MODE_KEY
}

/// Whether saving `new` for `key` changes the sync mode, so existing
/// deployments must be converted (#654).
fn sync_mode_switched(key: &str, previous: Option<&str>, new: &str) -> bool {
    key == SYNC_MODE_KEY && previous != Some(new)
}

#[tauri::command]
pub async fn set_settings(
    app: tauri::AppHandle,
    key: String,
    value: String,
    store: State<'_, Arc<SkillStore>>,
) -> Result<(), AppError> {
    let store = store.inner().clone();
    let key_for_store = key.clone();
    let value_for_store = value.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Read the old value only for sync_mode: proxy_url and
        // git_backup_remote_url are stored encrypted, and a read that fails to
        // decrypt them must not stop the user from saving a new value.
        let previous = if needs_previous_value(&key_for_store) {
            store.get_setting(&key_for_store).map_err(AppError::db)?
        } else {
            None
        };
        store
            .set_setting(&key_for_store, &value_for_store)
            .map_err(AppError::db)?;
        // Deployments made in the old mode stay what they are on disk until
        // something rewrites them, so changing the mode converts them now
        // (#654). The setting stays saved if a conversion fails: the error
        // names what is still on the old mode.
        if sync_mode_switched(&key_for_store, previous.as_deref(), &value_for_store) {
            let converted = scenario_service::resync_targets_to_sync_mode(&store)?;
            log::info!("sync_mode set to {value_for_store}: converted {converted} deployment(s)");
        }
        if key_for_store == "show_tray_icon" {
            let tray_enabled = matches!(
                value_for_store.trim().to_ascii_lowercase().as_str(),
                "true" | "1" | "yes" | "on"
            );
            if !tray_enabled {
                store
                    .set_setting("close_action", "close")
                    .map_err(AppError::db)?;
            }
        }
        Ok::<(), AppError>(())
    })
    .await??;

    if key == "show_tray_icon" {
        let enabled = matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "true" | "1" | "yes" | "on"
        );
        crate::set_tray_icon_enabled(&app, enabled).map_err(AppError::io)?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_central_repo_path() -> String {
    central_repo::base_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub fn get_central_repo_path_override() -> Option<String> {
    central_repo::configured_base_dir().map(|path| path.to_string_lossy().to_string())
}

/// Where a saved path change will move the library at the next launch.
#[tauri::command]
pub fn get_central_repo_pending_path() -> Option<String> {
    central_repo::pending_base_dir().map(|path| path.to_string_lossy().to_string())
}

/// Warning codes recorded while resolving the central repository at startup
/// (e.g. unreadable config, invalid configured path). Non-empty means the app
/// fell back to the default location and the user should be told (#228).
#[tauri::command]
pub fn get_central_repo_warnings() -> Vec<String> {
    central_repo::startup_warnings()
}

#[tauri::command]
pub async fn set_central_repo_path(path: Option<String>) -> Result<String, AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        central_repo::set_base_dir_override(path)
            .map(|resolved| resolved.to_string_lossy().to_string())
            .map_err(AppError::io)
    })
    .await?
}

#[tauri::command]
pub async fn open_central_repo_folder() -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(|| {
        let repo_path = central_repo::base_dir();

        let status = file_manager::open_dir(&repo_path)
            .map_err(|e| AppError::io(format!("Failed to open folder: {e}")))?;

        if file_manager::exit_is_failure(status.success()) {
            return Err(AppError::io(format!(
                "File manager exited with status: {status}"
            )));
        }

        Ok(())
    })
    .await?
}

#[tauri::command]
pub async fn get_proxy_status(
    store: State<'_, Arc<SkillStore>>,
) -> Result<proxy::ProxyStatus, AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(proxy::build_proxy_status(&store.proxy_config()))
    })
    .await?
}

const APP_UPDATE_LATEST_JSON_URL: &str =
    "https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json";
const APP_UPDATE_API_RELEASE_URL: &str =
    "https://api.github.com/repos/Pathto1804/skills-master/releases/latest";
const APP_UPDATE_TAG_URL_PREFIX: &str =
    "https://github.com/Pathto1804/skills-master/releases/tag/v";
const APP_UPDATE_RELEASES_URL: &str = "https://github.com/Pathto1804/skills-master/releases";

/// Why one update source failed, in a form both the fallback decision and the
/// final user-facing message can use.
#[derive(Debug, Clone, PartialEq, Eq)]
enum UpdateFailure {
    /// Network-layer failure: DNS, timeout, TLS, unreachable proxy.
    Transport(String),
    /// Non-2xx HTTP response; `rate_limited` carries the classified cause.
    Status { code: u16, rate_limited: bool },
    /// 2xx response whose payload has no usable version.
    Malformed(String),
}

impl UpdateFailure {
    fn message(&self) -> String {
        match self {
            Self::Transport(detail) => {
                format!("Network error: {}", log_sanitize::sanitize(detail))
            }
            Self::Status {
                rate_limited: true, ..
            } => "GitHub API rate limit exceeded".to_string(),
            Self::Status { code, .. } => format!("GitHub API returned HTTP {code}"),
            Self::Malformed(detail) => detail.clone(),
        }
    }
}

/// Trim, drop at most one leading `v`/`V`, and reject an empty result.
fn strip_version_prefix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let body = match trimmed.chars().next() {
        Some('v') | Some('V') => trimmed[1..].trim(),
        _ => trimmed,
    };
    if body.is_empty() {
        None
    } else {
        Some(body.to_string())
    }
}

/// Parse the `version` field of the release `latest.json` payload.
fn parse_latest_json(body: &str) -> Result<String, UpdateFailure> {
    let parsed: serde_json::Value = serde_json::from_str(body)
        .map_err(|_| UpdateFailure::Malformed("latest.json is not valid JSON".to_string()))?;
    parsed
        .get("version")
        .and_then(|value| value.as_str())
        .and_then(strip_version_prefix)
        .ok_or_else(|| UpdateFailure::Malformed("latest.json has no version".to_string()))
}

/// Whether a failed GitHub API response is the anonymous rate-limit exhaustion
/// rather than a plain HTTP error.
fn is_rate_limited(status: u16, remaining: Option<&str>, body: &str) -> bool {
    if status != 403 && status != 429 {
        return false;
    }
    remaining.map(str::trim) == Some("0") || body.to_ascii_lowercase().contains("rate limit")
}

/// Classify a GitHub Releases API response into `(version, release_url)`.
fn parse_release_response(
    status: u16,
    remaining: Option<&str>,
    body: &str,
) -> Result<(String, String), UpdateFailure> {
    if !(200..300).contains(&status) {
        return Err(UpdateFailure::Status {
            code: status,
            rate_limited: is_rate_limited(status, remaining, body),
        });
    }
    let parsed: serde_json::Value = serde_json::from_str(body).map_err(|_| {
        UpdateFailure::Malformed("GitHub API response is not valid JSON".to_string())
    })?;
    let latest_version = parsed
        .get("tag_name")
        .and_then(|value| value.as_str())
        .and_then(strip_version_prefix)
        .ok_or_else(|| UpdateFailure::Malformed("GitHub release has no tag_name".to_string()))?;
    let release_url = parsed
        .get("html_url")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .unwrap_or(APP_UPDATE_RELEASES_URL)
        .to_string();
    Ok((latest_version, release_url))
}

/// Pick the failure worth surfacing once both sources failed: a primary
/// transport failure means the network/proxy is the real problem, so a
/// rate-limited fallback must not mask it.
fn merge_failures(primary: &UpdateFailure, fallback: &UpdateFailure) -> String {
    match primary {
        UpdateFailure::Transport(_) => primary.message(),
        _ => fallback.message(),
    }
}

fn app_update_info(
    latest_version: String,
    release_url: String,
    current_version: &str,
) -> AppUpdateInfo {
    AppUpdateInfo {
        has_update: version_gt(&latest_version, current_version),
        current_version: current_version.to_string(),
        latest_version,
        release_url,
    }
}

/// Resolve the two sources into one `(version, release_url)` pair. The
/// fallback is only reached when the primary failed, and both failures are
/// merged into a single readable message (see [`merge_failures`]).
fn fetch_update_source(
    primary: impl FnOnce() -> Result<(String, String), UpdateFailure>,
    fallback: impl FnOnce() -> Result<(String, String), UpdateFailure>,
) -> Result<(String, String), String> {
    let primary = match primary() {
        Ok(resolved) => return Ok(resolved),
        Err(primary) => {
            log::warn!(
                "app update check: latest.json failed: {}",
                primary.message()
            );
            primary
        }
    };
    match fallback() {
        Ok(resolved) => Ok(resolved),
        Err(fallback) => Err(merge_failures(&primary, &fallback)),
    }
}

/// Primary source: the release asset the Tauri updater endpoint also uses, so
/// it never touches the rate-limited `api.github.com`.
fn fetch_latest_json_release(
    client: &reqwest::blocking::Client,
) -> Result<(String, String), UpdateFailure> {
    let resp = client
        .get(APP_UPDATE_LATEST_JSON_URL)
        .send()
        .map_err(|e| UpdateFailure::Transport(e.to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(UpdateFailure::Status {
            code: status,
            rate_limited: false,
        });
    }
    let body = resp
        .text()
        .map_err(|e| UpdateFailure::Transport(e.to_string()))?;
    let latest_version = parse_latest_json(&body)?;
    let release_url = format!("{APP_UPDATE_TAG_URL_PREFIX}{latest_version}");
    Ok((latest_version, release_url))
}

/// Fallback source: the Releases REST API, classified before parsing.
fn fetch_api_latest_release(
    client: &reqwest::blocking::Client,
) -> Result<(String, String), UpdateFailure> {
    let resp = client
        .get(APP_UPDATE_API_RELEASE_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .map_err(|e| UpdateFailure::Transport(e.to_string()))?;
    let status = resp.status().as_u16();
    let remaining = resp
        .headers()
        .get("x-ratelimit-remaining")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let body = resp
        .text()
        .map_err(|e| UpdateFailure::Transport(e.to_string()))?;
    parse_release_response(status, remaining.as_deref(), &body)
}

#[tauri::command]
pub async fn check_app_update(
    app: tauri::AppHandle,
    store: State<'_, Arc<SkillStore>>,
) -> Result<AppUpdateInfo, AppError> {
    let current_version = app.config().version.clone().unwrap_or_default();
    let proxy_config = store.proxy_config();
    tauri::async_runtime::spawn_blocking(move || {
        let client = skillssh_api::build_http_client(&proxy_config, 15);

        let (latest_version, release_url) = fetch_update_source(
            || fetch_latest_json_release(&client),
            || fetch_api_latest_release(&client),
        )
        .map_err(AppError::network)?;

        Ok(app_update_info(
            latest_version,
            release_url,
            &current_version,
        ))
    })
    .await?
}

#[derive(serde::Serialize)]
pub struct DiagnosticInfo {
    pub app_version: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
    pub central_repo_path: String,
    pub central_repo_path_overridden: bool,
}

#[tauri::command]
pub async fn get_diagnostic_info(app: tauri::AppHandle) -> Result<DiagnosticInfo, AppError> {
    let app_version = app.config().version.clone().unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let os = std::env::consts::OS.to_string();
        let arch = std::env::consts::ARCH.to_string();
        let os_version = detect_os_version();
        let configured = central_repo::configured_base_dir();
        let central_repo_path = central_repo::base_dir().to_string_lossy().to_string();
        Ok(DiagnosticInfo {
            app_version,
            os,
            os_version,
            arch,
            central_repo_path,
            central_repo_path_overridden: configured.is_some(),
        })
    })
    .await?
}

fn detect_os_version() -> String {
    #[cfg(target_os = "macos")]
    {
        Command::new("sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| {
                if out.status.success() {
                    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
                } else {
                    None
                }
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown".to_string())
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd.args(["/C", "ver"])
            .output()
            .ok()
            .and_then(|out| {
                if out.status.success() {
                    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
                } else {
                    None
                }
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown".to_string())
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_to_string("/etc/os-release")
            .ok()
            .and_then(|content| {
                for line in content.lines() {
                    if let Some(rest) = line.strip_prefix("PRETTY_NAME=") {
                        return Some(rest.trim().trim_matches('"').to_string());
                    }
                }
                None
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "unknown".to_string())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "unknown".to_string()
    }
}

#[derive(serde::Serialize)]
pub struct PanicInfo {
    pub timestamp: String,
    pub message: String,
}

#[tauri::command]
pub async fn check_last_panic(app: tauri::AppHandle) -> Result<Option<PanicInfo>, AppError> {
    let log_dir = app
        .path()
        .app_log_dir()
        .map_err(|e| AppError::io(format!("Failed to resolve log dir: {e}")))?;
    let panic_path = log_dir.join("last_panic.log");
    if !panic_path.exists() {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let metadata = std::fs::metadata(&panic_path).map_err(AppError::io)?;
        let modified = metadata
            .modified()
            .map_err(AppError::io)
            .unwrap_or(std::time::SystemTime::now());
        let datetime: chrono::DateTime<chrono::Local> = modified.into();
        let timestamp = datetime.format("%Y-%m-%d %H:%M:%S").to_string();
        let content = std::fs::read_to_string(&panic_path).unwrap_or_default();
        let first_lines: Vec<&str> = content.lines().take(3).collect();
        let message = log_sanitize::sanitize(&first_lines.join("\n"));
        Ok(Some(PanicInfo { timestamp, message }))
    })
    .await?
}

#[tauri::command]
pub async fn clear_last_panic(app: tauri::AppHandle) -> Result<(), AppError> {
    let log_dir = app
        .path()
        .app_log_dir()
        .map_err(|e| AppError::io(format!("Failed to resolve log dir: {e}")))?;
    let panic_path = log_dir.join("last_panic.log");
    if panic_path.exists() {
        std::fs::remove_file(&panic_path).map_err(AppError::io)?;
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct LogExcerpt {
    pub log_path: String,
    pub excerpt: String,
    pub line_count: usize,
    pub has_warnings: bool,
}

#[tauri::command]
pub async fn get_recent_log_excerpt(app: tauri::AppHandle) -> Result<LogExcerpt, AppError> {
    let log_dir = app
        .path()
        .app_log_dir()
        .map_err(|e| AppError::io(format!("Failed to resolve log dir: {e}")))?;
    let app_name = &app.package_info().name;
    let log_path = log_dir.join(format!("{app_name}.log"));

    tauri::async_runtime::spawn_blocking(move || {
        let raw = std::fs::read_to_string(&log_path).unwrap_or_default();
        let display_path = log_sanitize::sanitize(&log_path.to_string_lossy());

        if raw.is_empty() {
            return Ok(LogExcerpt {
                log_path: display_path,
                excerpt: "(log file is empty or not yet created)".into(),
                line_count: 0,
                has_warnings: false,
            });
        }

        let lines: Vec<&str> = raw.lines().collect();
        let scan_window = 200usize.min(lines.len());
        let start = lines.len().saturating_sub(scan_window);
        let window = &lines[start..];

        let alerts: Vec<usize> = window
            .iter()
            .enumerate()
            .filter_map(|(i, line)| {
                if line.contains(" ERROR ") || line.contains(" WARN ") {
                    Some(i)
                } else {
                    None
                }
            })
            .collect();

        let excerpt_raw = if alerts.is_empty() {
            let tail_n = 80usize.min(window.len());
            window[window.len() - tail_n..].join("\n")
        } else {
            let context = 10usize;
            let mut keep = vec![false; window.len()];
            for &idx in &alerts {
                let lo = idx.saturating_sub(context);
                let hi = (idx + context + 1).min(window.len());
                for k in lo..hi {
                    keep[k] = true;
                }
            }
            let mut out = String::new();
            let mut last_kept: Option<usize> = None;
            for (i, line) in window.iter().enumerate() {
                if keep[i] {
                    if let Some(prev) = last_kept {
                        if i > prev + 1 {
                            out.push_str("... (gap)\n");
                        }
                    }
                    out.push_str(line);
                    out.push('\n');
                    last_kept = Some(i);
                }
            }
            out.trim_end().to_string()
        };

        let collapsed = collapse_consecutive_repeats(&excerpt_raw);
        let excerpt = log_sanitize::sanitize(&collapsed);
        let line_count = excerpt.lines().count();

        Ok(LogExcerpt {
            log_path: display_path,
            excerpt,
            line_count,
            has_warnings: !alerts.is_empty(),
        })
    })
    .await?
}

/// Strip the leading timestamp so two log lines that differ only in time
/// produce identical fingerprints (used to detect repeated noise).
fn line_fingerprint(line: &str) -> &str {
    // New format: `2026-05-17T17:56:13.845+10:00 INFO  [app_lib] msg`
    //   → take everything starting at `INFO`/`WARN`/... (after the first space)
    // Old format: `[2026-03-22][04:20:02][app_lib][INFO] msg`
    //   → take everything after the second `]` (skips date+time, keeps module+level+msg)
    if line.starts_with('[') {
        // skip first two bracketed groups (date, time)
        let mut count = 0;
        for (i, ch) in line.char_indices() {
            if ch == ']' {
                count += 1;
                if count == 2 {
                    return line[i + 1..].trim_start();
                }
            }
        }
        line
    } else if let Some(idx) = line.find(' ') {
        line[idx + 1..].trim_start()
    } else {
        line
    }
}

fn collapse_consecutive_repeats(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return String::new();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let key = line_fingerprint(lines[i]);
        let mut j = i + 1;
        while j < lines.len() && line_fingerprint(lines[j]) == key {
            j += 1;
        }
        let count = j - i;
        out.push(lines[i].to_string());
        if count >= 3 {
            out.push(format!("... (line above repeated {} more times)", count - 1));
        } else if count == 2 {
            out.push(lines[i + 1].to_string());
        }
        i = j;
    }
    out.join("\n")
}

#[derive(serde::Serialize)]
pub struct LogExportResult {
    pub zip_path: String,
    pub file_count: usize,
}

#[tauri::command]
pub async fn export_logs_zip(
    app: tauri::AppHandle,
    store: State<'_, Arc<SkillStore>>,
) -> Result<LogExportResult, AppError> {
    use std::io::{Read, Write};

    let log_dir = app
        .path()
        .app_log_dir()
        .map_err(|e| AppError::io(format!("Failed to resolve log dir: {e}")))?;
    let app_name = app.package_info().name.clone();
    let app_version = app.config().version.clone().unwrap_or_default();
    let central_path = central_repo::base_dir().to_string_lossy().to_string();
    let central_overridden = central_repo::configured_base_dir().is_some();
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let os_version = detect_os_version();
    let store = store.inner().clone();

    tauri::async_runtime::spawn_blocking(move || {
        let downloads = dirs::download_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| AppError::io("Failed to resolve Downloads directory"))?;
        std::fs::create_dir_all(&downloads).map_err(AppError::io)?;

        let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        let zip_path = downloads.join(format!("{app_name}-log-{timestamp}.zip"));

        let mut log_files: Vec<std::path::PathBuf> = Vec::new();
        if log_dir.exists() {
            if let Ok(entries) = std::fs::read_dir(&log_dir) {
                let mut all: Vec<(std::path::PathBuf, std::time::SystemTime)> = entries
                    .filter_map(|e| e.ok())
                    .filter(|e| e.path().extension().map(|x| x == "log").unwrap_or(false))
                    .filter(|e| e.file_name().to_string_lossy() != "last_panic.log")
                    .filter_map(|e| {
                        e.metadata()
                            .and_then(|m| m.modified())
                            .ok()
                            .map(|t| (e.path(), t))
                    })
                    .collect();
                all.sort_by(|a, b| b.1.cmp(&a.1));
                for (path, _) in all.into_iter().take(3) {
                    log_files.push(path);
                }
            }
        }
        let panic_path = log_dir.join("last_panic.log");

        // Serialize the audit log to JSONL ahead of writing the zip so we can
        // report the entry count in diagnostics.md. String fields go through
        // log_sanitize so credentialed URLs / home paths captured in failure
        // details do not leak when the user attaches the zip to a public issue.
        let audit_entries = store.list_audit(None).unwrap_or_default();
        let mut audit_jsonl = String::with_capacity(audit_entries.len() * 96);
        for entry in &audit_entries {
            let mut sanitized = entry.clone();
            sanitized.skill_name = sanitized.skill_name.as_deref().map(log_sanitize::sanitize);
            sanitized.detail = sanitized.detail.as_deref().map(log_sanitize::sanitize);
            if let Ok(line) = serde_json::to_string(&sanitized) {
                audit_jsonl.push_str(&line);
                audit_jsonl.push('\n');
            }
        }

        let diagnostics = format!(
            "# Diagnostics\n\nExported: {ts}\n\n- App version: `{ver}`\n- OS: `{os} {osver} ({arch})`\n- Central repo: `{repo}`{custom}\n- Log files included: {count}\n- Audit entries included: {audit}\n",
            ts = chrono::Local::now().to_rfc3339(),
            ver = app_version,
            os = os,
            osver = os_version,
            arch = arch,
            repo = log_sanitize::sanitize(&central_path),
            custom = if central_overridden { " (custom path)" } else { "" },
            count = log_files.len() + if panic_path.exists() { 1 } else { 0 },
            audit = audit_entries.len(),
        );

        let file = std::fs::File::create(&zip_path).map_err(AppError::io)?;
        let mut zip = zip::ZipWriter::new(file);
        let opts: zip::write::FileOptions<()> = zip::write::FileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);

        zip.start_file("diagnostics.md", opts)
            .map_err(|e| AppError::io(e.to_string()))?;
        zip.write_all(diagnostics.as_bytes()).map_err(AppError::io)?;

        let mut included = 0usize;
        for path in &log_files {
            if let Ok(mut f) = std::fs::File::open(path) {
                let mut content = String::new();
                if f.read_to_string(&mut content).is_ok() {
                    let collapsed = collapse_consecutive_repeats(&content);
                    let sanitized = log_sanitize::sanitize(&collapsed);
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "log.txt".into());
                    zip.start_file(name, opts)
                        .map_err(|e| AppError::io(e.to_string()))?;
                    zip.write_all(sanitized.as_bytes()).map_err(AppError::io)?;
                    included += 1;
                }
            }
        }

        if panic_path.exists() {
            if let Ok(content) = std::fs::read_to_string(&panic_path) {
                let sanitized = log_sanitize::sanitize(&content);
                zip.start_file("last_panic.log", opts)
                    .map_err(|e| AppError::io(e.to_string()))?;
                zip.write_all(sanitized.as_bytes()).map_err(AppError::io)?;
                included += 1;
            }
        }

        if !audit_jsonl.is_empty() {
            zip.start_file("audit.jsonl", opts)
                .map_err(|e| AppError::io(e.to_string()))?;
            zip.write_all(audit_jsonl.as_bytes())
                .map_err(AppError::io)?;
        }

        zip.finish().map_err(|e| AppError::io(e.to_string()))?;

        let _ = file_manager::reveal_item(&zip_path);

        Ok(LogExportResult {
            zip_path: zip_path.to_string_lossy().to_string(),
            file_count: included,
        })
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sync_mode_reads_the_previous_value() {
        assert!(needs_previous_value("sync_mode"));
        // Encrypted keys must be writable even when the old value cannot be
        // decrypted, so they are never read first.
        assert!(!needs_previous_value("proxy_url"));
        assert!(!needs_previous_value("git_backup_remote_url"));
        assert!(!needs_previous_value("show_tray_icon"));
    }

    #[test]
    fn sync_mode_switch_needs_a_changed_sync_mode() {
        assert!(sync_mode_switched("sync_mode", Some("symlink"), "copy"));
        assert!(sync_mode_switched("sync_mode", None, "copy"));
        assert!(!sync_mode_switched("sync_mode", Some("copy"), "copy"));
        assert!(!sync_mode_switched("proxy_url", Some("a"), "b"));
        assert!(!sync_mode_switched("proxy_url", None, "b"));
    }

    #[test]
    fn collapses_repeated_tray_lines_old_format() {
        let log = "\
[2026-03-22][04:20:02][app_lib][INFO] Tray icon created
[2026-03-22][04:21:02][app_lib][INFO] Tray icon created
[2026-03-22][04:22:02][app_lib][INFO] Tray icon created
[2026-03-22][04:23:02][app_lib][INFO] Tray icon created
[2026-03-22][04:24:02][app_lib][INFO] Migrated legacy tool key X -> Y";
        let out = collapse_consecutive_repeats(log);
        assert!(out.contains("repeated 3 more times"), "got: {out}");
        assert!(out.contains("Migrated legacy tool key X -> Y"));
        assert_eq!(out.lines().count(), 3);
    }

    #[test]
    fn keeps_distinct_lines() {
        let log = "\
2026-05-17T17:56:13 INFO  [app_lib] app start
2026-05-17T17:56:14 ERROR [app_lib] something failed
2026-05-17T17:56:15 INFO  [app_lib] scan complete";
        let out = collapse_consecutive_repeats(log);
        assert_eq!(out.lines().count(), 3);
        assert!(out.contains("app start"));
        assert!(out.contains("something failed"));
    }

    #[test]
    fn pair_repeat_kept_as_is() {
        let log = "a INFO  [m] foo\nb INFO  [m] foo\nc INFO  [m] bar";
        let out = collapse_consecutive_repeats(log);
        assert_eq!(out.lines().count(), 3);
        assert!(!out.contains("repeated"));
    }

    #[test]
    fn latest_json_parses_plain_and_prefixed_versions() {
        assert_eq!(
            parse_latest_json(r#"{"version":"0.1.0"}"#),
            Ok("0.1.0".into())
        );
        assert_eq!(
            parse_latest_json(r#"{"version":" v0.2.0 "}"#),
            Ok("0.2.0".into())
        );
        assert_eq!(
            parse_latest_json(r#"{"version":"V0.3.0"}"#),
            Ok("0.3.0".into())
        );
    }

    #[test]
    fn latest_json_builds_has_update_and_tag_url() {
        let version = parse_latest_json(r#"{"version":"v0.2.0"}"#).unwrap();
        let release_url = format!("{APP_UPDATE_TAG_URL_PREFIX}{version}");
        let info = app_update_info(version, release_url, "0.1.0");
        assert!(info.has_update);
        assert_eq!(info.latest_version, "0.2.0");
        assert_eq!(info.current_version, "0.1.0");
        assert_eq!(
            info.release_url,
            "https://github.com/Pathto1804/skills-master/releases/tag/v0.2.0"
        );

        let version = parse_latest_json(r#"{"version":"0.1.0"}"#).unwrap();
        let info = app_update_info(version, String::new(), "0.1.0");
        assert!(!info.has_update);
    }

    #[test]
    fn latest_json_rejects_missing_blank_and_non_string_version() {
        for body in [
            "{}",
            r#"{"version":""}"#,
            r#"{"version":"   "}"#,
            r#"{"version":"v"}"#,
            r#"{"version":123}"#,
            r#"{"version":null}"#,
            r#"{"version":{"version":"0.1.0"}}"#,
            "not json",
        ] {
            assert!(
                matches!(parse_latest_json(body), Err(UpdateFailure::Malformed(_))),
                "expected a malformed failure for {body}"
            );
        }
    }

    #[test]
    fn release_response_parses_tag_and_html_url() {
        let parsed = parse_release_response(
            200,
            Some("59"),
            r#"{"tag_name":"v0.4.0","html_url":"https://github.com/Pathto1804/skills-master/releases/tag/v0.4.0"}"#,
        );
        assert_eq!(
            parsed,
            Ok((
                "0.4.0".to_string(),
                "https://github.com/Pathto1804/skills-master/releases/tag/v0.4.0".to_string()
            ))
        );

        let without_url = parse_release_response(200, None, r#"{"tag_name":"0.5.0"}"#);
        assert_eq!(
            without_url,
            Ok((
                "0.5.0".to_string(),
                "https://github.com/Pathto1804/skills-master/releases".to_string()
            ))
        );

        assert!(matches!(
            parse_release_response(200, None, r#"{"html_url":"https://example.com"}"#),
            Err(UpdateFailure::Malformed(_))
        ));
    }

    #[test]
    fn release_response_flags_rate_limit_from_header_and_body() {
        // Exhausted `x-ratelimit-remaining` with an opaque body.
        let header = parse_release_response(403, Some("0"), "").unwrap_err();
        assert_eq!(header.message(), "GitHub API rate limit exceeded");
        // Body text, mixed case, on the other rate-limit status.
        let body = parse_release_response(
            429,
            Some("1"),
            r#"{"message":"API RATE LIMIT exceeded for this IP"}"#,
        )
        .unwrap_err();
        assert_eq!(body.message(), "GitHub API rate limit exceeded");
        // A 403 that is not about rate limits stays a plain status error.
        let other =
            parse_release_response(403, Some("42"), r#"{"message":"Forbidden"}"#).unwrap_err();
        assert_eq!(other.message(), "GitHub API returned HTTP 403");
    }

    #[test]
    fn release_response_reports_explicit_status_errors() {
        let gateway = parse_release_response(502, Some("0"), "").unwrap_err();
        assert_eq!(gateway.message(), "GitHub API returned HTTP 502");
        let missing = parse_release_response(404, None, r#"{"message":"Not Found"}"#).unwrap_err();
        assert_eq!(missing.message(), "GitHub API returned HTTP 404");
    }

    #[test]
    fn update_source_returns_primary_without_consulting_fallback() {
        let resolved = fetch_update_source(
            || Ok(("0.2.0".to_string(), "primary-url".to_string())),
            || panic!("fallback must not run when the primary source succeeded"),
        );
        assert_eq!(
            resolved,
            Ok(("0.2.0".to_string(), "primary-url".to_string()))
        );
    }

    #[test]
    fn update_source_reports_fallback_when_primary_is_missing() {
        // Primary 404 + fallback OK: the fallback result is returned and the
        // merge policy (which would report the fallback) never runs.
        let resolved = fetch_update_source(
            || {
                Err(UpdateFailure::Status {
                    code: 404,
                    rate_limited: false,
                })
            },
            || Ok(("0.6.0".to_string(), "fallback-url".to_string())),
        );
        assert_eq!(
            resolved,
            Ok(("0.6.0".to_string(), "fallback-url".to_string()))
        );
    }

    #[test]
    fn update_source_keeps_primary_transport_error_over_rate_limit() {
        let merged = fetch_update_source(
            || {
                Err(UpdateFailure::Transport(
                    // Transport text is sanitized before it reaches the UI.
                    "error sending request for url (https://proxy.invalid) for bob@example.com"
                        .to_string(),
                ))
            },
            || {
                Err(UpdateFailure::Status {
                    code: 403,
                    rate_limited: true,
                })
            },
        )
        .unwrap_err();
        assert!(merged.starts_with("Network error:"), "got: {merged}");
        assert!(!merged.contains("rate limit"), "got: {merged}");
        assert!(merged.contains("<email>"), "got: {merged}");
        assert!(!merged.contains("bob@example.com"), "got: {merged}");
    }

    #[test]
    fn update_source_reports_fallback_error_when_primary_is_an_http_error() {
        let merged = fetch_update_source(
            || {
                Err(UpdateFailure::Status {
                    code: 404,
                    rate_limited: false,
                })
            },
            || {
                Err(UpdateFailure::Status {
                    code: 502,
                    rate_limited: false,
                })
            },
        );
        assert_eq!(merged, Err("GitHub API returned HTTP 502".to_string()));

        let malformed = fetch_update_source(
            || {
                Err(UpdateFailure::Malformed(
                    "latest.json has no version".into(),
                ))
            },
            || {
                Err(UpdateFailure::Status {
                    code: 403,
                    rate_limited: true,
                })
            },
        );
        assert_eq!(malformed, Err("GitHub API rate limit exceeded".to_string()));
    }
}

#[tauri::command]
pub async fn app_exit(app: tauri::AppHandle) {
    let app_for_main = app.clone();
    if let Err(err) = app.run_on_main_thread(move || crate::quit_app(&app_for_main)) {
        log::error!("Failed to schedule app_exit on main thread: {err}");
        crate::quit_app(&app);
    }
}

/// Relaunch the app so a freshly installed update takes effect. Only ever
/// invoked from an explicit user confirmation — the updater never restarts on
/// its own.
///
/// Scheduled onto the main thread for the same reason `app_exit` is: the
/// teardown destroys the main window before the process goes away.
#[tauri::command]
pub async fn restart_app(app: tauri::AppHandle) {
    let app_for_main = app.clone();
    if let Err(err) = app.run_on_main_thread(move || crate::restart_app(&app_for_main)) {
        log::error!("Failed to schedule restart_app on main thread: {err}");
        crate::restart_app(&app);
    }
}

/// Report why an in-app update cannot be installed from where the app is
/// running right now, or `None` to let the updater proceed.
///
/// Deliberately narrow. A general "is the bundle's parent writable" test would
/// be wrong: a `/Applications` copy owned by a different admin account is not
/// writable by this process either, and there the updater's own privileged
/// prompt succeeds. Only the two states below are beyond its reach, because it
/// replaces the `.app` in place.
#[tauri::command]
pub async fn update_install_blocker() -> Result<Option<String>, AppError> {
    // macOS-specific: elsewhere the updater runs an installer from a temp
    // directory instead of swapping the running bundle.
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(|| {
        let exe = std::env::current_exe().map_err(|e| AppError::io(e.to_string()))?;
        // Gatekeeper runs a quarantined copy from a randomized read-only mount
        // that is discarded on quit, so an update written there would vanish
        // rather than apply.
        if exe.components().any(|c| c.as_os_str() == "AppTranslocation") {
            return Ok(Some("relocate".to_string()));
        }
        // …/Foo.app/Contents/MacOS/foo — the updater swaps the bundle inside
        // its parent directory, so that is what has to accept a write.
        let Some(parent) = exe.ancestors().nth(4) else {
            return Ok(None);
        };
        match tempfile::Builder::new()
            .prefix(".skills-master-update-probe")
            .tempfile_in(parent)
        {
            Ok(_) => Ok(None),
            // EROFS: still running from a mounted .dmg or another read-only
            // image, which no amount of privilege makes writable.
            Err(e) if e.raw_os_error() == Some(30) => Ok(Some("relocate".to_string())),
            // EACCES and friends: the updater escalates on its own, so let it.
            Err(_) => Ok(None),
        }
    })
    .await?
}

#[tauri::command]
pub async fn hide_to_tray(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    store: State<'_, Arc<SkillStore>>,
) -> Result<(), AppError> {
    let show_tray_icon = {
        let store = store.inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            let value = store.get_setting("show_tray_icon").map_err(AppError::db)?;
            Ok::<bool, AppError>(!matches!(
                value.as_deref().map(str::trim).map(str::to_ascii_lowercase),
                Some(v) if matches!(v.as_str(), "false" | "0" | "no" | "off")
            ))
        })
        .await??
    };

    if !show_tray_icon {
        crate::quit_app(&app);
        return Ok(());
    }

    window.hide().map_err(|e| AppError::io(e.to_string()))?;
    // On macOS, avoid app.hide() (app-level hidden state can block restore in tray flow).
    // Keep app running and hide only the window + Dock icon.
    #[cfg(target_os = "macos")]
    {
        app.set_dock_visibility(false)
            .map_err(|e| AppError::io(format!("Failed to hide Dock icon on macOS: {e}")))?;
        app.set_activation_policy(tauri::ActivationPolicy::Accessory)
            .map_err(|e| {
                AppError::io(format!("Failed to set activation policy to Accessory: {e}"))
            })?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    Ok(())
}

#[tauri::command]
pub async fn detect_legacy_skills_manager(
    store: State<'_, Arc<SkillStore>>,
) -> Result<LegacyInstallInfo, AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || legacy_migration::detect_legacy_install(&store))
        .await?
}

#[tauri::command]
pub async fn migrate_from_legacy_skills_manager(
    options: LegacyMigrationOptions,
    store: State<'_, Arc<SkillStore>>,
) -> Result<LegacyMigrationResult, AppError> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        legacy_migration::prepare_legacy_migration(&store, options)
    })
    .await?
}

fn version_gt(a: &str, b: &str) -> bool {
    // Prefer strict SemVer comparison (supports pre-release/build metadata).
    if let (Ok(a_ver), Ok(b_ver)) = (Version::parse(a), Version::parse(b)) {
        return a_ver > b_ver;
    }

    // Fallback for non-SemVer tags.
    let parse = |s: &str| -> Vec<u64> { s.split('.').filter_map(|p| p.parse().ok()).collect() };
    parse(a) > parse(b)
}
