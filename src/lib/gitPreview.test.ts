import { expect, it } from "vitest";
import type { GitSkillPreview } from "./tauri";
import { previewSelections } from "./gitPreview";

const skill = (rel_path: string): GitSkillPreview => ({
  rel_path,
  name: rel_path.split("/").pop() ?? rel_path,
  description: null,
  already_installed: false,
});

it("ticks every skill when no filter is passed", () => {
  const rows = previewSelections([skill("a"), skill("b")]);
  expect(rows.map((r) => [r.rel_path, r.selected])).toEqual([
    ["a", true],
    ["b", true],
  ]);
});

it("ticks only matching paths (ignoring leading skills/ or skill/) and sorts them first", () => {
  const rows = previewSelections(
    [skill("a"), skill("more/c"), skill("b"), skill("d")],
    ["skills/more/c", "skill/d"]
  );
  expect(rows.map((r) => [r.rel_path, r.selected])).toEqual([
    ["more/c", true],
    ["d", true],
    ["a", false],
    ["b", false],
  ]);
});

it("strips leading skills/ only from the filter list, keeping exact rel_path matching", () => {
  const both = [skill("foo"), skill("skills/foo")];
  expect(previewSelections(both, ["skills/foo"]).map((r) => [r.rel_path, r.selected])).toEqual([
    ["foo", true],
    ["skills/foo", false],
  ]);
  expect(previewSelections(both, ["skills/skills/foo"]).map((r) => [r.rel_path, r.selected])).toEqual([
    ["skills/foo", true],
    ["foo", false],
  ]);
});
