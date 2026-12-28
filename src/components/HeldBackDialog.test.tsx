// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import { HeldBackDialog } from "./HeldBackDialog";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

it("lists every held-back skill, triggers update, and respects covered on Escape", () => {
  const onUpdate = vi.fn();
  const onClose = vi.fn();
  const skills = [
    { id: "s1", name: "Alpha" },
    { id: "s2", name: "Beta" },
  ];
  const node = mount(
    <HeldBackDialog skills={skills} updatingId={null} covered={false} onUpdate={onUpdate} onClose={onClose} />
  );
  expect(node.textContent).toContain("Alpha");
  expect(node.textContent).toContain("Beta");

  const updateBtns = [...node.querySelectorAll("button")].filter((b) =>
    b.textContent?.includes("mySkills.heldBack.update")
  );
  act(() => updateBtns[1].click());
  expect(onUpdate).toHaveBeenCalledWith("s2");

  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledTimes(1);

  mount(
    <HeldBackDialog skills={skills} updatingId={null} covered={true} onUpdate={onUpdate} onClose={onClose} />
  );
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});
