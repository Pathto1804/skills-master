// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, mount } from "../test-utils/mount";
import { DeployInstalledDialog } from "./DeployInstalledDialog";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../context/AppContext", () => ({ useApp: () => app, useOptionalApp: () => app }));

const agent = (key: string, enabled = true) =>
  ({ key, display_name: key, installed: true, enabled, also_reads: [], read_by: [], icon: null });
const app = {
  tools: [agent("claude_code"), agent("codex"), agent("kiro", false)],
  managedSkills: [
    { id: "new", name: "new-skill", targets: [] },
    { id: "old", name: "old-skill", targets: [] },
    { id: "there", name: "there-skill", targets: [{ tool: "codex" }] },
  ],
  loading: false,
  skillsToDeploy: null as string[] | null,
  setSkillsToDeploy: vi.fn(),
  refreshManagedSkills: vi.fn(),
  refreshTools: vi.fn(),
};

let node: HTMLDivElement;
const button = (label: string) =>
  [...node.querySelectorAll("button")].find((b) => b.textContent!.trim().startsWith(label))!;
const press = (label: string) => act(async () => button(label).click());
const writes = () =>
  invoke.mock.calls.filter(([cmd]) => cmd === "sync_skill_to_tool").map(([, args]) => args);

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  app.setSkillsToDeploy.mockClear();
  app.skillsToDeploy = ["new"];
  localStorage.clear();
});
afterEach(cleanup);

it("shows nothing until skills are handed to it", () => {
  app.skillsToDeploy = null;
  expect(mount(<DeployInstalledDialog />).textContent).toBe("");
});

it("checks no agent the first time, hides mode tabs, and remembers picks under skills-master.lastAgents", async () => {
  node = mount(<DeployInstalledDialog />);
  expect(node.textContent).not.toContain("mySkills.batchSyncDialog.modeDeploy");
  expect(button("install.addToAgents.apply").disabled).toBe(true);
  await press("codex");
  await press("install.addToAgents.apply");
  expect(writes()).toEqual([{ skillId: "new", tool: "codex" }]);
  expect(localStorage.getItem("skills-master.lastAgents")).toBe(JSON.stringify(["codex"]));
  expect(app.setSkillsToDeploy).toHaveBeenCalledWith(null);
  cleanup();

  invoke.mockClear();
  app.skillsToDeploy = ["old"];
  node = mount(<DeployInstalledDialog />);
  expect(writes()).toEqual([]); // checked, not written yet
  await press("install.addToAgents.apply");
  expect(writes()).toEqual([{ skillId: "old", tool: "codex" }]);
});

it("leaves out a remembered agent that is off now", () => {
  localStorage.setItem("skills-master.lastAgents", JSON.stringify(["kiro"]));
  node = mount(<DeployInstalledDialog />);
  expect(button("install.addToAgents.apply").disabled).toBe(true);
  expect(node.textContent).not.toContain("kiro");
  expect(node.textContent).toContain("install.addToAgents.description");
});

it("leaves out a remembered agent that already has the skill", () => {
  localStorage.setItem("skills-master.lastAgents", JSON.stringify(["codex"]));
  app.skillsToDeploy = ["there"];
  node = mount(<DeployInstalledDialog />);
  expect(button("install.addToAgents.apply").disabled).toBe(true);
  expect(node.textContent).toContain("install.addToAgents.description");
});

it("forgets skills that are gone instead of opening on a later refresh", () => {
  app.skillsToDeploy = ["deleted"];
  expect(mount(<DeployInstalledDialog />).textContent).toBe("");
  expect(app.setSkillsToDeploy).toHaveBeenCalledWith(null);
});

it("starts empty when stored value is unreadable", () => {
  localStorage.setItem("skills-master.lastAgents", "{");
  node = mount(<DeployInstalledDialog />);
  expect(button("install.addToAgents.apply").disabled).toBe(true);
});
