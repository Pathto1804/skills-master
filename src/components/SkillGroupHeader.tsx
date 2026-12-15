import { useMemo } from "react";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Share2,
  Square,
  SquareCheck,
  SquareMinus,
  Tag,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import type { ManagedSkill, Preset } from "../lib/tauri";
import type { SkillGroup } from "../lib/skillGroups";
import { CardActionMenu, type CardAction } from "./CardActionMenu";

interface Props {
  group: SkillGroup;
  label: string;
  expanded: boolean;
  collapsible: boolean;
  onToggleExpand: () => void;
  isMultiSelect: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleGroupSelect: (skillIds: string[], select: boolean) => void;
  viewedPreset: Preset | null;
  presetToggling?: boolean;
  onToggleGroupPreset: (skillIds: string[], add: boolean) => void;
  onSyncGroupToAgents: (skills: ManagedSkill[]) => void;
  onEditGroupTags: (skills: ManagedSkill[]) => void;
  onSaveGroupAsPreset: (suggestedName: string, skills: ManagedSkill[]) => void;
  refreshableSkills?: ManagedSkill[];
  onBatchUpdateGroup?: (skills: ManagedSkill[]) => void;
  batchUpdating?: boolean;
  className?: string;
}

export function SkillGroupHeader({
  group,
  label,
  expanded,
  collapsible,
  onToggleExpand,
  isMultiSelect,
  selectedIds,
  onToggleGroupSelect,
  viewedPreset,
  presetToggling = false,
  onToggleGroupPreset,
  onSyncGroupToAgents,
  onEditGroupTags,
  onSaveGroupAsPreset,
  refreshableSkills = [],
  onBatchUpdateGroup,
  batchUpdating = false,
  className,
}: Props) {
  const { t } = useTranslation();

  // Deduplicate by skill.id defensively; all group actions strictly operate on
  // the currently visible filtered subset (`group.skills`).
  const uniqueSkills = useMemo(() => {
    const seen = new Set<string>();
    const list: ManagedSkill[] = [];
    for (const skill of group.skills) {
      if (!seen.has(skill.id)) {
        seen.add(skill.id);
        list.push(skill);
      }
    }
    return list;
  }, [group.skills]);

  const uniqueIds = useMemo(() => uniqueSkills.map((s) => s.id), [uniqueSkills]);
  const total = uniqueSkills.length;

  const selectedCount = useMemo(
    () => uniqueIds.filter((id) => selectedIds.has(id)).length,
    [uniqueIds, selectedIds]
  );
  const allSelected = total > 0 && selectedCount === total;
  const someSelected = selectedCount > 0 && selectedCount < total;

  const { inPresetCount, missingIds } = useMemo(() => {
    if (!viewedPreset) return { inPresetCount: 0, missingIds: [] as string[] };
    const missing: string[] = [];
    let count = 0;
    for (const skill of uniqueSkills) {
      if (skill.preset_ids.includes(viewedPreset.id)) {
        count += 1;
      } else {
        missing.push(skill.id);
      }
    }
    return { inPresetCount: count, missingIds: missing };
  }, [uniqueSkills, viewedPreset]);

  const allInPreset = Boolean(viewedPreset) && total > 0 && inPresetCount === total;
  const someInPreset = Boolean(viewedPreset) && inPresetCount > 0 && inPresetCount < total;

  // Tri-state preset toggle: partial or empty fills missing skills (e.g. 4/12 -> 12/12);
  // full removes all visible skills in the group (12/12 -> 0/12).
  const handlePresetToggleClick = () => {
    if (!viewedPreset || total === 0 || presetToggling) return;
    if (inPresetCount < total) {
      onToggleGroupPreset(missingIds, true);
    } else {
      onToggleGroupPreset(uniqueIds, false);
    }
  };

  const menuActions: CardAction[] = [
    {
      key: "sync",
      label: t("mySkills.groupHeader.syncToAgents", { count: total }),
      icon: <Share2 className="h-3.5 w-3.5" />,
      disabled: total === 0,
      onSelect: () => onSyncGroupToAgents(uniqueSkills),
    },
    {
      key: "tags",
      label: t("mySkills.groupHeader.editTags", { count: total }),
      icon: <Tag className="h-3.5 w-3.5" />,
      disabled: total === 0,
      onSelect: () => onEditGroupTags(uniqueSkills),
    },
    {
      key: "save-preset",
      label: t("mySkills.groupHeader.saveAsPreset", { count: total }),
      icon: <BookmarkPlus className="h-3.5 w-3.5" />,
      disabled: total === 0,
      onSelect: () => onSaveGroupAsPreset(label, uniqueSkills),
    },
    ...(refreshableSkills.length > 0 && onBatchUpdateGroup
      ? [
          {
            key: "update",
            label: t("mySkills.groupHeader.updateGroup", {
              count: refreshableSkills.length,
            }),
            icon: <RotateCcw className={cn("h-3.5 w-3.5", batchUpdating && "animate-spin")} />,
            disabled: batchUpdating,
            onSelect: () => onBatchUpdateGroup(refreshableSkills),
          },
        ]
      : []),
  ];

  const expandTriggerContent = (
    <>
      {expanded ? (
        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
      ) : (
        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
      )}
      <span className="truncate">{label}</span>
      <span className="shrink-0 text-[11px] font-medium tabular-nums text-faint">
        {total}
      </span>
    </>
  );

  return (
    <div
      data-group-key={group.key}
      className={cn(
        "flex items-center justify-between gap-2 rounded-md px-1.5 py-1.5 text-[12px] font-semibold text-muted",
        className
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {isMultiSelect && (
          <button
            type="button"
            role="checkbox"
            aria-checked={allSelected ? true : someSelected ? "mixed" : false}
            aria-label={t("mySkills.groupHeader.selectGroup", { name: label, count: total })}
            onClick={() => onToggleGroupSelect(uniqueIds, !allSelected)}
            className="flex shrink-0 items-center justify-center rounded-md p-0.5 text-muted transition-colors hover:bg-surface-hover hover:text-secondary"
          >
            {allSelected ? (
              <SquareCheck className="h-3.5 w-3.5 text-accent" />
            ) : someSelected ? (
              <SquareMinus className="h-3.5 w-3.5 text-accent" />
            ) : (
              <Square className="h-3.5 w-3.5 text-faint" />
            )}
          </button>
        )}

        {collapsible ? (
          <button
            type="button"
            onClick={onToggleExpand}
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-surface-hover hover:text-secondary"
          >
            {expandTriggerContent}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-0.5">
            {expandTriggerContent}
          </div>
        )}
      </div>

      {!isMultiSelect && (
        <div className="flex shrink-0 items-center gap-1.5">
          {viewedPreset && (
            <button
              type="button"
              role="switch"
              aria-checked={allInPreset ? true : someInPreset ? "mixed" : false}
              disabled={presetToggling || total === 0}
              onClick={handlePresetToggleClick}
              title={
                allInPreset
                  ? t("mySkills.groupHeader.presetRemoveAll", {
                      preset: viewedPreset.name,
                      count: total,
                    })
                  : t("mySkills.groupHeader.presetFillAll", {
                      preset: viewedPreset.name,
                      count: missingIds.length,
                    })
              }
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors disabled:opacity-50",
                allInPreset
                  ? "border-accent-border bg-accent-bg text-accent-light hover:bg-accent-bg/80"
                  : someInPreset
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-400"
                    : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary"
              )}
            >
              <span>{inPresetCount}/{total}</span>
            </button>
          )}
          <CardActionMenu
            label={t("mySkills.groupHeader.actions", { name: label })}
            actions={menuActions}
          />
        </div>
      )}
    </div>
  );
}
