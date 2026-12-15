import type { ManagedSkill } from "./tauri";
import type { SkillSourceGroup } from "./skillSource";

export type SkillGroupKind = "source" | "tag";

export interface SkillGroup {
  key: string;
  kind: SkillGroupKind;
  /** Group display label, or `null` when unknown/untagged (resolved with i18n at render time). */
  label: string | null;
  count: number;
  skills: ManagedSkill[];
}

export const UNTAGGED_GROUP_KEY = "untagged";

export function sourceGroupsToSkillGroups(groups: SkillSourceGroup[]): SkillGroup[] {
  return groups.map((group) => ({
    key: group.key,
    kind: "source",
    label: group.label,
    count: group.count,
    skills: group.skills,
  }));
}

/**
 * Group skills by tag.
 *
 * - A skill carrying multiple tags appears in each corresponding tag group.
 * - Input order is preserved inside each group.
 * - Tag groups are ordered largest to smallest, then alphabetically by tag name;
 *   skills with no tags land in the `untagged` group placed last.
 */
export function buildTagGroups(skills: ManagedSkill[]): SkillGroup[] {
  const byTag = new Map<string, ManagedSkill[]>();
  const untagged: ManagedSkill[] = [];

  for (const skill of skills) {
    const uniqueTags = Array.from(
      new Set(skill.tags.map((t) => t.trim()).filter(Boolean))
    );
    if (uniqueTags.length === 0) {
      untagged.push(skill);
      continue;
    }
    for (const tag of uniqueTags) {
      const bucket = byTag.get(tag);
      if (bucket) {
        bucket.push(skill);
      } else {
        byTag.set(tag, [skill]);
      }
    }
  }

  const taggedGroups: SkillGroup[] = Array.from(byTag.entries())
    .map(([tag, groupSkills]) => ({
      key: `tag:${tag}`,
      kind: "tag" as const,
      label: tag,
      count: groupSkills.length,
      skills: groupSkills,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return (a.label ?? "").localeCompare(b.label ?? "");
    });

  if (untagged.length > 0) {
    taggedGroups.push({
      key: UNTAGGED_GROUP_KEY,
      kind: "tag",
      label: null,
      count: untagged.length,
      skills: untagged,
    });
  }

  return taggedGroups;
}
