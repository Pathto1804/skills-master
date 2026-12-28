import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Github,
  Globe,
  HardDrive,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Pencil,
  Plus,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  rectSortingStrategy,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { cn } from "../utils";
import { useApp } from "../context/AppContext";
import { useSkillViewMode } from "../hooks/useSkillViewMode";
import { useSkillDetailActions } from "../hooks/useSkillDetailActions";
import * as api from "../lib/tauri";
import type { ManagedSkill, ToolInfo } from "../lib/tauri";
import { getPresetIconOption } from "../lib/presetIcons";
import { getErrorMessage } from "../lib/error";
import { normalizeSkillSearch, skillSearchMatches } from "../lib/skillSearch";
import { getTagColor } from "../lib/skillTags";
import { AgentIcon } from "../components/AgentIcon";
import { AgentDots } from "../components/AgentDots";
import { skillAgentDots } from "../lib/agentDots";
import { SortableSkillItem } from "../components/SortableSkillItem";
import { SkillDetailPanel } from "../components/SkillDetailPanel";
import { AddSkillsToPresetSheet } from "../components/AddSkillsToPresetSheet";
import { PresetDeployDialog } from "../components/PresetDeployDialog";
import { RenamePresetDialog } from "../components/RenamePresetDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";

function getToolDisplayName(toolKey: string, tools: ToolInfo[]) {
  return tools.find((tool) => tool.key === toolKey)?.display_name || toolKey;
}

function centralDirName(skill: ManagedSkill) {
  return skill.central_path.split(/[\\/]/).filter(Boolean).pop() || skill.name;
}

export function PresetDetail() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { presetId } = useParams<{ presetId: string }>();
  const {
    presets,
    managedSkills: skills,
    tools,
    projects,
    loading,
    detailSkillId,
    openSkillDetailById,
    closeSkillDetail,
    refreshPresets,
    refreshManagedSkills,
    refreshTools,
    refreshProjects,
  } = useApp();

  const [viewMode, setViewMode] = useSkillViewMode();
  const [search, setSearch] = useState("");
  const [presetSkillOrder, setPresetSkillOrder] = useState<string[]>([]);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [deployDialogOpen, setDeployDialogOpen] = useState(false);
  const [deployInitialToolKey, setDeployInitialToolKey] = useState<string | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [removingSkillId, setRemovingSkillId] = useState<string | null>(null);
  const [togglingTarget, setTogglingTarget] = useState<{ skillId: string; tool: string } | null>(null);
  const [agentsSkillId, setAgentsSkillId] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [mergeReviewSkillId, setMergeReviewSkillId] = useState<string | null>(null);

  const {
    checkingSkillId,
    updatingSkillId,
    skillToDelete,
    setSkillToDelete,
    pendingRemoval,
    setPendingRemoval,
    customizedUpdateConfirm,
    setCustomizedUpdateConfirm,
    canRefresh,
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
  } = useSkillDetailActions({
    selectedSkillId: detailSkillId,
    closeSkillDetail,
    refreshManagedSkills,
    refreshPresets,
    onOpenMergeReview: (skill) => {
      setMergeReviewSkillId(skill.id);
      openSkillDetailById(skill.id);
    },
  });

  const preset = useMemo(
    () => (presetId ? presets.find((p) => p.id === presetId) ?? null : null),
    [presets, presetId]
  );

  // Redirect back to Central Library if the route's presetId does not exist once data is loaded.
  useEffect(() => {
    if (loading) return;
    if (!presetId || !preset) {
      closeSkillDetail();
      navigate("/my-skills", { replace: true });
    }
  }, [loading, presetId, preset, closeSkillDetail, navigate]);

  useEffect(() => {
    if (!preset) {
      setPresetSkillOrder([]);
      return;
    }
    api.getPresetSkillOrder(preset.id).then(setPresetSkillOrder).catch(() => {});
  }, [preset, skills]);

  useEffect(() => {
    api.getAllTags().then(setAllTags).catch(() => {});
  }, [skills]);

  const skillDisplayNames = useMemo(() => {
    const nameCounts = new Map<string, number>();
    for (const skill of skills) {
      nameCounts.set(skill.name, (nameCounts.get(skill.name) || 0) + 1);
    }
    const displayNames = new Map<string, string>();
    for (const skill of skills) {
      const dirName = centralDirName(skill);
      displayNames.set(
        skill.id,
        (nameCounts.get(skill.name) || 0) > 1 && dirName !== skill.name
          ? dirName
          : skill.name
      );
    }
    return displayNames;
  }, [skills]);

  const memberSkills = useMemo(() => {
    if (!preset) return [];
    const members = skills.filter((skill) => skill.preset_ids.includes(preset.id));
    members.sort((a, b) => {
      const aOrder = presetSkillOrder.indexOf(a.id);
      const bOrder = presetSkillOrder.indexOf(b.id);
      if (aOrder !== -1 && bOrder !== -1) return aOrder - bOrder;
      if (aOrder !== -1) return -1;
      if (bOrder !== -1) return 1;
      const aName = skillDisplayNames.get(a.id) || a.name;
      const bName = skillDisplayNames.get(b.id) || b.name;
      const byName = aName.localeCompare(bName);
      return byName !== 0 ? byName : a.id.localeCompare(b.id);
    });
    return members;
  }, [preset, skills, presetSkillOrder, skillDisplayNames]);

  const normalizedQuery = normalizeSkillSearch(search);

  const filteredMembers = useMemo(() => {
    if (!normalizedQuery) return memberSkills;
    return memberSkills.filter((skill) => {
      const displayName = skillDisplayNames.get(skill.id) || skill.name;
      return skillSearchMatches(normalizedQuery, [
        skill.name,
        displayName,
        centralDirName(skill),
        skill.description,
      ]);
    });
  }, [memberSkills, normalizedQuery, skillDisplayNames]);

  const installedEnabledTools = useMemo(
    () => tools.filter((tool) => tool.installed && tool.enabled),
    [tools]
  );

  const openDeployDialog = useCallback((toolKey: string | null) => {
    setDeployInitialToolKey(toolKey);
    setDeployDialogOpen(true);
  }, []);

  const closeDeployDialog = useCallback(() => {
    setDeployDialogOpen(false);
    setDeployInitialToolKey(null);
  }, []);

  const coverageItems = useMemo(() => {
    const total = memberSkills.length;
    return installedEnabledTools.map((tool) => {
      const synced = memberSkills.filter((skill) =>
        skill.targets.some((target) => target.tool === tool.key)
      ).length;
      return { tool, synced, total };
    });
  }, [installedEnabledTools, memberSkills]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const canDrag = normalizedQuery === "" && memberSkills.length > 1;

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id || !preset || normalizedQuery !== "") return;

      const oldIndex = memberSkills.findIndex((s) => s.id === active.id);
      const newIndex = memberSkills.findIndex((s) => s.id === over.id);
      if (oldIndex === -1 || newIndex === -1) return;

      const reordered = [...memberSkills];
      const [moved] = reordered.splice(oldIndex, 1);
      reordered.splice(newIndex, 0, moved);

      setPresetSkillOrder(reordered.map((s) => s.id));

      try {
        await api.reorderPresetSkills(preset.id, reordered.map((s) => s.id));
      } catch {
        await api.getPresetSkillOrder(preset.id).then(setPresetSkillOrder).catch(() => {});
      }
    },
    [memberSkills, preset, normalizedQuery]
  );

  const handleRemoveFromPreset = async (skill: ManagedSkill) => {
    if (!preset || removingSkillId) return;
    setRemovingSkillId(skill.id);
    try {
      await api.removeSkillFromPreset(skill.id, preset.id);
      toast.success(
        t("presetDetail.removedFromPreset", { name: skill.name, preset: preset.name })
      );
      await Promise.all([refreshManagedSkills(), refreshPresets()]);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setRemovingSkillId(null);
    }
  };

  const handleToggleSkillTarget = useCallback(
    async (skill: ManagedSkill, toolKey: string, enabled: boolean) => {
      if (togglingTarget) return;
      setTogglingTarget({ skillId: skill.id, tool: toolKey });
      const displayName = getToolDisplayName(toolKey, tools);
      try {
        if (enabled) {
          await api.syncSkillToTool(skill.id, toolKey);
          toast.success(t("mySkills.targetInstalled", { name: skill.name, agent: displayName }));
        } else {
          await api.unsyncSkillFromTool(skill.id, toolKey);
          toast.success(t("mySkills.targetUninstalled", { name: skill.name, agent: displayName }));
        }
        await refreshManagedSkills();
      } catch (error: unknown) {
        toast.error(getErrorMessage(error, t("common.error")));
        await refreshManagedSkills();
      } finally {
        setTogglingTarget(null);
      }
    },
    [togglingTarget, tools, t, refreshManagedSkills]
  );

  const handleRenamePreset = async (newName: string, icon?: string, description?: string) => {
    if (!preset) return;
    await api.updatePreset(
      preset.id,
      newName,
      description,
      icon || preset.icon || undefined
    );
    await refreshPresets();
    toast.success(t("preset.updated"));
  };

  const handleDeletePreset = async () => {
    if (!preset) return;
    await api.deletePreset(preset.id);
    closeSkillDetail();
    await Promise.all([refreshPresets(), refreshManagedSkills()]);
    toast.success(t("preset.deleted"));
    navigate("/my-skills", { replace: true });
  };

  const selectedSkill = useMemo(
    () => skills.find((skill) => skill.id === detailSkillId) || null,
    [detailSkillId, skills]
  );

  const sourceIcon = (type: string) => {
    switch (type) {
      case "git":
      case "skillssh":
        return <Github className="h-3 w-3" />;
      case "local":
      case "import":
        return <HardDrive className="h-3 w-3" />;
      default:
        return <Globe className="h-3 w-3" />;
    }
  };

  const sourceTypeLabel = (skill: ManagedSkill) =>
    skill.source_type === "skillssh" ? "skills.sh" : skill.source_type;

  if (!preset) {
    return null;
  }

  const presetIcon = getPresetIconOption(preset);
  const PresetIcon = presetIcon.icon;

  return (
    <div className="app-page">
      <div className="app-page-header flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2.5">
            <span
              className={cn(
                "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                presetIcon.activeClass,
                presetIcon.colorClass
              )}
            >
              <PresetIcon className="h-4 w-4" />
            </span>
            <h1 className="app-page-title truncate">{preset.name}</h1>
            <span className="app-badge tabular-nums">
              {t("presetDetail.memberCount", { count: memberSkills.length })}
            </span>
          </div>
          {preset.description && (
            <p className="app-page-subtitle">{preset.description}</p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setEditDialogOpen(true)}
            className="app-toolbar-button app-toolbar-button-secondary"
            title={t("common.edit")}
            aria-label={t("common.edit")}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setDeleteDialogOpen(true)}
            className="app-toolbar-button app-toolbar-button-secondary hover:text-danger"
            title={t("common.delete")}
            aria-label={t("common.delete")}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => openDeployDialog(null)}
            disabled={memberSkills.length === 0}
            className="app-toolbar-button app-toolbar-button-secondary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Share2 className="h-3.5 w-3.5" />
            {t("presetDetail.deployAction")}
          </button>
          <button
            type="button"
            onClick={() => setAddSheetOpen(true)}
            className="app-toolbar-button app-toolbar-button-primary"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("presetDetail.addSkills")}
          </button>
        </div>
      </div>

      {memberSkills.length > 0 && coverageItems.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-0.5">
          <span className="mr-1 text-[12px] text-muted">
            {t("presetDetail.coverageLabel")}
          </span>
          {coverageItems.map(({ tool, synced, total }) => {
            const full = total > 0 && synced === total;
            const partial = synced > 0 && synced < total;
            return (
              <button
                key={tool.key}
                type="button"
                onClick={() => openDeployDialog(tool.key)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors",
                  full
                    ? "border-accent-border bg-accent-bg text-accent-light hover:bg-accent-bg/80"
                    : partial
                      ? "border-amber-500/30 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-400"
                      : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary"
                )}
              >
                <AgentIcon
                  agentKey={tool.key}
                  iconOverride={tool.icon}
                  displayName={tool.display_name}
                  className="h-4 w-4 border-0 bg-transparent"
                />
                <span>{tool.display_name}</span>
                <span className="tabular-nums text-[11px]">
                  {synced}/{total}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {memberSkills.length > 0 && (
        <div className="app-toolbar">
          <div className="relative w-full min-w-[200px] max-w-[300px]">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("presetDetail.searchPlaceholder")}
              className="app-input w-full pl-9 font-medium"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <div className="app-segmented app-toolbar-segmented shrink-0">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-label={t("presetDetail.gridView")}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                viewMode === "grid" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-label={t("presetDetail.listView")}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                viewMode === "list" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
            >
              <List className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {memberSkills.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center pb-20 text-center">
          <Layers className="mb-4 h-12 w-12 text-faint" />
          <h3 className="mb-1.5 text-[14px] font-semibold text-tertiary">
            {t("presetDetail.emptyTitle")}
          </h3>
          <p className="max-w-[380px] text-[13px] text-muted">
            {t("presetDetail.emptyDesc")}
          </p>
          <button
            type="button"
            onClick={() => setAddSheetOpen(true)}
            className="app-button-primary mt-4"
          >
            <Plus className="h-4 w-4" />
            {t("presetDetail.addSkills")}
          </button>
        </div>
      ) : filteredMembers.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center pb-20 text-center">
          <Layers className="mb-4 h-12 w-12 text-faint" />
          <h3 className="mb-1.5 text-[14px] font-semibold text-tertiary">
            {t("mySkills.noSkills")}
          </h3>
          <p className="text-[13px] text-muted">{t("mySkills.noMatch")}</p>
          <button
            type="button"
            onClick={() => setSearch("")}
            className="app-button-secondary mt-4"
          >
            {t("mySkills.clearFilters")}
          </button>
        </div>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext
            items={filteredMembers.map((s) => s.id)}
            strategy={viewMode === "grid" ? rectSortingStrategy : verticalListSortingStrategy}
          >
            <div
              className={cn(
                "pb-8",
                viewMode === "grid"
                  ? "grid grid-cols-2 gap-3 lg:grid-cols-3"
                  : "flex flex-col gap-0.5"
              )}
            >
              {filteredMembers.map((skill) => {
                const displayName = skillDisplayNames.get(skill.id) || skill.name;
                const isDeployed = skill.targets.length > 0;
                const isRemoving = removingSkillId === skill.id;

                if (viewMode === "grid") {
                  return (
                    <SortableSkillItem
                      key={skill.id}
                      id={skill.id}
                      disabled={!canDrag}
                      handleTitle={t("mySkills.dragToReorder")}
                      handleClassName="absolute inset-0 flex cursor-grab items-center justify-center rounded-md text-faint opacity-0 transition-opacity hover:text-muted group-hover:opacity-100 focus:opacity-100 active:cursor-grabbing"
                    >
                      {(dragHandle) => (
                        <div
                          className={cn(
                            "app-panel group relative flex h-full cursor-pointer flex-col shadow-card transition-all hover:-translate-y-px hover:border-border hover:shadow-card-hover",
                            agentsSkillId === skill.id && "z-30"
                          )}
                          onClick={() => openSkillDetailById(skill.id)}
                        >
                          <div className="flex items-center gap-2.5 px-3.5 pt-3 pb-1.5">
                            <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                              <span
                                className={cn(
                                  "h-2 w-2 rounded-full transition-opacity",
                                  canDrag && "group-hover:opacity-0",
                                  isDeployed
                                    ? "bg-accent-light shadow-[0_0_0_3px_var(--color-accent-bg)]"
                                    : "bg-surface-active"
                                )}
                                title={isDeployed ? t("mySkills.deployedStatus") : t("mySkills.undeployedStatus")}
                              />
                              {dragHandle}
                            </div>
                            <h3
                              className="flex-1 truncate text-[14px] font-semibold text-primary group-hover:text-accent-light"
                              title={displayName}
                            >
                              {displayName}
                            </h3>
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleRemoveFromPreset(skill);
                              }}
                              title={t("presetDetail.removeFromPreset")}
                              aria-label={t("presetDetail.removeFromPreset")}
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-faint opacity-0 transition-all hover:bg-surface-hover hover:text-danger group-hover:opacity-100 focus:opacity-100 disabled:opacity-50"
                            >
                              {isRemoving ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <X className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>

                          <div className="px-3.5 pb-3">
                            <p className="truncate text-[13px] leading-[18px] text-muted">
                              {skill.description || "—"}
                            </p>
                            {skill.tags.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1">
                                {skill.tags.map((tag) => (
                                  <span
                                    key={tag}
                                    className={cn(
                                      "inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-medium",
                                      getTagColor(tag, allTags)
                                    )}
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-faint px-3.5 py-2.5">
                            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted">
                              {sourceIcon(skill.source_type)}
                              {sourceTypeLabel(skill)}
                            </span>
                            <AgentDots
                              className="shrink-0"
                              agents={skillAgentDots(skill, tools)}
                              limit={6}
                              onToggle={(tool, enabled) => handleToggleSkillTarget(skill, tool, enabled)}
                              onOpenChange={(open) => setAgentsSkillId(open ? skill.id : null)}
                              pendingKey={togglingTarget?.skillId === skill.id ? togglingTarget.tool : null}
                            />
                          </div>
                        </div>
                      )}
                    </SortableSkillItem>
                  );
                }

                return (
                  <SortableSkillItem
                    key={skill.id}
                    id={skill.id}
                    disabled={!canDrag}
                    handleTitle={t("mySkills.dragToReorder")}
                    handleClassName="absolute inset-0 flex cursor-grab items-center justify-center rounded-md text-faint opacity-0 transition-opacity hover:text-muted group-hover:opacity-100 focus:opacity-100 active:cursor-grabbing"
                  >
                    {(dragHandle) => (
                      <div
                        className={cn(
                          "app-panel group relative flex cursor-pointer items-center gap-3.5 rounded-xl border-transparent px-3.5 py-3 transition-all hover:border-border hover:bg-surface-hover",
                          agentsSkillId === skill.id && "z-30"
                        )}
                        onClick={() => openSkillDetailById(skill.id)}
                      >
                        <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                          <span
                            className={cn(
                              "h-2 w-2 rounded-full transition-opacity",
                              canDrag && "group-hover:opacity-0",
                              isDeployed
                                ? "bg-accent-light shadow-[0_0_0_3px_var(--color-accent-bg)]"
                                : "bg-surface-active"
                            )}
                            title={isDeployed ? t("mySkills.deployedStatus") : t("mySkills.undeployedStatus")}
                          />
                          {dragHandle}
                        </div>

                        <h3
                          className="w-[180px] shrink-0 truncate text-[14px] font-semibold text-secondary group-hover:text-primary"
                          title={displayName}
                        >
                          {displayName}
                        </h3>

                        <p className="min-w-0 flex-1 truncate text-[13px] text-muted">
                          {skill.description || "—"}
                        </p>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {skill.tags.map((tag) => (
                            <span
                              key={tag}
                              className={cn(
                                "inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-medium",
                                getTagColor(tag, allTags)
                              )}
                            >
                              {tag}
                            </span>
                          ))}
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5">
                          <AgentDots
                            agents={skillAgentDots(skill, tools)}
                            limit={6}
                            size="sm"
                            onToggle={(tool, enabled) => handleToggleSkillTarget(skill, tool, enabled)}
                            onOpenChange={(open) => setAgentsSkillId(open ? skill.id : null)}
                            pendingKey={togglingTarget?.skillId === skill.id ? togglingTarget.tool : null}
                          />
                          <span className="inline-flex items-center gap-1 text-[13px] text-muted">
                            {sourceIcon(skill.source_type)}
                            {sourceTypeLabel(skill)}
                          </span>
                        </div>

                        <button
                          type="button"
                          disabled={isRemoving}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleRemoveFromPreset(skill);
                          }}
                          title={t("presetDetail.removeFromPreset")}
                          aria-label={t("presetDetail.removeFromPreset")}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-faint opacity-0 transition-all hover:bg-surface-hover hover:text-danger group-hover:opacity-100 focus:opacity-100 disabled:opacity-50"
                        >
                          {isRemoving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <X className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </SortableSkillItem>
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      )}

      <SkillDetailPanel
        key={selectedSkill?.id ?? "skill-detail-empty"}
        skill={selectedSkill}
        onClose={() => {
          setMergeReviewSkillId(null);
          closeSkillDetail();
        }}
        initialMergeReview={Boolean(selectedSkill && mergeReviewSkillId === selectedSkill.id)}
        onMergeReviewClosed={() => setMergeReviewSkillId(null)}
        tools={tools}
        presets={presets}
        projects={projects}
        onProjectsChanged={refreshProjects}
        menuActions={selectedSkill ? skillMenuActions(selectedSkill) : undefined}
        canRefresh={selectedSkill ? canRefresh(selectedSkill) : false}
        refreshLabel={selectedSkill ? refreshLabel(selectedSkill) : undefined}
        updating={!!selectedSkill && updatingSkillId === selectedSkill.id}
        checking={!!selectedSkill && checkingSkillId === selectedSkill.id}
        onRefresh={selectedSkill ? () => { void handleRefreshSkill(selectedSkill, undefined, true); } : undefined}
        onCheckUpdate={selectedSkill ? () => { void handleCheckUpdate(selectedSkill); } : undefined}
        onRelinkSource={selectedSkill ? () => { void handleRelinkSource(selectedSkill); } : undefined}
        onDetachSource={selectedSkill ? () => { void handleDetachSource(selectedSkill); } : undefined}
        allTags={allTags}
        onAddTag={selectedSkill ? (tag) => handleAddTag(selectedSkill, tag) : undefined}
        onRemoveTag={selectedSkill ? (tag) => { void handleRemoveTag(selectedSkill, tag); } : undefined}
        onSaveNote={selectedSkill ? (value) => { void handleSaveNote(selectedSkill, value); } : undefined}
      />

      <ConfirmDialog
        open={customizedUpdateConfirm !== null}
        tone="warning"
        title={t("mySkills.updateActions.customizedUpdateTitle")}
        message={t("mySkills.updateActions.customizedUpdateMessage", {
          name: customizedUpdateConfirm?.name ?? "",
        })}
        confirmLabel={t("mySkills.updateActions.customizedUpdateConfirm")}
        onClose={() => setCustomizedUpdateConfirm(null)}
        onConfirm={async () => {
          const target = customizedUpdateConfirm;
          setCustomizedUpdateConfirm(null);
          if (target) {
            await handleRefreshSkill(target, undefined, true);
          }
        }}
      />
      <ConfirmDialog
        open={pendingRemoval !== null}
        tone="warning"
        title={t("mySkills.updateActions.removalTitle")}
        message={t("mySkills.updateActions.removalMessage", {
          name: pendingRemoval?.skill.name ?? "",
          count: pendingRemoval?.removals.length ?? 0,
        })}
        details={pendingRemoval?.removals.map((r) =>
          r.location === "library" ? r.path : `${r.location}: ${r.path}`
        )}
        confirmLabel={t("mySkills.updateActions.removalConfirm")}
        onClose={() => setPendingRemoval(null)}
        onConfirm={confirmPendingRemoval}
      />
      <ConfirmDialog
        open={skillToDelete !== null}
        title={t("mySkills.delete")}
        message={t("mySkills.deleteConfirm", { name: skillToDelete?.name || "" })}
        onClose={() => setSkillToDelete(null)}
        onConfirm={async () => {
          if (skillToDelete) handleDeleteSkill(skillToDelete);
        }}
      />

      <AddSkillsToPresetSheet
        open={addSheetOpen}
        onClose={() => setAddSheetOpen(false)}
        preset={preset}
        managedSkills={skills}
        presets={presets}
        onAdded={async () => {
          await Promise.all([refreshManagedSkills(), refreshPresets()]);
        }}
      />

      <PresetDeployDialog
        open={deployDialogOpen}
        preset={preset}
        skills={memberSkills}
        tools={tools}
        initialToolKey={deployInitialToolKey}
        onClose={closeDeployDialog}
        onComplete={async () => {
          await Promise.all([refreshManagedSkills(), refreshTools()]);
        }}
      />

      <RenamePresetDialog
        open={editDialogOpen}
        currentName={preset.name}
        currentIcon={preset.icon}
        currentDescription={preset.description}
        onClose={() => setEditDialogOpen(false)}
        onRename={handleRenamePreset}
      />

      <ConfirmDialog
        open={deleteDialogOpen}
        message={t("preset.deleteConfirm", { name: preset.name })}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={handleDeletePreset}
      />
    </div>
  );
}
