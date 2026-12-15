// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import { useSkillViewMode } from "./useSkillViewMode";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
}

function Harness() {
  const [viewMode, setViewMode, groupBy, setGroupBy] = useSkillViewMode();
  return (
    <div data-view={viewMode} data-group={groupBy}>
      <button type="button" onClick={() => setViewMode("list")}>list</button>
      <button type="button" onClick={() => setGroupBy("tag")}>tag</button>
      <button type="button" onClick={() => setGroupBy("source")}>source</button>
      <button type="button" onClick={() => setGroupBy("none")}>none</button>
    </div>
  );
}

beforeEach(() => {
  if (typeof globalThis.localStorage === "undefined") {
    vi.stubGlobal("localStorage", createMemoryStorage());
  }
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useSkillViewMode", () => {
  it("migrates legacy bare strings and groupBySource: true cleanly", () => {
    localStorage.setItem("skills-master.skillViewMode", "list");
    let node = mount(<Harness />);
    let state = node.querySelector("[data-view]")!;
    expect(state.getAttribute("data-view")).toBe("list");
    expect(state.getAttribute("data-group")).toBe("none");

    cleanup();
    localStorage.setItem(
      "skills-master.skillViewMode",
      JSON.stringify({ viewMode: "grid", groupBySource: true })
    );
    node = mount(<Harness />);
    state = node.querySelector("[data-view]")!;
    expect(state.getAttribute("data-view")).toBe("grid");
    expect(state.getAttribute("data-group")).toBe("source");
  });

  it("persists three-state groupBy (none | source | tag)", () => {
    const node = mount(<Harness />);
    const state = () => node.querySelector("[data-view]")!;
    const btn = (label: string) =>
      Array.from(node.querySelectorAll("button")).find((b) => b.textContent === label)!;

    expect(state().getAttribute("data-group")).toBe("none");

    act(() => btn("tag").click());
    expect(state().getAttribute("data-group")).toBe("tag");
    expect(JSON.parse(localStorage.getItem("skills-master.skillViewMode")!)).toEqual({
      viewMode: "grid",
      groupBy: "tag",
    });

    act(() => btn("source").click());
    expect(state().getAttribute("data-group")).toBe("source");

    act(() => btn("none").click());
    expect(state().getAttribute("data-group")).toBe("none");
  });
});
