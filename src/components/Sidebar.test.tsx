// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { Preset } from "../lib/tauri";
import { Sidebar } from "./Sidebar";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  navigate: vi.fn(),
  closeSkillDetail: vi.fn(),
  refreshPresets: vi.fn(async () => {}),
  refreshManagedSkills: vi.fn(async () => {}),
  reorderTools: vi.fn(async () => {}),
  pathname: "/my-skills",
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("react-router-dom", () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: mocks.pathname }),
  useNavigate: () => mocks.navigate,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const presets: Preset[] = [
  { id: "p1", name: "Web", description: null, icon: null, sort_order: 0, skill_count: 2, created_at: 0, updated_at: 0 },
  { id: "p2", name: "Core", description: null, icon: null, sort_order: 1, skill_count: 1, created_at: 0, updated_at: 0 },
];
const emptyProjects: never[] = [];
const emptyTools: never[] = [];
const emptySkills: never[] = [];

const appContextValue = {
  presets,
  closeSkillDetail: mocks.closeSkillDetail,
  refreshPresets: mocks.refreshPresets,
  refreshManagedSkills: mocks.refreshManagedSkills,
  projects: emptyProjects,
  refreshProjects: vi.fn(),
  tools: emptyTools,
  managedSkills: emptySkills,
  agentDiskCounts: {} as Record<string, number>,
  reorderTools: mocks.reorderTools,
  appUpdate: null,
};

vi.mock("../context/AppContext", () => ({
  useApp: () => appContextValue,
  useOptionalApp: () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/my-skills";
});

afterEach(() => {
  cleanup();
});

describe("Sidebar preset routing and mutual exclusion", () => {
  it("highlights only Library on /my-skills and only the active preset on /presets/:id", () => {
    const libraryNode = mount(<Sidebar onSearch={() => {}} />);
    const libraryLink = libraryNode.querySelector('a[href="/my-skills"]')!;
    const webBtn = Array.from(libraryNode.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Web")
    )!;
    expect(libraryLink.className).toContain("bg-surface-active");
    expect(webBtn.closest("div")?.className).not.toContain("bg-surface-active");

    cleanup();
    mocks.pathname = "/presets/p1";
    const presetNode = mount(<Sidebar onSearch={() => {}} />);
    const presetLibraryLink = presetNode.querySelector('a[href="/my-skills"]')!;
    const presetWebBtn = Array.from(presetNode.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Web")
    )!;
    expect(presetLibraryLink.className).not.toContain("bg-surface-active");
    expect(presetWebBtn.closest("div")?.className).toContain("bg-surface-active");
  });

  it("navigates to /presets/:id on click and creation, and returns to /my-skills when deleting current preset", async () => {
    mocks.pathname = "/presets/p1";
    const node = mount(<Sidebar onSearch={() => {}} />);

    const coreBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Core")
    )!;
    act(() => coreBtn.click());
    expect(mocks.navigate).toHaveBeenCalledWith("/presets/p2");

    // Create new preset -> navigates to /presets/:newId
    mocks.invoke.mockResolvedValueOnce({
      id: "p-new",
      name: "New",
      description: null,
      icon: null,
      sort_order: 2,
      skill_count: 0,
      created_at: 0,
      updated_at: 0,
    });
    const newPresetBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("sidebar.newPreset")
    )!;
    act(() => newPresetBtn.click());
    const nameInput = node.querySelector<HTMLInputElement>('input[placeholder="preset.namePlaceholder"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(nameInput, "New");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      nameInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const createBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "common.create"
    )!;
    await act(async () => {
      createBtn.click();
    });
    expect(mocks.navigate).toHaveBeenCalledWith("/presets/p-new");

    // Delete currently viewed preset p1 -> navigates to /my-skills
    mocks.invoke.mockResolvedValueOnce(undefined);
    const deleteButtons = node.querySelectorAll<HTMLButtonElement>('button[title="common.delete"]');
    act(() => deleteButtons[0].click());
    const confirmBtn = Array.from(node.querySelectorAll("button")).find(
      (b) => b.textContent === "common.delete"
    )!;
    await act(async () => {
      confirmBtn.click();
    });
    expect(mocks.invoke).toHaveBeenCalledWith("delete_preset", { id: "p1" });
    expect(mocks.navigate).toHaveBeenCalledWith("/my-skills");
  });

  it("displays agentDiskCounts over managed target counts and reads tool order from AppContext instead of localStorage", () => {
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");
    appContextValue.tools = [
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
    ] as never;
    appContextValue.agentDiskCounts = { codex: 7 };

    const node = mount(<Sidebar onSearch={() => {}} />);
    const codexBtn = Array.from(node.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Codex")
    )!;
    expect(codexBtn.textContent).toContain("7");
    expect(getItemSpy).not.toHaveBeenCalledWith("skills-master:tool-order");
    expect(getItemSpy).not.toHaveBeenCalledWith("skills-master:lobster-tool-order");

    appContextValue.tools = emptyTools;
    appContextValue.agentDiskCounts = {};
    getItemSpy.mockRestore();
  });

  it("opens search from the title button", () => {
    const onSearch = vi.fn();
    const node = mount(<Sidebar onSearch={onSearch} />);
    act(() => node.querySelector<HTMLButtonElement>('[aria-label="commandPalette.open"]')!.click());
    expect(onSearch).toHaveBeenCalledOnce();
  });
});
