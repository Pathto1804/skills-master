// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { AddSkillsToPresetSheet } from "./AddSkillsToPresetSheet";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("../context/AppContext", () => ({ useOptionalApp: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
}

const preset: Preset = {
  id: "p1",
  name: "Frontend",
  description: null,
  icon: null,
  sort_order: 0,
  skill_count: 1,
  created_at: 0,
  updated_at: 0,
};

const makeSkill = (id: string, preset_ids: string[]): ManagedSkill => ({
  id,
  name: id,
  description: null,
  source_type: "git",
  source_ref: "https://github.com/acme/pack",
  source_ref_resolved: null,
  source_subpath: null,
  source_branch: null,
  source_revision: null,
  remote_revision: null,
  update_status: "up_to_date",
  last_checked_at: null,
  last_check_error: null,
  central_path: `/fixture/${id}`,
  enabled: true,
  created_at: 0,
  updated_at: 0,
  status: "ok",
  targets: [],
  preset_ids,
  tags: [],
  note: "",
});

const skills = [makeSkill("s-in", ["p1"]), makeSkill("s-out-1", []), makeSkill("s-out-2", [])];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.localStorage === "undefined") {
    vi.stubGlobal("localStorage", createMemoryStorage());
  }
  localStorage.clear();
  vi.clearAllMocks();
  mocks.invoke.mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("AddSkillsToPresetSheet", () => {
  it("marks existing members and adds selected skills via setPresetSkillsBatch without deploying to disk", async () => {
    const onAdded = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root.render(
        <AddSkillsToPresetSheet
          open={true}
          onClose={onClose}
          preset={preset}
          managedSkills={skills}
          presets={[preset]}
          onAdded={onAdded}
        />
      );
    });

    expect(document.body.textContent).toContain("presetDetail.addSheet.inPreset");
    expect(document.body.textContent).toContain("presetDetail.addSheet.curationHint");

    const selectAllBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent === "addFromLibrary.selectAllSkills"
    )!;
    act(() => selectAllBtn.click());

    const ctaBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("presetDetail.addSheet.cta:")
    )!;
    expect(ctaBtn.textContent).toContain('"count":2');

    await act(async () => {
      ctaBtn.click();
    });

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("set_preset_skills_batch", {
      presetId: "p1",
      skillIds: ["s-out-1", "s-out-2"],
      add: true,
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("sync_skill_to_tool", expect.anything());
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
