import { describe, expect, it } from "vitest";
import { buildTagGroups, UNTAGGED_GROUP_KEY } from "./skillGroups";
import type { ManagedSkill } from "./tauri";

const skill = (id: string, tags: string[]): ManagedSkill => ({
  id,
  name: id,
  description: null,
  source_type: "git",
  source_ref: null,
  source_ref_resolved: null,
  source_subpath: null,
  source_branch: null,
  source_revision: null,
  remote_revision: null,
  update_status: "local_only",
  last_checked_at: null,
  last_check_error: null,
  central_path: `/fixture/${id}`,
  enabled: true,
  created_at: 0,
  updated_at: 0,
  status: "ok",
  targets: [],
  preset_ids: [],
  tags,
  note: "",
});

describe("buildTagGroups", () => {
  it("places multi-tag skills in each matching tag group and untagged last", () => {
    const groups = buildTagGroups([
      skill("s1", ["react", "frontend"]),
      skill("s2", ["frontend"]),
      skill("s3", []),
      skill("s4", ["backend", "react", "react"]),
    ]);

    expect(groups.map((g) => g.key)).toEqual([
      "tag:frontend",
      "tag:react",
      "tag:backend",
      UNTAGGED_GROUP_KEY,
    ]);
    expect(groups[0].skills.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(groups[1].skills.map((s) => s.id)).toEqual(["s1", "s4"]);
    expect(groups[2].skills.map((s) => s.id)).toEqual(["s4"]);
    expect(groups[3].label).toBeNull();
    expect(groups[3].skills.map((s) => s.id)).toEqual(["s3"]);
  });
});
