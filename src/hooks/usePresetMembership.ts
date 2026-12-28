import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { computePresetStatus, type PresetStatusMode } from "../lib/presetStatus";
import { formatProtectedSkillSummary, planProtectedPresetUndeploy } from "../lib/presetOverlap";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { getErrorMessage } from "../lib/error";

export interface PresetMembershipOptions {
  presets: Preset[];
  managedSkills: ManagedSkill[];
  agentKeys: string[];
  existsInWorkspace: (skill: ManagedSkill, agentKey: string) => boolean;
  onAddSkill: (skill: ManagedSkill, agentKey: string) => Promise<void>;
  onRemoveSkill: (skill: ManagedSkill, agentKey: string) => Promise<void>;
  onComplete: () => Promise<void>;
  /** Asked before a preset's copies are removed; resolving false cancels. */
  confirmRemove?: (pairs: { skill: ManagedSkill; agentKey: string }[]) => Promise<boolean>;
  /** Whether the status badge counts logical skills (default) or agent copies. */
  statusMode?: PresetStatusMode;
}

export function usePresetMembership({
  presets,
  managedSkills,
  agentKeys,
  existsInWorkspace,
  onAddSkill,
  onRemoveSkill,
  onComplete,
  confirmRemove,
  statusMode = "logical-skill",
}: PresetMembershipOptions) {
  const { t } = useTranslation();
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const statuses = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computePresetStatus>>();
    for (const preset of presets) {
      map.set(
        preset.id,
        computePresetStatus(preset, managedSkills, agentKeys, existsInWorkspace, statusMode)
      );
    }
    return map;
  }, [presets, managedSkills, agentKeys, existsInWorkspace, statusMode]);

  const visiblePresets = useMemo(
    () => presets.filter((p) => statuses.get(p.id)?.status !== "empty"),
    [presets, statuses]
  );

  const addPreset = useCallback(async (preset: Preset) => {
    setLoadingKey(`${preset.id}-add`);
    try {
      const presetSkills = managedSkills.filter((s) => s.preset_ids.includes(preset.id));
      let added = 0, skipped = 0, failed = 0;
      const failures: string[] = [];
      for (const skill of presetSkills) {
        for (const agentKey of agentKeys) {
          if (existsInWorkspace(skill, agentKey)) { skipped++; continue; }
          try { await onAddSkill(skill, agentKey); added++; }
          catch (e) { failed++; failures.push(getErrorMessage(e, t("common.error"))); }
        }
      }
      if (added > 0) {
        toast.success(t("presetActions.addedToast", { added, skipped }));
      } else if (failed === 0) {
        toast.info(t("presetActions.nothingToAdd"));
      }
      if (failed > 0) {
        toast.error(
          [t("presetActions.partialFailedToast", { count: failed }), failures[0]]
            .filter(Boolean)
            .join(" — "),
        );
      }
      await onComplete();
    } catch (error) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setLoadingKey(null);
    }
  }, [agentKeys, existsInWorkspace, managedSkills, onAddSkill, onComplete, t]);

  const removePreset = useCallback(async (preset: Preset) => {
    const plan = planProtectedPresetUndeploy({
      preset,
      presets,
      managedSkills,
      agentKeys,
      existsInWorkspace,
      statusMode,
    });
    if (plan.removable.length === 0 && plan.preservedSkills.length > 0) {
      const { skillsText, presetsText } = formatProtectedSkillSummary(plan.preservedSkills);
      toast.info(
        t("presetActions.allProtectedToast", {
          skills: skillsText,
          presets: presetsText,
        })
      );
      return;
    }
    // Busy before asking, so a second click cannot start another removal.
    setLoadingKey(`${preset.id}-remove`);
    try {
      if (confirmRemove && !(await confirmRemove(plan.removable))) return;
      let removed = 0, failed = 0;
      const failures: string[] = [];
      for (const { skill, agentKey } of plan.removable) {
        try { await onRemoveSkill(skill, agentKey); removed++; }
        catch (e) { failed++; failures.push(getErrorMessage(e, t("common.error"))); }
      }
      if (removed > 0 && plan.preservedSkills.length > 0) {
        const { skillsText, presetsText } = formatProtectedSkillSummary(plan.preservedSkills);
        toast.success(
          t("presetActions.removedWithProtectedToast", {
            removed,
            kept: plan.preservedSkills.length,
            skills: skillsText,
            presets: presetsText,
          })
        );
      } else if (removed > 0) {
        toast.success(t("presetActions.removedToast", { removed }));
      } else if (failed === 0) {
        toast.info(t("presetActions.nothingToRemove"));
      }
      if (failed > 0) {
        toast.error(
          [t("presetActions.partialFailedToast", { count: failed }), failures[0]]
            .filter(Boolean)
            .join(" — "),
        );
      }
      await onComplete();
    } catch (error) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setLoadingKey(null);
    }
  }, [agentKeys, confirmRemove, existsInWorkspace, managedSkills, onComplete, onRemoveSkill, presets, statusMode, t]);

  return {
    statuses,
    visiblePresets,
    loadingKey,
    busy: loadingKey !== null,
    addPreset,
    removePreset,
  };
}
