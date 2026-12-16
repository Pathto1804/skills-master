import { describe, expect, it } from "vitest";
import {
  hasDetectedSystemProxy,
  isValidProxyUrl,
  planProxyModeSwitch,
  shouldShowPacWarning,
  validateManualProxySave,
  type ProxyStatus,
} from "./proxyConfig";

describe("proxy URL validation", () => {
  it("accepts http, https, socks5 and socks5h URLs", () => {
    expect(isValidProxyUrl("http://127.0.0.1:7890")).toBe(true);
    expect(isValidProxyUrl("https://proxy.example:8443")).toBe(true);
    expect(isValidProxyUrl("socks5://127.0.0.1:1080")).toBe(true);
    expect(isValidProxyUrl("socks5h://127.0.0.1:1080")).toBe(true);
  });

  it("rejects empty and unsupported URLs", () => {
    expect(isValidProxyUrl("")).toBe(false);
    expect(isValidProxyUrl("   ")).toBe(false);
    expect(isValidProxyUrl("127.0.0.1:7890")).toBe(false);
    expect(isValidProxyUrl("ftp://127.0.0.1")).toBe(false);
  });

  it("blocks saving an empty manual URL", () => {
    expect(validateManualProxySave("")).toEqual({ ok: false });
    expect(validateManualProxySave("   ")).toEqual({ ok: false });
    expect(validateManualProxySave(" socks5h://127.0.0.1:1080 ")).toEqual({
      ok: true,
      url: "socks5h://127.0.0.1:1080",
    });
  });
});

describe("proxy mode switching", () => {
  it("switches system and direct immediately while retaining the saved manual URL", () => {
    const toDirect = planProxyModeSwitch("direct", "http://127.0.0.1:7890");
    expect(toDirect.persist).toBe(true);
    expect(toDirect.savedManualUrl).toBe("http://127.0.0.1:7890");
    expect(toDirect.showManualInput).toBe(false);

    const toSystem = planProxyModeSwitch("system", "http://127.0.0.1:7890");
    expect(toSystem.persist).toBe(true);
    expect(toSystem.savedManualUrl).toBe("http://127.0.0.1:7890");
    expect(toSystem.showManualInput).toBe(false);
  });

  it("does not persist manual mode when no saved URL exists", () => {
    const empty = planProxyModeSwitch("manual", "");
    expect(empty.persist).toBe(false);
    expect(empty.showManualInput).toBe(true);

    const whitespace = planProxyModeSwitch("manual", "   ");
    expect(whitespace.persist).toBe(false);
    expect(whitespace.showManualInput).toBe(true);
  });

  it("persists manual mode immediately when a saved URL exists", () => {
    const saved = planProxyModeSwitch("manual", "socks5h://127.0.0.1:1080");
    expect(saved.persist).toBe(true);
    expect(saved.showManualInput).toBe(true);
    expect(saved.savedManualUrl).toBe("socks5h://127.0.0.1:1080");
  });
});

describe("proxy status summary", () => {
  const base: ProxyStatus = {
    mode: "system",
    manual_url: "",
    system_http: null,
    system_https: null,
    system_socks: null,
    system_source: "none",
    pac_url: null,
    updater_proxy: null,
  };

  it("detects a fixed system proxy and suppresses the PAC warning", () => {
    const status: ProxyStatus = {
      ...base,
      system_https: "https://127.0.0.1:7891",
      system_source: "os",
      pac_url: "http://127.0.0.1:7890/proxy.pac",
    };
    expect(hasDetectedSystemProxy(status)).toBe(true);
    expect(shouldShowPacWarning(status)).toBe(false);
  });

  it("shows the PAC warning only when no fixed proxy was detected", () => {
    const status: ProxyStatus = {
      ...base,
      pac_url: "http://127.0.0.1:7890/proxy.pac",
    };
    expect(hasDetectedSystemProxy(status)).toBe(false);
    expect(shouldShowPacWarning(status)).toBe(true);
  });
});
