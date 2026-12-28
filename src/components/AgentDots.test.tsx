// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import { AgentDots } from "./AgentDots";
import type { AgentDot } from "../lib/agentDots";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

afterEach(cleanup);

const agents = (deployed: string[], all = ["a", "b", "c", "d"]): AgentDot[] =>
  all.map((key) => ({ key, displayName: key.toUpperCase(), deployed: deployed.includes(key) }));
const icons = (node: HTMLElement) =>
  [...node.querySelectorAll<HTMLElement>("span[title]")].map((icon) => icon.title);
const trigger = (node: HTMLElement) =>
  node.querySelector<HTMLButtonElement>('[aria-label="agentDots.choose"]')!;
const switches = (node: HTMLElement) => [...node.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
const click = (element: HTMLElement) => act(() => element.click());

it("shows only the agents that have the skill, however late they are listed", () => {
  expect(icons(mount(<AgentDots agents={agents(["d"])} limit={2} onToggle={vi.fn()} />))).toEqual(["D"]);
});

it("counts and names the agents that do not fit", () => {
  const node = mount(<AgentDots agents={agents(["a", "b", "c", "d"])} limit={2} onToggle={vi.fn()} />);
  expect(icons(node)).toEqual(["A", "B"]);
  expect(trigger(node).textContent).toBe("+2");
  expect(trigger(node).title).toBe("C, D");
});

it("says what the button is for while no agent has the skill", () => {
  expect(trigger(mount(<AgentDots agents={agents([])} onToggle={vi.fn()} />)).textContent).toBe("agentDots.add");
});

it("marks unavailable agents with an amber ring and tooltip suffix", () => {
  const node = mount(
    <AgentDots
      agents={[{ key: "gone", displayName: "Gone", deployed: true, unavailable: true }]}
      onToggle={vi.fn()}
    />
  );
  const badge = node.querySelector<HTMLElement>("span[title]")!;
  expect(badge.title).toBe("Gone · common.agentUnavailable");
  expect(badge.className).toContain("ring-amber-500/60");
});

it("switches several agents without closing or opening the card", () => {
  const onToggle = vi.fn();
  const onCard = vi.fn();
  const node = mount(<div onClick={onCard}><AgentDots agents={agents(["a"])} limit={1} onToggle={onToggle} /></div>);
  click(trigger(node));
  expect(switches(node).map((s) => s.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false"]);
  click(switches(node)[0]);
  click(switches(node)[2]);
  expect(onToggle.mock.calls).toEqual([["a", false], ["c", true]]);
  expect(switches(node)).toHaveLength(4);
  expect(onCard).not.toHaveBeenCalled();
});

it("closes on Escape and on a click outside, and keeps both from a dialog on top", () => {
  const behind = vi.fn();
  window.addEventListener("keydown", behind);
  const onOpenChange = vi.fn();
  const ui = (covered: boolean) => (
    <AgentDots agents={agents(["a"])} onToggle={vi.fn()} covered={covered} onOpenChange={onOpenChange} />
  );
  const escape = () => act(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  const press = () => act(() => {
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });

  const node = mount(ui(false));
  click(trigger(node));
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  escape();
  expect(switches(node)).toHaveLength(0);
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  expect(behind).not.toHaveBeenCalled();

  click(trigger(node));
  press();
  expect(switches(node)).toHaveLength(0);

  click(trigger(node));
  mount(ui(true));
  escape();
  press();
  expect(switches(node)).toHaveLength(4);
  expect(behind).toHaveBeenCalledOnce();
  window.removeEventListener("keydown", behind);
});

it("is not there without any agent", () => {
  expect(mount(<AgentDots agents={[]} onToggle={vi.fn()} />).innerHTML).toBe("");
});

it("reports closing only for a menu that was open", () => {
  const closed = vi.fn();
  const opened = vi.fn();
  const node = mount(
    <>
      <AgentDots agents={agents(["a"])} onToggle={vi.fn()} onOpenChange={closed} />
      <AgentDots agents={agents(["b"])} onToggle={vi.fn()} onOpenChange={opened} />
    </>
  );
  click(node.querySelectorAll<HTMLButtonElement>('[aria-label="agentDots.choose"]')[1]);
  expect(opened).toHaveBeenLastCalledWith(true);
  expect(closed).not.toHaveBeenCalled();
  cleanup();
  expect(opened).toHaveBeenLastCalledWith(false);
  expect(closed).not.toHaveBeenCalled();
});
