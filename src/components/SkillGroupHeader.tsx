import { useMemo } from "react";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Layers,
  RotateCcw,
  Share2,
  Square,
  SquareCheck,
  SquareMinus,
  Tag,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import type { ManagedSkill } from "../lib/tauri";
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
  onSyncGroupToAgents: (skills: ManagedSkill[]) => void;
  onManageGroupPresets?: (skills: ManagedSkill[]) => void;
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
  onSyncGroupToAgents,
  onManageGroupPresets,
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

  const menuActions: CardAction[] = [
    {
      key: "sync",
      label: t("mySkills.groupHeader.syncToAgents", { count: total }),
      icon: <Share2 className="h-3.5 w-3.5" />,
      disabled: total === 0,
      onSelect: () => onSyncGroupToAgents(uniqueSkills),
    },
    ...(onManageGroupPresets
      ? [
          {
            key: "manage-presets",
            label: t("mySkills.groupHeader.managePresets", { count: total }),
            icon: <Layers className="h-3.5 w-3.5" />,
            disabled: total === 0,
            onSelect: () => onManageGroupPresets(uniqueSkills),
          },
        ]
      : []),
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
          <CardActionMenu
            label={t("mySkills.groupHeader.actions", { name: label })}
            actions={menuActions}
          />
        </div>
      )}
    </div>
  );
}
