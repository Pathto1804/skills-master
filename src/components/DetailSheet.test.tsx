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
