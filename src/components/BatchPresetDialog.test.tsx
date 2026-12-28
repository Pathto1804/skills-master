// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { BatchPresetDialog } from "./BatchPresetDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

const presets: Preset[] = [
  { id: "p1", name: "Core", description: null, icon: null, sort_order: 0, skill_count: 2, created_at: 0, updated_at: 0 },
  { id: "p2", name: "Web", description: null, icon: null, sort_order: 1, skill_count: 1, created_at: 0, updated_at: 0 },
  { id: "p3", name: "Docs", description: null, icon: null, sort_order: 2, skill_count: 0, created_at: 0, updated_at: 0 },
];

const makeSkill = (id: string, presetIds: string[]): ManagedSkill => ({
  id,
  name: id,
  description: null,
  source_type: "local",
  source_ref: null,
  source_ref_resolved: null,
  source_subpath: null,
  source_branch: null,
  source_revision: null,
  remote_revision: null,
  update_status: "local_only",
  last_checked_at: null,
  last_check_error: null,
  central_path: `/central/${id}`,
  enabled: true,
  created_at: 0,
  updated_at: 0,
  status: "ok",
  targets: [],
  preset_ids: presetIds,
  tags: [],
  note: "",
});

afterEach(() => {
  cleanup();
});

describe("BatchPresetDialog", () => {
  it("shows all/mixed/none tri-state presets, toggles adds/removes, and queues new presets", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    const skills = [makeSkill("s1", ["p1", "p2"]), makeSkill("s2", ["p1"])];

    const node = mount(
      <BatchPresetDialog
        open={true}
        skills={skills}
        presets={presets}
        onClose={onClose}
        onApply={onApply}
      />
    );

    const box = (name: string) =>
      Array.from(node.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]')).find((b) =>
        b.textContent?.includes(name)
      )!;

    expect(box("Core").getAttribute("aria-checked")).toBe("true");
    expect(box("Web").getAttribute("aria-checked")).toBe("mixed");
    expect(box("Docs").getAttribute("aria-checked")).toBe("false");

    // Toggle Core -> remove, Web -> add (from mixed), Docs -> add
    act(() => {
      box("Core").click();
      box("Web").click();
      box("Docs").click();
    });
    expect(box("Core").getAttribute("aria-checked")).toBe("false");
    expect(box("Web").getAttribute("aria-checked")).toBe("true");
    expect(box("Docs").getAttribute("aria-checked")).toBe("true");

    // Create a new preset inline
    const input = node.querySelector<HTMLInputElement>('input[placeholder="preset.namePlaceholder"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Backend");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const addBtn = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("common.add")
    )!;
    act(() => addBtn.click());

    const saveBtn = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "common.save"
    )!;
    await act(async () => {
      saveBtn.click();
    });

    expect(onApply).toHaveBeenCalledWith(["p2", "p3"], ["p1"], ["Backend"]);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
