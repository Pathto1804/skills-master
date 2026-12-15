// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset } from "../lib/tauri";
import type { SkillGroup } from "../lib/skillGroups";
import { SkillGroupHeader } from "./SkillGroupHeader";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

const skill = (id: string, preset_ids: string[] = []): ManagedSkill => ({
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
});

const preset: Preset = {
  id: "p1",
  name: "Web",
  description: null,
  icon: null,
  sort_order: 0,
  skill_count: 1,
  created_at: 0,
  updated_at: 0,
};

afterEach(() => {
  cleanup();
});

describe("SkillGroupHeader", () => {
  it("fills missing skills first on partial preset switch click, then removes all when full", () => {
    const onToggleGroupPreset = vi.fn();
    const partialGroup: SkillGroup = {
      key: "repo:acme/pack",
      kind: "source",
      label: "acme/pack",
      count: 3,
      skills: [skill("s1", ["p1"]), skill("s2", []), skill("s3", [])],
    };

    const node = mount(
      <SkillGroupHeader
        group={partialGroup}
        label="acme/pack"
        expanded={true}
        collapsible={true}
        onToggleExpand={vi.fn()}
        isMultiSelect={false}
        selectedIds={new Set()}
        onToggleGroupSelect={vi.fn()}
        viewedPreset={preset}
        onToggleGroupPreset={onToggleGroupPreset}
        onSyncGroupToAgents={vi.fn()}
        onEditGroupTags={vi.fn()}
        onSaveGroupAsPreset={vi.fn()}
      />
    );

    const presetSwitch = node.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(presetSwitch.getAttribute("aria-checked")).toBe("mixed");
    expect(presetSwitch.textContent).toBe("1/3");

    act(() => presetSwitch.click());
    expect(onToggleGroupPreset).toHaveBeenCalledWith(["s2", "s3"], true);

    onToggleGroupPreset.mockClear();
    const fullGroup: SkillGroup = {
      ...partialGroup,
      skills: [skill("s1", ["p1"]), skill("s2", ["p1"]), skill("s3", ["p1"])],
    };
    mount(
      <SkillGroupHeader
        group={fullGroup}
        label="acme/pack"
        expanded={true}
        collapsible={true}
        onToggleExpand={vi.fn()}
        isMultiSelect={false}
        selectedIds={new Set()}
        onToggleGroupSelect={vi.fn()}
        viewedPreset={preset}
        onToggleGroupPreset={onToggleGroupPreset}
        onSyncGroupToAgents={vi.fn()}
        onEditGroupTags={vi.fn()}
        onSaveGroupAsPreset={vi.fn()}
      />
    );
    const fullSwitch = node.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(fullSwitch.getAttribute("aria-checked")).toBe("true");
    expect(fullSwitch.textContent).toBe("3/3");

    act(() => fullSwitch.click());
    expect(onToggleGroupPreset).toHaveBeenCalledWith(["s1", "s2", "s3"], false);
  });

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
        viewedPreset={null}
        onToggleGroupPreset={vi.fn()}
        onSyncGroupToAgents={onSync}
        onEditGroupTags={onTags}
        onSaveGroupAsPreset={onSavePreset}
      />
    );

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
        viewedPreset={null}
        onToggleGroupPreset={vi.fn()}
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
