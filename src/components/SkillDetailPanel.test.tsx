// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedSkill, Preset, ProjectSkill, ToolInfo } from "../lib/tauri";
import * as api from "../lib/tauri";
import { SkillDetailPanel, type WorkspaceLocalContext } from "./SkillDetailPanel";

const appMocks = vi.hoisted(() => ({
  refreshManagedSkills: vi.fn(async () => {}),
  refreshPresets: vi.fn(async () => {}),
  refreshTools: vi.fn(async () => {}),
  refreshProjects: vi.fn(async () => {}),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}${JSON.stringify(opts)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("../lib/tauri", () => ({
  getSkillDocument: vi.fn(() => new Promise(() => {})),
  getSourceSkillDocument: vi.fn(() => new Promise(() => {})),
  getSkillSourceDiff: vi.fn(() => new Promise(() => {})),
  getGlobalLocalSkillDocument: vi.fn(() => new Promise(() => {})),
  listSkillFiles: vi.fn(() => new Promise(() => {})),
  readSkillFile: vi.fn(() => new Promise(() => {})),
  revealSkillFolder: vi.fn(() => Promise.resolve()),
  syncSkillToTool: vi.fn(async () => {}),
  unsyncSkillFromTool: vi.fn(async () => {}),
  addSkillToPreset: vi.fn(async () => {}),
  removeSkillFromPreset: vi.fn(async () => {}),
  createPreset: vi.fn(async (name: string) => ({
    id: "p_new",
    name,
    description: null,
    icon: null,
    sort_order: 2,
    skill_count: 0,
    created_at: 0,
    updated_at: 0,
  })),
}));
vi.mock("../context/AppContext", () => ({
  useOptionalApp: () => ({
    tools: [],
    presets: [],
    projects: [],
    ...appMocks,
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("./SkillSourceDiffViewer", () => ({
  SkillSourceDiffViewer: ({ entries }: { entries: { relative_path: string }[] }) => (
    <div data-testid="diff">{entries.map((e) => e.relative_path).join(",")}</div>
  ),
}));
vi.mock("./DocumentDiffViewer", () => ({
  DocumentDiffViewer: ({ original, updated }: { original: string; updated: string }) => (
    <div data-testid="doc-diff">{`${original}=>${updated}`}</div>
  ),
}));
vi.mock("./SkillMarkdown", () => ({
  SkillMarkdown: ({ content, onRelativeLink }: { content: string; onRelativeLink?: (path: string) => void }) => (
    <div data-testid="markdown">
      {content}
      {onRelativeLink && (
        <button type="button" data-testid="relative-link" onClick={() => onRelativeLink("../SKILL.md")} />
      )}
    </div>
  ),
}));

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
    category: "coding",
    icon: null,
  },
];

const presets: Preset[] = [
  { id: "p1", name: "Daily", description: null, icon: null, sort_order: 0, skill_count: 1, created_at: 0, updated_at: 0 },
  { id: "p2", name: "Review", description: null, icon: null, sort_order: 1, skill_count: 0, created_at: 0, updated_at: 0 },
];

const skill: ManagedSkill = {
  id: "demo",
  name: "demo",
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
  central_path: "/fixture/demo",
  enabled: true,
  created_at: 0,
  updated_at: 0,
  status: "ok",
  targets: [
    {
      id: "t1",
      skill_id: "demo",
      tool: "codex",
      target_path: "/tmp/codex/demo",
      mode: "copy",
      status: "ok",
      synced_at: null,
    },
  ],
  preset_ids: ["p1"],
  tags: [],
};

const gitSkill: ManagedSkill = {
  ...skill,
  source_type: "git",
  source_ref: "https://github.com/example/skills",
  source_branch: "main",
  source_subpath: "skills/demo",
  source_revision: "9f2c1e7a44b0c3d5e6f708192a3b4c5d6e7f8091",
  remote_revision: "9f2c1e7a44b0c3d5e6f708192a3b4c5d6e7f8091",
  update_status: "up_to_date",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderPanel(
  target: ManagedSkill = skill,
  extra?: { workspaceLocalContext?: WorkspaceLocalContext | null; onAgentTargetsChanged?: () => void }
) {
  await act(async () =>
    root.render(
      <SkillDetailPanel
        skill={target}
        onClose={() => {}}
        tools={tools}
        presets={presets}
        projects={[]}
        workspaceLocalContext={extra?.workspaceLocalContext}
        onAgentTargetsChanged={extra?.onAgentTargetsChanged}
      />
    )
  );
}

function row(name: string): HTMLElement {
  const element = [...document.body.querySelectorAll<HTMLElement>("[data-state]")]
    .find((el) => el.textContent?.includes(name));
  expect(element, name).toBeDefined();
  return element!;
}

function rowSwitch(name: string): HTMLButtonElement {
  return row(name).querySelector<HTMLButtonElement>("button[role=switch]")!;
}

function presetCheckbox(name: string): HTMLButtonElement {
  const box = [...document.body.querySelectorAll<HTMLButtonElement>("button[role=checkbox]")]
    .find((el) => el.textContent?.includes(name));
  expect(box, name).toBeDefined();
  return box!;
}

function tab(label: string): HTMLButtonElement {
  const button = [...document.body.querySelectorAll<HTMLButtonElement>("button[role=tab]")]
    .find((b) => b.textContent === label);
  expect(button, label).toBeDefined();
  return button!;
}

describe("SkillDetailPanel unified 4-section layout & explicit deployment", () => {
  it("renders all 4 sections with factual Global Agents state and zero pending state", async () => {
    await renderPanel();

    expect(row("Codex").dataset.state).toBe("deployed");
    expect(row("Claude Code").dataset.state).toBe("off");
    expect(document.body.textContent).toContain('mySkills.syncSummary{"synced":1,"total":2}');
    expect(document.body.textContent).not.toContain("mySkills.agentTogglePendingSync");

    expect(presetCheckbox("Daily").getAttribute("aria-checked")).toBe("true");
    expect(presetCheckbox("Review").getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("mySkills.detail.noProjects");
    expect(document.body.textContent).toContain("mySkills.detail.source");
  });

  it("deploys and undeploys Global Agents directly via explicit sync commands", async () => {
    const onAgentTargetsChanged = vi.fn();
    await renderPanel(skill, { onAgentTargetsChanged });

    await act(async () => rowSwitch("Claude Code").click());
    expect(api.syncSkillToTool).toHaveBeenCalledWith("demo", "claude_code");

    await act(async () => rowSwitch("Codex").click());
    expect(api.unsyncSkillFromTool).toHaveBeenCalledWith("demo", "codex");
    expect(appMocks.refreshManagedSkills).toHaveBeenCalledTimes(2);
    expect(appMocks.refreshTools).toHaveBeenCalledTimes(2);
    expect(onAgentTargetsChanged).toHaveBeenCalledTimes(2);
  });

  it("curates Preset membership without triggering disk deployment and supports + New Preset", async () => {
    await renderPanel();

    await act(async () => presetCheckbox("Review").click());
    expect(api.addSkillToPreset).toHaveBeenCalledWith("demo", "p2");

    await act(async () => presetCheckbox("Daily").click());
    expect(api.removeSkillFromPreset).toHaveBeenCalledWith("demo", "p1");
    expect(api.syncSkillToTool).not.toHaveBeenCalled();
    expect(api.unsyncSkillFromTool).not.toHaveBeenCalled();

    const newBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.includes("mySkills.detail.newPreset"));
    expect(newBtn).toBeDefined();
    await act(async () => newBtn!.click());

    const input = document.body.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Backend");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent === "common.create");
    expect(submitBtn).toBeDefined();
    await act(async () => submitBtn!.click());

    expect(api.createPreset).toHaveBeenCalledWith("Backend", undefined, expect.any(String));
    expect(api.addSkillToPreset).toHaveBeenCalledWith("demo", "p_new");
  });
});

describe("SkillDetailPanel Workspace local copy overlay", () => {
  const divergedLocal: ProjectSkill = {
    name: "demo",
    dir_name: "demo",
    relative_path: "demo",
    path: "/tmp/codex/demo",
    enabled: true,
    agent: "codex",
    agent_display_name: "Codex",
    description: null,
    in_center: true,
    center_skill_id: "demo",
    sync_status: "diverged",
    files: ["SKILL.md"],
    tags: [],
  };

  it("shows sync banner, Pull/Upload actions, and Agent Copy / Diff tabs when out of sync", async () => {
    const onPull = vi.fn();
    const onUpload = vi.fn();
    vi.mocked(api.getSkillDocument).mockResolvedValueOnce({
      skill_id: "demo",
      filename: "SKILL.md",
      content: "center-body",
      central_path: "/fixture/demo",
    });
    vi.mocked(api.getGlobalLocalSkillDocument).mockResolvedValueOnce({
      skill_name: "demo",
      filename: "SKILL.md",
      content: "local-body",
    });

    await renderPanel(skill, {
      workspaceLocalContext: {
        agentKey: "codex",
        agentDisplayName: "Codex",
        localSkill: divergedLocal,
        onPullFromLibrary: onPull,
        onUploadToLibrary: onUpload,
      },
    });

    expect(document.body.textContent).toContain("globalWorkspace.localSkills.status.diverged");
    const pullBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.includes("globalWorkspace.localSkills.pull"));
    const uploadBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.includes("globalWorkspace.localSkills.upload"));
    await act(async () => pullBtn!.click());
    await act(async () => uploadBtn!.click());
    expect(onPull).toHaveBeenCalledTimes(1);
    expect(onUpload).toHaveBeenCalledTimes(1);

    expect(api.getGlobalLocalSkillDocument).not.toHaveBeenCalled();
    await act(async () => tab("mySkills.docTabs.agentCopy").click());
    expect(api.getGlobalLocalSkillDocument).toHaveBeenCalledWith("codex", "demo");
    expect(document.body.querySelector("[data-testid=markdown]")?.textContent).toBe("local-body");

    await act(async () => tab("mySkills.docTabs.localDiff").click());
    expect(document.body.querySelector("[data-testid=doc-diff]")?.textContent).toBe(
      "local-body=>center-body"
    );
  });

  it("hides workspace local banner and diff tabs when local copy is in_sync", async () => {
    await renderPanel(skill, {
      workspaceLocalContext: {
        agentKey: "codex",
        agentDisplayName: "Codex",
        localSkill: { ...divergedLocal, sync_status: "in_sync" },
      },
    });

    expect(document.body.textContent).not.toContain("mySkills.docTabs.agentCopy");
    expect(document.body.textContent).not.toContain("mySkills.docTabs.localDiff");
  });
});

describe("SkillDetailPanel source loading", () => {
  it("does not reach for the source on mount, only when its tab is opened", async () => {
    await renderPanel(gitSkill);
    expect(api.getSkillDocument).toHaveBeenCalledTimes(1);
    expect(api.getSourceSkillDocument).not.toHaveBeenCalled();
    expect(api.getSkillSourceDiff).not.toHaveBeenCalled();

    await act(async () => tab("mySkills.docTabs.source").click());
    expect(api.getSourceSkillDocument).toHaveBeenCalledTimes(1);
    expect(api.getSkillSourceDiff).not.toHaveBeenCalled();

    await act(async () => tab("mySkills.docTabs.diff").click());
    expect(api.getSkillSourceDiff).toHaveBeenCalledTimes(1);

    await act(async () => tab("mySkills.docTabs.local").click());
    await act(async () => tab("mySkills.docTabs.source").click());
    expect(api.getSourceSkillDocument).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "source",
      tab: "mySkills.docTabs.source",
      fetch: () => vi.mocked(api.getSourceSkillDocument),
      bump: { remote_revision: "1b2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d" },
      payload: (label: string) => ({
        skill_id: "demo",
        filename: "SKILL.md",
        content: label,
        source_label: "example/skills",
        revision: label,
      }),
      shown: () => document.body.querySelector("[data-testid=markdown]")?.textContent,
    },
    {
      name: "diff",
      tab: "mySkills.docTabs.diff",
      fetch: () => vi.mocked(api.getSkillSourceDiff),
      bump: { remote_revision: "1b2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d" },
      payload: (label: string) => ({
        skill_id: "demo",
        source_label: "example/skills",
        revision: label,
        entries: [{ relative_path: label }],
      }),
      shown: () => document.body.querySelector("[data-testid=diff]")?.textContent,
    },
    {
      name: "files",
      tab: "mySkills.docTabs.files",
      fetch: () => vi.mocked(api.listSkillFiles),
      bump: { updated_at: 1 },
      payload: (label: string) => [{ relative_path: label, size: 1, executable: false }],
      shown: () => document.body.querySelector(".app-panel")?.textContent?.replace(/1 B$/, ""),
    },
  ])("keeps the current $name result when an older response arrives last", async (c) => {
    const pending: Array<(value: unknown) => void> = [];
    const deferred = () =>
      new Promise<never>((resolve) => {
        pending.push(resolve as (value: unknown) => void);
      });
    c.fetch().mockImplementationOnce(deferred).mockImplementationOnce(deferred);
    const renderSkill = (target: ManagedSkill) =>
      act(async () => root.render(<SkillDetailPanel skill={target} onClose={() => {}} />));

    await renderSkill(gitSkill);
    await act(async () => tab(c.tab).click());
    await renderSkill({ ...gitSkill, ...c.bump });
    expect(c.fetch()).toHaveBeenCalledTimes(2);

    await act(async () => pending[1](c.payload("new")));
    await act(async () => pending[0](c.payload("old")));
    expect(c.shown()).toBe("new");
  });

  it("lists files only when the Files tab is opened", async () => {
    await renderPanel(gitSkill);
    expect(api.listSkillFiles).not.toHaveBeenCalled();
    await act(async () => tab("mySkills.docTabs.files").click());
    expect(api.listSkillFiles).toHaveBeenCalledWith("demo");
  });

  it("resolves a link in an opened file against that file's folder", async () => {
    vi.mocked(api.listSkillFiles).mockResolvedValueOnce([
      { relative_path: "SKILL.md", size: 10, executable: false },
      { relative_path: "references/a.md", size: 10, executable: false },
    ]);
    vi.mocked(api.readSkillFile)
      .mockResolvedValueOnce({ relative_path: "references/a.md", content_kind: "text", text: "a" })
      .mockResolvedValueOnce({ relative_path: "SKILL.md", content_kind: "text", text: "root" });
    await renderPanel(gitSkill);
    await act(async () => tab("mySkills.docTabs.files").click());
    const fileRow = [...document.body.querySelectorAll<HTMLButtonElement>(".app-panel button")]
      .find((b) => b.textContent?.includes("references/a.md"));
    await act(async () => fileRow!.click());
    expect(api.readSkillFile).toHaveBeenLastCalledWith("demo", "references/a.md");

    await act(async () =>
      document.body.querySelector<HTMLButtonElement>("[data-testid=relative-link]")!.click()
    );
    expect(api.readSkillFile).toHaveBeenLastCalledWith("demo", "SKILL.md");
    expect(document.body.textContent).not.toContain("mySkills.detail.fileNotFound");
  });

  it("labels an upstream removal without offering it as an update", async () => {
    await renderPanel({ ...gitSkill, update_status: "source_gone" });
    expect(document.body.textContent).toContain("mySkills.updateStatus.sourceGone");
    expect(document.body.textContent).not.toContain("mySkills.updateActions.alreadyUpToDate");
  });
});
