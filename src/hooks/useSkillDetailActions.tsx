import { useCallback, useEffect, useRef, useState } from "react";
import { open as dialogOpen } from "@tauri-apps/plugin-dialog";
import { RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import * as api from "../lib/tauri";
import type { ManagedSkill, PendingRemoval } from "../lib/tauri";
import { getErrorMessage } from "../lib/error";
import { cn } from "../utils";
import type { CardAction } from "../components/CardActionMenu";

export interface PendingRemovalState {
  skill: ManagedSkill;
  removals: PendingRemoval[];
  approval?: string | null;
  relinkSource?: string;
}

interface Options {
  selectedSkillId?: string | null;
  closeSkillDetail?: () => void;
  refreshManagedSkills: () => Promise<void>;
  refreshPresets?: () => Promise<void>;
  onAfterTagChange?: () => Promise<void> | void;
  onAfterSkillDelete?: (skill: ManagedSkill) => Promise<void> | void;
  onOpenMergeReview?: (skill: ManagedSkill) => void;
  onSkillRefreshed?: (skillId: string) => void;
}

export function canRefreshSkill(skill: ManagedSkill): boolean {
  return (
    skill.source_type === "git" ||
    skill.source_type === "skillssh" ||
    ((skill.source_type === "local" || skill.source_type === "import") && Boolean(skill.source_ref))
  );
}

/**
 * Shared mutation handlers & menu actions for `SkillDetailPanel` callers
 * (`MySkills`, `PresetDetail`, `WorkspaceView`), keeping source check/refresh,
 * relink/detach, tag editing, and deletion behavior consistent across views.
 */
export function useSkillDetailActions({
  selectedSkillId,
  closeSkillDetail,
  refreshManagedSkills,
  refreshPresets,
  onAfterTagChange,
  onAfterSkillDelete,
  onOpenMergeReview,
  onSkillRefreshed,
}: Options) {
  const { t } = useTranslation();
  const [checkingSkillId, setCheckingSkillId] = useState<string | null>(null);
  const [updatingSkillId, setUpdatingSkillId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [skillToDelete, setSkillToDelete] = useState<ManagedSkill | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemovalState | null>(null);
  const [customizedUpdateConfirm, setCustomizedUpdateConfirm] = useState<ManagedSkill | null>(null);
  const refreshAfterDeleteRef = useRef<number | null>(null);

  const scheduleRefreshAfterDelete = useCallback(() => {
    if (refreshAfterDeleteRef.current !== null) {
      window.clearTimeout(refreshAfterDeleteRef.current);
    }
    refreshAfterDeleteRef.current = window.setTimeout(() => {
      refreshAfterDeleteRef.current = null;
      void Promise.all([refreshManagedSkills(), refreshPresets?.()]);
    }, 300);
  }, [refreshManagedSkills, refreshPresets]);

  useEffect(() => {
    return () => {
      if (refreshAfterDeleteRef.current !== null) {
        window.clearTimeout(refreshAfterDeleteRef.current);
      }
    };
  }, []);

  const refreshLabel = useCallback(
    (skill: ManagedSkill) =>
      skill.source_type === "local" || skill.source_type === "import"
        ? t("mySkills.updateActions.reimport")
        : t("mySkills.updateActions.update"),
    [t]
  );

  const handleCheckUpdate = useCallback(
    async (skill: ManagedSkill) => {
      setCheckingSkillId(skill.id);
      try {
        await api.checkSkillUpdate(skill.id, true);
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        await refreshManagedSkills();
      } finally {
        setCheckingSkillId(null);
      }
    },
    [refreshManagedSkills, t]
  );

  const handleRefreshSkill = useCallback(
    async (skill: ManagedSkill, approvedRemovals?: string, bypassCustomizedGuard = false) => {
      if (!approvedRemovals && !bypassCustomizedGuard && skill.customized) {
        if (
          onOpenMergeReview &&
          skill.has_baseline &&
          (skill.source_type === "git" || skill.source_type === "skillssh")
        ) {
          onOpenMergeReview(skill);
          return;
        }
        setCustomizedUpdateConfirm(skill);
        return;
      }
      setUpdatingSkillId(skill.id);
      try {
        if (skill.source_type === "local" || skill.source_type === "import") {
          const result = await api.reimportLocalSkill(skill.id, approvedRemovals);
          if (result.pending_removals.length > 0) {
            setPendingRemoval({
              skill,
              removals: result.pending_removals,
              approval: result.removal_approval,
            });
            return;
          }
          toast.success(t("mySkills.updateActions.reimported"));
        } else {
          const result = await api.updateSkill(skill.id, approvedRemovals);
          if (result.pending_removals.length > 0) {
            setPendingRemoval({
              skill,
              removals: result.pending_removals,
              approval: result.removal_approval,
            });
            return;
          }
          if (result.skill.update_status === "source_gone") {
            toast.info(t("mySkills.updateStatus.sourceGone"));
          } else if (result.content_changed) {
            toast.success(t("mySkills.updateActions.updated"));
          } else {
            toast.info(t("mySkills.updateActions.alreadyUpToDate"));
          }
        }
        onSkillRefreshed?.(skill.id);
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        await refreshManagedSkills();
      } finally {
        setUpdatingSkillId(null);
      }
    },
    [onOpenMergeReview, onSkillRefreshed, refreshManagedSkills, t]
  );

  const handleRelinkSource = useCallback(
    async (skill: ManagedSkill, presetSource?: string, approvedRemovals?: string) => {
      const selected = presetSource ?? (await dialogOpen({ directory: true, multiple: false }));
      if (!selected || Array.isArray(selected)) return;

      setUpdatingSkillId(skill.id);
      try {
        const result = await api.relinkLocalSkillSource(skill.id, selected, approvedRemovals);
        if (result.pending_removals.length > 0) {
          setPendingRemoval({
            skill,
            removals: result.pending_removals,
            approval: result.removal_approval,
            relinkSource: selected,
          });
          return;
        }
        toast.success(t("mySkills.updateActions.relinked"));
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        await refreshManagedSkills();
      } finally {
        setUpdatingSkillId(null);
      }
    },
    [refreshManagedSkills, t]
  );

  const handleDetachSource = useCallback(
    async (skill: ManagedSkill) => {
      setUpdatingSkillId(skill.id);
      try {
        await api.detachLocalSkillSource(skill.id);
        toast.success(t("mySkills.updateActions.detachedSource"));
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        await refreshManagedSkills();
      } finally {
        setUpdatingSkillId(null);
      }
    },
    [refreshManagedSkills, t]
  );

  const handleAddTag = useCallback(
    async (skill: ManagedSkill, inputValue: string): Promise<boolean> => {
      const trimmed = inputValue.trim();
      if (!trimmed || skill.tags.includes(trimmed)) {
        return false;
      }
      try {
        await api.setSkillTags(skill.id, [...skill.tags, trimmed]);
        toast.success(t("mySkills.tags.tagAdded"));
        await refreshManagedSkills();
        await onAfterTagChange?.();
        return true;
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        return false;
      }
    },
    [onAfterTagChange, refreshManagedSkills, t]
  );

  const handleRemoveTag = useCallback(
    async (skill: ManagedSkill, tagToRemove: string) => {
      try {
        await api.setSkillTags(
          skill.id,
          skill.tags.filter((tag) => tag !== tagToRemove)
        );
        toast.success(t("mySkills.tags.tagsUpdated"));
        await refreshManagedSkills();
        await onAfterTagChange?.();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
      }
    },
    [onAfterTagChange, refreshManagedSkills, t]
  );

  /** Persist the local note. Note lives only in skill_notes, never in SKILL.md. */
  const handleSaveNote = useCallback(
    async (skill: ManagedSkill, rawValue: string) => {
      const value = rawValue.replace(/[\r\n]/g, " ").trim();
      if (value === (skill.note ?? "")) return;
      try {
        await api.setSkillNote(skill.id, value);
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
      }
    },
    [refreshManagedSkills, t]
  );

  const handleDeleteSkill = useCallback(
    (skill: ManagedSkill) => {
      setDeletingIds((prev) => {
        if (prev.has(skill.id)) return prev;
        const next = new Set(prev);
        next.add(skill.id);
        return next;
      });
      void (async () => {
        try {
          await api.deleteManagedSkill(skill.id);
          if (selectedSkillId === skill.id) closeSkillDetail?.();
          toast.success(`${skill.name} ${t("mySkills.deleted")}`);
          await onAfterSkillDelete?.(skill);
        } catch (error: unknown) {
          toast.error(getErrorMessage(error, t("common.error")));
        } finally {
          setDeletingIds((prev) => {
            if (!prev.has(skill.id)) return prev;
            const next = new Set(prev);
            next.delete(skill.id);
            return next;
          });
          scheduleRefreshAfterDelete();
        }
      })();
    },
    [closeSkillDetail, onAfterSkillDelete, scheduleRefreshAfterDelete, selectedSkillId, t]
  );

  const skillMenuActions = useCallback(
    (skill: ManagedSkill): CardAction[] => [
      {
        key: "check",
        label: t("mySkills.updateActions.check"),
        icon: <RefreshCw className={cn("h-3.5 w-3.5", checkingSkillId === skill.id && "animate-spin")} />,
        disabled: checkingSkillId === skill.id,
        onSelect: () => handleCheckUpdate(skill),
      },
      ...(canRefreshSkill(skill)
        ? [
            {
              key: "refresh",
              label: refreshLabel(skill),
              icon: <RotateCcw className={cn("h-3.5 w-3.5", updatingSkillId === skill.id && "animate-spin")} />,
              disabled: updatingSkillId === skill.id,
              onSelect: () => handleRefreshSkill(skill),
            },
          ]
        : []),
      {
        key: "delete",
        label: t("common.delete"),
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        onSelect: () => setSkillToDelete(skill),
      },
    ],
    [checkingSkillId, handleCheckUpdate, handleRefreshSkill, refreshLabel, t, updatingSkillId]
  );

  const confirmPendingRemoval = useCallback(async () => {
    const target = pendingRemoval?.skill;
    const approval = pendingRemoval?.approval ?? undefined;
    const relinkSource = pendingRemoval?.relinkSource;
    setPendingRemoval(null);
    if (!target) return;
    if (relinkSource) {
      await handleRelinkSource(target, relinkSource, approval);
    } else {
      await handleRefreshSkill(target, approval, true);
    }
  }, [handleRefreshSkill, handleRelinkSource, pendingRemoval]);

  return {
    checkingSkillId,
    updatingSkillId,
    setUpdatingSkillId,
    deletingIds,
    skillToDelete,
    setSkillToDelete,
    pendingRemoval,
    setPendingRemoval,
    customizedUpdateConfirm,
    setCustomizedUpdateConfirm,
    canRefresh: canRefreshSkill,
    refreshLabel,
    handleCheckUpdate,
    handleRefreshSkill,
    handleRelinkSource,
    handleDetachSource,
    handleAddTag,
    handleRemoveTag,
    handleSaveNote,
    handleDeleteSkill,
    skillMenuActions,
    confirmPendingRemoval,
  };
}
