// @vitest-environment jsdom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PresetPicker,
  UNASSIGNED_PRESET_FILTER,
  type PresetFilterCandidate,
} from "./PresetPicker";
import { cleanup, mount, pills } from "../test-utils/mount";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

const candidates: PresetFilterCandidate[] = [
  { id: "p1", name: "Web Dev", count: 5 },
  { id: "p2", name: "Agents", count: 2 },
];

function render(props: Partial<Parameters<typeof PresetPicker>[0]> = {}) {
  const container = mount(
    <PresetPicker
      candidates={candidates}
      selected={new Set()}
      onChange={() => {}}
      {...props}
    />
  );
  const buttons = () => pills(container);
  const trigger = () => buttons()[0];
  const rows = () => buttons().slice(1);
  return { container, buttons, trigger, rows };
}

describe("PresetPicker", () => {
  it("disables trigger when no candidates exist and counts selected presets", () => {
    expect(render({ candidates: [] }).trigger().disabled).toBe(true);
    expect(render({ selected: new Set(["p1"]) }).trigger().textContent).toContain("(1)");
  });

  it("supports multi-select toggle, clear action, and Escape close", () => {
    const onChange = vi.fn();
    const picker = render({ selected: new Set(["p1"]), onChange });
    act(() => picker.trigger().click());
    // Clear row + 2 preset rows
    expect(picker.rows()).toHaveLength(3);
    expect(picker.rows()[0].textContent).toBe("addFromLibrary.presetPicker.clear");

    act(() => picker.rows()[2].click());
    expect(onChange).toHaveBeenCalledWith(new Set(["p1", "p2"]));

    act(() => picker.rows()[0].click());
    expect(onChange).toHaveBeenCalledWith(new Set());

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(picker.buttons()).toHaveLength(1);
  });

  it("supports the Unassigned option alongside presets", () => {
    const onChange = vi.fn();
    const picker = render({ unassignedCount: 3, onChange });
    act(() => picker.trigger().click());

    const unassignedBtn = picker.rows().find((b) =>
      b.textContent?.includes("addFromLibrary.presetPicker.unassigned")
    )!;
    expect(unassignedBtn).toBeDefined();
    expect(unassignedBtn.textContent).toContain("3");

    act(() => unassignedBtn.click());
    expect(onChange).toHaveBeenCalledWith(new Set([UNASSIGNED_PRESET_FILTER]));
  });
});
