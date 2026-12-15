import { computePresetStatus, type PresetStatusMode } from "./presetStatus";
import type { ManagedSkill, Preset } from "./tauri";

export interface UndeployPair {
  skill: ManagedSkill;
  agentKey: string;
}

export interface ProtectedPair {
  skill: ManagedSkill;
  agentKey: string;
  protectingPresets: Preset[];
}

export interface PreservedSkillSummary {
  skill: ManagedSkill;
  presetNames: string[];
}

export interface PresetUndeployPlan {
  removable: UndeployPair[];
  protectedPairs: ProtectedPair[];
  preservedSkills: PreservedSkillSummary[];
}

/**
 * Plans which deployed `(skill, agentKey)` pairs can be safely undeployed when
 * deactivating `preset` across `agentKeys`. Any skill belonging to another
 * fully active Preset (`status === "active"` on `agentKeys`) is preserved so
 * overlapping Presets do not break one another on undeploy.
 */
export function planProtectedPresetUndeploy({
  preset,
  presets,
  managedSkills,
  agentKeys,
  existsInWorkspace,
  statusMode = "agent-pair",
}: {
  preset: Preset;
  presets: Preset[];
  managedSkills: ManagedSkill[];
  agentKeys: string[];
  existsInWorkspace: (skill: ManagedSkill, agentKey: string) => boolean;
  statusMode?: PresetStatusMode;
}): PresetUndeployPlan {
  const activeOtherPresets = presets.filter((other) => {
    if (other.id === preset.id) return false;
    return (
      computePresetStatus(other, managedSkills, agentKeys, existsInWorkspace, statusMode)
        .status === "active"
    );
  });

  const presetSkills = managedSkills.filter((skill) => skill.preset_ids.includes(preset.id));
  const removable: UndeployPair[] = [];
  const protectedPairs: ProtectedPair[] = [];
  const preservedBySkillId = new Map<string, { skill: ManagedSkill; presetNames: Set<string> }>();

  for (const skill of presetSkills) {
    const protectingPresets = activeOtherPresets.filter((other) =>
      skill.preset_ids.includes(other.id)
    );
    for (const agentKey of agentKeys) {
      if (!existsInWorkspace(skill, agentKey)) continue;
      if (protectingPresets.length > 0) {
        protectedPairs.push({ skill, agentKey, protectingPresets });
        const existing = preservedBySkillId.get(skill.id);
        if (existing) {
          for (const p of protectingPresets) existing.presetNames.add(p.name);
        } else {
          preservedBySkillId.set(skill.id, {
            skill,
            presetNames: new Set(protectingPresets.map((p) => p.name)),
          });
        }
      } else {
        removable.push({ skill, agentKey });
      }
    }
  }

  const preservedSkills: PreservedSkillSummary[] = Array.from(preservedBySkillId.values()).map(
    ({ skill, presetNames }) => ({
      skill,
      presetNames: Array.from(presetNames),
    })
  );

  return { removable, protectedPairs, preservedSkills };
}

export function formatProtectedSkillSummary(preservedSkills: PreservedSkillSummary[]): {
  skillsText: string;
  presetsText: string;
} {
  const skillNames = preservedSkills.map((item) => item.skill.name);
  const skillsText =
    skillNames.length <= 3
      ? skillNames.join(", ")
      : `${skillNames.slice(0, 3).join(", ")} (+${skillNames.length - 3})`;
  const presetNames = Array.from(
    new Set(preservedSkills.flatMap((item) => item.presetNames))
  );
  const presetsText = presetNames.join(", ");
  return { skillsText, presetsText };
}
