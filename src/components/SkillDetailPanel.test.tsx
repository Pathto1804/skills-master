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
  eventHandlers: new Map<string, () => void>(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}${JSON.stringify(opts)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: () => void) => {
    appMocks.eventHandlers.set(event, cb);
    return () => {
      appMocks.eventHandlers.delete(event);
    };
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
  readSkillFileForEdit: vi.fn(async (_id: string, path: string) => ({
    relative_path: path,
    content: "# Initial\n",
    file_hash: "hash-1",
    line_ending: "lf",
    editable: true,
    reason: null,
  })),
  writeSkillFile: vi.fn(async (_id: string, path: string) => ({
    relative_path: path,
    file_hash: "hash-2",
    frontmatter_warning: null,
    skill,
  })),
  createSkillFile: vi.fn(async (_id: string, path: string) => ({
    relative_path: path,
    file_hash: "hash-new",
    frontmatter_warning: null,
    skill,
  })),
  deleteSkillFile: vi.fn(async () => {}),
  openSkillFileExternally: vi.fn(async () => {}),
  getSkillLocalDiff: vi.fn(async () => ({
    skill_id: "demo",
    has_baseline: true,
    is_customized: true,
    entries: [],
    truncated: false,
  })),
  resetSkillToBaseline: vi.fn(async () => skill),
  prepareSkillUpdateMerge: vi.fn(() => new Promise(() => {})),
  cancelSkillUpdateMerge: vi.fn(async () => {}),
  applySkillUpdateMerge: vi.fn(),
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
  SkillSourceDiffViewer: ({
    entries,
    layout,
    onEditFile,
  }: {
    entries: { relative_path: string }[];
    layout?: string;
    onEditFile?: (relativePath: string) => void;
  }) => (
    <div data-testid="diff" data-layout={layout}>
      {entries.map((e) => e.relative_path).join(",")}
      {onEditFile && (
        <button
          type="button"
          data-testid="diff-edit"
          aria-label="mySkills.editor.edit"
          onClick={() => onEditFile(entries[0]?.relative_path ?? "SKILL.md")}
        />
      )}
    </div>
  ),
}));
vi.mock("./SkillCodeEditor", () => ({
  SkillCodeEditor: ({
    value,
    onChange,
    onSave,
  }: {
    value: string;
    onChange: (next: string) => void;
    onSave?: () => void;
  }) => (
    <div>
      <textarea
        data-testid="mock-code-editor"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="button" data-testid="mock-code-save" onClick={() => onSave?.()} />
    </div>
  ),
}));
vi.mock("./SkillLocalDiffEditor", () => ({
  SkillLocalDiffEditor: ({ skill }: { skill: ManagedSkill }) => (
    <div data-testid="mock-local-diff-editor">{skill.id}</div>
  ),
}));
vi.mock("./SkillMergeReview", () => ({
  SkillMergeReview: ({
    skill,
    onClose,
    onApplyingChange,
  }: {
    skill: ManagedSkill;
    onClose: () => void;
    onApplyingChange?: (applying: boolean) => void;
  }) => (
    <div data-testid="mock-merge-review">
      <span>{skill.id}</span>
      <button
        type="button"
        data-testid="mock-merge-applying"
        onClick={() => onApplyingChange?.(true)}
      >
        applying
      </button>
      <button type="button" data-testid="mock-merge-close" onClick={onClose}>
        close
      </button>
    </div>
  ),
}));
vi.mock("./DocumentDiffViewer", () => ({
  DocumentDiffViewer: ({
    original,
    updated,
    layout,
    leftLabel,
    rightLabel,
  }: {
    original: string;
    updated: string;
    layout?: string;
    leftLabel?: string;
    rightLabel?: string;
  }) => (
    <div
      data-testid="doc-diff"
      data-layout={layout}
      data-left={leftLabel}
      data-right={rightLabel}
    >{`${original}=>${updated}`}</div>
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
  note: "",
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

async function waitFor<T>(fn: () => T | null | undefined): Promise<T> {
  for (let i = 0; i < 50; i += 1) {
    const value = fn();
    if (value) return value;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error("Timed out waiting for UI");
}

async function renderPanel(
  target: ManagedSkill = skill,
  extra?: {
    workspaceLocalContext?: WorkspaceLocalContext | null;
    onAgentTargetsChanged?: () => void;
    onSaveNote?: (value: string) => void;
  }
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
        onSaveNote={extra?.onSaveNote}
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
    const diffEl = document.body.querySelector("[data-testid=doc-diff]");
    expect(diffEl?.textContent).toBe("local-body=>center-body");
    expect(diffEl?.getAttribute("data-layout")).toBe("split");
    expect(diffEl?.getAttribute("data-left")).toBe("mySkills.workspaceDiff.agentCopy");
    expect(diffEl?.getAttribute("data-right")).toBe("mySkills.workspaceDiff.library");

    const unifiedBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.localDiff.unified")
    );
    await act(async () => unifiedBtn!.click());
    expect(document.body.querySelector("[data-testid=doc-diff]")?.getAttribute("data-layout")).toBe(
      "unified"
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
  it("auto-expands diff tabs, hides the aside, and lets the user toggle it back", async () => {
    await renderPanel(gitSkill);
    expect(document.body.querySelector("aside")).not.toBeNull();

    await act(async () => tab("mySkills.docTabs.diff").click());
    expect(document.body.querySelector("aside")).toBeNull();
    const show = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="mySkills.detail.showAside"]'
    )!;
    expect(show).not.toBeNull();
    expect(show.textContent).toContain("mySkills.detail.showAside");

    const splitBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.localDiff.split")
    )!;
    const unifiedBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.localDiff.unified")
    )!;
    expect(splitBtn.getAttribute("aria-pressed")).toBe("true");
    await act(async () => unifiedBtn.click());
    expect(unifiedBtn.getAttribute("aria-pressed")).toBe("true");
    expect(splitBtn.getAttribute("aria-pressed")).toBe("false");

    await act(async () => show.click());
    expect(document.body.querySelector("aside")).not.toBeNull();
    const hide = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="mySkills.detail.hideAside"]'
    )!;
    expect(hide).not.toBeNull();
    await act(async () => hide.click());
    expect(document.body.querySelector("aside")).toBeNull();

    await act(async () => tab("mySkills.docTabs.local").click());
    expect(document.body.querySelector("aside")).not.toBeNull();
    expect(
      document.body.querySelector('button[aria-label="mySkills.detail.showAside"]')
    ).toBeNull();
  });

  it("auto-expands My Changes as a diff tab and hides its aside", async () => {
    await renderPanel({ ...gitSkill, customized: true, has_baseline: true });
    await act(async () => tab("mySkills.docTabs.myChanges").click());
    expect(document.body.querySelector("aside")).toBeNull();
    expect(document.body.querySelector("[data-testid=mock-local-diff-editor]")).not.toBeNull();
  });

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

describe("SkillDetailPanel local editing, my changes, and guards", () => {
  it("shows Customized badge and My Changes tab only when customized", async () => {
    await renderPanel({ ...gitSkill, customized: false });
    expect(document.body.textContent).not.toContain("mySkills.customizedBadge");
    expect(document.body.textContent).not.toContain("mySkills.docTabs.myChanges");

    await renderPanel({ ...gitSkill, customized: true, has_baseline: true });
    expect(document.body.textContent).toContain("mySkills.customizedBadge");
    expect(document.body.textContent).toContain("mySkills.docTabs.myChanges");

    await act(async () => tab("mySkills.docTabs.myChanges").click());
    expect(document.body.querySelector("[data-testid=mock-local-diff-editor]")?.textContent).toBe("demo");
  });

  it("hides aside in edit mode, intercepts dirty exit, and shows external modification banner", async () => {
    vi.mocked(api.getSkillDocument).mockResolvedValueOnce({
      skill_id: "demo",
      filename: "SKILL.md",
      content: "# Initial\n",
      central_path: "/fixture/demo",
    });
    await renderPanel(gitSkill);
    expect(document.body.querySelector("aside")).not.toBeNull();

    const editBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.editor.edit")
    );
    await act(async () => editBtn!.click());

    expect(document.body.querySelector("aside")).toBeNull();
    const editor = await waitFor(() =>
      document.body.querySelector<HTMLTextAreaElement>("[data-testid=mock-code-editor]")
    );
    expect(document.body.querySelector("header")?.className).toContain("h-12");

    // Make dirty via input change (React simulated input)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(editor, "# Modified locally\n");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("mySkills.editor.unsaved");

    // Simulate external disk change while dirty
    vi.mocked(api.readSkillFileForEdit).mockResolvedValueOnce({
      relative_path: "SKILL.md",
      content: "# External change\n",
      file_hash: "hash-ext",
      line_ending: "lf",
      editable: true,
      reason: null,
    });
    await act(async () => {
      appMocks.eventHandlers.get("app-files-changed")?.();
      await Promise.resolve();
    });
    await waitFor(() => document.body.querySelector("[data-testid=external-conflict-banner]"));

    // Overwrite disk with current content
    const overwriteBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.editor.overwriteDisk")
    );
    await act(async () => overwriteBtn!.click());
    expect(api.writeSkillFile).toHaveBeenCalledWith(
      "demo",
      "SKILL.md",
      "# Modified locally\n",
      "hash-1",
      true
    );
    await act(async () => {
      await Promise.resolve();
    });

    // Dirty again -> exit edit triggers discard confirm
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(editor, "# Another unsaved edit\n");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const exitBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.editor.exitEdit")
    );
    await act(async () => exitBtn!.click());
    await waitFor(() =>
      document.body.textContent?.includes("mySkills.editor.discardTitle")
        ? document.body
        : null
    );

    const discardBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "mySkills.editor.discardConfirm"
    );
    await act(async () => discardBtn!.click());
    await waitFor(() => document.body.querySelector("aside"));
  });

  it("switches files in the workbench rail and guards unsaved edits", async () => {
    vi.mocked(api.listSkillFiles).mockResolvedValue([
      { relative_path: "SKILL.md", size: 10, executable: false },
      { relative_path: "references/a.md", size: 12, executable: false },
    ]);
    vi.mocked(api.readSkillFileForEdit).mockImplementation(async (_id, path) => ({
      relative_path: path,
      content: path === "references/a.md" ? "# A\n" : "# Root\n",
      file_hash: `hash-${path}`,
      line_ending: "lf",
      editable: true,
      reason: null,
    }));

    await renderPanel(gitSkill);
    await act(async () => tab("mySkills.docTabs.files").click());
    const editBtn = await waitFor(() =>
      document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="mySkills.editor.edit SKILL.md"]'
      )
    );
    await act(async () => editBtn.click());

    const currentEditor = () =>
      document.body.querySelector<HTMLTextAreaElement>("[data-testid=mock-code-editor]");
    const editor = await waitFor(currentEditor);
    expect(editor.value).toBe("# Root\n");

    const railButton = (path: string) =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.trim() === path
      )!;
    await waitFor(() => document.body.textContent?.includes("references/a.md"));
    await act(async () => railButton("references/a.md").click());
    await waitFor(() => currentEditor()?.value === "# A\n");

    const nextEditor = currentEditor()!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(nextEditor, "# A edited\n");
      nextEditor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("mySkills.editor.unsaved");

    await act(async () => railButton("SKILL.md").click());
    await waitFor(() => document.body.textContent?.includes("mySkills.editor.discardTitle"));
    expect(currentEditor()!.value).toBe("# A edited\n");

    const cancelBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "common.cancel"
    );
    await act(async () => cancelBtn!.click());
    expect(currentEditor()!.value).toBe("# A edited\n");

    await act(async () => railButton("SKILL.md").click());
    await waitFor(() => document.body.textContent?.includes("mySkills.editor.discardConfirm"));
    const discardBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "mySkills.editor.discardConfirm"
    );
    await act(async () => discardBtn!.click());
    await waitFor(() => currentEditor()?.value === "# Root\n");
  });

  it("keeps the editor mounted when toggling markdown split preview", async () => {
    vi.mocked(api.listSkillFiles).mockResolvedValue([
      { relative_path: "SKILL.md", size: 10, executable: false },
    ]);
    vi.mocked(api.readSkillFileForEdit).mockResolvedValue({
      relative_path: "SKILL.md",
      content: "# Title\n",
      file_hash: "hash-1",
      line_ending: "lf",
      editable: true,
      reason: null,
    });

    await renderPanel(gitSkill);
    await act(async () => tab("mySkills.docTabs.files").click());
    const editBtn = await waitFor(() =>
      document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="mySkills.editor.edit SKILL.md"]'
      )
    );
    await act(async () => editBtn.click());
    const editor = await waitFor(() =>
      document.body.querySelector<HTMLTextAreaElement>("[data-testid=mock-code-editor]")
    );

    const splitBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.editor.splitPreview")
    )!;
    await act(async () => splitBtn.click());
    await waitFor(() => document.body.querySelector("[data-testid=markdown]"));
    expect(document.body.querySelector("[data-testid=mock-code-editor]")).toBe(editor);

    const sourceBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.editor.sourceOnly")
    )!;
    await act(async () => sourceBtn.click());
    expect(document.body.querySelector("[data-testid=markdown]")).toBeNull();
    expect(document.body.querySelector("[data-testid=mock-code-editor]")).toBe(editor);
  });

  it("protects root SKILL.md from deletion in Files tab while allowing auxiliary file create/delete", async () => {
    vi.mocked(api.listSkillFiles).mockResolvedValue([
      { relative_path: "SKILL.md", size: 10, executable: false },
      { relative_path: "references/notes.md", size: 12, executable: false },
    ]);
    await renderPanel(gitSkill);
    await act(async () => tab("mySkills.docTabs.files").click());

    expect(
      document.body.querySelector('button[aria-label="common.delete SKILL.md"]')
    ).toBeNull();
    const deleteAux = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="common.delete references/notes.md"]'
    );
    expect(deleteAux).not.toBeNull();

    await act(async () => deleteAux!.click());
    expect(document.body.textContent).toContain("mySkills.detail.deleteFileTitle");
    const confirmDelete = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "common.delete"
    );
    await act(async () => confirmDelete!.click());
    expect(api.deleteSkillFile).toHaveBeenCalledWith("demo", "references/notes.md");

    const newFileBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.detail.newFile")
    );
    await act(async () => newFileBtn!.click());
    const input = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="mySkills.detail.newFilePlaceholder"]'
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "references/guide.md");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const createBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "common.create"
    );
    await act(async () => createBtn!.click());
    expect(api.createSkillFile).toHaveBeenCalledWith("demo", "references/guide.md", "");
  });

  it("prompts confirmation before manual update on a customized skill and offers jump to My Changes", async () => {
    const onRefresh = vi.fn();
    await act(async () =>
      root.render(
        <SkillDetailPanel
          skill={{ ...gitSkill, update_status: "update_available", customized: true }}
          onClose={() => {}}
          tools={tools}
          presets={presets}
          canRefresh
          onRefresh={onRefresh}
        />
      )
    );

    const updateBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.updateActions.update")
    );
    await act(async () => updateBtn!.click());
    expect(onRefresh).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("mySkills.updateActions.customizedUpdateTitle");

    const viewChangesBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "mySkills.updateActions.viewMyChanges"
    );
    await act(async () => viewChangesBtn!.click());
    expect(document.body.querySelector("[data-testid=mock-local-diff-editor]")).not.toBeNull();
  });

  it("enters SkillMergeReview directly when clicking Update on a customized git skill with baseline", async () => {
    const onRefresh = vi.fn();
    await act(async () =>
      root.render(
        <SkillDetailPanel
          skill={{
            ...gitSkill,
            update_status: "update_available",
            customized: true,
            has_baseline: true,
          }}
          onClose={() => {}}
          tools={tools}
          presets={presets}
          canRefresh
          onRefresh={onRefresh}
        />
      )
    );

    const updateBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.updateActions.update")
    );
    await act(async () => updateBtn!.click());
    expect(onRefresh).not.toHaveBeenCalled();
    expect(document.body.querySelector("[data-testid=mock-merge-review]")).not.toBeNull();
    expect(document.body.textContent).not.toContain("mySkills.updateActions.customizedUpdateTitle");

    const closeBtn = document.body.querySelector<HTMLButtonElement>("[data-testid=mock-merge-close]")!;
    await act(async () => closeBtn.click());
    expect(document.body.querySelector("[data-testid=mock-merge-review]")).toBeNull();
  });

  it("locks DetailSheet close controls while a merge is applying", async () => {
    const onClose = vi.fn();
    const onMergeReviewClosed = vi.fn();
    await act(async () =>
      root.render(
        <SkillDetailPanel
          skill={gitSkill}
          onClose={onClose}
          tools={tools}
          presets={presets}
          projects={[]}
          initialMergeReview
          onMergeReviewClosed={onMergeReviewClosed}
        />
      )
    );

    const header = document.body.querySelector("header")!;
    expect(header.className).toContain("h-12");
    expect(header.textContent).toContain("mySkills.mergeReview.title");
    expect(header.textContent).toContain("demo");

    const applyingButton =
      document.body.querySelector<HTMLButtonElement>("[data-testid=mock-merge-applying]")!;
    await act(async () => applyingButton.click());

    const closeButton =
      document.body.querySelector<HTMLButtonElement>("[data-testid=detail-sheet-close]")!;
    const backdrop =
      document.body.querySelector<HTMLDivElement>("[data-testid=detail-sheet-backdrop]")!;
    expect(closeButton.disabled).toBe(true);
    const headerCancel = [...header.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("mySkills.mergeReview.cancel")
    )!;
    expect(headerCancel.disabled).toBe(true);

    await act(async () => {
      closeButton.click();
      backdrop.click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(onMergeReviewClosed).not.toHaveBeenCalled();
    expect(document.body.querySelector("[data-testid=mock-merge-review]")).not.toBeNull();
  });
});

describe("SkillDetailPanel source diff edit shortcut", () => {
  it("opens the editor workbench directly from a source diff file edit button", async () => {
    vi.mocked(api.getSkillDocument).mockResolvedValueOnce({
      skill_id: "demo",
      filename: "SKILL.md",
      content: "# Initial\n",
      central_path: "/fixture/demo",
    });
    vi.mocked(api.getSkillSourceDiff).mockResolvedValueOnce({
      skill_id: "demo",
      source_label: "example/skills",
      revision: "r1",
      entries: [
        {
          relative_path: "SKILL.md",
          status: "modified",
          content_kind: "text",
          original_text: "a\n",
          updated_text: "b\n",
          executable_before: false,
          executable_after: false,
        },
      ],
      truncated: false,
    });

    await renderPanel(gitSkill);
    await act(async () => tab("mySkills.docTabs.diff").click());
    expect(document.body.querySelector("[data-testid=diff]")?.getAttribute("data-layout")).toBe(
      "split"
    );
    const editBtn = await waitFor(() =>
      document.body.querySelector<HTMLButtonElement>("[data-testid=diff-edit]")
    );
    await act(async () => editBtn.click());
    await waitFor(() => document.body.querySelector("[data-testid=mock-code-editor]"));
  });

  it("renders customizedBadge, SkillNoteEditor, and local-only hint and calls onSaveNote on submit", async () => {
    const onSaveNote = vi.fn();
    await renderPanel(
      { ...gitSkill, customized: true, has_baseline: true, note: "for PDFs" },
      { onSaveNote }
    );
    expect(document.body.textContent).toContain("mySkills.customizedBadge");
    expect(document.body.textContent).toContain("mySkills.noteLocalOnly");

    const noteBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent === "for PDFs"
    )!;
    expect(noteBtn).toBeDefined();
    await act(async () => noteBtn.click());

    const input = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="mySkills.notePlaceholder"]'
    )!;
    expect(input).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "updated note");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSaveNote).toHaveBeenCalledTimes(1);
    expect(onSaveNote).toHaveBeenCalledWith("updated note");
  });
});
