// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset, ToolInfo } from "../lib/tauri";
import { PresetDetail } from "./PresetDetail";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  openDetail: vi.fn(),
  closeDetail: vi.fn(),
  navigate: vi.fn(),
  presetId: "p1",
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => ({ presetId: mocks.presetId }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../components/SkillDetailPanel", () => ({ SkillDetailPanel: () => null }));
vi.mock("../context/AppContext", () => ({ useApp: () => appState, useOptionalApp: () => null }));

const presets: Preset[] = [
  { id: "p1", name: "Web", description: "Web skills", icon: null, sort_order: 0, skill_count: 2, created_at: 0, updated_at: 0 },
  { id: "p2", name: "Empty", description: null, icon: null, sort_order: 1, skill_count: 0, created_at: 0, updated_at: 0 },
];

const tools: ToolInfo[] = [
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
    category: "coding",
    icon: null,
  },
  {
    key: "codex",
    display_name: "Codex",
    installed: true,
    skills_dir: "/tmp/codex",
    enabled: true,
    is_custom: false,
    has_path_override: false,
    project_relative_skills_dir: null,
    has_project_path_override: false,
    also_reads: [],
    read_by: [],
    category: "coding",
    icon: null,
  },
  {
    key: "gemini_cli",
    display_name: "Gemini CLI",
    installed: true,
    skills_dir: "/tmp/gemini",
    enabled: true,
    is_custom: false,
    has_path_override: false,
    project_relative_skills_dir: null,
    has_project_path_override: false,
    also_reads: [],
    read_by: [],
    category: "coding",
    icon: null,
  },
  {
    key: "openclaw",
    display_name: "OpenClaw",
    installed: true,
    skills_dir: "/tmp/openclaw",
    enabled: true,
    is_custom: false,
    has_path_override: false,
    project_relative_skills_dir: null,
    has_project_path_override: false,
    also_reads: [],
    read_by: [],
    category: "lobster",
    icon: null,
  },
];

const skills: ManagedSkill[] = [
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
    updated_at: 0,
    status: "ok",
    targets: [
      {
        id: "t1",
        skill_id: "alpha",
        tool: "claude_code",
        target_path: "/tmp/claude/alpha",
        mode: "symlink",
        status: "ok",
        synced_at: 1,
      },
      {
        id: "tc1",
        skill_id: "alpha",
        tool: "codex",
        target_path: "/tmp/codex/alpha",
        mode: "symlink",
        status: "ok",
        synced_at: 1,
      },
    ],
    preset_ids: ["p1"],
    tags: [],
    note: "",
  },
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
    update_status: "up_to_date",
    last_checked_at: null,
    last_check_error: null,
    central_path: "/fixture/beta",
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [
      {
        id: "tc2",
        skill_id: "beta",
        tool: "codex",
        target_path: "/tmp/codex/beta",
        mode: "symlink",
        status: "ok",
        synced_at: 1,
      },
    ],
    preset_ids: ["p1"],
    tags: [],
    note: "",
  },
  {
    id: "gamma",
    name: "gamma",
    description: "outside preset",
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
    central_path: "/fixture/gamma",
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [],
    preset_ids: [],
    tags: [],
    note: "",
  },
];

let appState = {
  presets,
  managedSkills: skills,
  tools,
  projects: [],
  loading: false,
  detailSkillId: null,
  openSkillDetailById: mocks.openDetail,
  closeSkillDetail: mocks.closeDetail,
  refreshPresets: vi.fn(async () => {}),
  refreshManagedSkills: vi.fn(async () => {}),
  refreshTools: vi.fn(async () => {}),
  refreshProjects: vi.fn(async () => {}),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.presetId = "p1";
  appState = {
    ...appState,
    presets,
    managedSkills: skills,
    loading: false,
  };
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_preset_skill_order" || cmd === "get_all_tags") return [];
    return null;
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function render(mode: "grid" | "list" = "grid") {
  localStorage.setItem("skills-master.skillViewMode", mode);
  const node = mount(<PresetDetail />);
  await act(async () => {});
  return node;
}

function click(element: HTMLElement) {
  act(() => element.click());
}

async function key(element: HTMLElement, code: string) {
  await act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: code === "Space" ? " " : code, code, bubbles: true })
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

describe("PresetDetail", () => {
  it("renders only member skills of the route preset and displays agent coverage", async () => {
    const node = await render("grid");
    const headings = Array.from(node.querySelectorAll("h3")).map((h) => h.textContent);
    expect(headings).toEqual(["alpha", "beta"]);
    expect(node.textContent).not.toContain("outside preset");
    expect(node.textContent).toContain("Claude Code1/2");
  });

  it("removes a member from preset without deleting the skill or undeploying targets", async () => {
    const node = await render("grid");
    const removeButtons = node.querySelectorAll<HTMLButtonElement>('[aria-label="presetDetail.removeFromPreset"]');
    expect(removeButtons).toHaveLength(2);

    mocks.invoke.mockClear();
    click(removeButtons[0]);
    await act(async () => {});

    expect(mocks.invoke).toHaveBeenCalledWith("remove_skill_from_preset", {
      skillId: "alpha",
      presetId: "p1",
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("delete_managed_skill", expect.anything());
    expect(mocks.invoke).not.toHaveBeenCalledWith("unsync_skill_from_tool", expect.anything());
  });

  it.each(["grid", "list"] as const)("reorders member skills via keyboard in %s view", async (mode) => {
    const node = await render(mode);
    const handles = node.querySelectorAll<HTMLElement>('[title="mySkills.dragToReorder"]');
    expect(handles).toHaveLength(2);

    const wrappers = Array.from(handles, (h) => h.closest(".app-panel")!.parentElement!);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const index = wrappers.indexOf(this);
      return {
        x: 0,
        y: Math.max(index, 0) * 100,
        top: Math.max(index, 0) * 100,
        left: 0,
        right: 200,
        bottom: (Math.max(index, 0) + 1) * 100,
        width: 200,
        height: 100,
        toJSON: () => ({}),
      };
    });

    handles[0].focus();
    await key(handles[0], "Space");
    await key(handles[0], "ArrowDown");
    await key(handles[0], "Space");

    expect(mocks.invoke).toHaveBeenCalledWith("reorder_preset_skills", {
      presetId: "p1",
      skillIds: ["beta", "alpha"],
    });
  });

  it("shows empty-state CTA opening AddSkillsToPresetSheet for an empty preset", async () => {
    mocks.presetId = "p2";
    const node = await render("grid");
    expect(node.textContent).toContain("presetDetail.emptyTitle");

    const addButtons = Array.from(node.querySelectorAll("button")).filter((b) =>
      b.textContent?.includes("presetDetail.addSkills")
    );
    expect(addButtons.length).toBeGreaterThanOrEqual(2);
    click(addButtons[1]);
    expect(document.body.textContent).toContain("presetDetail.addSheet.title");
  });

  it("redirects invalid presetId back to /my-skills", async () => {
    mocks.presetId = "missing-preset";
    await render("grid");
    expect(mocks.navigate).toHaveBeenCalledWith("/my-skills", { replace: true });
  });

  it("pre-selects the clicked coverage pill agent and resets to opt-in on header deploy", async () => {
    const node = await render("grid");

    const findButton = (root: ParentNode, text: string) =>
      Array.from(root.querySelectorAll("button")).find((b) =>
        b.textContent?.includes(text)
      )!;

    // Full coverage pill (Codex 2/2) pre-selects only Codex.
    click(findButton(node, "Codex2/2"));
    let dialog = node.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(findButton(dialog, "Codex").getAttribute("aria-pressed")).toBe("true");
    expect(findButton(dialog, "Claude Code").getAttribute("aria-pressed")).toBe("false");
    expect(findButton(dialog, "Gemini CLI").getAttribute("aria-pressed")).toBe("false");
    expect(findButton(dialog, "OpenClaw").getAttribute("aria-pressed")).toBe("false");
    expect(findButton(dialog, "presetDetail.deployDialog.deploy").hasAttribute("disabled")).toBe(true);
    const undeployBtn = findButton(dialog, "presetDetail.deployDialog.undeploy");
    expect(undeployBtn.hasAttribute("disabled")).toBe(false);
    expect(undeployBtn.textContent).toContain('"count":2');

    // Closing and opening from the header button yields zero selected agents.
    click(findButton(dialog, "common.cancel"));
    expect(node.querySelector('[role="dialog"]')).toBeNull();
    click(findButton(node, "presetDetail.deployAction"));
    dialog = node.querySelector<HTMLElement>('[role="dialog"]')!;
    for (const name of ["Codex", "Claude Code", "Gemini CLI", "OpenClaw"]) {
      expect(findButton(dialog, name).getAttribute("aria-pressed")).toBe("false");
    }
    expect(findButton(dialog, "presetDetail.deployDialog.deploy").hasAttribute("disabled")).toBe(true);
    expect(findButton(dialog, "presetDetail.deployDialog.undeploy").hasAttribute("disabled")).toBe(true);

    // Closing and clicking another pill pre-selects only the new agent.
    click(findButton(dialog, "common.cancel"));
    click(findButton(node, "Gemini CLI0/2"));
    dialog = node.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(findButton(dialog, "Gemini CLI").getAttribute("aria-pressed")).toBe("true");
    expect(findButton(dialog, "Codex").getAttribute("aria-pressed")).toBe("false");
    expect(findButton(dialog, "Claude Code").getAttribute("aria-pressed")).toBe("false");
    expect(findButton(dialog, "OpenClaw").getAttribute("aria-pressed")).toBe("false");
    const deployBtn = findButton(dialog, "presetDetail.deployDialog.deploy");
    expect(deployBtn.hasAttribute("disabled")).toBe(false);
    expect(deployBtn.textContent).toContain('"count":2');
    expect(findButton(dialog, "presetDetail.deployDialog.undeploy").hasAttribute("disabled")).toBe(true);
  });
});
