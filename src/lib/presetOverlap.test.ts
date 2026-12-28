import { describe, expect, it } from "vitest";
import { planProtectedPresetUndeploy } from "./presetOverlap";
import type { ManagedSkill, Preset } from "./tauri";

function makePreset(id: string, name = id): Preset {
  return {
    id,
    name,
    description: null,
    icon: null,
    sort_order: 0,
    skill_count: 0,
    created_at: 0,
    updated_at: 0,
  };
}

function makeSkill(id: string, presetIds: string[]): ManagedSkill {
  return {
    id,
    name: id,
    description: null,
    source_type: "local",
    source_ref: null,
    source_ref_resolved: null,
    source_subpath: null,
    source_branch: null,
    source_revision: null,
    remote_revision: null,
    update_status: "local_only",
    last_checked_at: null,
    last_check_error: null,
    central_path: `/central/${id}`,
    enabled: true,
    created_at: 0,
    updated_at: 0,
    status: "ok",
    targets: [],
    preset_ids: presetIds,
    tags: [],
    note: "",
  };
}

describe("planProtectedPresetUndeploy", () => {
  const agentKeys = ["codex", "claude_code"];

  it("removes all pairs when there is no overlap with other active presets", () => {
    const presetA = makePreset("a", "Preset A");
    const presetB = makePreset("b", "Preset B");
    const skills = [makeSkill("git-commit", ["a"]), makeSkill("ui", ["b"])];

    const plan = planProtectedPresetUndeploy({
      preset: presetA,
      presets: [presetA, presetB],
      managedSkills: skills,
      agentKeys,
      existsInWorkspace: () => true,
    });

    expect(plan.removable.map((p) => `${p.skill.id}:${p.agentKey}`)).toEqual([
      "git-commit:codex",
      "git-commit:claude_code",
    ]);
    expect(plan.protectedPairs).toEqual([]);
    expect(plan.preservedSkills).toEqual([]);
  });

  it("preserves shared skills held by another fully active preset", () => {
    const presetA = makePreset("a", "Preset A");
    const presetB = makePreset("b", "Preset B");
    const skills = [
      makeSkill("git-commit", ["a"]),
      makeSkill("tdd", ["a", "b"]),
      makeSkill("ui", ["b"]),
    ];

    const plan = planProtectedPresetUndeploy({
      preset: presetA,
      presets: [presetA, presetB],
      managedSkills: skills,
      agentKeys,
      existsInWorkspace: () => true,
    });

    expect(plan.removable.map((p) => `${p.skill.id}:${p.agentKey}`)).toEqual([
      "git-commit:codex",
      "git-commit:claude_code",
    ]);
    expect(plan.protectedPairs.map((p) => `${p.skill.id}:${p.agentKey}`)).toEqual([
      "tdd:codex",
      "tdd:claude_code",
    ]);
    expect(plan.preservedSkills.map((s) => ({ id: s.skill.id, presets: s.presetNames }))).toEqual([
      { id: "tdd", presets: ["Preset B"] },
    ]);
  });

  it("collects all protecting preset names when multiple active presets share a skill", () => {
    const presetA = makePreset("a", "Preset A");
    const presetB = makePreset("b", "Preset B");
    const presetC = makePreset("c", "Preset C");
    const skills = [makeSkill("tdd", ["a", "b", "c"])];

    const plan = planProtectedPresetUndeploy({
      preset: presetA,
      presets: [presetA, presetB, presetC],
      managedSkills: skills,
      agentKeys: ["codex"],
      existsInWorkspace: () => true,
    });

    expect(plan.removable).toEqual([]);
    expect(plan.preservedSkills).toEqual([
      { skill: skills[0], presetNames: ["Preset B", "Preset C"] },
    ]);
  });

  it("does not protect shared skills when the overlapping preset is only partial", () => {
    const presetA = makePreset("a", "Preset A");
    const presetB = makePreset("b", "Preset B");
    const skills = [
      makeSkill("git-commit", ["a"]),
      makeSkill("tdd", ["a", "b"]),
      makeSkill("ui", ["b"]),
    ];
    // `ui` is only deployed to codex, so Preset B is partial (not active).
    const deployed = new Set([
      "git-commit:codex",
      "git-commit:claude_code",
      "tdd:codex",
      "tdd:claude_code",
      "ui:codex",
    ]);

    const plan = planProtectedPresetUndeploy({
      preset: presetA,
      presets: [presetA, presetB],
      managedSkills: skills,
      agentKeys,
      existsInWorkspace: (skill, agentKey) => deployed.has(`${skill.id}:${agentKey}`),
    });

    expect(plan.removable).toHaveLength(4);
    expect(plan.preservedSkills).toEqual([]);
  });

  it("returns an empty removable set when all skills are protected by active presets", () => {
    const presetA = makePreset("a", "Preset A");
    const presetB = makePreset("b", "Preset B");
    const skills = [makeSkill("tdd", ["a", "b"]), makeSkill("ui", ["b"])];

    const plan = planProtectedPresetUndeploy({
      preset: presetA,
      presets: [presetA, presetB],
      managedSkills: skills,
      agentKeys: ["codex"],
      existsInWorkspace: () => true,
    });

    expect(plan.removable).toEqual([]);
    expect(plan.protectedPairs).toHaveLength(1);
    expect(plan.preservedSkills).toHaveLength(1);
  });
});
