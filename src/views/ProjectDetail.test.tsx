// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset, Project, ProjectAgentTarget } from "../lib/tauri";
import * as api from "../lib/tauri";
import { ProjectDetail } from "./ProjectDetail";

const mocks = vi.hoisted(() => {
  const t = (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;
  const project: Project = {
    id: "proj-1",
    name: "Repo One",
    path: "/tmp/repo-one",
    workspace_type: "project",
    linked_agent_name: null,
    skill_count: 0,
    sync_health: {
      in_sync: 0,
      project_newer: 0,
      center_newer: 0,
      diverged: 0,
      project_only: 0,
    },
    supports_skill_toggle: true,
    sort_order: 0,
    created_at: 0,
    updated_at: 0,
  };
  const presets: Preset[] = [
    { id: "p1", name: "Core", description: null, icon: null, sort_order: 0, skill_count: 1, created_at: 0, updated_at: 0 },
  ];
  const managedSkills: ManagedSkill[] = [
    {
      id: "s1",
      name: "s1",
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
      central_path: "/central/s1",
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
  const exportTargets: ProjectAgentTarget[] = [
    { key: "claude_code", display_name: "Claude Code", enabled: true, installed: true, is_custom: false },
    { key: "codex", display_name: "Codex", enabled: true, installed: true, is_custom: false },
  ];
  return {
    t,
    project,
    presets,
    managedSkills,
    exportTargets,
    navigate: vi.fn(),
    refreshManagedSkills: vi.fn(async () => {}),
    refreshPresets: vi.fn(async () => {}),
    refreshProjects: vi.fn(async () => {}),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t, i18n: { language: "en" } }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => ({ id: "proj-1" }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../hooks/useSkillViewMode", () => ({ useSkillViewMode: () => ["grid", vi.fn()] }));
vi.mock("../hooks/useRevealProjectFolder", () => ({
  useRevealProjectFolder: () => ({ label: "Finder", reveal: vi.fn() }),
}));
vi.mock("../context/AppContext", () => {
  const app = {
    projects: [mocks.project],
    presets: mocks.presets,
    managedSkills: mocks.managedSkills,
    refreshManagedSkills: mocks.refreshManagedSkills,
    refreshPresets: mocks.refreshPresets,
    refreshProjects: mocks.refreshProjects,
  };
  return { useApp: () => app, useOptionalApp: () => app };
});
vi.mock("../lib/tauri", () => ({
  getProjectSkills: vi.fn(async () => []),
  getProjectAgentTargets: vi.fn(async () => mocks.exportTargets),
  getSettings: vi.fn(async (key: string) =>
    key === "project_last_used_export_agents:proj-1" ? JSON.stringify(["codex"]) : null
  ),
  setSettings: vi.fn(async () => {}),
}));
vi.mock("../components/PresetBar", () => ({
  PresetBar: ({ agentKeys }: { agentKeys: string[] }) => (
    <div data-testid="preset-bar-agents" data-agents={agentKeys.join(",")} />
  ),
}));
vi.mock("../components/AddSkillsSheet", () => ({
  AddSkillsSheet: ({
    target,
  }: {
    target: { kind: "project"; initialSelectedAgents: string[] };
  }) => (
    <div
      data-testid="add-sheet-agents"
      data-agents={target.initialSelectedAgents.join(",")}
    />
  ),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await cleanup();
});

describe("ProjectDetail target agent alignment", () => {
  it("aligns PresetBar and AddSkillsSheet with persisted lastUsedExportAgents and updates both on toggle", async () => {
    const node = mount(<ProjectDetail />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const presetBarAgents = () =>
      node.querySelector("[data-testid=preset-bar-agents]")?.getAttribute("data-agents");
    const addSheetAgents = () =>
      node.querySelector("[data-testid=add-sheet-agents]")?.getAttribute("data-agents");

    expect(presetBarAgents()).toBe("codex");
    expect(addSheetAgents()).toBe("codex");

    // Click Claude Code pill -> persists ["claude_code", "codex"] and aligns both PresetBar & AddSkillsSheet
    const claudePill = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.getAttribute("aria-pressed") !== null && b.textContent?.includes("Claude Code")
    )!;
    await act(async () => {
      claudePill.click();
    });

    expect(api.setSettings).toHaveBeenCalledWith(
      "project_last_used_export_agents:proj-1",
      JSON.stringify(["claude_code", "codex"])
    );
    expect(presetBarAgents()).toBe("claude_code,codex");
    expect(addSheetAgents()).toBe("claude_code,codex");
  });
});
