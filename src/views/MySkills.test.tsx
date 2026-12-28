// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { MySkills } from "./MySkills";
import { forgetSessionState, LIBRARY_FILTERS } from "../hooks/useSessionState";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), openDetail: vi.fn(), navigate: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-router-dom", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("../components/SkillDetailPanel", () => ({ SkillDetailPanel: () => null }));
vi.mock("../context/AppContext", () => ({ useApp: () => app, useOptionalApp: () => null }));

const presets: Preset[] = [
  { id: "p1", name: "Web", description: null, icon: null, sort_order: 0, skill_count: 1, created_at: 0, updated_at: 0 },
  { id: "p2", name: "Core", description: null, icon: null, sort_order: 1, skill_count: 1, created_at: 0, updated_at: 0 },
  { id: "p3", name: "Docs", description: null, icon: null, sort_order: 2, skill_count: 1, created_at: 0, updated_at: 0 },
];

const skills: ManagedSkill[] = [
  {
    id: "beta",
    name: "beta",
    description: "beta desc",
    source_type: "git",
    source_ref: "https://example.com/skills",
    source_ref_resolved: null,
    source_subpath: null,
    source_branch: null,
    source_revision: null,
    remote_revision: null,
    update_status: "update_available",
    last_checked_at: null,
    last_check_error: null,
    central_path: "/fixture/beta",
    enabled: true,
    created_at: 0,
    updated_at: 200,
    status: "ok",
    targets: [
      {
        id: "t1",
        skill_id: "beta",
        tool: "claude_code",
        target_path: "/tmp/beta",
        mode: "symlink",
        status: "ok",
        synced_at: 1,
      },
    ],
    preset_ids: ["p1", "p2", "p3"],
    tags: [],
    note: "",
  },
  {
    id: "alpha",
    name: "alpha",
    description: "alpha desc",
    source_type: "git",
    source_ref: "https://example.com/skills",
    source_ref_resolved: null,
    source_subpath: null,
    source_branch: null,
    source_revision: null,
    remote_revision: null,
    update_status: "up_to_date",
    last_checked_at: null,
    last_check_error: null,
    central_path: "/fixture/alpha",
    enabled: true,
    created_at: 0,
    updated_at: 100,
    status: "ok",
    targets: [],
    preset_ids: [],
    tags: [],
    note: "",
  },
];

const app = {
  presets,
  managedSkills: skills,
  tools: [
    {
      key: "claude_code",
      display_name: "Claude Code",
      installed: true,
      skills_dir: "/tmp/claude",
      enabled: true,
      is_custom: false,
      has_path_override: false,
      project_relative_skills_dir: null,
      has_project_path_override: false,
      also_reads: [],
      read_by: [],
      category: "coding" as const,
      icon: null,
    },
  ],
  projects: [],
  loading: false,
  detailSkillId: null,
  heldBackIds: [] as string[],
  setHeldBackIds: vi.fn((next: string[] | ((prev: string[]) => string[])) => {
    app.heldBackIds = typeof next === "function" ? next(app.heldBackIds) : next;
  }),
  openSkillDetailById: mocks.openDetail,
  closeSkillDetail: vi.fn(),
  refreshPresets: vi.fn(),
  refreshManagedSkills: vi.fn(),
  refreshTools: vi.fn(),
  refreshProjects: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  forgetSessionState(LIBRARY_FILTERS);
  app.heldBackIds = [];
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_settings" || cmd === "git_backup_status") return null;
    return [];
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function render(mode: "grid" | "list") {
  localStorage.setItem("skills-master.skillViewMode", mode);
  const node = mount(<MySkills />);
  await act(async () => {});
  return node;
}

function click(element: HTMLElement) {
  act(() => element.click());
}

function renderedSkillHeadings(node: HTMLElement) {
  return Array.from(node.querySelectorAll("h3")).map((h) => h.textContent);
}

describe.each(["grid", "list"] as const)("MySkills %s Central Library", (mode) => {
  it("shows all skills sorted A-Z without preset switches or drag handles, and renders preset badges + overflow", async () => {
    const node = await render(mode);
    expect(renderedSkillHeadings(node)).toEqual(["alpha", "beta"]);
    expect(node.querySelector('[role="switch"]')).toBeNull();
    expect(node.querySelector('[title="mySkills.dragToReorder"]')).toBeNull();
    expect(node.textContent).toContain("Web");
    expect(node.textContent).toContain("Core");
    expect(node.textContent).toContain("+1");
  });

  it("does not send writes or remove a skill when deletion is declined", async () => {
    const node = await render(mode);
    click(node.querySelector<HTMLElement>('[aria-label="mySkills.moreActions"]')!);
    click(Array.from(node.querySelectorAll("button")).find((b) => b.textContent === "common.delete")!);
    expect(node.textContent).toContain("mySkills.deleteConfirm");
    mocks.invoke.mockClear();
    click(Array.from(node.querySelectorAll("button")).find((b) => b.textContent === "common.cancel")!);
    await act(async () => {});
    expect(node.textContent).not.toContain("mySkills.deleteConfirm");
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(node.querySelectorAll('[aria-label="mySkills.moreActions"]')).toHaveLength(2);
    expect(mocks.openDetail).not.toHaveBeenCalled();
  });
});

describe("MySkills filtering and sorting", () => {
  it("filters by real deployment status and PresetPicker (including Unassigned)", async () => {
    const node = await render("grid");

    const deployedBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "mySkills.filters.deployed"
    )!;
    click(deployedBtn);
    expect(renderedSkillHeadings(node)).toEqual(["beta"]);

    const undeployedBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "mySkills.filters.undeployed"
    )!;
    click(undeployedBtn);
    expect(renderedSkillHeadings(node)).toEqual(["alpha"]);

    const allBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "mySkills.filters.all"
    )!;
    click(allBtn);
    expect(renderedSkillHeadings(node)).toEqual(["alpha", "beta"]);

    const presetTrigger = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("addFromLibrary.presetPicker.label")
    )!;
    click(presetTrigger);
    const unassignedBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("addFromLibrary.presetPicker.unassigned")
    )!;
    click(unassignedBtn);
    expect(renderedSkillHeadings(node)).toEqual(["alpha"]);
  });

  it("supports explicit sorting by Name, Recently Updated, and Deployed First", async () => {
    const node = await render("grid");
    const select = node.querySelector<HTMLSelectElement>('select[aria-label="mySkills.sort.label"]')!;

    expect(renderedSkillHeadings(node)).toEqual(["alpha", "beta"]);

    act(() => {
      select.value = "updated";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(renderedSkillHeadings(node)).toEqual(["beta", "alpha"]);

    act(() => {
      select.value = "name";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(renderedSkillHeadings(node)).toEqual(["alpha", "beta"]);

    act(() => {
      select.value = "deployed";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(renderedSkillHeadings(node)).toEqual(["beta", "alpha"]);
  });

  it("conditionally renders Customized filter chip only when customized skills exist", async () => {
    const cleanNode = await render("grid");
    const chipBefore = Array.from(cleanNode.querySelectorAll("button")).find(
      (b) => b.textContent === "mySkills.customizedBadge"
    );
    expect(chipBefore).toBeUndefined();

    const originalAlpha = app.managedSkills[1];
    app.managedSkills = [
      app.managedSkills[0],
      { ...originalAlpha, customized: true, has_baseline: true },
    ];
    try {
      const node = await render("grid");
      const chip = Array.from(node.querySelectorAll("button")).find(
        (b) => b.textContent === "mySkills.customizedBadge"
      );
      expect(chip).toBeDefined();
      click(chip!);
      expect(renderedSkillHeadings(node)).toEqual(["alpha"]);
    } finally {
      app.managedSkills = [app.managedSkills[0], originalAlpha];
    }
  });
});

describe("MySkills local notes", () => {
  it("matches note in search, prefers note in list view with description title, and opens inline editor from menu", async () => {
    const originalBeta = app.managedSkills[0];
    app.managedSkills = [
      { ...originalBeta, note: "for PDF forms" },
      app.managedSkills[1],
    ];
    try {
      const node = await render("list");

      const noteParagraph = Array.from(node.querySelectorAll("p")).find(
        (p) => p.textContent === "for PDF forms"
      );
      expect(noteParagraph).toBeDefined();
      expect(noteParagraph?.getAttribute("title")).toBe("beta desc");

      const searchInput = node.querySelector<HTMLInputElement>("input[type='text']")!;
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        setter.call(searchInput, "PDF forms");
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(renderedSkillHeadings(node)).toEqual(["beta"]);

      const menuBtn = node.querySelector<HTMLButtonElement>('[aria-label="mySkills.moreActions"]')!;
      click(menuBtn);
      const editNoteBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.editNote")
      );
      expect(editNoteBtn).toBeDefined();
      click(editNoteBtn!);
      const inlineInput = node.querySelector<HTMLInputElement>('input[placeholder="mySkills.notePlaceholder"]');
      expect(inlineInput).not.toBeNull();
      expect(inlineInput?.value).toBe("for PDF forms");
    } finally {
      app.managedSkills = [originalBeta, app.managedSkills[1]];
    }
  });
});

describe("MySkills Batch 4 final review regressions", () => {
  it("renders HeldBackDialog before ConfirmDialog and drops an id once refreshed", async () => {
    const originalSkills = app.managedSkills;
    const updatable = {
      ...originalSkills[0],
      id: "beta",
      source_type: "git",
      source_ref: "https://github.com/acme/repo",
      update_status: "update_available" as const,
      customized: false,
    };
    app.managedSkills = [updatable, originalSkills[1]];
    app.heldBackIds = ["beta"];
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "update_skill") {
        return {
          skill: { ...updatable, update_status: "up_to_date" },
          content_changed: true,
          pending_removals: [],
          removal_approval: null,
        };
      }
      if (cmd === "get_settings" || cmd === "git_backup_status") return null;
      return [];
    });
    try {
      const node = await render("grid");
      // Click the Update button inside HeldBackDialog -> should invoke update_skill and clear heldBackIds
      const heldBackHeading = Array.from(node.querySelectorAll("h2")).find((h) =>
        h.textContent?.includes("mySkills.heldBack.title")
      );
      expect(heldBackHeading).toBeDefined();
      const heldBackContainer = heldBackHeading!.closest(".fixed");
      const updateBtn = Array.from(heldBackContainer!.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.heldBack.update")
      )!;
      await act(async () => {
        updateBtn.click();
        await Promise.resolve();
      });
      expect(app.setHeldBackIds).toHaveBeenCalled();
      expect(app.heldBackIds).toEqual([]);
    } finally {
      app.managedSkills = originalSkills;
      app.heldBackIds = [];
    }
  });

  it("places HeldBackDialog before pendingRemoval ConfirmDialog in DOM order", async () => {
    const originalSkills = app.managedSkills;
    const updatable = {
      ...originalSkills[0],
      id: "beta",
      source_type: "git",
      source_ref: "https://github.com/acme/repo",
      update_status: "update_available" as const,
      customized: false,
    };
    app.managedSkills = [updatable, originalSkills[1]];
    app.heldBackIds = ["beta"];
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "update_skill") {
        return {
          skill: updatable,
          content_changed: false,
          pending_removals: [{ location: "library", path: "old.md" }],
          removal_approval: "tok",
        };
      }
      if (cmd === "get_settings" || cmd === "git_backup_status") return null;
      return [];
    });
    try {
      const node = await render("grid");
      const updateBtn = Array.from(node.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.heldBack.update")
      )!;
      await act(async () => {
        updateBtn.click();
        await Promise.resolve();
      });
      const heldBackHeading = Array.from(node.querySelectorAll("h2")).find((h) =>
        h.textContent?.includes("mySkills.heldBack.title")
      )!;
      const confirmHeading = Array.from(node.querySelectorAll("h2")).find((h) =>
        h.textContent?.includes("mySkills.updateActions.removalTitle")
      )!;
      expect(heldBackHeading).toBeDefined();
      expect(confirmHeading).toBeDefined();
      expect(
        Boolean(heldBackHeading.compareDocumentPosition(confirmHeading) & Node.DOCUMENT_POSITION_FOLLOWING)
      ).toBe(true);
    } finally {
      app.managedSkills = originalSkills;
      app.heldBackIds = [];
    }
  });

  it("includes updatesOnly in hasActiveFilters/clearFilters and prunes stale channel/source filters", async () => {
    const originalSkills = app.managedSkills;
    const updatable = {
      ...originalSkills[0],
      id: "beta",
      source_type: "git",
      source_ref: "https://github.com/acme/repo",
      update_status: "update_available" as const,
    };
    const localAlpha = { ...originalSkills[1], source_type: "local", source_ref: null };
    app.managedSkills = [updatable, localAlpha];
    try {
      const node = await render("grid");
      // Filter to updatesOnly -> alpha hidden, beta shown
      const updatesChip = Array.from(node.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.updatesOnly")
      )!;
      click(updatesChip);
      expect(renderedSkillHeadings(node)).toEqual(["beta"]);

      // Make list empty by removing updatable status -> clear filters button must appear (hasActiveFilters includes updatesOnly)
      app.managedSkills = [{ ...updatable, update_status: "up_to_date" as const }, localAlpha];
      await render("grid");
      expect(renderedSkillHeadings(node)).toEqual(["mySkills.noSkills"]);
      const clearBtn = Array.from(node.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.clearFilters")
      );
      expect(clearBtn).toBeDefined();
      click(clearBtn!);
      expect(renderedSkillHeadings(node)).toEqual(["alpha", "beta"]);

      // Pick git channel, then remove all git skills -> stale channel filter is pruned so alpha stays visible
      const filterTrigger = Array.from(node.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.filterMenu.label")
      )!;
      click(filterTrigger);
      const gitRow = Array.from(node.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("mySkills.sourceFilter.git")
      )!;
      click(gitRow);
      expect(renderedSkillHeadings(node)).toEqual(["beta"]);
      app.managedSkills = [localAlpha];
      await render("grid");
      expect(renderedSkillHeadings(node)).toEqual(["alpha"]);
    } finally {
      app.managedSkills = originalSkills;
    }
  });
});
