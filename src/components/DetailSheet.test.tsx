// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DetailSheet } from "./DetailSheet";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("DetailSheet fullWidth", () => {
  it("keeps max-w-[760px] by default and removes it when fullWidth is true", async () => {
    await act(async () =>
      root.render(
        <DetailSheet open title="Demo" aside={<div>Aside</div>} onClose={() => {}}>
          <div data-testid="sheet-body">Body</div>
        </DetailSheet>
      )
    );
    const bodyParent = document.body.querySelector("[data-testid=sheet-body]")?.parentElement;
    expect(bodyParent?.className).toContain("max-w-[760px]");

    await act(async () =>
      root.render(
        <DetailSheet open title="Demo" fullWidth onClose={() => {}}>
          <div data-testid="sheet-body">Body</div>
        </DetailSheet>
      )
    );
    const fullBodyParent = document.body.querySelector("[data-testid=sheet-body]")?.parentElement;
    expect(fullBodyParent?.className).not.toContain("max-w-[760px]");
    expect(fullBodyParent?.className).toContain("flex-1");
  });
});

describe("DetailSheet compactHeader and flushBody", () => {
  it("renders a 48px compact workbar and removes body padding when flush", async () => {
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        <DetailSheet
          open
          title="Demo"
          fullWidth
          flushBody
          compactHeader={<span>Workbar</span>}
          onClose={onClose}
        >
          <div data-testid="sheet-body">Body</div>
        </DetailSheet>
      )
    );
    const header = document.body.querySelector("header")!;
    expect(header.className).toContain("h-12");
    expect(header.textContent).toContain("Workbar");
    const outer = document.body.querySelector("[data-testid=sheet-body]")?.parentElement?.parentElement;
    expect(outer?.className).not.toContain("px-6");
    const close = document.body.querySelector<HTMLButtonElement>("[data-testid=detail-sheet-close]")!;
    expect(close).not.toBeNull();
    await act(async () => close.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the compact close button disabled while locked", async () => {
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        <DetailSheet
          open
          title="Demo"
          compactHeader={<span>Workbar</span>}
          closeDisabled
          onClose={onClose}
        >
          <div>Body</div>
        </DetailSheet>
      )
    );
    const close = document.body.querySelector<HTMLButtonElement>("[data-testid=detail-sheet-close]")!;
    expect(close.disabled).toBe(true);
    await act(async () => close.click());
    expect(onClose).not.toHaveBeenCalled();
  });
});
