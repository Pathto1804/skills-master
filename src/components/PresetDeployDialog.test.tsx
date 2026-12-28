// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset, ToolInfo } from "../lib/tauri";
import { PresetDeployDialog } from "./PresetDeployDialog";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("../context/AppContext", () => ({ useOptionalApp: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const preset: Preset = {
  id: "p1",
  name: "Web",
  description: null,
  icon: null,
  sort_order: 0,
  skill_count: 2,
  created_at: 0,
  updated_at: 0,
};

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
    key: "disabled_tool",
    display_name: "Disabled Tool",
    installed: true,
    skills_dir: "/tmp/disabled",
    enabled: false,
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
    id: "s1",
    name: "s1",
    description: null,
    source_type: "git",
    source_ref: null,
    source_ref_resolved: null,
    source_subpath: null,
    source_branch: null,
    source_revision: null,
    remote_revision: null,
    update_status: "up_to_date",
    last_checked_at: null,
    last_check_error: null,
    central_path: "/fixture/s1",
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [
      {
        id: "t1",
        skill_id: "s1",
        tool: "claude_code",
        target_path: "/tmp/claude/s1",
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
    id: "s2",
    name: "s2",
    description: null,
    source_type: "git",
    source_ref: null,
    source_ref_resolved: null,
    source_subpath: null,
    source_branch: null,
    source_revision: null,
    remote_revision: null,
    update_status: "up_to_date",
    last_checked_at: null,
    last_check_error: null,
    central_path: "/fixture/s2",
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [],
    preset_ids: ["p1"],
    tags: [],
    note: "",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

function buttonByText(node: ParentNode, text: string) {
  return Array.from(node.querySelectorAll("button")).find((b) =>
    b.textContent?.includes(text)
  )!;
}

describe("PresetDeployDialog", () => {
  it("defaults to zero selected agents and enables actions only after explicit selection", async () => {
    const onComplete = vi.fn(async () => {});
    const node = mount(
      <PresetDeployDialog
        open={true}
        preset={preset}
        skills={skills}
        tools={tools}
        onClose={vi.fn()}
        onComplete={onComplete}
      />
    );

    for (const name of ["Claude Code", "Codex", "OpenClaw"]) {
      expect(buttonByText(node, name).getAttribute("aria-pressed")).toBe("false");
    }
    const deployBtn = buttonByText(node, "presetDetail.deployDialog.deploy");
    const undeployBtn = buttonByText(node, "presetDetail.deployDialog.undeploy");
    expect(deployBtn.hasAttribute("disabled")).toBe(true);
    expect(undeployBtn.hasAttribute("disabled")).toBe(true);

    const claudeBtn = buttonByText(node, "Claude Code");
    expect(claudeBtn.textContent).toContain("1/2");
    act(() => claudeBtn.click());
    expect(claudeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(deployBtn.hasAttribute("disabled")).toBe(false);
    expect(deployBtn.textContent).toContain('"count":1');
    expect(undeployBtn.hasAttribute("disabled")).toBe(false);
    expect(undeployBtn.textContent).toContain('"count":1');

    await act(async () => {
      deployBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("sync_skill_to_tool", {
      skillId: "s2",
      tool: "claude_code",
    });

    mocks.invoke.mockClear();
    await act(async () => {
      undeployBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("unsync_skill_from_tool", {
      skillId: "s1",
      tool: "claude_code",
    });
  });

  it("pre-selects only the Coding agent passed as initialToolKey", async () => {
    const node = mount(
      <PresetDeployDialog
        open={true}
        preset={preset}
        skills={skills}
        tools={tools}
        initialToolKey="claude_code"
        onClose={vi.fn()}
        onComplete={vi.fn(async () => {})}
      />
    );

    expect(buttonByText(node, "Claude Code").getAttribute("aria-pressed")).toBe("true");
    expect(buttonByText(node, "Codex").getAttribute("aria-pressed")).toBe("false");
    expect(buttonByText(node, "OpenClaw").getAttribute("aria-pressed")).toBe("false");

    expect(buttonByText(node, "presetDetail.deployDialog.deploy").textContent).toContain('"count":1');
    expect(buttonByText(node, "presetDetail.deployDialog.undeploy").textContent).toContain('"count":1');
  });

  it("pre-selects only the Lobster agent passed as initialToolKey", async () => {
    const node = mount(
      <PresetDeployDialog
        open={true}
        preset={preset}
        skills={skills}
        tools={tools}
        initialToolKey="openclaw"
        onClose={vi.fn()}
        onComplete={vi.fn(async () => {})}
      />
    );

    expect(buttonByText(node, "OpenClaw").getAttribute("aria-pressed")).toBe("true");
    expect(buttonByText(node, "Claude Code").getAttribute("aria-pressed")).toBe("false");
    expect(buttonByText(node, "Codex").getAttribute("aria-pressed")).toBe("false");
    expect(buttonByText(node, "presetDetail.deployDialog.deploy").textContent).toContain('"count":2');
    expect(buttonByText(node, "presetDetail.deployDialog.undeploy").hasAttribute("disabled")).toBe(true);
  });

  it.each(["missing_tool", "disabled_tool"])(
    "falls back to an empty selection for unavailable initialToolKey %s",
    async (initialToolKey) => {
      const node = mount(
        <PresetDeployDialog
          open={true}
          preset={preset}
          skills={skills}
          tools={tools}
          initialToolKey={initialToolKey}
          onClose={vi.fn()}
          onComplete={vi.fn(async () => {})}
        />
      );

      for (const name of ["Claude Code", "Codex", "OpenClaw"]) {
        expect(buttonByText(node, name).getAttribute("aria-pressed")).toBe("false");
      }
      expect(buttonByText(node, "presetDetail.deployDialog.deploy").hasAttribute("disabled")).toBe(true);
      expect(buttonByText(node, "presetDetail.deployDialog.undeploy").hasAttribute("disabled")).toBe(true);
    }
  );

  it("skips shared skills protected by another active preset during undeploy", async () => {
    const presetB: Preset = { ...preset, id: "p2", name: "Core" };
    const sharedSkills: ManagedSkill[] = [
      {
        ...skills[0],
        id: "unique",
        name: "unique",
        preset_ids: ["p1"],
        targets: [
          {
            id: "tu",
            skill_id: "unique",
            tool: "claude_code",
            target_path: "/tmp/claude/unique",
            mode: "symlink",
            status: "ok",
            synced_at: 1,
          },
        ],
      },
      {
        ...skills[0],
        id: "shared",
        name: "shared",
        preset_ids: ["p1", "p2"],
        targets: [
          {
            id: "ts",
            skill_id: "shared",
            tool: "claude_code",
            target_path: "/tmp/claude/shared",
            mode: "symlink",
            status: "ok",
            synced_at: 1,
          },
        ],
      },
    ];
    const p2Only: ManagedSkill = {
      ...sharedSkills[1],
      id: "core-only",
      name: "core-only",
      preset_ids: ["p2"],
    };

    const onComplete = vi.fn(async () => {});
    const node = mount(
      <PresetDeployDialog
        open={true}
        preset={preset}
        skills={sharedSkills}
        tools={tools}
        allManagedSkills={[...sharedSkills, p2Only]}
        allPresets={[preset, presetB]}
        initialToolKey="claude_code"
        onClose={vi.fn()}
        onComplete={onComplete}
      />
    );

    const undeployBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("presetDetail.deployDialog.undeploy")
    )!;
    // Only 1 unprotected pair (`unique` on `claude_code`), not 2
    expect(undeployBtn.textContent).toContain('"count":1');

    await act(async () => {
      undeployBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("unsync_skill_from_tool", {
      skillId: "unique",
      tool: "claude_code",
    });
  });
});
