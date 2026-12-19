// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillSourceDiffEntry } from "../lib/tauri";
import { SkillSourceDiffViewer } from "./SkillSourceDiffViewer";
import { DocumentDiffViewer } from "./DocumentDiffViewer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key}${JSON.stringify(opts)}` : key),
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function textEntry(path: string, before = "a\n", after = "b\n"): SkillSourceDiffEntry {
  return {
    relative_path: path,
    status: "modified",
    content_kind: "text",
    original_text: before,
    updated_text: after,
    executable_before: false,
    executable_after: false,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const diffViewers = () => container.querySelectorAll('[data-testid="document-diff-viewer"]').length;
const headerButtons = () => Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"));
const layoutButton = (key: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
    button.textContent?.includes(key)
  )!;

describe("SkillSourceDiffViewer", () => {
  it("shows a short list open, as before", () => {
    act(() => root.render(<SkillSourceDiffViewer entries={[textEntry("a.md"), textEntry("b.md")]} />));
    expect(diffViewers()).toBe(2);
    expect(headerButtons()).toHaveLength(0);
  });

  it("reports the changed file count and switches layouts", () => {
    act(() => root.render(<SkillSourceDiffViewer entries={[textEntry("a.md")]} />));
    expect(container.textContent).toContain('mySkills.sourceDiff.changedFiles{"count":1}');
    const split = layoutButton("mySkills.localDiff.split");
    const unified = layoutButton("mySkills.localDiff.unified");
    expect(split.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".cm-mergeView")).not.toBeNull();

    act(() => unified.click());
    expect(unified.getAttribute("aria-pressed")).toBe("true");
    expect(split.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector(".cm-mergeView")).toBeNull();
  });

  // #658: a long list renders no diff until a file is opened, and only one
  // file's diff at a time.
  it("starts a long list collapsed and opens one file at a time", () => {
    const entries = Array.from({ length: 200 }, (_, i) => textEntry(`f${i}.md`));
    act(() => root.render(<SkillSourceDiffViewer entries={entries} />));
    expect(diffViewers()).toBe(0);
    expect(container.textContent).toContain("mySkills.sourceDiff.collapsedHint");

    act(() => headerButtons()[3].click());
    expect(diffViewers()).toBe(1);
    expect(headerButtons()[3].getAttribute("aria-expanded")).toBe("true");

    act(() => headerButtons()[7].click());
    expect(diffViewers()).toBe(1);
    expect(headerButtons()[3].getAttribute("aria-expanded")).toBe("false");

    act(() => headerButtons()[7].click());
    expect(diffViewers()).toBe(0);
  });

  it("collapses a short list whose diff is over the budget", () => {
    const huge = "x\n".repeat(5000);
    act(() => root.render(<SkillSourceDiffViewer entries={[textEntry("big.md", "", huge)]} />));
    expect(headerButtons()).toHaveLength(1);
  });

  it("says when the list stops before every changed file", () => {
    const entries = Array.from({ length: 4 }, (_, i) => textEntry(`f${i}.md`));
    act(() => root.render(<SkillSourceDiffViewer entries={entries} truncated />));
    expect(container.textContent).toContain('mySkills.sourceDiff.truncated{"count":4}');
  });

  it("renders split column labels and skips its own toolbar when layout is controlled", () => {
    act(() => root.render(<SkillSourceDiffViewer entries={[textEntry("a.md")]} layout="split" />));
    expect(container.textContent).not.toContain("mySkills.sourceDiff.changedFiles");
    expect(container.querySelectorAll("button[aria-pressed]")).toHaveLength(0);
    expect(container.querySelector('[data-testid="diff-split-header"]')?.textContent).toContain(
      "mySkills.sourceDiff.localLabel"
    );
    expect(container.querySelector('[data-testid="diff-split-header"]')?.textContent).toContain(
      "mySkills.sourceDiff.upstreamLabel"
    );
    expect(container.querySelector(".cm-mergeView")).not.toBeNull();

    act(() => root.render(<SkillSourceDiffViewer entries={[textEntry("a.md")]} layout="unified" />));
    expect(container.querySelector('[data-testid="diff-split-header"]')).toBeNull();
    expect(container.querySelector(".cm-mergeView")).toBeNull();
  });

  it("offers a direct edit button without nesting it inside the collapse toggle", () => {
    const onEditFile = vi.fn();
    const entries = [
      textEntry("a.md"),
      { ...textEntry("gone.md"), status: "removed" as const },
      textEntry("b.md"),
      textEntry("c.md"),
    ];
    act(() => root.render(<SkillSourceDiffViewer entries={entries} onEditFile={onEditFile} />));

    const editButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
      (button) => button.textContent?.includes("mySkills.editor.edit")
    );
    expect(editButtons).toHaveLength(3);

    const toggles = headerButtons();
    expect(toggles).toHaveLength(4);
    for (const toggle of toggles) {
      expect(toggle.querySelector("button")).toBeNull();
    }

    act(() => editButtons[0].click());
    expect(onEditFile).toHaveBeenCalledWith("a.md");
  });
});

describe("DocumentDiffViewer", () => {
  it("summarizes a pair too large to compare instead of computing it", () => {
    const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join("\n");
    act(() => root.render(<DocumentDiffViewer original={lines(1200, "a")} updated={lines(1200, "b")} />));
    expect(container.textContent).toContain("common.diffTooLarge");
    expect(diffViewers()).toBe(0);
  });

  it("renders a pair within the budget in the CodeMirror diff view", () => {
    act(() => root.render(<DocumentDiffViewer original={"same\nold\n"} updated={"same\nnew\n"} />));
    expect(diffViewers()).toBe(1);
    expect(container.querySelector(".cm-editor")).not.toBeNull();
  });

  it("shows an empty state when nothing changed", () => {
    act(() => root.render(<DocumentDiffViewer original={"same\n"} updated={"same\n"} />));
    expect(diffViewers()).toBe(0);
    expect(container.textContent).toContain("No content changes");
  });

  it("offers a compact layout switch when layout is uncontrolled", () => {
    act(() => root.render(<DocumentDiffViewer original={"same\nold\n"} updated={"same\nnew\n"} />));
    const split = layoutButton("mySkills.localDiff.split");
    const unified = layoutButton("mySkills.localDiff.unified");
    expect(split.getAttribute("aria-pressed")).toBe("true");

    act(() => unified.click());
    expect(unified.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".cm-mergeView")).toBeNull();

    act(() => split.click());
    expect(split.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".cm-mergeView")).not.toBeNull();
  });

  it("shows the 28px split header only in split layout", () => {
    act(() => root.render(
      <DocumentDiffViewer
        original={"same\nold\n"}
        updated={"same\nnew\n"}
        layout="split"
        leftLabel="Left side"
        rightLabel="Right side"
      />
    ));
    const header = container.querySelector('[data-testid="diff-split-header"]');
    expect(header?.textContent).toContain("Left side");
    expect(header?.textContent).toContain("Right side");
    expect(header?.className).toContain("h-7");

    act(() => root.render(
      <DocumentDiffViewer
        original={"same\nold\n"}
        updated={"same\nnew\n"}
        layout="unified"
        leftLabel="Left side"
        rightLabel="Right side"
      />
    ));
    expect(container.querySelector('[data-testid="diff-split-header"]')).toBeNull();
  });
});
