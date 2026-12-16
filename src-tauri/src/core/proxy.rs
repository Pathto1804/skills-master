//! Single source of truth for network proxy mode resolution and injection.
//!
//! Three persisted modes:
//! - `system`: probe process environment first, then OS system proxy settings.
//! - `manual`: always use the saved manual URL.
//! - `direct`: bypass every proxy, including OS and environment settings.
//!
//! Every probe is dynamic: callers resolve before each HTTP request or git
//! subprocess so toggling a desktop proxy tool takes effect without a restart.

use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    #[default]
    System,
    Manual,
    Direct,
}

impl ProxyMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Manual => "manual",
            Self::Direct => "direct",
        }
    }

    pub fn parse(value: Option<&str>) -> Option<Self> {
        match value.map(str::trim) {
            Some("system") => Some(Self::System),
            Some("manual") => Some(Self::Manual),
            Some("direct") => Some(Self::Direct),
            _ => None,
        }
    }
}

/// Persisted proxy configuration. `url` is the saved manual URL and is kept
/// across mode switches so switching back does not require re-typing it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub mode: ProxyMode,
    pub url: Option<String>,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self::system()
    }
}

impl ProxyConfig {
    pub fn system() -> Self {
        Self {
            mode: ProxyMode::System,
            url: None,
        }
    }

    pub fn manual(url: &str) -> Self {
        Self {
            mode: ProxyMode::Manual,
            url: normalized_str(Some(url)),
        }
    }

    pub fn direct() -> Self {
        Self {
            mode: ProxyMode::Direct,
            url: None,
        }
    }

    /// Derive the effective config from persisted settings. Missing/invalid
    /// `proxy_mode` falls back to manual when a URL exists, otherwise system.
    pub fn from_settings(mode: Option<&str>, saved_url: Option<String>) -> Self {
        let url = normalized_str(saved_url.as_deref());
        let mode = ProxyMode::parse(mode).unwrap_or_else(|| {
            if url.is_some() {
                ProxyMode::Manual
            } else {
                ProxyMode::System
            }
        });
        Self { mode, url }
    }

    fn manual_url(&self) -> Option<&str> {
        if self.mode == ProxyMode::Manual {
            self.url.as_deref()
        } else {
            None
        }
    }
}

fn normalized_str(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ProxySource {
    Env,
    Os,
    #[default]
    None,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SystemProxySnapshot {
    pub http: Option<String>,
    pub https: Option<String>,
    pub socks: Option<String>,
    pub no_proxy: Option<String>,
    pub source: ProxySource,
    pub pac_url: Option<String>,
}

impl SystemProxySnapshot {
    fn has_fixed_proxy(&self) -> bool {
        self.http.is_some() || self.https.is_some() || self.socks.is_some()
    }

    fn mark_source_if_hit(&mut self, source: ProxySource) {
        if self.has_fixed_proxy() {
            self.source = source;
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProxyStatus {
    pub mode: ProxyMode,
    pub manual_url: String,
    pub system_http: Option<String>,
    pub system_https: Option<String>,
    pub system_socks: Option<String>,
    pub system_source: ProxySource,
    pub pac_url: Option<String>,
    pub updater_proxy: Option<String>,
}

/// Probe the active system proxy. Reads environment first, then OS settings.
pub fn resolve_system_proxy() -> SystemProxySnapshot {
    let env = parse_env_proxy(|key| std::env::var(key).ok());
    if env.source == ProxySource::Env {
        return env;
    }

    let os = detect_os_proxy();
    if os.has_fixed_proxy() || os.pac_url.is_some() {
        return os;
    }
    SystemProxySnapshot::default()
}

pub fn parse_env_proxy<F>(get: F) -> SystemProxySnapshot
where
    F: Fn(&str) -> Option<String>,
{
    let read = |upper: &str, lower: &str| {
        normalized_str(
            get(upper)
                .filter(|v| !v.trim().is_empty())
                .or_else(|| get(lower).filter(|v| !v.trim().is_empty()))
                .as_deref(),
        )
    };
    let http = read("HTTP_PROXY", "http_proxy");
    let https = read("HTTPS_PROXY", "https_proxy");
    let all = read("ALL_PROXY", "all_proxy");
    let no_proxy = read("NO_PROXY", "no_proxy");

    let mut snapshot = SystemProxySnapshot {
        no_proxy,
        ..Default::default()
    };

    if let Some(all) = all {
        let normalized = normalize_proxy_url(&all, "http://");
        if normalized.to_ascii_lowercase().starts_with("socks") {
            snapshot.socks = Some(normalized);
        } else {
            snapshot.http.get_or_insert_with(|| normalized.clone());
            snapshot.https.get_or_insert_with(|| normalized.clone());
        }
    }
    if let Some(http) = http {
        snapshot.http = Some(normalize_proxy_url(&http, "http://"));
    }
    if let Some(https) = https {
        snapshot.https = Some(normalize_proxy_url(&https, "http://"));
    }

    snapshot.mark_source_if_hit(ProxySource::Env);
    snapshot
}

fn normalize_proxy_url(raw: &str, default_scheme: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("{default_scheme}{trimmed}")
    }
}

fn normalize_protocol_proxy(raw: &str, protocol: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("://") {
        if protocol == "socks" && trimmed.to_ascii_lowercase().starts_with("socks://") {
            return format!("socks5://{}", &trimmed["socks://".len()..]);
        }
        return trimmed.to_string();
    }
    match protocol {
        "socks" => format!("socks5://{trimmed}"),
        "https" => format!("https://{trimmed}"),
        _ => format!("http://{trimmed}"),
    }
}

/// Parse raw Windows Internet Settings values (pure, no registry access).
pub fn parse_windows_proxy_values(
    proxy_enable: u32,
    proxy_server: &str,
    proxy_override: &str,
    pac_url: Option<&str>,
) -> SystemProxySnapshot {
    let mut snapshot = SystemProxySnapshot {
        pac_url: normalized_str(pac_url),
        ..Default::default()
    };
    if proxy_enable != 1 {
        return snapshot;
    }
    let server = proxy_server.trim();
    if server.is_empty() {
        return snapshot;
    }

    if server.contains('=') {
        for part in server.split(';') {
            let Some((protocol, value)) = part.split_once('=') else {
                continue;
            };
            let protocol = protocol.trim().to_ascii_lowercase();
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            match protocol.as_str() {
                "http" => snapshot.http = Some(normalize_protocol_proxy(value, "http")),
                "https" => snapshot.https = Some(normalize_protocol_proxy(value, "https")),
                "socks" | "socks5" => snapshot.socks = Some(normalize_protocol_proxy(value, "socks")),
                _ => {}
            }
        }
    } else {
        let url = if server.contains("://") {
            server.to_string()
        } else {
            format!("http://{server}")
        };
        snapshot.http = Some(url.clone());
        snapshot.https = Some(url);
    }

    snapshot.no_proxy = parse_windows_proxy_override(proxy_override);
    snapshot.mark_source_if_hit(ProxySource::Os);
    snapshot
}

fn parse_windows_proxy_override(raw: &str) -> Option<String> {
    let mut entries = Vec::new();
    for entry in raw.split(';') {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        if entry.eq_ignore_ascii_case("<local>") {
            entries.push("localhost".to_string());
            entries.push("127.0.0.1".to_string());
            entries.push("::1".to_string());
        } else {
            entries.push(entry.to_string());
        }
    }
    if entries.is_empty() {
        None
    } else {
        Some(entries.join(","))
    }
}

#[cfg(target_os = "windows")]
fn detect_os_proxy() -> SystemProxySnapshot {
    use windows_registry::CURRENT_USER;

    let Ok(key) = CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
    else {
        return SystemProxySnapshot::default();
    };
    let pac_url = key.get_string("AutoConfigURL").ok();
    let enable = key
        .get_u32("ProxyEnable")
        .ok()
        .or_else(|| {
            key.get_string("ProxyEnable")
                .ok()
                .and_then(|value| value.trim().parse::<u32>().ok())
        })
        .unwrap_or(0);
    let server = key.get_string("ProxyServer").unwrap_or_default();
    let override_list = key.get_string("ProxyOverride").unwrap_or_default();
    parse_windows_proxy_values(
        enable,
        &server,
        &override_list,
        pac_url.as_deref().filter(|s| !s.trim().is_empty()),
    )
}

#[cfg(target_os = "macos")]
fn detect_os_proxy() -> SystemProxySnapshot {
    let output = match std::process::Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
    {
        Ok(output) if output.status.success() => output,
        _ => return SystemProxySnapshot::default(),
    };
    parse_scutil_proxy(&String::from_utf8_lossy(&output.stdout))
}

/// Parse `/usr/sbin/scutil --proxy` output (pure).
pub fn parse_scutil_proxy(output: &str) -> SystemProxySnapshot {
    let mut values = std::collections::HashMap::<String, String>::new();
    let mut exceptions = Vec::new();
    let mut in_exceptions = false;

    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.starts_with("ExceptionsList") && line.contains('{') {
            in_exceptions = true;
            continue;
        }
        if in_exceptions {
            if line == "}" || line.starts_with('}') {
                in_exceptions = false;
                continue;
            }
            if let Some((key, value)) = line.split_once(':') {
                if key.trim().parse::<u32>().is_ok() {
                    let value = value.trim().trim_matches('"').trim().to_string();
                    if !value.is_empty() {
                        exceptions.push(value);
                    }
                }
            }
            continue;
        }
        let line = line.trim_end_matches('}').trim();
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim().trim_matches('"').trim();
        if !key.is_empty() && !value.is_empty() {
            values.insert(key.to_string(), value.to_string());
        }
    }

    let enabled = |key: &str| {
        values
            .get(key)
            .is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"))
    };
    let endpoint = |host_key: &str, port_key: &str, protocol: &str| -> Option<String> {
        let host = normalized_str(values.get(host_key).map(String::as_str))?;
        let port = normalized_str(values.get(port_key).map(String::as_str));
        let host = if host.contains("://") {
            host
        } else {
            format!("{protocol}://{host}")
        };
        Some(match port {
            Some(port) => format!("{host}:{port}"),
            None => host,
        })
    };

    let mut snapshot = SystemProxySnapshot::default();
    if enabled("HTTPEnable") {
        snapshot.http = endpoint("HTTPProxy", "HTTPPort", "http");
    }
    if enabled("HTTPSEnable") {
        snapshot.https = endpoint("HTTPSProxy", "HTTPSPort", "https");
    }
    if enabled("SOCKSEnable") {
        snapshot.socks = endpoint("SOCKSProxy", "SOCKSPort", "socks5");
    }
    if !exceptions.is_empty() {
        snapshot.no_proxy = Some(exceptions.join(","));
    }
    if enabled("ProxyAutoConfigEnable") {
        snapshot.pac_url = normalized_str(values.get("ProxyAutoConfigURLString").map(String::as_str));
    }
    snapshot.mark_source_if_hit(ProxySource::Os);
    snapshot
}

/// Parse Linux GNOME proxy values (pure). `mode` is the raw gsettings value
/// (for example `'manual'`); only manual mode resolves fixed proxies.
pub fn parse_gsettings_proxy(
    mode: &str,
    http_host: &str,
    http_port: &str,
    https_host: &str,
    https_port: &str,
    socks_host: &str,
    socks_port: &str,
    ignore_hosts: &str,
) -> SystemProxySnapshot {
    let mode = mode.trim().trim_matches('\'').trim_matches('"');
    if mode != "manual" {
        return SystemProxySnapshot::default();
    }

    let endpoint = |host: &str, port: &str, protocol: &str| -> Option<String> {
        let host = host.trim().trim_matches('\'').trim_matches('"');
        let port = port
            .trim()
            .trim_matches('\'')
            .trim_matches('"')
            .trim()
            .to_string();
        if host.is_empty() {
            return None;
        }
        let host = if host.contains("://") {
            host.to_string()
        } else {
            format!("{protocol}://{host}")
        };
        if port.is_empty() {
            Some(host)
        } else {
            Some(format!("{host}:{port}"))
        }
    };

    let mut snapshot = SystemProxySnapshot {
        http: endpoint(http_host, http_port, "http"),
        https: endpoint(https_host, https_port, "https"),
        socks: endpoint(socks_host, socks_port, "socks5"),
        no_proxy: parse_gsettings_string_list(ignore_hosts),
        ..Default::default()
    };
    snapshot.mark_source_if_hit(ProxySource::Os);
    snapshot
}

fn parse_gsettings_string_list(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let entries: Vec<String> = inner
        .split(',')
        .map(|item| item.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|item| !item.is_empty())
        .collect();
    if entries.is_empty() {
        None
    } else {
        Some(entries.join(","))
    }
}

#[cfg(target_os = "linux")]
fn detect_os_proxy() -> SystemProxySnapshot {
    let run = |args: &[&str]| -> Option<String> {
        let output = std::process::Command::new("gsettings").args(args).output().ok()?;
        if !output.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    let Some(mode) = run(&["get", "org.gnome.system.proxy", "mode"]) else {
        return SystemProxySnapshot::default();
    };
    let mode_value = mode.trim().trim_matches('\'');
    if mode_value != "manual" {
        return parse_gsettings_proxy(&mode, "", "", "", "", "", "", "");
    }
    let get = |schema: &str, key: &str| run(&["get", schema, key]).unwrap_or_default();
    parse_gsettings_proxy(
        &mode,
        &get("org.gnome.system.proxy.http", "host"),
        &get("org.gnome.system.proxy.http", "port"),
        &get("org.gnome.system.proxy.https", "host"),
        &get("org.gnome.system.proxy.https", "port"),
        &get("org.gnome.system.proxy.socks", "host"),
        &get("org.gnome.system.proxy.socks", "port"),
        &get("org.gnome.system.proxy", "ignore-hosts"),
    )
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
fn detect_os_proxy() -> SystemProxySnapshot {
    SystemProxySnapshot::default()
}

fn should_inject_http_proxy_explicitly(snapshot: &SystemProxySnapshot) -> bool {
    if snapshot.source != ProxySource::Os {
        return false;
    }
    cfg!(target_os = "linux")
        || (snapshot.http.is_none() && snapshot.https.is_none() && snapshot.socks.is_some())
}

/// Proxy handed to `tauri-plugin-updater`. Its embedded `reqwest` is built
/// without the `system-proxy` feature, so in system mode the resolved fixed
/// proxy must always be passed through explicitly — the plugin cannot read
/// environment variables or OS settings on any platform itself.
fn updater_proxy_for_system(snapshot: &SystemProxySnapshot) -> Option<String> {
    snapshot
        .https
        .clone()
        .or_else(|| snapshot.http.clone())
        .or_else(|| snapshot.socks.clone())
}

/// Pure resolution of the `updater_proxy` reported in the proxy status, for
/// callers that already hold a proxy snapshot (and for tests).
pub fn updater_proxy_for_mode(
    config: &ProxyConfig,
    snapshot: &SystemProxySnapshot,
) -> Option<String> {
    match config.mode {
        ProxyMode::Manual => config.manual_url().map(str::to_string),
        ProxyMode::System => updater_proxy_for_system(snapshot),
        ProxyMode::Direct => None,
    }
}

pub fn build_proxy_status(config: &ProxyConfig) -> ProxyStatus {
    let snapshot = resolve_system_proxy();
    let updater_proxy = updater_proxy_for_mode(config, &snapshot);
    ProxyStatus {
        mode: config.mode,
        manual_url: config.url.clone().unwrap_or_default(),
        system_http: snapshot.http.clone(),
        system_https: snapshot.https.clone(),
        system_socks: snapshot.socks.clone(),
        system_source: snapshot.source,
        pac_url: snapshot.pac_url.clone(),
        updater_proxy,
    }
}

/// Configure a `reqwest` blocking client builder according to the proxy mode.
pub fn configure_blocking_client_builder(
    mut builder: reqwest::blocking::ClientBuilder,
    config: &ProxyConfig,
) -> reqwest::blocking::ClientBuilder {
    match config.mode {
        ProxyMode::Direct => builder.no_proxy(),
        ProxyMode::Manual => {
            builder = builder.no_proxy();
            if let Some(url) = config.manual_url() {
                if let Ok(proxy) = reqwest::Proxy::all(url) {
                    builder = builder.proxy(proxy);
                }
            }
            builder
        }
        ProxyMode::System => {
            let snapshot = resolve_system_proxy();
            if should_inject_http_proxy_explicitly(&snapshot) {
                builder = builder.no_proxy();
                let no_proxy = snapshot
                    .no_proxy
                    .as_deref()
                    .and_then(reqwest::NoProxy::from_string);
                if let Some(http) = snapshot.http.as_deref() {
                    if let Ok(proxy) = reqwest::Proxy::http(http) {
                        let proxy = proxy.no_proxy(no_proxy.clone());
                        builder = builder.proxy(proxy);
                    }
                }
                if let Some(https) = snapshot.https.as_deref() {
                    if let Ok(proxy) = reqwest::Proxy::https(https) {
                        let proxy = proxy.no_proxy(no_proxy.clone());
                        builder = builder.proxy(proxy);
                    }
                }
                if let Some(socks) = snapshot.socks.as_deref() {
                    if let Ok(proxy) = reqwest::Proxy::all(socks) {
                        let proxy = proxy.no_proxy(no_proxy.clone());
                        builder = builder.proxy(proxy);
                    }
                }
            }
            builder
        }
    }
}

const GIT_PROXY_ENV_VARS: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitProxyPlan {
    pub args: Vec<String>,
    pub remove_env: Vec<&'static str>,
    pub set_env: Vec<(String, String)>,
}

/// Build the `-c` arguments and child-environment mutation for a git command.
/// Callers must apply this before the git subcommand arguments.
pub fn git_proxy_plan(config: &ProxyConfig, snapshot: &SystemProxySnapshot) -> GitProxyPlan {
    let mut plan = GitProxyPlan {
        args: Vec::new(),
        remove_env: Vec::new(),
        set_env: Vec::new(),
    };
    match config.mode {
        ProxyMode::Direct => {
            plan.args.push("-c".to_string());
            plan.args.push("http.proxy=".to_string());
            plan.args.push("-c".to_string());
            plan.args.push("https.proxy=".to_string());
            plan.remove_env = GIT_PROXY_ENV_VARS.to_vec();
        }
        ProxyMode::Manual => {
            if let Some(url) = config.manual_url() {
                plan.args.push("-c".to_string());
                plan.args.push(format!("http.proxy={url}"));
                plan.args.push("-c".to_string());
                plan.args.push(format!("https.proxy={url}"));
            }
        }
        ProxyMode::System => {
            if snapshot.source != ProxySource::None {
                let http = snapshot
                    .http
                    .clone()
                    .or_else(|| snapshot.socks.clone());
                let https = snapshot
                    .https
                    .clone()
                    .or_else(|| snapshot.http.clone())
                    .or_else(|| snapshot.socks.clone());
                if let Some(http) = http {
                    plan.args.push("-c".to_string());
                    plan.args.push(format!("http.proxy={http}"));
                }
                if let Some(https) = https {
                    plan.args.push("-c".to_string());
                    plan.args.push(format!("https.proxy={https}"));
                }
                if let Some(no_proxy) = normalized_str(snapshot.no_proxy.as_deref()) {
                    plan.set_env.push(("NO_PROXY".to_string(), no_proxy.clone()));
                    plan.set_env.push(("no_proxy".to_string(), no_proxy));
                }
            }
        }
    }
    plan
}

/// Apply the proxy plan to a git `Command` before its subcommand is appended.
pub fn apply_git_proxy(cmd: &mut Command, config: &ProxyConfig) {
    let snapshot = if config.mode == ProxyMode::System {
        resolve_system_proxy()
    } else {
        SystemProxySnapshot::default()
    };
    apply_git_proxy_with_snapshot(cmd, config, &snapshot);
}

fn apply_git_proxy_with_snapshot(
    cmd: &mut Command,
    config: &ProxyConfig,
    snapshot: &SystemProxySnapshot,
) {
    let plan = git_proxy_plan(config, snapshot);
    for arg in plan.args {
        cmd.arg(arg);
    }
    for key in plan.remove_env {
        cmd.env_remove(key);
    }
    for (key, value) in plan.set_env {
        cmd.env(key, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_derivation_from_settings() {
        assert_eq!(
            ProxyConfig::from_settings(None, None).mode,
            ProxyMode::System
        );
        assert_eq!(
            ProxyConfig::from_settings(None, Some("   ".into())).mode,
            ProxyMode::System
        );
        let legacy = ProxyConfig::from_settings(None, Some("http://127.0.0.1:7890".into()));
        assert_eq!(legacy.mode, ProxyMode::Manual);
        assert_eq!(legacy.url.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(
            ProxyConfig::from_settings(Some("direct"), Some("http://127.0.0.1:7890".into())).mode,
            ProxyMode::Direct
        );
        assert_eq!(
            ProxyConfig::from_settings(Some("system"), Some("http://127.0.0.1:7890".into())).mode,
            ProxyMode::System
        );
        assert_eq!(
            ProxyConfig::from_settings(Some("manual"), None).mode,
            ProxyMode::Manual
        );
        assert_eq!(
            ProxyConfig::from_settings(Some("bogus"), Some("http://127.0.0.1:7890".into())).mode,
            ProxyMode::Manual
        );
        // Saved URL survives mode switches.
        let switched = ProxyConfig::from_settings(Some("direct"), Some("http://127.0.0.1:7890".into()));
        assert_eq!(switched.url.as_deref(), Some("http://127.0.0.1:7890"));
    }

    #[test]
    fn windows_single_endpoint_formats() {
        let plain = parse_windows_proxy_values(1, "127.0.0.1:7890", "", None);
        assert_eq!(plain.source, ProxySource::Os);
        assert_eq!(plain.http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(plain.https.as_deref(), Some("http://127.0.0.1:7890"));

        let with_scheme = parse_windows_proxy_values(1, "http://127.0.0.1:7890", "", None);
        assert_eq!(with_scheme.http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(with_scheme.https.as_deref(), Some("http://127.0.0.1:7890"));

        let disabled = parse_windows_proxy_values(0, "127.0.0.1:7890", "", None);
        assert_eq!(disabled.source, ProxySource::None);
        assert!(disabled.http.is_none());
    }

    #[test]
    fn windows_protocol_mapping_and_override() {
        let mapped = parse_windows_proxy_values(
            1,
            "http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892",
            "localhost;*.local;<local>",
            None,
        );
        assert_eq!(mapped.http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(mapped.https.as_deref(), Some("https://127.0.0.1:7891"));
        assert_eq!(mapped.socks.as_deref(), Some("socks5://127.0.0.1:7892"));
        assert_eq!(
            mapped.no_proxy.as_deref(),
            Some("localhost,*.local,localhost,127.0.0.1,::1")
        );
    }

    #[test]
    fn windows_pac_only_is_reported_without_fixed_proxy() {
        let pac = parse_windows_proxy_values(0, "", "", Some("http://127.0.0.1:7890/pac"));
        assert_eq!(pac.source, ProxySource::None);
        assert_eq!(pac.pac_url.as_deref(), Some("http://127.0.0.1:7890/pac"));
        assert!(pac.http.is_none());
    }

    #[test]
    fn env_precedence_and_case() {
        let vars = std::collections::HashMap::from([
            ("HTTP_PROXY", "http://127.0.0.1:1111"),
            ("https_proxy", "http://127.0.0.1:2222"),
            ("no_proxy", "localhost,127.0.0.1"),
        ]);
        let snapshot = parse_env_proxy(|key| vars.get(key).map(|v| v.to_string()));
        assert_eq!(snapshot.source, ProxySource::Env);
        assert_eq!(snapshot.http.as_deref(), Some("http://127.0.0.1:1111"));
        assert_eq!(snapshot.https.as_deref(), Some("http://127.0.0.1:2222"));
        assert_eq!(snapshot.no_proxy.as_deref(), Some("localhost,127.0.0.1"));

        let all = parse_env_proxy(|key| {
            (key == "ALL_PROXY").then(|| "socks5://127.0.0.1:1080".to_string())
        });
        assert_eq!(all.socks.as_deref(), Some("socks5://127.0.0.1:1080"));
        assert!(all.https.is_none());
    }

    #[test]
    fn macos_scutil_parsing() {
        let output = r#"<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
  ProxyAutoConfigEnable : 1
  ProxyAutoConfigURLString : http://127.0.0.1:7890/proxy.pac
  SOCKSEnable : 1
  SOCKSPort : 7892
  SOCKSProxy : 127.0.0.1
}"#;
        let snapshot = parse_scutil_proxy(output);
        assert_eq!(snapshot.source, ProxySource::Os);
        assert_eq!(snapshot.http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(snapshot.https.as_deref(), Some("https://127.0.0.1:7891"));
        assert_eq!(snapshot.socks.as_deref(), Some("socks5://127.0.0.1:7892"));
        assert_eq!(snapshot.no_proxy.as_deref(), Some("*.local,169.254/16"));
        assert_eq!(
            snapshot.pac_url.as_deref(),
            Some("http://127.0.0.1:7890/proxy.pac")
        );
    }

    #[test]
    fn linux_gsettings_manual_and_none() {
        let manual = parse_gsettings_proxy(
            "'manual'",
            "'127.0.0.1'",
            "7890",
            "'127.0.0.1'",
            "7891",
            "'127.0.0.1'",
            "7892",
            "['localhost', '127.0.0.0/8']",
        );
        assert_eq!(manual.source, ProxySource::Os);
        assert_eq!(manual.http.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(manual.https.as_deref(), Some("https://127.0.0.1:7891"));
        assert_eq!(manual.socks.as_deref(), Some("socks5://127.0.0.1:7892"));
        assert_eq!(manual.no_proxy.as_deref(), Some("localhost,127.0.0.0/8"));

        let none = parse_gsettings_proxy(
            "'none'",
            "'127.0.0.1'",
            "7890",
            "",
            "",
            "",
            "",
            "[]",
        );
        assert_eq!(none.source, ProxySource::None);
        assert!(none.http.is_none());
    }

    #[test]
    fn git_plan_direct_flags_and_env_removal() {
        let plan = git_proxy_plan(&ProxyConfig::direct(), &SystemProxySnapshot::default());
        assert_eq!(
            plan.args,
            vec!["-c", "http.proxy=", "-c", "https.proxy="]
        );
        assert_eq!(plan.remove_env.len(), 6);
        assert!(plan.remove_env.contains(&"HTTP_PROXY"));
        assert!(plan.remove_env.contains(&"https_proxy"));
        assert!(plan.set_env.is_empty());
    }

    #[test]
    fn git_plan_manual_puts_c_flags_before_subcommand() {
        let config = ProxyConfig::manual("http://127.0.0.1:7890");
        let snapshot = SystemProxySnapshot::default();
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg("/tmp/repo");
        apply_git_proxy_with_snapshot(&mut cmd, &config, &snapshot);
        cmd.arg("fetch");
        let args: Vec<String> = cmd
            .get_args()
            .map(|arg| arg.to_string_lossy().to_string())
            .collect();
        let fetch_index = args.iter().position(|a| a == "fetch").unwrap();
        let c_index = args.iter().position(|a| a == "-c").unwrap();
        assert!(c_index < fetch_index);
        assert!(args.windows(2).any(|w| w == ["-c", "http.proxy=http://127.0.0.1:7890"]));
        assert!(args.windows(2).any(|w| w == ["-c", "https.proxy=http://127.0.0.1:7890"]));
    }

    #[test]
    fn git_plan_system_hit_and_miss() {
        let system = ProxyConfig::system();
        let hit = SystemProxySnapshot {
            http: Some("http://127.0.0.1:7890".into()),
            https: Some("http://127.0.0.1:7891".into()),
            no_proxy: Some("localhost".into()),
            source: ProxySource::Env,
            ..Default::default()
        };
        let plan = git_proxy_plan(&system, &hit);
        assert!(plan.args.windows(2).any(|w| w == ["-c", "http.proxy=http://127.0.0.1:7890"]));
        assert!(plan.args.windows(2).any(|w| w == ["-c", "https.proxy=http://127.0.0.1:7891"]));
        assert_eq!(plan.set_env.len(), 2);
        assert!(plan.set_env.contains(&("NO_PROXY".into(), "localhost".into())));

        let miss = git_proxy_plan(&system, &SystemProxySnapshot::default());
        assert!(miss.args.is_empty());
        assert!(miss.set_env.is_empty());
        assert!(miss.remove_env.is_empty());
    }

    #[test]
    fn git_plan_system_socks_fallback() {
        let hit = SystemProxySnapshot {
            socks: Some("socks5://127.0.0.1:1080".into()),
            source: ProxySource::Os,
            ..Default::default()
        };
        let plan = git_proxy_plan(&ProxyConfig::system(), &hit);
        assert!(plan.args.windows(2).any(|w| w == ["-c", "http.proxy=socks5://127.0.0.1:1080"]));
        assert!(plan.args.windows(2).any(|w| w == ["-c", "https.proxy=socks5://127.0.0.1:1080"]));
    }

    #[test]
    fn proxy_status_manual_and_direct_updater_proxy() {
        let manual = ProxyConfig::from_settings(Some("manual"), Some("socks5h://127.0.0.1:1080".into()));
        // Avoid touching host probes for updater_proxy in direct/manual: manual uses url.
        let status = build_proxy_status(&manual);
        assert_eq!(status.mode, ProxyMode::Manual);
        assert_eq!(status.manual_url, "socks5h://127.0.0.1:1080");
        assert_eq!(
            status.updater_proxy.as_deref(),
            Some("socks5h://127.0.0.1:1080")
        );

        let direct = ProxyConfig::direct();
        let status = build_proxy_status(&direct);
        assert_eq!(status.mode, ProxyMode::Direct);
        assert!(status.updater_proxy.is_none());
    }

    fn snapshot(
        http: Option<&str>,
        https: Option<&str>,
        socks: Option<&str>,
        source: ProxySource,
    ) -> SystemProxySnapshot {
        SystemProxySnapshot {
            http: http.map(str::to_string),
            https: https.map(str::to_string),
            socks: socks.map(str::to_string),
            source,
            ..Default::default()
        }
    }

    #[test]
    fn system_updater_proxy_prefers_https_then_http_then_socks_from_os() {
        let config = ProxyConfig::system();

        let both = snapshot(
            Some("http://127.0.0.1:7890"),
            Some("https://127.0.0.1:7891"),
            Some("socks5://127.0.0.1:7892"),
            ProxySource::Os,
        );
        assert_eq!(
            updater_proxy_for_mode(&config, &both).as_deref(),
            Some("https://127.0.0.1:7891")
        );

        let http_only = snapshot(Some("http://127.0.0.1:7890"), None, None, ProxySource::Os);
        assert_eq!(
            updater_proxy_for_mode(&config, &http_only).as_deref(),
            Some("http://127.0.0.1:7890")
        );

        let socks_only = snapshot(None, None, Some("socks5://127.0.0.1:1080"), ProxySource::Os);
        assert_eq!(
            updater_proxy_for_mode(&config, &socks_only).as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
    }

    #[test]
    fn system_updater_proxy_prefers_https_then_http_then_socks_from_env() {
        let config = ProxyConfig::system();

        let both = snapshot(
            Some("http://127.0.0.1:1111"),
            Some("http://127.0.0.1:2222"),
            None,
            ProxySource::Env,
        );
        assert_eq!(
            updater_proxy_for_mode(&config, &both).as_deref(),
            Some("http://127.0.0.1:2222")
        );

        let http_only = snapshot(Some("http://127.0.0.1:1111"), None, None, ProxySource::Env);
        assert_eq!(
            updater_proxy_for_mode(&config, &http_only).as_deref(),
            Some("http://127.0.0.1:1111")
        );

        let socks_only = snapshot(
            None,
            None,
            Some("socks5://127.0.0.1:1080"),
            ProxySource::Env,
        );
        assert_eq!(
            updater_proxy_for_mode(&config, &socks_only).as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
    }

    #[test]
    fn system_updater_proxy_is_none_without_a_fixed_proxy() {
        let config = ProxyConfig::system();
        assert_eq!(
            updater_proxy_for_mode(&config, &SystemProxySnapshot::default()),
            None
        );

        let pac_only = SystemProxySnapshot {
            pac_url: Some("http://127.0.0.1:7890/proxy.pac".into()),
            ..Default::default()
        };
        assert_eq!(updater_proxy_for_mode(&config, &pac_only), None);
    }

    #[test]
    fn manual_and_direct_updater_proxy_ignore_the_snapshot() {
        let hit = snapshot(
            Some("http://127.0.0.1:7890"),
            Some("https://127.0.0.1:7891"),
            None,
            ProxySource::Os,
        );
        assert_eq!(
            updater_proxy_for_mode(&ProxyConfig::manual("http://127.0.0.1:8888"), &hit).as_deref(),
            Some("http://127.0.0.1:8888")
        );
        assert_eq!(updater_proxy_for_mode(&ProxyConfig::direct(), &hit), None);
    }
}
