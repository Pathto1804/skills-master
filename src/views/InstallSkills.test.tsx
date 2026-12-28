// @vitest-environment jsdom
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, mount } from "../test-utils/mount";
import type { ManagedSkill } from "../lib/tauri";
import { InstallSkills } from "./InstallSkills";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  setSkillsToDeploy: vi.fn(),
  managedSkills: [] as ManagedSkill[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../context/AppContext", () => ({
  useApp: () => ({
    presets: [],
    tools: [],
    managedSkills: mocks.managedSkills,
    refreshPresets: vi.fn(async () => {}),
    refreshManagedSkills: vi.fn(async () => {}),
    refreshTools: vi.fn(async () => {}),
    openSkillDetailById: vi.fn(),
    setSkillsToDeploy: mocks.setSkillsToDeploy,
  }),
  useOptionalApp: () => null,
}));

const installedGitSkill = {
  id: "s1",
  name: "alpha",
  description: "Alpha",
  source_type: "git",
  source_ref: "https://github.com/acme/repo.git",
  source_ref_resolved: "https://github.com/acme/repo.git",
  source_subpath: "skills/alpha",
  source_branch: null,
  source_revision: "rev1",
  remote_revision: null,
  update_status: "up_to_date",
  last_checked_at: null,
  last_check_error: null,
  central_path: "/central/alpha",
  enabled: true,
  created_at: 1,
  updated_at: 1,
  status: "ok",
  targets: [],
  preset_ids: [],
  tags: [],
  note: "",
} as ManagedSkill;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.managedSkills = [installedGitSkill];
  mocks.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "preview_git_install") {
      return {
        temp_dir: "/tmp/preview",
        skills: [
          { rel_path: "alpha", name: "alpha", description: null, already_installed: true },
          { rel_path: "beta", name: "beta", description: null, already_installed: false },
        ],
      };
    }
    return [];
  });
});

afterEach(cleanup);

it("lists known git repositories and opens preview on click", async () => {
  const node = mount(
    <MemoryRouter initialEntries={["/install?tab=git"]}>
      <InstallSkills />
    </MemoryRouter>
  );
  await act(async () => {});

  const chip = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("acme/repo")
  );
  expect(chip).toBeDefined();
  expect(chip?.textContent).toContain("1");

  await act(async () => {
    chip!.click();
  });
  expect(mocks.invoke).toHaveBeenCalledWith("preview_git_install", {
    repoUrl: "https://github.com/acme/repo.git",
  });
});

it("never exposes embedded credentials in the URL input or preview dialog DOM", async () => {
  mocks.managedSkills = [
    {
      ...installedGitSkill,
      id: "s-priv",
      source_ref: "https://me:secret@git.example.com/o/private.git",
      source_ref_resolved: "https://me:secret@git.example.com/o/private.git",
    },
  ];
  const node = mount(
    <MemoryRouter initialEntries={["/install?tab=git"]}>
      <InstallSkills />
    </MemoryRouter>
  );
  await act(async () => {});

  const chip = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("git.example.com/o/private")
  );
  expect(chip).toBeDefined();

  await act(async () => {
    chip!.click();
  });

  const input = node.querySelector<HTMLInputElement>("input[type='text']")!;
  expect(input.value).toBe("");
  expect(document.body.textContent).not.toContain("secret");
  expect(document.body.innerHTML).not.toContain("secret");
  expect(mocks.invoke).toHaveBeenCalledWith("preview_git_install", {
    repoUrl: "https://me:secret@git.example.com/o/private.git",
  });
});
