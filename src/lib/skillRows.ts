import type { ManagedSkill } from "./tauri";
import type { SkillGroup } from "./skillGroups";
import type { SkillSourceGroup } from "./skillSource";

export type AnySkillGroup = SkillGroup | SkillSourceGroup;

/**
 * One row of My Skills: a group header, or a skill. Both views share the same
 * row list so grouping and the ungrouped list render through one path.
 */
export type SkillListRow =
  | {
      kind: "group";
      group: SkillGroup;
      expanded: boolean;
      /** False while a search forces every group open: the header then has nothing to toggle. */
      collapsible: boolean;
    }
  | {
      kind: "skill";
      skill: ManagedSkill;
      /** Unique across groups so multi-tag skills in multiple groups keep distinct React keys. */
      rowKey: string;
    };

interface BuildSkillRowsOptions {
  /** Null when grouping is off, in which case the filtered skills are the rows. */
  groups: AnySkillGroup[] | null;
  /** The filtered skills, used only when grouping is off. */
  skills: ManagedSkill[];
  /** Explicit open/closed choice per group key; absent means "no choice made yet". */
  openByGroup?: Record<string, boolean>;
  /** Legacy alias for `openByGroup`. */
  openBySource?: Record<string, boolean>;
  /** A search forces every group open, so a match can never hide inside one. */
  searching: boolean;
}

function toSkillGroup(group: AnySkillGroup): SkillGroup {
  if (group.kind === "source" || group.kind === "tag") {
    return group;
  }
  return {
    key: group.key,
    kind: "source",
    label: group.label,
    count: group.count,
    skills: group.skills,
  };
}

export function buildSkillRows({
  groups,
  skills,
  openByGroup,
  openBySource,
  searching,
}: BuildSkillRowsOptions): SkillListRow[] {
  if (!groups) {
    return skills.map((skill) => ({ kind: "skill", skill, rowKey: skill.id }));
  }

  const openMap = openByGroup ?? openBySource ?? {};
  const rows: SkillListRow[] = [];
  for (const rawGroup of groups) {
    const group = toSkillGroup(rawGroup);
    // Every group gets a header, including one that holds a single skill, so
    // the grouped view reads the same way whatever the group's size. A group of
    // one starts open, because collapsing it by default would hide the only
    // skill it holds without saving a row.
    const expanded = searching || (openMap[group.key] ?? group.skills.length === 1);
    rows.push({ kind: "group", group, expanded, collapsible: !searching });
    if (expanded) {
      for (const skill of group.skills) {
        rows.push({
          kind: "skill",
          skill,
          rowKey: `${group.key}:${skill.id}`,
        });
      }
    }
  }
  return rows;
}

/** Unique ids of the skills that actually have a row on screen. */
export function renderedSkillIds(rows: SkillListRow[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const row of rows) {
    if (row.kind === "skill" && !seen.has(row.skill.id)) {
      seen.add(row.skill.id);
      ids.push(row.skill.id);
    }
  }
  return ids;
}
