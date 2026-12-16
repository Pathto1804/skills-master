export type ProxyMode = "system" | "manual" | "direct";

export type ProxySource = "env" | "os" | "none";

export interface ProxyStatus {
  mode: ProxyMode;
  manual_url: string;
  system_http: string | null;
  system_https: string | null;
  system_socks: string | null;
  system_source: ProxySource;
  pac_url: string | null;
  updater_proxy: string | null;
}

const PROXY_URL_PATTERN = /^(https?|socks5h?):\/\//i;

export function isValidProxyUrl(value: string): boolean {
  return PROXY_URL_PATTERN.test(value.trim());
}

export interface ProxyModeSwitchPlan {
  mode: ProxyMode;
  /** Whether selecting this mode should persist `proxy_mode` immediately. */
  persist: boolean;
  /** Saved manual URL is retained regardless of the selected mode. */
  savedManualUrl: string;
  showManualInput: boolean;
}

/**
 * Manual mode without a saved URL only expands the input so the user can
 * enter a URL first; it must not persist an empty manual mode.
 */
export function planProxyModeSwitch(
  mode: ProxyMode,
  savedManualUrl: string
): ProxyModeSwitchPlan {
  const saved = savedManualUrl.trim();
  if (mode === "manual") {
    return {
      mode,
      persist: saved.length > 0,
      savedManualUrl: saved,
      showManualInput: true,
    };
  }
  return {
    mode,
    persist: true,
    savedManualUrl: saved,
    showManualInput: false,
  };
}

export type ManualSaveValidation =
  | { ok: true; url: string }
  | { ok: false };

export function validateManualProxySave(input: string): ManualSaveValidation {
  const url = input.trim();
  if (!isValidProxyUrl(url)) return { ok: false };
  return { ok: true, url };
}

export function proxyStatusEndpoints(status: ProxyStatus): string[] {
  return [status.system_https, status.system_http, status.system_socks].filter(
    (value): value is string => Boolean(value)
  );
}

export function hasDetectedSystemProxy(status: ProxyStatus): boolean {
  return status.system_source !== "none" && proxyStatusEndpoints(status).length > 0;
}

export function shouldShowPacWarning(status: ProxyStatus): boolean {
  return Boolean(status.pac_url) && !hasDetectedSystemProxy(status);
}
