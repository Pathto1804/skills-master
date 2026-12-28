import type { GitSkillPreview } from "./tauri";

export type GitPreviewSelection = GitSkillPreview & { selected: boolean };

/**
 * The rows of the Git preview, all ticked. With `only` (skill directories
 * relative to the repository root) just those are, and they come first.
 */
export function previewSelections(
  skills: GitSkillPreview[],
  only?: string[]
): GitPreviewSelection[] {
  if (!only) return skills.map((skill) => ({ ...skill, selected: true }));
  const stripSkillsPrefix = (path: string) => path.replace(/^skills?\//, "");
  const wanted = new Set(only.map(stripSkillsPrefix));
  return skills
    .map((skill) => ({ ...skill, selected: wanted.has(stripSkillsPrefix(skill.rel_path)) }))
    .sort((a, b) => Number(b.selected) - Number(a.selected));
}
