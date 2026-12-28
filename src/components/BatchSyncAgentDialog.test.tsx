// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill, ToolInfo } from "../lib/tauri";
import { BatchSyncAgentDialog } from "./BatchSyncAgentDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("../context/AppContext", () => ({ useOptionalApp: () => null }));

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
];

const skills: ManagedSkill[] = [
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
    targets: [
      {
        id: "t1",
        skill_id: "s1",
        tool: "codex",
        target_path: "/tmp/codex/s1",
        mode: "copy",
        status: "ok",
        synced_at: 1,
      },
    ],
    preset_ids: [],
    tags: [],
    note: "",
  },
  {
    id: "s2",
    name: "s2",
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
    central_path: "/central/s2",
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [
      {
        id: "t2",
        skill_id: "s2",
        tool: "codex",
        target_path: "/tmp/codex/s2",
        mode: "copy",
        status: "ok",
        synced_at: 1,
      },
    ],
    preset_ids: [],
    tags: [],
    note: "",
  },
];

afterEach(() => {
  cleanup();
});

describe("BatchSyncAgentDialog dual-mode deploy / undeploy", () => {
  it("supports deploying missing targets and switching to undeploy mode for deployed targets", async () => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const node = mount(
      <BatchSyncAgentDialog
        open={true}
        skills={skills}
        tools={tools}
        onClose={onClose}
        onApply={onApply}
      />
    );

    const agentBtn = (name: string) =>
      Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes(name)
      )!;

    // Deploy mode: Codex is 2/2 (disabled), Claude Code is 0/2 (enabled)
    expect(agentBtn("Codex").disabled).toBe(true);
    expect(agentBtn("Claude Code").disabled).toBe(false);
    act(() => agentBtn("Claude Code").click());
    const deployBtn = Array.from(node.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("mySkills.batchSyncDialog.apply:")
    )!;
    await act(async () => {
      deployBtn.click();
    });
    expect(onApply).toHaveBeenCalledWith(["claude_code"], "deploy");

    // Reopen / switch to Undeploy mode: Codex is 2/2 (enabled), Claude Code is 0/2 (disabled)
    cleanup();
    const onApplyUndeploy = vi.fn().mockResolvedValue(undefined);
    const node2 = mount(
      <BatchSyncAgentDialog
        open={true}
        skills={skills}
        tools={tools}
        onClose={onClose}
        onApply={onApplyUndeploy}
      />
    );
    const undeployTab = Array.from(node2.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find(
      (b) => b.textContent?.includes("mySkills.batchSyncDialog.modeUndeploy")
    )!;
    act(() => undeployTab.click());

    const codexBtn2 = Array.from(node2.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Codex")
    )!;
    const claudeBtn2 = Array.from(node2.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Claude Code")
    )!;
    expect(codexBtn2.disabled).toBe(false);
    expect(claudeBtn2.disabled).toBe(true);

    act(() => codexBtn2.click());
    const undeployBtn = Array.from(node2.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("mySkills.batchSyncDialog.applyUndeploy")
    )!;
    await act(async () => {
      undeployBtn.click();
    });
    expect(onApplyUndeploy).toHaveBeenCalledWith(["codex"], "undeploy");
  });
});
