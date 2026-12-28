// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { AddSkillsSheet } from "./AddSkillsSheet";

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

const makeSkill = (
  id: string,
  source_ref: string,
  preset_ids: string[]
): ManagedSkill => ({
  id,
  name: id,
  description: null,
  source_type: "git",
  source_ref,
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

const presets: Preset[] = [
  {
    id: "p1",
    name: "Frontend",
    description: null,
    icon: null,
    sort_order: 0,
    skill_count: 1,
    created_at: 0,
    updated_at: 0,
  },
  {
    id: "p2",
    name: "Testing",
    description: null,
    icon: null,
    sort_order: 1,
    skill_count: 1,
    created_at: 0,
    updated_at: 0,
  },
];

const managedSkills: ManagedSkill[] = [
  makeSkill("s-installed", "https://github.com/acme/pack-a", ["p1"]),
  makeSkill("s-a1", "https://github.com/acme/pack-a", ["p1"]),
  makeSkill("s-a2", "https://github.com/acme/pack-a", []),
  makeSkill("s-b1", "https://github.com/acme/pack-b", ["p2"]),
];

import { createRoot, type Root } from "react-dom/client";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.localStorage === "undefined") {
    vi.stubGlobal("localStorage", createMemoryStorage());
  }
  localStorage.clear();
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

describe("AddSkillsSheet", () => {
  it("filters by Preset multi-select union and toggles persisted source grouping with available-only group checkboxes", () => {
    act(() => {
      root.render(
        <AddSkillsSheet
          open={true}
          onClose={vi.fn()}
          target={{
            kind: "global",
            agentKey: "claude_code",
            agentDisplayName: "Claude Code",
            installedSkillIds: new Set(["s-installed"]),
          }}
          managedSkills={managedSkills}
          presets={presets}
          onInstalled={vi.fn()}
        />
      );
    });

    // Preset picker filters by multi-select union
    const presetTrigger = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("addFromLibrary.presetPicker.label")
    )!;
    act(() => presetTrigger.click());
    const presetMenu = document.body.querySelector<HTMLElement>(".w-64.shadow-2xl");
    expect(presetMenu).not.toBeNull();
    expect(presetMenu!.className).toContain("right-0");
    const testingRow = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Testing")
    )!;
    act(() => testingRow.click());
    expect(document.body.textContent).toContain("s-b1");
    expect(document.body.textContent).not.toContain("s-a2");

    // Clear preset filter to test source grouping across all skills
    const clearPresetBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent === "addFromLibrary.presetPicker.clear"
    )!;
    act(() => clearPresetBtn.click());
    act(() => presetTrigger.click());

    // Default flat mode (localStorage not set to true)
    expect(localStorage.getItem("skills-master.addSheetGroupBySource")).toBeNull();
    const groupToggle = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("addFromLibrary.groupBySource")
    )!;
    expect(groupToggle.getAttribute("aria-pressed")).toBe("false");

    // Enable group-by-source -> persisted & renders group checkboxes counting only available skills
    act(() => groupToggle.click());
    expect(localStorage.getItem("skills-master.addSheetGroupBySource")).toBe("true");
    expect(groupToggle.getAttribute("aria-pressed")).toBe("true");

    const groupCheckboxes = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')
    );
    expect(groupCheckboxes).toHaveLength(2);
    // pack-a has 3 skills (1 installed, 2 available) -> 0/2 available before click
    expect(document.body.textContent).toContain(
      'addFromLibrary.groupAvailableSummary:{"selected":0,"available":2}'
    );

    // Click pack-a checkbox -> selects only the 2 available skills in pack-a (not s-installed)
    act(() => groupCheckboxes[0].click());
    expect(document.body.textContent).toContain(
      'addFromLibrary.groupAvailableSummary:{"selected":2,"available":2}'
    );
    expect(groupCheckboxes[0].getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain('addFromLibrary.ctaGlobal:{"count":2,"agent":"Claude Code"}');

    // Click again -> deselects pack-a
    act(() => groupCheckboxes[0].click());
    expect(document.body.textContent).toContain(
      'addFromLibrary.groupAvailableSummary:{"selected":0,"available":2}'
    );
  });
});
