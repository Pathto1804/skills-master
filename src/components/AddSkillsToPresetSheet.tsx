import type { ManagedSkill, Preset } from "../lib/tauri";
import { AddSkillsSheet } from "./AddSkillsSheet";

interface Props {
  open: boolean;
  onClose: () => void;
  preset: Preset;
  managedSkills: ManagedSkill[];
  presets?: Preset[];
  onAdded: () => Promise<void> | void;
}

/**
 * Side drawer for batch-curating skills into a Preset.
 * Reuses AddSkillsSheet filtering, source grouping, and Shift-range selection
 * while strictly performing pure curation (never deploying to disk).
 */
export function AddSkillsToPresetSheet({
  open,
  onClose,
  preset,
  managedSkills,
  presets,
  onAdded,
}: Props) {
  return (
    <AddSkillsSheet
      open={open}
      onClose={onClose}
      target={{ kind: "preset", preset }}
      managedSkills={managedSkills}
      presets={presets}
      onInstalled={onAdded}
    />
  );
}
