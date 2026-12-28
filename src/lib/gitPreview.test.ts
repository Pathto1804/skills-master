import { expect, it } from "vitest";
import type { GitSkillPreview, ManagedSkill } from "./tauri";
import { installedRepos, previewSelections, stripGitCredentials } from "./gitPreview";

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

const from = (
  source_ref_resolved: string | null,
  source_subpath: string | null,
  source_branch: string | null = null
) =>
  ({
    source_type: "git",
    source_ref: source_ref_resolved,
    source_ref_resolved,
    source_subpath,
    source_branch,
  }) as ManagedSkill;

it("lists each installed repository once without credentials and prefers default branch", () => {
  const repos = installedRepos([
    from("https://me:secret@git.example.com/o/private.git", "skills/a"),
    from("https://github.com/o/r.git", "skills/a", "dev"),
    from("git@github.com:O/R.git", "skills/b"),
    { ...from("/tmp/local", null), source_type: "local" },
  ]);
  expect(repos.map((repo) => repo.label)).toEqual(["o/r", "git.example.com/o/private"]);
  expect(repos[0].url).toBe("git@github.com:O/R.git");
  expect(repos[0].installed).toEqual(["skills/a", "skills/b"]);
});

it("keeps GitHub branch URLs and skips non-GitHub branch repos that cannot encode branch", () => {
  expect(installedRepos([from("https://github.com/o/r.git", "a", "dev")])[0].url).toBe(
    "https://github.com/o/r/tree/dev"
  );
  expect(installedRepos([from("https://gitlab.com/o/r.git", "a", "dev")])).toEqual([]);
});

it("strips embedded credentials from scheme-based Git URLs", () => {
  expect(stripGitCredentials("https://me:secret@git.example.com/o/private.git")).toBe(
    "https://git.example.com/o/private.git"
  );
  expect(stripGitCredentials("https://token@github.com/o/r.git")).toBe(
    "https://github.com/o/r.git"
  );
  expect(stripGitCredentials("git@github.com:o/r.git")).toBe("git@github.com:o/r.git");
});
