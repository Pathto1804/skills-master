// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill } from "../lib/tauri";
import type { SkillGroup } from "../lib/skillGroups";
import { SkillGroupHeader } from "./SkillGroupHeader";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

const skill = (id: string): ManagedSkill => ({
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
  preset_ids: [],
  tags: [],
  note: "",
});

afterEach(() => {
  cleanup();
});

describe("SkillGroupHeader", () => {
  it("scopes menu actions strictly to the visible group subset and deduplicates multi-select counts", () => {
    const onSync = vi.fn();
    const onTags = vi.fn();
    const onSavePreset = vi.fn();
    const onToggleGroupSelect = vi.fn();
    const dupGroup: SkillGroup = {
      key: "tag:web",
      kind: "tag",
      label: "web",
      count: 2,
      skills: [skill("s1"), skill("s2"), skill("s1")],
    };

    const node = mount(
      <SkillGroupHeader
        group={dupGroup}
        label="web"
        expanded={true}
        collapsible={true}
        onToggleExpand={vi.fn()}
        isMultiSelect={false}
        selectedIds={new Set()}
        onToggleGroupSelect={onToggleGroupSelect}
        onSyncGroupToAgents={onSync}
        onEditGroupTags={onTags}
        onSaveGroupAsPreset={onSavePreset}
      />
    );

    expect(node.querySelector('[role="switch"]')).toBeNull();

    const menuBtn = node.querySelector<HTMLButtonElement>('[aria-label*="actions"]')!;
    act(() => menuBtn.click());
    const syncAction = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("mySkills.groupHeader.syncToAgents")
    )!;
    expect(syncAction.textContent).toContain('"count":2');
    act(() => syncAction.click());
    expect(onSync).toHaveBeenCalledWith([
      expect.objectContaining({ id: "s1" }),
      expect.objectContaining({ id: "s2" }),
    ]);

    // Multi-select tri-state checkbox deduplicates by skill.id
    mount(
      <SkillGroupHeader
        group={dupGroup}
        label="web"
        expanded={true}
        collapsible={true}
        onToggleExpand={vi.fn()}
        isMultiSelect={true}
        selectedIds={new Set(["s1"])}
        onToggleGroupSelect={onToggleGroupSelect}
        onSyncGroupToAgents={onSync}
        onEditGroupTags={onTags}
        onSaveGroupAsPreset={onSavePreset}
      />
    );
    const checkbox = node.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("mixed");
    act(() => checkbox.click());
    expect(onToggleGroupSelect).toHaveBeenCalledWith(["s1", "s2"], true);
  });
});
