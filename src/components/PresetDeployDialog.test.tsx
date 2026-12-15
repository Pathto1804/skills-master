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
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe("PresetDeployDialog", () => {
  it("pre-selects Coding agents with coverage counts and runs explicit deploy/undeploy", async () => {
    const onComplete = vi.fn(async () => {});
    const onClose = vi.fn();
    const node = mount(
      <PresetDeployDialog
        open={true}
        preset={preset}
        skills={skills}
        tools={tools}
        onClose={onClose}
        onComplete={onComplete}
      />
    );

    const claudeBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Claude Code")
    )!;
    const openclawBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("OpenClaw")
    )!;
    expect(claudeBtn.getAttribute("aria-pressed")).toBe("true");
    expect(claudeBtn.textContent).toContain("1/2");
    expect(openclawBtn.getAttribute("aria-pressed")).toBe("false");
    expect(openclawBtn.textContent).toContain("0/2");

    const deployBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("presetDetail.deployDialog.deploy")
    )!;
    expect(deployBtn.textContent).toContain('"count":1');

    await act(async () => {
      deployBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("sync_skill_to_tool", {
      skillId: "s2",
      tool: "claude_code",
    });

    mocks.invoke.mockClear();
    const undeployBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("presetDetail.deployDialog.undeploy")
    )!;
    expect(undeployBtn.textContent).toContain('"count":1');

    await act(async () => {
      undeployBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("unsync_skill_from_tool", {
      skillId: "s1",
      tool: "claude_code",
    });
  });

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
