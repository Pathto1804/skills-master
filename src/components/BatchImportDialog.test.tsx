// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { GitSkillPreview, Preset, ToolInfo } from "../lib/tauri";
import { BatchImportDialog } from "./BatchImportDialog";

vi.mock("../context/AppContext", () => ({
  useOptionalApp: () => null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params) return key;
      return `${key}:${JSON.stringify(params)}`;
    },
  }),
}));

const presets: Preset[] = [
  {
    id: "p1",
    name: "skills",
    description: null,
    icon: null,
    sort_order: 0,
    skill_count: 2,
    created_at: 1,
    updated_at: 1,
  },
  {
    id: "p2",
    name: "Frontend",
    description: null,
    icon: null,
    sort_order: 1,
    skill_count: 1,
    created_at: 1,
    updated_at: 1,
  },
];

const tools: ToolInfo[] = [
  {
    key: "claude_code",
    display_name: "Claude Code",
    installed: true,
    skills_dir: "/tmp/.claude/skills",
    enabled: true,
    is_custom: false,
    has_path_override: false,
    project_relative_skills_dir: ".claude/skills",
    has_project_path_override: false,
    category: "coding",
    icon: null,
  },
];

function preview(name: string, already_installed: boolean): GitSkillPreview {
  return {
    rel_path: `skills/${name}`,
    name,
    description: `${name} desc`,
    already_installed,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("BatchImportDialog", () => {
  it("defaults to strict opt-in (no tags, no preset, collapsed deploy) and unchecks partial existing skills", async () => {
    const onConfirm = vi.fn(async () => {});
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/mattpocock/skills"
        suggestedName="skills"
        suggestedTags={["skills", "mattpocock"]}
        previewSkills={[preview("alpha", true), preview("beta", false)]}
        presets={presets}
        allTags={["existing-tag"]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    const checkboxes = node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);
    expect(node.textContent).toContain("install.batchImportDialog.alreadyInstalled");

    // Deploy section starts collapsed (Claude Code button not rendered yet)
    expect(node.textContent).not.toContain("Claude Code");

    // Confirm submits only beta with empty opt-in options
    const confirmBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.confirm")
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(onConfirm).toHaveBeenCalledWith(
      [{ rel_path: "skills/beta", name: "beta" }],
      {}
    );
  });

  it("checks all skills by default when every previewed skill is already installed", () => {
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="local"
        sourceLabel="/tmp/pack"
        suggestedName="pack"
        suggestedTags={["pack"]}
        previewSkills={[preview("alpha", true), preview("beta", true)]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
      />
    );

    const checkboxes = node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
  });

  it("warns on duplicate new preset name and switches cleanly to joining the existing preset", async () => {
    const onConfirm = vi.fn(async () => {});
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/mattpocock/skills"
        suggestedName="skills"
        suggestedTags={["skills"]}
        previewSkills={[preview("beta", false)]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    // Switch preset choice to "New Preset" (pre-filled with "skills", which collides with presets[0])
    const newPresetBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "install.batchImportDialog.presetNew"
    )!;
    act(() => newPresetBtn.click());

    expect(node.textContent).toContain("install.batchImportDialog.presetDuplicateHint");
    const confirmBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.confirm")
    )!;
    expect(confirmBtn.disabled).toBe(true);

    // Click "Join existing Preset"
    const switchBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "install.batchImportDialog.presetSwitchToExisting"
    )!;
    act(() => switchBtn.click());

    expect(confirmBtn.disabled).toBe(false);
    await act(async () => {
      confirmBtn.click();
    });

    expect(onConfirm).toHaveBeenCalledWith(
      [{ rel_path: "skills/beta", name: "beta" }],
      { preset_id: "p1" }
    );
  });

  it("collects quick-suggested tags, typed tags, and expanded deploy tools when opted in", async () => {
    const onConfirm = vi.fn(async () => {});
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="local"
        sourceLabel="/tmp/suite"
        suggestedName="suite"
        suggestedTags={["suite"]}
        previewSkills={[preview("beta", false)]}
        presets={presets}
        allTags={["react"]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    // Click quick suggestion chip "suite"
    const chip = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("suite")
    )!;
    act(() => chip.click());

    // Type another tag
    const tagInput = node.querySelector<HTMLInputElement>(
      'input[placeholder="mySkills.tags.addTag"]'
    )!;
    act(() => setInputValue(tagInput, "custom-tag"));
    act(() => {
      tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    // Expand deploy section and select Claude Code
    const deployToggle = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.deployLabel")
    )!;
    act(() => deployToggle.click());

    const claudeBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Claude Code")
    )!;
    act(() => claudeBtn.click());

    const confirmBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.confirm")
    )!;
    await act(async () => {
      confirmBtn.click();
    });

    expect(onConfirm).toHaveBeenCalledWith(
      [{ rel_path: "skills/beta", name: "beta" }],
      {
        tags: ["suite", "custom-tag"],
        deploy_tools: ["claude_code"],
      }
    );
  });
});
