// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, Preset, ProjectSkill, ToolInfo } from "../lib/tauri";
import * as api from "../lib/tauri";
import { WorkspaceView } from "./WorkspaceView";
import { CODING_WORKSPACE_CONFIG } from "./workspaceConfigs";

const mocks = vi.hoisted(() => {
  const tools: ToolInfo[] = [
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
  ];
  const managedSkills: ManagedSkill[] = [
    {
      id: "managed-1",
      name: "Managed One",
      description: "In library",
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
      central_path: "/central/managed-one",
      enabled: true,
      created_at: 0,
      updated_at: 0,
      status: "ok",
      targets: [
        {
          id: "t1",
          skill_id: "managed-1",
          tool: "codex",
          target_path: "/tmp/codex/managed-one",
          mode: "copy",
          status: "ok",
          synced_at: null,
        },
      ],
      preset_ids: ["p1"],
      tags: [],
      note: "",
    },
  ];
  const presets: Preset[] = [
    { id: "p1", name: "Default Flow", description: null, icon: null, sort_order: 0, skill_count: 1, created_at: 0, updated_at: 0 },
  ];
  const localSkills: ProjectSkill[] = [
    {
      name: "Managed One",
      dir_name: "managed-one",
      relative_path: "managed-one",
      path: "/tmp/codex/managed-one",
      enabled: true,
      agent: "codex",
      agent_display_name: "Codex",
      description: "In library",
      in_center: true,
      center_skill_id: "managed-1",
      sync_status: "diverged",
      files: ["SKILL.md"],
      tags: [],
    },
    {
      name: "Local Only",
      dir_name: "local-only",
      relative_path: "local-only",
      path: "/tmp/codex/local-only",
      enabled: true,
      agent: "codex",
      agent_display_name: "Codex",
      description: "Untracked",
      in_center: false,
      center_skill_id: null,
      sync_status: "project_only",
      files: ["SKILL.md"],
      tags: [],
    },
  ];
  const t = (key: string, params?: Record<string, unknown>) =>
    params ? `${key}${JSON.stringify(params)}` : key;
  return {
    tools,
    managedSkills,
    presets,
    localSkills,
    t,
    navigate: vi.fn(),
    agentKey: "codex" as string | undefined,
    refreshManagedSkills: vi.fn(async () => {}),
    refreshTools: vi.fn(async () => {}),
    refreshPresets: vi.fn(async () => {}),
    refreshProjects: vi.fn(async () => {}),
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: mocks.t,
    i18n: { language: "en" },
  }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
  useParams: () => ({ agentKey: mocks.agentKey }),
  Navigate: () => null,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../hooks/useSkillViewMode", () => ({ useSkillViewMode: () => ["grid", vi.fn()] }));
vi.mock("../context/AppContext", () => {
  const app = {
    tools: mocks.tools,
    managedSkills: mocks.managedSkills,
    presets: mocks.presets,
    projects: [],
    refreshManagedSkills: mocks.refreshManagedSkills,
    refreshTools: mocks.refreshTools,
    refreshPresets: mocks.refreshPresets,
    refreshProjects: mocks.refreshProjects,
  };
  return {
    useApp: () => app,
    useOptionalApp: () => app,
  };
});
vi.mock("../lib/tauri", () => ({
  getGlobalLocalSkills: vi.fn(async () => mocks.localSkills),
  getGlobalLocalSkillDocument: vi.fn(async () => ({
    agent: "codex",
    relative_path: "local-only",
    filename: "SKILL.md",
    content: "# Local Only",
  })),
  getSkillDocument: vi.fn(async () => ({
    skill_id: "managed-1",
    filename: "SKILL.md",
    content: "# Center",
  })),
  importGlobalLocalSkillToCenter: vi.fn(async () => ({})),
  syncSkillToTool: vi.fn(async () => {}),
  unsyncSkillFromTool: vi.fn(async () => {}),
  addSkillToPreset: vi.fn(async () => {}),
  removeSkillFromPreset: vi.fn(async () => {}),
  createPreset: vi.fn(async () => ({})),
}));
vi.mock("../components/SkillDetailPanel", () => ({
  SkillDetailPanel: ({
    skill,
    workspaceLocalContext,
  }: {
    skill: ManagedSkill | null;
    workspaceLocalContext?: { localSkill: ProjectSkill } | null;
  }) =>
    skill ? (
      <div
        data-testid="unified-skill-detail"
        data-skill-id={skill.id}
        data-sync-status={workspaceLocalContext?.localSkill.sync_status ?? "none"}
      />
    ) : null,
}));
vi.mock("../components/DetailSheet", () => ({
  DetailSheet: ({
    open,
    title,
    actions,
  }: {
    open: boolean;
    title: string;
    actions?: React.ReactNode;
  }) =>
    open ? (
      <div data-testid="local-detail-sheet" data-title={title}>
        {actions}
      </div>
    ) : null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agentKey = "codex";
});

afterEach(async () => {
  await cleanup();
});

describe("WorkspaceView detail sheet routing", () => {
  it("opens unified SkillDetailPanel with workspaceLocalContext for managed skills", async () => {
    await mount(<WorkspaceView config={CODING_WORKSPACE_CONFIG} />);
    await act(async () => {
      await Promise.resolve();
    });

    const card =
      [...document.body.querySelectorAll<HTMLElement>("button, [role=button], .app-panel")]
        .find((el) => el.textContent?.includes("Managed One"));
    expect(card).toBeDefined();

    await act(async () => {
      card!.click();
    });

    const unified = document.body.querySelector("[data-testid=unified-skill-detail]");
    expect(unified).not.toBeNull();
    expect(unified!.getAttribute("data-skill-id")).toBe("managed-1");
    expect(unified!.getAttribute("data-sync-status")).toBe("diverged");
    expect(document.body.querySelector("[data-testid=local-detail-sheet]")).toBeNull();
  });

  it("opens lightweight DetailSheet with one-click Import button for local_only skills", async () => {
    await mount(<WorkspaceView config={CODING_WORKSPACE_CONFIG} />);
    await act(async () => {
      await Promise.resolve();
    });

    const card = [...document.body.querySelectorAll<HTMLElement>("button, [role=button], .app-panel")]
      .find((el) => el.textContent?.includes("Local Only"));
    expect(card).toBeDefined();

    await act(async () => {
      card!.click();
    });

    const sheet = document.body.querySelector("[data-testid=local-detail-sheet]");
    expect(sheet).not.toBeNull();
    expect(sheet!.getAttribute("data-title")).toBe("Local Only");
    expect(document.body.querySelector("[data-testid=unified-skill-detail]")).toBeNull();

    const importBtn = [...sheet!.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.includes("globalWorkspace.localSkills.importToLibrary"));
    expect(importBtn).toBeDefined();

    await act(async () => {
      importBtn!.click();
    });
    expect(api.importGlobalLocalSkillToCenter).toHaveBeenCalledWith("codex", "local-only");
  });
});

describe("WorkspaceView shared folders", () => {
  it("renders shared skills read-only, filters by source, excludes them from multi-select, and ignores disabled/uninstalled owners", async () => {
    const sharedDir = "/tmp/shared-agents";
    const originalTools = [...mocks.tools];
    const originalLocal = [...mocks.localSkills];
    mocks.tools.splice(
      0,
      mocks.tools.length,
      {
        ...originalTools[0],
        also_reads: [sharedDir],
      },
      {
        ...originalTools[0],
        key: "disabled_owner",
        display_name: "Disabled Owner",
        skills_dir: sharedDir,
        enabled: false,
        installed: true,
      },
      {
        ...originalTools[0],
        key: "uninstalled_owner",
        display_name: "Uninstalled Owner",
        skills_dir: sharedDir,
        enabled: true,
        installed: false,
      }
    );
    mocks.localSkills.splice(0, mocks.localSkills.length, ...originalLocal, {
      name: "Shared Tool",
      dir_name: "shared-tool",
      relative_path: "shared-tool",
      path: `${sharedDir}/shared-tool`,
      enabled: true,
      agent: "codex",
      agent_display_name: "Codex",
      description: "From shared",
      in_center: false,
      center_skill_id: null,
      sync_status: "project_only",
      files: ["SKILL.md"],
      tags: [],
      shared_from: sharedDir,
    });
    try {
      const node = mount(<WorkspaceView config={CODING_WORKSPACE_CONFIG} />);
      await act(async () => {
        await Promise.resolve();
      });

      // Owner lookup ignores disabled & uninstalled agents, so card shows plain readOnly
      expect(node.textContent).toContain("Shared Tool");
      expect(node.textContent).toContain("globalWorkspace.localSkills.readOnly");
      expect(node.textContent).not.toContain("Disabled Owner");
      expect(node.textContent).not.toContain("Uninstalled Owner");

      // Source filter hides shared skill when "Own" is chosen
      const ownBtn = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("globalWorkspace.localSkills.sourceOwn")
      )!;
      await act(async () => ownBtn.click());
      expect(node.textContent).not.toContain("Shared Tool");
      expect(node.textContent).toContain("Managed One");

      // Back to All and verify multi-select excludes shared skill (only 2 own skills)
      const allBtn = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("globalWorkspace.localSkills.sourceAll")
      )!;
      await act(async () => allBtn.click());
      const selectModeBtn = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("globalWorkspace.selectMode")
      )!;
      await act(async () => selectModeBtn.click());
      const selectAllBtn = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("globalWorkspace.selectAll")
      )!;
      await act(async () => selectAllBtn.click());
      expect(node.textContent).toContain('globalWorkspace.selectedCount{"count":2}');
    } finally {
      mocks.tools.splice(0, mocks.tools.length, ...originalTools);
      mocks.localSkills.splice(0, mocks.localSkills.length, ...originalLocal);
    }
  });
});

describe("WorkspaceView status pill noise reduction", () => {
  it("omits the in-sync pill for managed skills and keeps it for unmanaged copies", async () => {
    const originalLocal = [...mocks.localSkills];
    const inSync = "globalWorkspace.localSkills.status.inSync";
    try {
      mocks.localSkills.splice(0, mocks.localSkills.length, {
        ...originalLocal[0],
        name: "Ours",
        center_skill_id: "managed-1",
        sync_status: "in_sync",
      });
      const managed = mount(<WorkspaceView config={CODING_WORKSPACE_CONFIG} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(managed.textContent).toContain("Ours");
      expect(managed.textContent).not.toContain(inSync);
      await cleanup();

      mocks.localSkills.splice(0, mocks.localSkills.length, {
        ...originalLocal[0],
        name: "Theirs",
        center_skill_id: "unmanaged-id",
        sync_status: "in_sync",
      });
      const unmanaged = mount(<WorkspaceView config={CODING_WORKSPACE_CONFIG} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(unmanaged.textContent).toContain("Theirs");
      expect(unmanaged.textContent).toContain(inSync);
    } finally {
      mocks.localSkills.splice(0, mocks.localSkills.length, ...originalLocal);
    }
  });
});
