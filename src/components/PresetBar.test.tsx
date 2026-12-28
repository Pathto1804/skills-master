// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PresetBar, type PresetBarProps } from "./PresetBar";
import { PresetMenu } from "./PresetMenu";
import type { ManagedSkill, Preset } from "../lib/tauri";

const messages = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("sonner", () => ({ toast: messages }));

const preset: Preset = {
  id: "frontend", name: "Frontend", description: null, icon: null,
  sort_order: 0, skill_count: 2, created_at: 0, updated_at: 0,
};
const skills = ["design", "testing"].map((id): ManagedSkill => ({
  id, name: id, description: null, source_type: "local", source_ref: null,
  source_ref_resolved: null, source_subpath: null, source_branch: null,
  source_revision: null, remote_revision: null, update_status: "local_only",
  last_checked_at: null, last_check_error: null, central_path: `/fixture/${id}`,
  enabled: true, created_at: 0, updated_at: 0, status: "ok", targets: [],
  preset_ids: [preset.id], tags: [], note: "",
}));

let container: HTMLDivElement;
let root: Root;
let props: PresetBarProps;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  props = {
    presets: [preset], managedSkills: skills, agentKeys: ["codex"],
    existsInWorkspace: () => false,
    onAddSkill: vi.fn().mockResolvedValue(undefined),
    onRemoveSkill: vi.fn().mockResolvedValue(undefined),
    onComplete: vi.fn().mockResolvedValue(undefined),
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<PresetBar {...props} />));
}

async function openPill(name = "Frontend") {
  const button = container.querySelector<HTMLButtonElement>(`[title="${name}"]`);
  expect(button).not.toBeNull();
  await act(async () => button!.click());
}

async function clickMenuItem(label: string) {
  const btn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label
  );
  expect(btn).toBeDefined();
  await act(async () => btn!.click());
}

describe("PresetBar popover actions and logical counts", () => {
  it("opens a menu instead of mutating on pill click, then adds every missing skill", async () => {
    props.agentKeys = ["codex", "claude_code"];
    await render();
    await openPill();
    expect(props.onAddSkill).not.toHaveBeenCalled();
    expect(props.onRemoveSkill).not.toHaveBeenCalled();
    await clickMenuItem("presetBar.add");
    expect(props.onAddSkill).toHaveBeenCalledTimes(4);
    for (const skill of skills) {
      for (const agent of props.agentKeys) expect(props.onAddSkill).toHaveBeenCalledWith(skill, agent);
    }
    expect(props.onRemoveSkill).not.toHaveBeenCalled();
    expect(props.onComplete).toHaveBeenCalledOnce();
  });

  it("counts logical skills by default across multiple agents and adds remaining pairs", async () => {
    props.agentKeys = ["codex", "claude_code"];
    props.existsInWorkspace = (skill, agent) => skill.id === "design" || agent === "codex";
    await render();
    expect(container.textContent).toContain("1/2");
    await openPill();
    await clickMenuItem("presetBar.addRemaining");
    expect(props.onAddSkill).toHaveBeenCalledExactlyOnceWith(skills[1], "claude_code");
    expect(props.onRemoveSkill).not.toHaveBeenCalled();
  });

  it("supports explicit removal from an active preset menu", async () => {
    props.agentKeys = ["codex", "claude_code"];
    props.existsInWorkspace = () => true;
    await render();
    await openPill();
    await clickMenuItem("presetBar.remove");
    expect(props.onRemoveSkill).toHaveBeenCalledTimes(4);
    expect(props.onAddSkill).not.toHaveBeenCalled();
    expect(props.onComplete).toHaveBeenCalledOnce();
  });

  it.each(["skills", "agents"])("hides presets with no %s", async (empty) => {
    if (empty === "skills") props.managedSkills = [];
    else props.agentKeys = [];
    await render();
    expect(container.querySelector("button")).toBeNull();
  });

  it("reports a failed addition, continues other pairs and refreshes", async () => {
    vi.mocked(props.onAddSkill).mockRejectedValueOnce(new Error("Target is not managed"));
    await render();
    await openPill();
    await clickMenuItem("presetBar.add");
    expect(props.onAddSkill).toHaveBeenCalledTimes(2);
    expect(messages.error).toHaveBeenCalledWith(expect.stringContaining("Target is not managed"));
    expect(props.onComplete).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false);
  });

  it("disables the chip while a write is pending", async () => {
    let finish!: () => void;
    vi.mocked(props.onAddSkill).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await render();
    await openPill();
    await clickMenuItem("presetBar.add");
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
    await act(async () => finish());
    expect(props.onComplete).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false);
  });

  it("skips shared skills held by another active preset and reports preserved skills in toast", async () => {
    const presetA: Preset = { ...preset, id: "a", name: "Preset A" };
    const presetB: Preset = { ...preset, id: "b", name: "Preset B" };
    const sharedSkills: ManagedSkill[] = [
      { ...skills[0], id: "git-commit", name: "git-commit", preset_ids: ["a"] },
      { ...skills[1], id: "tdd", name: "tdd", preset_ids: ["a", "b"] },
      { ...skills[0], id: "ui", name: "ui", preset_ids: ["b"] },
    ];
    props.presets = [presetA, presetB];
    props.managedSkills = sharedSkills;
    props.agentKeys = ["codex"];
    props.existsInWorkspace = () => true;
    await render();

    await openPill("Preset A");
    await clickMenuItem("presetBar.remove");

    expect(props.onRemoveSkill).toHaveBeenCalledTimes(1);
    expect(props.onRemoveSkill).toHaveBeenCalledWith(sharedSkills[0], "codex");
    expect(messages.success).toHaveBeenCalledWith(
      expect.stringContaining("presetActions.removedWithProtectedToast")
    );
    expect(messages.success).toHaveBeenCalledWith(expect.stringContaining("tdd"));
    expect(messages.success).toHaveBeenCalledWith(expect.stringContaining("Preset B"));
  });
});

describe("PresetMenu", () => {
  it("opens from the compact header button and adds a preset", async () => {
    await act(async () => root.render(<PresetMenu {...props} />));
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.textContent).toContain("presetBar.menu");
    await act(async () => trigger.click());
    const addBtn = container.querySelector<HTMLButtonElement>('[aria-label="presetBar.add"]')!;
    await act(async () => addBtn.click());
    expect(props.onAddSkill).toHaveBeenCalledTimes(2);
    expect(props.onComplete).toHaveBeenCalledOnce();
  });
});
