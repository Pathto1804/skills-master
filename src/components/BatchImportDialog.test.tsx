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
    also_reads: [],
    read_by: [],
    category: "coding",
    icon: null,
  },
];

function preview(name: string, already_installed: boolean): GitSkillPreview {
  return {
    rel_path: name,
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
    // Uninstalled skill ("beta") is sorted first and checked; already_installed ("alpha") is second and unchecked.
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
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
      [{ rel_path: "beta", name: "beta" }],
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
      [{ rel_path: "beta", name: "beta" }],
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
      [{ rel_path: "beta", name: "beta" }],
      {
        tags: ["suite", "custom-tag"],
        deploy_tools: ["claude_code"],
      }
    );
  });

  it("checks only matching initialSelectedPaths (ignoring leading skills/ prefix) and sorts them first", () => {
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/acme/skills"
        suggestedName="skills"
        previewSkills={[preview("alpha", false), preview("more/gamma", false), preview("beta", false)]}
        initialSelectedPaths={["skills/more/gamma"]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
      />
    );

    const rows = Array.from(node.querySelectorAll('button[aria-label*="rename"]')).map((el) =>
      el.getAttribute("aria-label")
    );
    expect(rows[0]).toContain("gamma");
    expect(node.textContent).toContain('footerImportCount:{"count":1}');
  });

  it("sorts uninstalled skills before already_installed and Select All skips already_installed when new ones exist", () => {
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/acme/skills"
        suggestedName="skills"
        previewSkills={[
          preview("installed-one", true),
          preview("new-one", false),
          preview("new-two", false),
        ]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
      />
    );

    const rows = Array.from(node.querySelectorAll('button[aria-label*="rename"]')).map((el) =>
      el.getAttribute("aria-label")
    );
    expect(rows[0]).toContain("new-one");
    expect(rows[1]).toContain("new-two");
    expect(rows[2]).toContain("installed-one");

    const deselectBtn = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "install.batchImportDialog.deselectAll"
    )!;
    const selectAllBtn = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "install.batchImportDialog.selectAll"
    )!;
    act(() => deselectBtn.click());
    expect(node.textContent).toContain("footerNoneSelected");
    act(() => selectAllBtn.click());
    expect(node.textContent).toContain('footerImportCount:{"count":2}');
  });

  it("renders clean rows by default and supports inline rename with Enter, blur fallback, and Escape", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn(async () => {});
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/mattpocock/skills"
        suggestedName="skills"
        suggestedTags={[]}
        previewSkills={[preview("alpha", true), preview("beta", false)]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );

    // No always-visible rename input boxes by default
    expect(
      node.querySelectorAll('input[placeholder="install.batchImportDialog.namePlaceholder"]')
    ).toHaveLength(0);

    // Unselected row ("alpha", already_installed) has rename button disabled
    const alphaRenameBtn = node.querySelector<HTMLButtonElement>(
      'button[aria-label*="alpha"]'
    )!;
    expect(alphaRenameBtn.disabled).toBe(true);

    // Selected row ("beta") opens inline rename input on click
    const betaRenameBtn = node.querySelector<HTMLButtonElement>(
      'button[aria-label*="beta"]'
    )!;
    expect(betaRenameBtn.disabled).toBe(false);
    act(() => betaRenameBtn.click());

    const renameInput = node.querySelector<HTMLInputElement>(
      'input[placeholder="install.batchImportDialog.namePlaceholder"]'
    )!;
    expect(renameInput).toBeTruthy();
    expect(renameInput.value).toBe("beta");

    // Typing and pressing Escape cancels rename without closing dialog
    act(() => setInputValue(renameInput, "beta-temp"));
    act(() => {
      renameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(
      node.querySelector('input[placeholder="install.batchImportDialog.namePlaceholder"]')
    ).toBeNull();
    expect(node.textContent).toContain("beta");
    expect(node.textContent).not.toContain("beta-temp");

    // Re-open rename, clear to whitespace, blur -> falls back to previous non-empty name
    act(() => {
      node.querySelector<HTMLButtonElement>('button[aria-label*="beta"]')!.click();
    });
    const renameInput2 = node.querySelector<HTMLInputElement>(
      'input[placeholder="install.batchImportDialog.namePlaceholder"]'
    )!;
    act(() => setInputValue(renameInput2, "   "));
    act(() => {
      renameInput2.blur();
    });
    expect(
      node.querySelector('input[placeholder="install.batchImportDialog.namePlaceholder"]')
    ).toBeNull();
    expect(node.textContent).toContain("beta");

    // Re-open rename, enter new name and press Enter -> commits to onConfirm
    act(() => {
      node.querySelector<HTMLButtonElement>('button[aria-label*="beta"]')!.click();
    });
    const renameInput3 = node.querySelector<HTMLInputElement>(
      'input[placeholder="install.batchImportDialog.namePlaceholder"]'
    )!;
    act(() => setInputValue(renameInput3, "beta-custom"));
    act(() => {
      renameInput3.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(node.textContent).toContain("beta-custom");

    const confirmBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.confirm")
    )!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(onConfirm).toHaveBeenCalledWith(
      [{ rel_path: "beta", name: "beta-custom" }],
      {}
    );
  });

  it("keeps dialog open when pressing Escape inside tag input and closes on Escape otherwise", () => {
    const onClose = vi.fn();
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="local"
        sourceLabel="/tmp/pack"
        suggestedName="pack"
        suggestedTags={[]}
        previewSkills={[preview("alpha", false)]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={onClose}
        onConfirm={vi.fn(async () => {})}
      />
    );

    const tagInput = node.querySelector<HTMLInputElement>(
      'input[placeholder="mySkills.tags.addTag"]'
    )!;
    act(() => {
      tagInput.focus();
      setInputValue(tagInput, "draft-tag");
      tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(tagInput.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      tagInput.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows skill filter only when >= 4 skills and preserves selections across filtering", async () => {
    const threeSkills = ["s1", "s2", "s3"].map((n) => preview(n, false));
    const smallNode = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/org/three"
        suggestedName="three"
        previewSkills={threeSkills}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
      />
    );
    expect(
      smallNode.querySelector('input[placeholder="install.batchImportDialog.filterPlaceholder"]')
    ).toBeNull();
    cleanup();

    const sixSkills: GitSkillPreview[] = [
      preview("alpha", false),
      preview("beta", false),
      preview("gamma", false),
      preview("delta", false),
      { rel_path: "tools/epsilon-dir", name: "epsilon", description: "CLI helper", already_installed: false },
      { rel_path: "skills/zeta", name: "zeta", description: "Special matcher keyword", already_installed: false },
    ];
    const onConfirm = vi.fn(async () => {});
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/org/six"
        suggestedName="six"
        previewSkills={sixSkills}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    const filterInput = node.querySelector<HTMLInputElement>(
      'input[placeholder="install.batchImportDialog.filterPlaceholder"]'
    )!;
    expect(filterInput).toBeTruthy();

    // Uncheck alpha first
    const checkboxes = node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    act(() => checkboxes[0].click());
    expect(checkboxes[0].checked).toBe(false);

    // Filter by description keyword ("keyword" matches zeta), then Deselect All matching
    act(() => setInputValue(filterInput, "keyword"));
    expect(node.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    const deselectAllBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "install.batchImportDialog.deselectAll"
    )!;
    act(() => deselectAllBtn.click());

    // Filter by rel_path ("epsilon-dir")
    act(() => setInputValue(filterInput, "epsilon-dir"));
    expect(node.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(node.textContent).toContain("epsilon");

    // Clear filter: alpha (unchecked earlier) and zeta (deselected while filtered) stay unchecked;
    // beta, gamma, delta, epsilon remain selected.
    act(() => setInputValue(filterInput, ""));
    const allBoxes = node.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(allBoxes).toHaveLength(6);
    expect(allBoxes[0].checked).toBe(false); // alpha
    expect(allBoxes[1].checked).toBe(true);  // beta
    expect(allBoxes[2].checked).toBe(true);  // gamma
    expect(allBoxes[3].checked).toBe(true);  // delta
    expect(allBoxes[4].checked).toBe(true);  // epsilon
    expect(allBoxes[5].checked).toBe(false); // zeta

    const confirmBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.confirm")
    )!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(onConfirm).toHaveBeenCalledWith(
      [
        { rel_path: "beta", name: "beta" },
        { rel_path: "gamma", name: "gamma" },
        { rel_path: "delta", name: "delta" },
        { rel_path: "tools/epsilon-dir", name: "epsilon" },
      ],
      {}
    );
  });

  it("updates live footer summary as selections, preset, tags, and deploy tools change", () => {
    const node = mount(
      <BatchImportDialog
        open={true}
        mode="git"
        sourceLabel="https://github.com/org/repo"
        suggestedName="custom-pack"
        suggestedTags={["repo"]}
        previewSkills={[preview("alpha", false), preview("beta", false)]}
        presets={presets}
        allTags={[]}
        tools={tools}
        loading={false}
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
      />
    );

    const footer = node.querySelector("footer")!;
    expect(footer.textContent).toContain('install.batchImportDialog.footerImportCount:{"count":2}');
    expect(footer.textContent).not.toContain("install.batchImportDialog.footerPreset");
    expect(footer.textContent).not.toContain("install.batchImportDialog.footerTags");
    expect(footer.textContent).not.toContain("install.batchImportDialog.footerDeploy");

    // Opt into Existing Preset ("skills")
    const existingBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "install.batchImportDialog.presetExisting"
    )!;
    act(() => existingBtn.click());
    expect(footer.textContent).toContain('install.batchImportDialog.footerPreset:{"name":"skills"}');

    // Opt into a Tag
    const chip = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("repo")
    )!;
    act(() => chip.click());
    expect(footer.textContent).toContain('install.batchImportDialog.footerTags:{"count":1}');

    // Opt into Deploy target
    const deployToggle = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("install.batchImportDialog.deployLabel")
    )!;
    act(() => deployToggle.click());
    const claudeBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Claude Code")
    )!;
    act(() => claudeBtn.click());
    expect(footer.textContent).toContain('install.batchImportDialog.footerDeploy:{"count":1}');

    // Deselect all -> shows none-selected summary
    const deselectAllBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "install.batchImportDialog.deselectAll"
    )!;
    act(() => deselectAllBtn.click());
    expect(footer.textContent).toContain("install.batchImportDialog.footerNoneSelected");
  });
});
