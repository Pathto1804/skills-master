import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  LayoutGrid,
  List,
  CheckCircle2,
  Github,
  HardDrive,
  Globe,
  Layers,
  RefreshCw,
  RotateCcw,
  GitBranch,
  ArrowUpCircle,
  Wrench,
  Loader2,
  SquareCheck,
  Square,
  FolderTree,
  Pencil,
  Share2,
  Tag,
  Trash2,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cn, keepAvailable } from "../utils";
import { useApp } from "../context/AppContext";
import { useSkillViewMode } from "../hooks/useSkillViewMode";
import { useMultiSelect } from "../hooks/useMultiSelect";
import { useSkillDetailActions } from "../hooks/useSkillDetailActions";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { TagRenameDialog } from "../components/TagRenameDialog";
import { SkillDetailPanel } from "../components/SkillDetailPanel";
import { LegacyMigrationBanner } from "../components/LegacyMigrationBanner";
import { NewRepoSkillsNotice } from "../components/NewRepoSkillsNotice";
import { MultiSelectToolbar } from "../components/MultiSelectToolbar";
import { BatchTagDialog } from "../components/BatchTagDialog";
import { BatchPresetDialog } from "../components/BatchPresetDialog";
import { BatchSyncAgentDialog, type BatchSyncAgentMode } from "../components/BatchSyncAgentDialog";
import { HeldBackDialog } from "../components/HeldBackDialog";
import { CreatePresetDialog } from "../components/CreatePresetDialog";
import { SkillGroupHeader } from "../components/SkillGroupHeader";
import { AgentDots } from "../components/AgentDots";
import { skillAgentDots } from "../lib/agentDots";
import { CardActionMenu, type CardAction } from "../components/CardActionMenu";
import { SkillTagEditor } from "../components/SkillTagEditor";
import { SkillNoteEditor } from "../components/SkillNoteEditor";
import * as api from "../lib/tauri";
import { getTagColor, pruneStaleTagFilters, UNTAGGED_FILTER } from "../lib/skillTags";
import type {
  ManagedSkill,
  Preset,
  ToolInfo,
  GitBackupStatus,
} from "../lib/tauri";
import { getErrorMessage } from "../lib/error";
import { normalizeSkillSearch, skillSearchMatches } from "../lib/skillSearch";
import { countHiddenSelected, hiddenSelectionTexts } from "../lib/selectionVisibility";
import { buildSkillRows, renderedSkillIds, type SkillListRow } from "../lib/skillRows";
import {
  buildTagGroups,
  sourceGroupsToSkillGroups,
  UNTAGGED_GROUP_KEY,
  type SkillGroup,
} from "../lib/skillGroups";
import { LIBRARY_FILTERS, useSessionState } from "../hooks/useSessionState";
import { FilterMenu } from "../components/FilterMenu";
import {
  PresetPicker,
  UNASSIGNED_PRESET_FILTER,
  type PresetFilterCandidate,
} from "../components/PresetPicker";
import { TagFilterPills } from "../components/TagFilterPills";
import { channelCandidates } from "../lib/skillChannels";
import {
  buildSourceGroups,
  getSkillSourceInfo,
  sourceCandidates,
} from "../lib/skillSource";

type LibraryFilterMode = "all" | "deployed" | "undeployed";
type LibrarySortBy = "name" | "updated" | "deployed";

function getToolDisplayName(toolKey: string, tools: ToolInfo[]) {
  return tools.find((tool) => tool.key === toolKey)?.display_name || toolKey;
}

function centralDirName(skill: ManagedSkill) {
  return skill.central_path.split(/[\\/]/).filter(Boolean).pop() || skill.name;
}

export function MySkills() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    presets = [],
    tools,
    managedSkills: skills,
    loading = false,
    refreshPresets,
    refreshManagedSkills,
    refreshTools,
    detailSkillId,
    openSkillDetailById,
    closeSkillDetail,
    heldBackIds = [],
    setHeldBackIds = () => {},
    projects,
    refreshProjects,
  } = useApp();
  const [viewMode, setViewMode, groupBy, setGroupBy] = useSkillViewMode();
  const activeGroupBy = groupBy === "source" || groupBy === "tag" ? groupBy : "none";
  // Grouping is a view preference, so it persists; which groups are open is
  // session state, because a group the user expanded once is not a statement
  // about the next launch.
  // Explicit open/closed choice per source. A source the user never touched
  // keeps its default: a group of one starts open, since collapsing it by
  // default would hide the only skill it holds without saving a row.
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({});
  const [sourceSelection, setSourceSelection] = useSessionState<Set<string>>(`${LIBRARY_FILTERS}sources`, new Set());
  const [presetSelection, setPresetSelection] = useSessionState<Set<string>>(`${LIBRARY_FILTERS}presets`, new Set());
  const [filterMode, setFilterMode] = useSessionState<LibraryFilterMode>(`${LIBRARY_FILTERS}mode`, "all");
  const [customizedOnly, setCustomizedOnly] = useSessionState<boolean>(`${LIBRARY_FILTERS}customized`, false);
  const [updatesOnly, setUpdatesOnly] = useSessionState<boolean>(`${LIBRARY_FILTERS}updates`, false);
  const [sortBy, setSortBy] = useSessionState<LibrarySortBy>(`${LIBRARY_FILTERS}sort`, "name");
  // Which channel (`source_type`) a skill came through — git, skills.sh, a
  // site, a local install, an import. Distinct from the Source grouping below.
  const [channelFilters, setChannelFilters] = useSessionState<Set<string>>(`${LIBRARY_FILTERS}channels`, new Set());
  const [tagFilters, setTagFilters] = useSessionState<Set<string>>(`${LIBRARY_FILTERS}tags`, new Set());
  const [allTags, setAllTags] = useState<string[]>([]);
  // Tag management from the filter bar (#233): right-click a tag pill to
  // rename (dialog) or delete (confirm). Left-click stays "filter only".
  const [tagMenu, setTagMenu] = useState<{ tag: string; x: number; y: number } | null>(null);
  const [tagToRename, setTagToRename] = useState<string | null>(null);
  const [tagToDelete, setTagToDelete] = useState<string | null>(null);
  const [search, setSearch] = useSessionState(`${LIBRARY_FILTERS}search`, "");
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState(false);
  const [batchTagDialogOpen, setBatchTagDialogOpen] = useState(false);
  const [batchPresetDialogOpen, setBatchPresetDialogOpen] = useState(false);
  const [batchSyncDialogOpen, setBatchSyncDialogOpen] = useState(false);
  const [groupSyncSkills, setGroupSyncSkills] = useState<ManagedSkill[] | null>(null);
  const [groupPresetSkills, setGroupPresetSkills] = useState<ManagedSkill[] | null>(null);
  const [groupTagSkills, setGroupTagSkills] = useState<ManagedSkill[] | null>(null);
  const [saveGroupPreset, setSaveGroupPreset] = useState<{
    initialName: string;
    skills: ManagedSkill[];
  } | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [batchUpdating, setBatchUpdating] = useState(false);
  const [togglingTarget, setTogglingTarget] = useState<{ skillId: string; tool: string } | null>(null);
  const [gitStatus, setGitStatus] = useState<GitBackupStatus | null>(null);
  const [gitRemoteConfig, setGitRemoteConfig] = useState("");
  const [tagEditSkillId, setTagEditSkillId] = useState<string | null>(null);
  const [menuSkillId, setMenuSkillId] = useState<string | null>(null);
  const [agentsSkillId, setAgentsSkillId] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState("");
  const [noteEditSkillId, setNoteEditSkillId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState("");
  const [mergeReviewSkillId, setMergeReviewSkillId] = useState<string | null>(null);

  const {
    checkingSkillId,
    updatingSkillId,
    deletingIds,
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
    handleAddTag: addSkillTag,
    handleRemoveTag,
    handleSaveNote: saveSkillNote,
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
    onSkillRefreshed: (skillId) => {
      setHeldBackIds((prev) => prev.filter((id) => id !== skillId));
    },
  });

  const presetById = useMemo(
    () => new Map(presets.map((preset) => [preset.id, preset])),
    [presets]
  );

  useEffect(() => {
    if (loading) return;
    setPresetSelection((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (id === UNASSIGNED_PRESET_FILTER || presetById.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [loading, presetById, setPresetSelection]);

  // Skills with an unresolved sync conflict get a "needs attention" badge
  // that jumps to the Backup page (merge-engine design §4 UI).
  const [conflictIds, setConflictIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    api.gitBackupPendingConflicts()
      .then((rows) => setConflictIds(new Set(rows.map((row) => row.skill_id))))
      .catch(() => setConflictIds(new Set()));
  }, [skills]);

  const refreshAllTags = async () => {
    try {
      const tags = await api.getAllTags();
      setAllTags(tags);
    } catch {
      // not critical
    }
  };

  useEffect(() => {
    refreshAllTags();
  }, [skills]);

  // Prune tag filters whose pill disappeared (e.g. its last skill was deleted),
  // otherwise a stale filter silently hides everything. An empty skill list
  // says nothing about which tags are valid, so wait for one before pruning.
  // A tag still carried by a loaded skill counts as available even when it is
  // missing from `allTags`: that list is refetched asynchronously and lags
  // `skills`, and in that window a rename would otherwise drop the filter that
  // `replaceTagInFilters` just moved onto the new name.
  useEffect(() => {
    if (skills.length === 0) return;
    const hasUntagged = skills.some((skill) => skill.tags.length === 0);
    const available = [...allTags, ...skills.flatMap((skill) => skill.tags)];
    setTagFilters((prev) => pruneStaleTagFilters(prev, available, hasUntagged));
  }, [allTags, skills, setTagFilters]);

  useEffect(() => {
    if (skills.length === 0) return;
    const availableChannels = channelCandidates(skills).map((c) => c.key);
    const availableSources = sourceCandidates(skills).map((c) => c.key);
    setChannelFilters((prev) => keepAvailable(prev, availableChannels));
    setSourceSelection((prev) => keepAvailable(prev, availableSources));
  }, [skills, setChannelFilters, setSourceSelection]);

  // Close the tag context menu on Escape (click-outside is handled by its backdrop).
  useEffect(() => {
    if (!tagMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTagMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tagMenu]);

  const toggleFilter = (set: Set<string>, value: string): Set<string> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const hasCustomizedSkill = useMemo(() => skills.some((s) => Boolean(s.customized)), [skills]);

  useEffect(() => {
    if (!hasCustomizedSkill && customizedOnly) {
      setCustomizedOnly(false);
    }
  }, [hasCustomizedSkill, customizedOnly, setCustomizedOnly]);

  // One definition of "a search is in progress": the same normalization that
  // decides which skills match, so a query of `-` or `_` cannot open every
  // Source while filtering nothing.
  const normalizedQuery = normalizeSkillSearch(search);

  // A filter can outlive the control that set it (the tag row hides itself once
  // no tag is left), so the empty state carries the way out. `filterMode` is
  // reset too — its control never hides, but a button labelled "clear filters"
  // that leaves one of them on is a lie.
  const hasActiveFilters =
    normalizedQuery !== "" ||
    channelFilters.size > 0 ||
    tagFilters.size > 0 ||
    sourceSelection.size > 0 ||
    presetSelection.size > 0 ||
    filterMode !== "all" ||
    customizedOnly ||
    updatesOnly;
  const clearFilters = () => {
    setSearch("");
    setChannelFilters(new Set());
    setTagFilters(new Set());
    setSourceSelection(new Set());
    setPresetSelection(new Set());
    setFilterMode("all");
    setCustomizedOnly(false);
    setUpdatesOnly(false);
  };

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

  const {
    filtered,
    presetOptions,
    unassignedCount,
    preSelectionSourceGroups,
  } = useMemo(() => {
    const baseFiltered = skills.filter((skill) => {
      const displayName = skillDisplayNames.get(skill.id) || skill.name;
      const matchesSearch = skillSearchMatches(normalizedQuery, [
        skill.name,
        displayName,
        centralDirName(skill),
        skill.description,
        skill.note,
      ]);
      if (!matchesSearch) return false;

      if (channelFilters.size > 0 && !channelFilters.has(skill.source_type)) return false;

      if (tagFilters.size > 0) {
        const wantUntagged = tagFilters.has(UNTAGGED_FILTER);
        const matchUntagged = wantUntagged && skill.tags.length === 0;
        const matchTag = skill.tags.some((t) => tagFilters.has(t));
        if (!matchUntagged && !matchTag) return false;
      }

      if (customizedOnly && !skill.customized) return false;
      if (updatesOnly && !(skill.update_status === "update_available" && canRefresh(skill))) return false;

      if (filterMode === "deployed") return skill.targets.length > 0;
      if (filterMode === "undeployed") return skill.targets.length === 0;
      return true;
    });

    const compareSkills = (a: ManagedSkill, b: ManagedSkill) => {
      const aName = skillDisplayNames.get(a.id) || a.name;
      const bName = skillDisplayNames.get(b.id) || b.name;
      if (sortBy === "updated") {
        if (b.updated_at !== a.updated_at) return b.updated_at - a.updated_at;
      } else if (sortBy === "deployed") {
        const aDeployed = a.targets.length > 0 ? 0 : 1;
        const bDeployed = b.targets.length > 0 ? 0 : 1;
        if (aDeployed !== bDeployed) return aDeployed - bDeployed;
      }
      const byName = aName.localeCompare(bName);
      return byName !== 0 ? byName : a.id.localeCompare(b.id);
    };

    const matchesPreset = (skill: ManagedSkill) => {
      if (presetSelection.size === 0) return true;
      const wantUnassigned = presetSelection.has(UNASSIGNED_PRESET_FILTER);
      const matchUnassigned = wantUnassigned && skill.preset_ids.length === 0;
      const matchPreset = skill.preset_ids.some((id) => presetSelection.has(id));
      return matchUnassigned || matchPreset;
    };

    const sourceCandidateBase = baseFiltered.filter(matchesPreset).sort(compareSkills);
    const groups = buildSourceGroups(sourceCandidateBase);

    const presetCandidateBase =
      sourceSelection.size === 0
        ? baseFiltered
        : baseFiltered.filter((skill) => sourceSelection.has(getSkillSourceInfo(skill).key));
    const presetCounts = new Map<string, number>();
    let unassigned = 0;
    for (const skill of presetCandidateBase) {
      if (skill.preset_ids.length === 0) {
        unassigned += 1;
      } else {
        for (const pid of skill.preset_ids) {
          presetCounts.set(pid, (presetCounts.get(pid) ?? 0) + 1);
        }
      }
    }
    const presetCandidates: PresetFilterCandidate[] = presets
      .map((preset) => ({
        id: preset.id,
        name: preset.name,
        count: presetCounts.get(preset.id) ?? 0,
      }))
      .filter((candidate) => candidate.count > 0 || presetSelection.has(candidate.id));

    const finalFiltered =
      sourceSelection.size === 0
        ? sourceCandidateBase
        : sourceCandidateBase.filter((skill) =>
            sourceSelection.has(getSkillSourceInfo(skill).key)
          );

    return {
      filtered: finalFiltered,
      presetOptions: presetCandidates,
      unassignedCount: unassigned,
      preSelectionSourceGroups: groups,
    };
  }, [
    skills,
    presets,
    skillDisplayNames,
    normalizedQuery,
    channelFilters,
    tagFilters,
    sourceSelection,
    presetSelection,
    filterMode,
    customizedOnly,
    updatesOnly,
    canRefresh,
    sortBy,
  ]);

  // Without a source selection the groups from above already describe
  // `filtered`; only a narrowing selection forces a rebuild. That rebuild must
  // keep the labels of the pre-selection groups: path labels are
  // disambiguated against the other paths, so a group rebuilt from the
  // survivors alone would read `skills` again instead of `a/skills`.
  const activeGroups = useMemo<SkillGroup[] | null>(() => {
    if (activeGroupBy === "tag") {
      return buildTagGroups(filtered);
    }
    if (activeGroupBy === "source") {
      if (sourceSelection.size === 0) {
        return sourceGroupsToSkillGroups(preSelectionSourceGroups);
      }
      const labels = new Map(preSelectionSourceGroups.map((group) => [group.key, group.label]));
      return sourceGroupsToSkillGroups(
        buildSourceGroups(filtered).map((group) => {
          const known = labels.get(group.key);
          return known === undefined ? group : { ...group, label: known };
        })
      );
    }
    return null;
  }, [activeGroupBy, sourceSelection.size, preSelectionSourceGroups, filtered]);

  // A search forces every group open: a query that matched something inside a
  // collapsed group would otherwise look like no match at all.
  const searching = normalizedQuery !== "";
  const sourceRows = useMemo<SkillListRow[]>(
    () =>
      buildSkillRows({
        groups: activeGroups,
        skills: filtered,
        openByGroup: groupOpen,
        searching,
      }),
    [activeGroups, filtered, groupOpen, searching]
  );

  const {
    isMultiSelect, setIsMultiSelect,
    selectedIds,
    toggleSelect,
    selectMany,
    isAllSelected,
    handleSelectAll,
    exitMultiSelect,
  } = useMultiSelect({
    items: skills,
    // Collapsing a group is a display choice, so the selection still covers the
    // whole filtered list: select-all and bulk delete must not be bounded by
    // which groups happen to be open.
    filtered,
    getKey: (s) => s.id,
    isItemActive: () => true,
    filterSignal: JSON.stringify([
      search,
      [...channelFilters].sort(),
      [...tagFilters].sort(),
      [...sourceSelection].sort(),
      [...presetSelection].sort(),
      filterMode,
      customizedOnly,
    ]),
    escapeEnabled:
      !batchTagDialogOpen &&
      !batchSyncDialogOpen &&
      !batchDeleteConfirm &&
      !groupSyncSkills &&
      !groupTagSkills &&
      !saveGroupPreset,
  });

  // Selected skills with no row on screen: the skills of a Source collapsed
  // after they were picked, the ones select-all swept up while collapsed, and
  // ones a filter no longer matches since they were picked (removing a tag the
  // tag filter is on, say). Bulk actions run on the selection, not on the
  // rendered rows, so this is the gap between what the user selected and what
  // they can count.
  const hiddenSelectedCount = useMemo(
    () =>
      isMultiSelect ? countHiddenSelected(selectedIds, renderedSkillIds(sourceRows)) : 0,
    [isMultiSelect, sourceRows, selectedIds]
  );
  const hiddenTexts = hiddenSelectionTexts(t, selectedIds.size, hiddenSelectedCount);

  const selectedSkill = useMemo(
    () => skills.find((skill) => skill.id === detailSkillId) || null,
    [detailSkillId, skills]
  );

  const refreshGitStatus = useCallback(async () => {
    try {
      await api.gitBackupFetch().catch(() => {});
      const status = await api.gitBackupStatus();
      setGitStatus(status);
    } catch {
      // not critical
    }
  }, []);

  // Local-only status refresh: no `git fetch`, so it can fire from
  // dependency-driven effects without driving the file-watcher → refresh
  // → fetch feedback loop.
  const refreshGitStatusLocal = useCallback(async () => {
    try {
      const status = await api.gitBackupStatus();
      setGitStatus(status);
    } catch {
      // not critical
    }
  }, []);

  useEffect(() => {
    (async () => {
      const savedRemote = (await api.getSettings("git_backup_remote_url").catch(() => null))?.trim() || "";
      const status = await api.gitBackupStatus().catch(() => null);
      setGitStatus(status);
      // The saved setting is the single source of truth. Do not backfill from
      // `.git/config` — that made a cleared URL reappear after disconnect (#260).
      setGitRemoteConfig(savedRemote);
    })();
  }, []);

  useEffect(() => {
    const handleWindowFocus = () => {
      refreshGitStatus();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshGitStatus();
      }
    };

    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [refreshGitStatus]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refreshGitStatusLocal();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [skills, refreshGitStatusLocal]);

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

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    try {
      const result = await api.deleteManagedSkills(ids);
      if (selectedSkill && ids.includes(selectedSkill.id) && !result.failed.includes(selectedSkill.id)) {
        closeSkillDetail();
      }
      if (result.deleted > 0) {
        toast.success(t("mySkills.batchDeleted", { count: result.deleted }));
      }
      if (result.failed.length > 0) {
        toast.error(t("mySkills.batchDeleteFailed", { count: result.failed.length }));
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      exitMultiSelect();
      setBatchDeleteConfirm(false);
      await Promise.all([refreshManagedSkills(), refreshPresets()]);
    }
  };

  const handleEditTagsForSkills = async (
    targetSkills: ManagedSkill[],
    adds: string[],
    removes: string[]
  ) => {
    const ids = Array.from(new Set(targetSkills.map((s) => s.id)));
    if (ids.length === 0) return;
    try {
      const result = await api.batchEditSkillTags(ids, adds, removes);
      if (result.updated > 0) {
        toast.success(t("mySkills.batchTagsUpdated", { count: result.updated }));
      }
      await Promise.all([refreshManagedSkills(), refreshAllTags()]);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    }
  };

  const handleApplyPresetsForSkills = async (
    targetSkills: ManagedSkill[],
    adds: string[],
    removes: string[],
    createNames: string[]
  ) => {
    const ids = Array.from(new Set(targetSkills.map((s) => s.id)));
    if (ids.length === 0) return;
    try {
      let changedGroups = 0;
      for (const presetId of adds) {
        await api.setPresetSkillsBatch(presetId, ids, true);
        changedGroups += 1;
      }
      for (const presetId of removes) {
        await api.setPresetSkillsBatch(presetId, ids, false);
        changedGroups += 1;
      }
      for (const name of createNames) {
        const created = await api.createPreset(name);
        await api.setPresetSkillsBatch(created.id, ids, true);
        changedGroups += 1;
      }
      if (changedGroups > 0) {
        toast.success(t("mySkills.batchPresetsUpdated", { count: ids.length }));
      }
      await Promise.all([refreshManagedSkills(), refreshPresets()]);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      await Promise.all([refreshManagedSkills(), refreshPresets()]);
    }
  };

  const handleSyncAgentsForSkills = async (
    targetSkills: ManagedSkill[],
    agentKeys: string[],
    mode: BatchSyncAgentMode
  ) => {
    let changed = 0;
    let failed = 0;
    for (const skill of targetSkills) {
      for (const agentKey of agentKeys) {
        const isDeployed = skill.targets.some((target) => target.tool === agentKey);
        if (mode === "deploy" && isDeployed) continue;
        if (mode === "undeploy" && !isDeployed) continue;
        try {
          if (mode === "deploy") await api.syncSkillToTool(skill.id, agentKey);
          else await api.unsyncSkillFromTool(skill.id, agentKey);
          changed++;
        } catch {
          failed++;
        }
      }
    }
    if (changed > 0) {
      toast.success(
        mode === "deploy"
          ? t("mySkills.batchSynced", { count: changed })
          : t("mySkills.batchUndeployed", { count: changed })
      );
    }
    if (failed > 0) {
      toast.error(
        mode === "deploy"
          ? t("mySkills.batchSyncFailed", { count: failed })
          : t("mySkills.batchUndeployFailed", { count: failed })
      );
    }
    await Promise.all([refreshManagedSkills(), refreshTools()]);
  };

  const handleUpdateSkillBatch = async (targetSkills: ManagedSkill[]) => {
    const refreshableSkills = targetSkills.filter(canRefresh);
    if (refreshableSkills.length === 0) return;

    setBatchUpdating(true);
    try {
      const result = await api.batchUpdateSkills(refreshableSkills.map((skill) => skill.id));
      if (result.refreshed > 0) {
        toast.success(t("mySkills.batchUpdated", { count: result.refreshed }));
      }
      if (result.source_gone.length > 0) {
        toast.info(t("mySkills.batchSourceGone", { count: result.source_gone.length }));
      }
      if (result.unchanged > 0) {
        toast.info(t("mySkills.batchAlreadyUpToDate", { count: result.unchanged }));
      }
      if (result.held_back_ids.length > 0) {
        setHeldBackIds(result.held_back_ids);
      }
      if (result.skipped_customized && result.skipped_customized.length > 0) {
        toast.warning(
          t("mySkills.batchSkippedCustomized", {
            count: result.skipped_customized.length,
            names: result.skipped_customized.slice(0, 3).join("、"),
          })
        );
      }
      if (result.failed.length > 0) {
        toast.error(t("mySkills.batchUpdateFailed", { count: result.failed.length }));
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      await refreshManagedSkills();
      setBatchUpdating(false);
    }
  };

  const handleBatchRefresh = async () => {
    await handleUpdateSkillBatch(skills.filter((skill) => selectedIds.has(skill.id)));
  };

  const handleCreatePresetFromGroup = async (
    name: string,
    description?: string,
    icon?: string
  ) => {
    if (!saveGroupPreset) return;
    const ids = Array.from(new Set(saveGroupPreset.skills.map((s) => s.id)));
    const created = await api.createPreset(name, description, icon);
    if (ids.length > 0) {
      await api.setPresetSkillsBatch(created.id, ids, true);
    }
    await Promise.all([refreshPresets(), refreshManagedSkills()]);
    toast.success(
      t("mySkills.groupHeader.savedAsPreset", {
        name: created.name,
        count: ids.length,
      })
    );
    navigate(`/presets/${created.id}`);
  };

  const handleUpdateAvailableSkills = async () => {
    const updatableSkills = skills.filter(
      (skill) => skill.update_status === "update_available" && canRefresh(skill)
    );
    if (updatableSkills.length === 0) return;

    setBatchUpdating(true);
    try {
      const result = await api.batchUpdateSkills(updatableSkills.map((skill) => skill.id));
      if (result.refreshed > 0) {
        toast.success(t("mySkills.batchUpdated", { count: result.refreshed }));
      }
      if (result.source_gone.length > 0) {
        toast.info(t("mySkills.batchSourceGone", { count: result.source_gone.length }));
      }
      if (result.unchanged > 0) {
        toast.info(t("mySkills.batchAlreadyUpToDate", { count: result.unchanged }));
      }
      if (result.held_back_ids.length > 0) {
        setHeldBackIds(result.held_back_ids);
      }
      if (result.skipped_customized && result.skipped_customized.length > 0) {
        toast.warning(
          t("mySkills.batchSkippedCustomized", {
            count: result.skipped_customized.length,
            names: result.skipped_customized.slice(0, 3).join("、"),
          })
        );
      }
      if (result.failed.length > 0) {
        toast.error(t("mySkills.batchUpdateFailed", { count: result.failed.length }));
      }
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      await refreshManagedSkills();
      setBatchUpdating(false);
    }
  };

  const handleCheckAllUpdates = async () => {
    setCheckingAll(true);
    try {
      await api.checkAllSkillUpdates(true);
      toast.success(t("mySkills.updateActions.checkedAll"));
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      await refreshManagedSkills();
      setCheckingAll(false);
    }
  };

  /** Resolves true when the tag was added. */
  const handleAddTag = async (skill: ManagedSkill, inputValue?: string): Promise<boolean> => {
    const added = await addSkillTag(skill, inputValue ?? tagInput);
    setTagInput("");
    if (added) {
      setTagEditSkillId(null);
    }
    return added;
  };

  // Replace `oldTag` with `newTag` in the active filter set so the current
  // filtering survives a rename/delete.
  const replaceTagInFilters = (oldTag: string, newTag?: string) =>
    setTagFilters((prev) => {
      if (!prev.has(oldTag)) return prev;
      const next = new Set(prev);
      next.delete(oldTag);
      if (newTag) next.add(newTag);
      return next;
    });

  // Throws on failure so the rename dialog stays open (it only closes after a
  // resolved onRename), matching how RenamePresetDialog behaves.
  const handleRenameTag = async (newName: string) => {
    const oldName = tagToRename;
    if (oldName === null) return;
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return;
    try {
      await api.renameTag(oldName, trimmed);
      replaceTagInFilters(oldName, trimmed);
      toast.success(t("mySkills.tags.tagRenamed"));
      await refreshManagedSkills();
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      throw error;
    }
  };

  const handleDeleteTag = async () => {
    const tag = tagToDelete;
    if (tag === null) return;
    try {
      await api.deleteTag(tag);
      replaceTagInFilters(tag);
      toast.success(t("mySkills.tags.tagDeleted"));
      await refreshManagedSkills();
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    }
  };

  type GitToolbarMode =
    | "loading"
    | "uninitialized"
    | "needs_remote"
    | "needs_fix"
    | "up_to_date"
    | "pending_changes";

  const getGitToolbarMode = (): GitToolbarMode => {
    if (!gitStatus) return "loading";
    if (!gitStatus.is_repo) return "uninitialized";
    if (!gitStatus.remote_url && !gitRemoteConfig) return "needs_remote";
    if (
      gitStatus.upstream_health === "unrelated_histories"
      || gitStatus.upstream_health === "detached"
    ) {
      return "needs_fix";
    }
    // First-push case: remote is set but upstream tracking is not yet established.
    // Treat as a normal pending sync — the push path will set upstream automatically.
    if (gitStatus.upstream_health === "no_upstream") {
      return "pending_changes";
    }
    if (gitStatus.has_changes || gitStatus.ahead > 0 || gitStatus.behind > 0) {
      return "pending_changes";
    }
    return "up_to_date";
  };

  const getGitStatusMeta = (mode: GitToolbarMode) => {
    if (mode === "loading") {
      return {
        icon: Loader2,
        label: t("backup.status.loading"),
        className: "text-muted",
        iconClassName: "animate-spin",
      };
    }
    if (mode === "uninitialized" || mode === "needs_remote") {
      return {
        icon: GitBranch,
        label: t("backup.status.notConnected"),
        className: "text-muted",
        iconClassName: "",
      };
    }
    if (mode === "needs_fix") {
      return {
        icon: Wrench,
        label: t("backup.status.needsFix"),
        className: "text-red-500",
        iconClassName: "",
      };
    }
    if (mode === "pending_changes") {
      return {
        icon: ArrowUpCircle,
        label: t("backup.status.pending"),
        className: "text-amber-600 dark:text-amber-400",
        iconClassName: "",
      };
    }
    return {
      icon: CheckCircle2,
      label: t("backup.status.synced"),
      className: "text-muted",
      iconClassName: "",
    };
  };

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

  const anyRefreshableSelected = useMemo(
    () => skills.some((skill) => selectedIds.has(skill.id) && canRefresh(skill)),
    [skills, selectedIds, canRefresh]
  );
  const availableUpdateCount = useMemo(
    () => skills.filter((skill) => skill.update_status === "update_available" && canRefresh(skill)).length,
    [skills, canRefresh]
  );
  const refreshableSelectedCount = useMemo(
    () => skills.filter((skill) => selectedIds.has(skill.id) && canRefresh(skill)).length,
    [skills, selectedIds, canRefresh]
  );

  const sourceTypeLabel = (skill: ManagedSkill) =>
    skill.source_type === "skillssh" ? "skills.sh" : skill.source_type;

  /** Persist the local note. Note lives only in skill_notes, never in SKILL.md. */
  const handleSaveNote = async (skill: ManagedSkill, rawValue: string) => {
    setNoteEditSkillId(null);
    setNoteInput("");
    await saveSkillNote(skill, rawValue);
  };

  /** For the menu of a card or a row; the detail sheet has a field for it. */
  const noteAction = (skill: ManagedSkill): CardAction => ({
    key: "note",
    label: skill.note ? t("mySkills.editNote") : t("mySkills.notePlaceholder"),
    icon: <Pencil className="h-3.5 w-3.5" />,
    onSelect: () => { setNoteEditSkillId(skill.id); setNoteInput(skill.note ?? ""); },
  });

  const noteEditor = (skill: ManagedSkill, className?: string) => (
    <SkillNoteEditor
      className={className}
      note={skill.note ?? ""}
      placeholder={t("mySkills.notePlaceholder")}
      editing={noteEditSkillId === skill.id}
      value={noteInput}
      onValueChange={setNoteInput}
      onStartEditing={() => { setNoteEditSkillId(skill.id); setNoteInput(skill.note ?? ""); }}
      onStopEditing={() => { setNoteEditSkillId(null); setNoteInput(""); }}
      onCommit={(value) => { void handleSaveNote(skill, value); }}
    />
  );

  const statusBadge = (skill: ManagedSkill) => {
    if (skill.update_status === "update_available") {
      return {
        label: "Update",
        className: "bg-amber-500/12 text-amber-600 dark:text-amber-400",
      };
    }
    if (skill.update_status === "source_gone") {
      return {
        label: t("mySkills.updateStatus.sourceGone"),
        className: "bg-surface-active text-muted",
      };
    }
    if (skill.update_status === "source_missing") {
      return {
        label: t("mySkills.updateStatus.sourceMissing"),
        className: "bg-red-500/10 text-red-600 dark:text-red-300",
      };
    }
    if (skill.update_status === "error") {
      return {
        label: t("mySkills.updateStatus.error"),
        className: "bg-red-500/10 text-red-600 dark:text-red-300",
      };
    }
    return null;
  };

  return (
    <div className="app-page">
      <div className="app-page-header pr-2 pb-1 flex items-center justify-between gap-3">
        <h1 className="app-page-title flex items-center gap-2">
          {t("mySkills.title")}
          <span className="app-badge">
            {skills.length}
          </span>
        </h1>

      </div>

      <LegacyMigrationBanner />

      <NewRepoSkillsNotice library={skills} />

      <div className="app-toolbar">
        <div className="flex flex-1 items-center gap-3">
          <div className="relative w-full min-w-[200px] max-w-[280px]">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("mySkills.searchPlaceholder")}
              className="app-input w-full pl-9 font-medium"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <div className="app-segmented app-toolbar-segmented shrink-0">
            {(["all", "deployed", "undeployed"] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setFilterMode(mode)}
                className={cn(
                  "app-segmented-button",
                  filterMode === mode && "app-segmented-button-active"
                )}
              >
                {t(`mySkills.filters.${mode}`)}
              </button>
            ))}
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as LibrarySortBy)}
            aria-label={t("mySkills.sort.label")}
            className="app-input shrink-0 bg-surface text-[13px] font-medium"
          >
            <option value="name">{t("mySkills.sort.name")}</option>
            <option value="updated">{t("mySkills.sort.updated")}</option>
            <option value="deployed">{t("mySkills.sort.deployed")}</option>
          </select>

        </div>

        {/* Keep all library actions in one toolbar so they wrap together. */}
        <div className="flex items-center gap-3">
          <div className="app-segmented app-toolbar-segmented shrink-0">
            {(() => {
              const mode = getGitToolbarMode();
              const meta = getGitStatusMeta(mode);
              const Icon = meta.icon;
              return (
                <button
                  type="button"
                  onClick={() => navigate("/backup")}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-3 py-2 text-[13px] font-medium transition-colors hover:bg-surface-hover hover:text-secondary",
                    meta.className
                  )}
                  title={t("sidebar.backup")}
                >
                  <Icon className={cn("h-3.5 w-3.5", meta.iconClassName)} />
                  {meta.label}
                </button>
              );
            })()}
            <button
              onClick={handleCheckAllUpdates}
              disabled={checkingAll}
              className="ml-2 mr-2 inline-flex items-center gap-1 rounded-md border-l border-border-subtle pl-4 pr-3 py-2 text-[13px] font-medium text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", checkingAll && "animate-spin")} />
              {t("mySkills.updateActions.checkAll")}
            </button>
            <button
              onClick={handleUpdateAvailableSkills}
              disabled={batchUpdating || availableUpdateCount === 0}
              className="mr-2 inline-flex items-center gap-1 rounded-md px-3 py-2 text-[13px] font-medium text-accent-light transition-colors hover:bg-accent-bg disabled:opacity-50"
            >
              <RotateCcw className={cn("h-3.5 w-3.5", batchUpdating && "animate-spin")} />
              {t("mySkills.updateActions.updateAvailable", { count: availableUpdateCount })}
            </button>
            <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 self-center bg-border-subtle" />
            <button
              onClick={() => setViewMode("grid")}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                viewMode === "grid" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                viewMode === "list" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
            >
              <List className="h-4 w-4" />
            </button>
            <button
              onClick={() => setGroupBy(activeGroupBy === "source" ? "none" : "source")}
              aria-pressed={activeGroupBy === "source"}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                activeGroupBy === "source" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
              title={t("mySkills.groupBySource")}
              aria-label={t("mySkills.groupBySource")}
            >
              <FolderTree className="h-4 w-4" />
            </button>
            <button
              onClick={() => setGroupBy(activeGroupBy === "tag" ? "none" : "tag")}
              aria-pressed={activeGroupBy === "tag"}
              className={cn(
                "rounded-md p-2 transition-colors outline-none",
                activeGroupBy === "tag" ? "bg-surface-active text-secondary" : "text-muted hover:text-tertiary"
              )}
              title={t("mySkills.groupByTag")}
              aria-label={t("mySkills.groupByTag")}
            >
              <Tag className="h-4 w-4" />
            </button>

            {/* Selection can stay active in either view. */}
            <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 self-center bg-border-subtle" />
            <button
              type="button"
              aria-pressed={isMultiSelect}
              onClick={() => isMultiSelect ? exitMultiSelect() : setIsMultiSelect(true)}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1.5 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-border",
                isMultiSelect && "app-segmented-button-active hover:bg-surface-active hover:text-secondary"
              )}
            >
              <SquareCheck className="h-4 w-4" />
              {isMultiSelect ? t("mySkills.cancelSelect") : t("mySkills.selectMode")}
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-start gap-1.5 px-1 -mt-2 -mb-3">
        <FilterMenu
          skills={skills}
          channels={channelFilters}
          sources={sourceSelection}
          onChange={(channels, sources) => {
            setChannelFilters(channels);
            setSourceSelection(sources);
          }}
        />
        <PresetPicker
          candidates={presetOptions}
          selected={presetSelection}
          onChange={setPresetSelection}
          unassignedCount={unassignedCount}
        />
        {(availableUpdateCount > 0 || updatesOnly) && (
          <button
            type="button"
            aria-pressed={updatesOnly}
            onClick={() => setUpdatesOnly((prev) => !prev)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors tabular-nums",
              updatesOnly
                ? "border-accent-border bg-accent-bg text-accent-light"
                : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary"
            )}
          >
            {t("mySkills.updatesOnly", { count: availableUpdateCount })}
          </button>
        )}
        {hasCustomizedSkill && (
          <button
            type="button"
            aria-pressed={customizedOnly}
            onClick={() => setCustomizedOnly((prev) => !prev)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
              customizedOnly
                ? "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary"
            )}
          >
            {t("mySkills.customizedBadge")}
          </button>
        )}
        {allTags.length > 0 && (
          <>
            <span className="mx-0.5 mt-1.5 h-3 w-px shrink-0 bg-border-subtle" />
            <TagFilterPills
              tags={allTags}
              selected={tagFilters}
              onToggle={(tag) => setTagFilters(toggleFilter(tagFilters, tag))}
              onClear={() => setTagFilters(new Set())}
              hasUntagged={skills.some((s) => s.tags.length === 0)}
              onTagContextMenu={(tag, event) =>
                setTagMenu({
                  tag,
                  x: Math.min(event.clientX, window.innerWidth - 160),
                  y: Math.min(event.clientY, window.innerHeight - 90),
                })
              }
            />
          </>
        )}
      </div>

      {isMultiSelect && (
        <MultiSelectToolbar
          selectedCount={selectedIds.size}
          isAllSelected={isAllSelected}
          actions={[
            {
              key: "sync",
              label: t("mySkills.batchSyncAgents", { count: selectedIds.size }),
              icon: <Share2 className="h-3.5 w-3.5" />,
              onSelect: () => setBatchSyncDialogOpen(true),
            },
            {
              key: "presets",
              label: t("mySkills.batchManagePresets", { count: selectedIds.size }),
              icon: <Layers className="h-3.5 w-3.5" />,
              onSelect: () => setBatchPresetDialogOpen(true),
            },
            {
              key: "tags",
              label: t("mySkills.batchEditTags", { count: selectedIds.size }),
              icon: <Tag className="h-3.5 w-3.5" />,
              onSelect: () => setBatchTagDialogOpen(true),
            },
            ...(anyRefreshableSelected
              ? [{
                  key: "update",
                  label: t("mySkills.batchUpdate", { count: refreshableSelectedCount }),
                  icon: <RotateCcw className="h-3.5 w-3.5" />,
                  busy: batchUpdating,
                  onSelect: handleBatchRefresh,
                }]
              : []),
          ]}
          overflowActions={[
            {
              key: "delete",
              tone: "danger" as const,
              label: t("mySkills.deleteSelected", { count: selectedIds.size }),
              icon: <Trash2 className="h-3.5 w-3.5" />,
              onSelect: () => setBatchDeleteConfirm(true),
            },
          ]}
          labels={{
            hint: t("mySkills.selectHint"),
            selected: t("mySkills.selectedCount", { count: selectedIds.size }),
            hiddenSelected: hiddenTexts.toolbarNote,
            selectAll: t("mySkills.selectAll"),
            deselectAll: t("mySkills.deselectAll"),
            cancel: t("common.cancel"),
            more: t("mySkills.moreActions"),
          }}
          onSelectAll={handleSelectAll}
          onCancel={exitMultiSelect}
        />
      )}

      {filtered.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center pb-20 text-center">
          <Layers className="mb-4 h-12 w-12 text-faint" />
          <h3 className="mb-1.5 text-[14px] font-semibold text-tertiary">{t("mySkills.noSkills")}</h3>
          <p className="text-[13px] text-muted">
            {skills.length === 0 ? t("mySkills.addFirst") : t("mySkills.noMatch")}
          </p>
          {hasActiveFilters && (
            <button onClick={clearFilters} className="app-button-secondary mt-4">
              {t("mySkills.clearFilters")}
            </button>
          )}
        </div>
      ) : (
          <div
            className={cn(
              "pb-8",
              viewMode === "grid"
                ? "grid grid-cols-2 gap-3 lg:grid-cols-3"
                : "flex flex-col gap-0.5"
            )}
          >
          {sourceRows.map((row) => {
            if (row.kind === "group") {
              const label =
                row.group.kind === "tag"
                  ? (row.group.label ?? t("mySkills.tags.untagged"))
                  : (row.group.label || t("mySkills.filterMenu.unknownSource"));
              const refreshableInGroup = row.group.skills.filter(canRefresh);

              return (
                <SkillGroupHeader
                  key={`group-${row.group.key}`}
                  group={row.group}
                  label={label}
                  expanded={row.expanded}
                  collapsible={row.collapsible}
                  onToggleExpand={() =>
                    setGroupOpen((prev) => ({ ...prev, [row.group.key]: !row.expanded }))
                  }
                  isMultiSelect={isMultiSelect}
                  selectedIds={selectedIds}
                  onToggleGroupSelect={(ids, select) => selectMany(ids, select)}
                  onSyncGroupToAgents={(groupSkills) => setGroupSyncSkills(groupSkills)}
                  onManageGroupPresets={(groupSkills) => setGroupPresetSkills(groupSkills)}
                  onEditGroupTags={(groupSkills) => setGroupTagSkills(groupSkills)}
                  onSaveGroupAsPreset={(suggestedName, groupSkills) =>
                    setSaveGroupPreset({
                      initialName: row.group.key === UNTAGGED_GROUP_KEY ? "" : suggestedName,
                      skills: groupSkills,
                    })
                  }
                  refreshableSkills={refreshableInGroup}
                  onBatchUpdateGroup={(groupSkills) => {
                    void handleUpdateSkillBatch(groupSkills);
                  }}
                  batchUpdating={batchUpdating}
                  className={viewMode === "grid" ? "col-span-full" : undefined}
                />
              );
            }

            const skill = row.skill;
            const isDeployed = skill.targets.length > 0;
            const skillPresets = skill.preset_ids
              .map((id) => presetById.get(id))
              .filter((preset): preset is Preset => Boolean(preset));
            const visiblePresets = skillPresets.slice(0, 2);
            const extraPresetCount = skillPresets.length - visiblePresets.length;
            const badge = statusBadge(skill);
            const hasUpdate =
              skill.update_status === "update_available" && canRefresh(skill);
            // The header pill is hidden in multi-select, so the body badge has to
            // take over — otherwise the update state vanishes entirely.
            const showUpdatePill = hasUpdate && !isMultiSelect;
            const isMissingLocalSource =
              skill.update_status === "source_missing"
              && (skill.source_type === "local" || skill.source_type === "import");
            const displayName = skillDisplayNames.get(skill.id) || skill.name;

            if (viewMode === "grid") {
              return (
                <div
                  key={row.rowKey}
                  className={cn(
                    "app-panel group relative flex h-full cursor-pointer flex-col shadow-card transition-all hover:-translate-y-px hover:border-border hover:shadow-card-hover",
                    (tagEditSkillId === skill.id || menuSkillId === skill.id || agentsSkillId === skill.id) && "z-30",
                    isMultiSelect && selectedIds.has(skill.id) && "ring-1 ring-accent border-accent/40"
                  )}
                  onClick={() =>
                    isMultiSelect ? toggleSelect(skill.id) : openSkillDetailById(skill.id)
                  }
                >
                  {deletingIds.has(skill.id) && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-surface/70 backdrop-blur-[1px]">
                      <Loader2 className="h-5 w-5 animate-spin text-muted" />
                    </div>
                  )}

                  <div className="flex items-center gap-2.5 px-3.5 pt-3 pb-1.5">
                    {/* Fixed-width slot: real deployment status dot / checkbox in multi-select */}
                    <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                      {isMultiSelect ? (
                        selectedIds.has(skill.id)
                          ? <SquareCheck className="h-3.5 w-3.5 text-accent" />
                          : <Square className="h-3.5 w-3.5 text-faint" />
                      ) : (
                        <span
                          className={cn(
                            "h-2 w-2 rounded-full",
                            isDeployed
                              ? "bg-accent-light shadow-[0_0_0_3px_var(--color-accent-bg)]"
                              : "bg-surface-active"
                          )}
                          title={isDeployed ? t("mySkills.deployedStatus") : t("mySkills.undeployedStatus")}
                        />
                      )}
                    </div>
                    <h3
                      className="flex-1 truncate text-[14px] font-semibold text-primary group-hover:text-accent-light"
                      title={displayName}
                    >
                      {displayName}
                    </h3>
                    {showUpdatePill && (
                      <button
                        onClick={(e) => { e.stopPropagation(); handleRefreshSkill(skill); }}
                        disabled={updatingSkillId === skill.id}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 outline-none transition-colors hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-400"
                        title={refreshLabel(skill)}
                      >
                        <RotateCcw className={cn("h-2.5 w-2.5", updatingSkillId === skill.id && "animate-spin")} />
                        {t("mySkills.updateActions.update")}
                      </button>
                    )}
                    {!isMultiSelect && (
                      <CardActionMenu
                        label={t("mySkills.moreActions")}
                        onOpenChange={(open) => setMenuSkillId(open ? skill.id : null)}
                        className={cn(
                          "transition-opacity",
                          menuSkillId === skill.id
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100"
                        )}
                        actions={[noteAction(skill), ...skillMenuActions(skill)]}
                      />
                    )}
                  </div>

                  <div className="px-3.5 pb-3">
                    <p className="line-clamp-2 text-[13px] leading-[18px] text-muted">
                      {skill.description || "—"}
                    </p>
                    {(skill.note || noteEditSkillId === skill.id) && noteEditor(skill)}
                    {((badge && !showUpdatePill) || conflictIds.has(skill.id)) && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {conflictIds.has(skill.id) && (
                          <button
                            onClick={(e) => { e.stopPropagation(); navigate("/backup"); }}
                            className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[13px] font-medium text-amber-600 transition-colors hover:bg-amber-500/20 dark:text-amber-400"
                            title={t("mySkills.needsAttentionHint")}
                          >
                            {t("mySkills.needsAttention")}
                          </button>
                        )}
                        {badge && !showUpdatePill && (
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-[13px] font-medium",
                              badge.className
                            )}
                          >
                            {badge.label}
                          </span>
                        )}
                        {isMissingLocalSource && (
                          <>
                            <button
                              onClick={(e) => { e.stopPropagation(); handleRelinkSource(skill); }}
                              disabled={updatingSkillId === skill.id}
                              className="rounded-full border border-border-subtle px-2 py-0.5 text-[12px] font-medium text-secondary transition-colors hover:bg-surface-hover disabled:opacity-50"
                            >
                              {t("mySkills.updateActions.relink")}
                            </button>
                            <button
                              onClick={(e) => { e.stopPropagation(); handleDetachSource(skill); }}
                              disabled={updatingSkillId === skill.id}
                              className="rounded-full border border-border-subtle px-2 py-0.5 text-[12px] font-medium text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
                            >
                              {t("mySkills.updateActions.detachSource")}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <SkillTagEditor
                      className="mt-2"
                      tags={skill.tags}
                      allTags={allTags}
                      editing={tagEditSkillId === skill.id}
                      value={tagInput}
                      onValueChange={setTagInput}
                      onStartEditing={() => { setTagEditSkillId(skill.id); setTagInput(""); }}
                      onStopEditing={() => { setTagEditSkillId(null); setTagInput(""); }}
                      onAdd={(tag) => { void handleAddTag(skill, tag); }}
                      onRemove={(tag) => { void handleRemoveTag(skill, tag); }}
                      addButtonClassName="opacity-0 group-hover:opacity-100"
                    />
                  </div>

                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-faint px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted">
                        {sourceIcon(skill.source_type)}
                        {sourceTypeLabel(skill)}
                      </span>
                      {skill.customized && (
                        <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          {t("mySkills.customizedBadge")}
                        </span>
                      )}
                      {visiblePresets.length > 0 && (
                        <div className="flex min-w-0 items-center gap-1">
                          {visiblePresets.map((preset) => (
                            <span
                              key={preset.id}
                              title={preset.name}
                              className="max-w-[84px] truncate rounded-full bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-secondary"
                            >
                              {preset.name}
                            </span>
                          ))}
                          {extraPresetCount > 0 && (
                            <span
                              title={skillPresets.map((p) => p.name).join(", ")}
                              className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-muted tabular-nums"
                            >
                              +{extraPresetCount}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <AgentDots
                      className="shrink-0"
                      agents={skillAgentDots(skill, tools)}
                      limit={6}
                      onToggle={
                        isMultiSelect
                          ? undefined
                          : (tool, enabled) => handleToggleSkillTarget(skill, tool, enabled)
                      }
                      onOpenChange={(open) => setAgentsSkillId(open ? skill.id : null)}
                      pendingKey={togglingTarget?.skillId === skill.id ? togglingTarget.tool : null}
                    />
                  </div>
                </div>
              );
            }

            return (
              <div
                key={row.rowKey}
                className={cn(
                  "app-panel group relative flex cursor-pointer items-center gap-3.5 rounded-xl border-transparent px-3.5 py-3 transition-all hover:border-border hover:bg-surface-hover",
                  (menuSkillId === skill.id || agentsSkillId === skill.id) && "z-30",
                  isMultiSelect && selectedIds.has(skill.id) && "ring-1 ring-accent border-accent/40"
                )}
                onClick={() =>
                  isMultiSelect ? toggleSelect(skill.id) : openSkillDetailById(skill.id)
                }
              >
                {deletingIds.has(skill.id) && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-surface/70 backdrop-blur-[1px]">
                    <Loader2 className="h-5 w-5 animate-spin text-muted" />
                  </div>
                )}
                {/* Same fixed slot as the grid card: real deployment dot / checkbox */}
                <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                  {isMultiSelect ? (
                    selectedIds.has(skill.id)
                      ? <SquareCheck className="h-3.5 w-3.5 text-accent" />
                      : <Square className="h-3.5 w-3.5 text-faint" />
                  ) : (
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        isDeployed
                          ? "bg-accent-light shadow-[0_0_0_3px_var(--color-accent-bg)]"
                          : "bg-surface-active"
                      )}
                      title={isDeployed ? t("mySkills.deployedStatus") : t("mySkills.undeployedStatus")}
                    />
                  )}
                </div>

                <h3
                  className="w-[180px] shrink-0 truncate text-[14px] font-semibold text-secondary group-hover:text-primary"
                  title={displayName}
                >
                  {displayName}
                </h3>

                {noteEditSkillId === skill.id ? noteEditor(skill, "-my-1.5 min-w-0 flex-1") : (
                  <p
                    className="min-w-0 flex-1 truncate text-[13px] text-muted"
                    title={skill.note ? skill.description ?? undefined : undefined}
                  >
                    {skill.note || skill.description || "—"}
                  </p>
                )}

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
                  {visiblePresets.map((preset) => (
                    <span
                      key={preset.id}
                      title={preset.name}
                      className="max-w-[84px] truncate rounded-full bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-secondary"
                    >
                      {preset.name}
                    </span>
                  ))}
                  {extraPresetCount > 0 && (
                    <span
                      title={skillPresets.map((p) => p.name).join(", ")}
                      className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-[11px] font-medium text-muted tabular-nums"
                    >
                      +{extraPresetCount}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  {skill.customized && (
                    <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                      {t("mySkills.customizedBadge")}
                    </span>
                  )}
                  {conflictIds.has(skill.id) && (
                    <button
                      onClick={(e) => { e.stopPropagation(); navigate("/backup"); }}
                      className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[12px] font-medium text-amber-600 transition-colors hover:bg-amber-500/20 dark:text-amber-400"
                      title={t("mySkills.needsAttentionHint")}
                    >
                      {t("mySkills.needsAttention")}
                    </button>
                  )}
                  {hasUpdate && !isMultiSelect ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); handleRefreshSkill(skill); }}
                      disabled={updatingSkillId === skill.id}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 outline-none transition-colors hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-400"
                      title={refreshLabel(skill)}
                    >
                      <RotateCcw className={cn("h-2.5 w-2.5", updatingSkillId === skill.id && "animate-spin")} />
                      {t("mySkills.updateActions.update")}
                    </button>
                  ) : badge && (
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[12px] font-medium",
                        badge.className
                      )}
                    >
                      {badge.label}
                    </span>
                  )}
                  <AgentDots
                    agents={skillAgentDots(skill, tools)}
                    limit={6}
                    size="sm"
                    onToggle={
                      isMultiSelect
                        ? undefined
                        : (tool, enabled) => handleToggleSkillTarget(skill, tool, enabled)
                    }
                    onOpenChange={(open) => setAgentsSkillId(open ? skill.id : null)}
                    pendingKey={togglingTarget?.skillId === skill.id ? togglingTarget.tool : null}
                  />
                  <span className="inline-flex items-center gap-1 text-[13px] text-muted">
                    {sourceIcon(skill.source_type)}
                    {sourceTypeLabel(skill)}
                  </span>
                </div>

                {isMissingLocalSource && !isMultiSelect && (
                  <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      onClick={(e) => { e.stopPropagation(); handleRelinkSource(skill); }}
                      disabled={updatingSkillId === skill.id}
                      className="rounded-md px-2 py-0.5 text-[13px] font-medium text-secondary transition-colors hover:bg-surface-hover disabled:opacity-50"
                    >
                      {t("mySkills.updateActions.relink")}
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDetachSource(skill); }}
                      disabled={updatingSkillId === skill.id}
                      className="rounded-md px-2 py-0.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
                    >
                      {t("mySkills.updateActions.detachSource")}
                    </button>
                  </div>
                )}

                {!isMultiSelect && (
                  <div className="flex shrink-0 items-center gap-2">
                    <CardActionMenu
                      label={t("mySkills.moreActions")}
                      onOpenChange={(open) => setMenuSkillId(open ? skill.id : null)}
                      className={cn(
                        "transition-opacity",
                        menuSkillId === skill.id
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100"
                      )}
                      actions={[noteAction(skill), ...skillMenuActions(skill)]}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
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

      <HeldBackDialog
        skills={heldBackIds
          .map((id) => skills.find((s) => s.id === id))
          .filter((s): s is ManagedSkill => Boolean(s))
          .map((s) => ({ id: s.id, name: skillDisplayNames.get(s.id) || s.name }))}
        updatingId={updatingSkillId}
        covered={pendingRemoval !== null || customizedUpdateConfirm !== null}
        onUpdate={(skillId) => {
          const target = skills.find((s) => s.id === skillId);
          if (target) void handleRefreshSkill(target);
        }}
        onClose={() => setHeldBackIds([])}
      />
      <ConfirmDialog
        open={customizedUpdateConfirm !== null}
        tone="warning"
        title={t("mySkills.updateActions.customizedUpdateTitle")}
        message={t("mySkills.updateActions.customizedUpdateMessage", {
          name: customizedUpdateConfirm?.name ?? "",
        })}
        confirmLabel={t("mySkills.updateActions.customizedUpdateConfirm")}
        secondaryAction={
          customizedUpdateConfirm
            ? {
                label: t("mySkills.updateActions.viewMyChanges"),
                onClick: () => {
                  const targetId = customizedUpdateConfirm.id;
                  setCustomizedUpdateConfirm(null);
                  openSkillDetailById(targetId);
                },
              }
            : undefined
        }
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
        // Every path, never a truncated sample: recognising one's own file is
        // the whole point, and it might be the twenty-first.
        details={pendingRemoval?.removals.map((r) =>
          r.location === "library" ? r.path : `${r.location}: ${r.path}`
        )}
        confirmLabel={t("mySkills.updateActions.removalConfirm")}
        onClose={() => setPendingRemoval((now) => (now === pendingRemoval ? null : now))}
        onConfirm={confirmPendingRemoval}
      />
      <ConfirmDialog
        open={batchDeleteConfirm}
        message={hiddenTexts.deleteConfirm}
        onClose={() => setBatchDeleteConfirm(false)}
        onConfirm={handleBatchDelete}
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
      <ConfirmDialog
        open={tagToDelete !== null}
        title={t("mySkills.tags.deleteTag")}
        message={t("mySkills.tags.deleteConfirm", { tag: tagToDelete || "" })}
        onClose={() => setTagToDelete(null)}
        onConfirm={handleDeleteTag}
      />
      <TagRenameDialog
        open={tagToRename !== null}
        currentName={tagToRename || ""}
        onClose={() => setTagToRename(null)}
        onRename={handleRenameTag}
      />
      {tagMenu && (
        <>
          {/* Backdrop closes on left- or right-click outside the menu. Explicit
              z-index (z-40/z-50) to avoid the macOS WKWebView stacking bug. */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setTagMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setTagMenu(null);
            }}
          />
          <div
            className="fixed z-50 min-w-[140px] overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-2xl"
            style={{ top: tagMenu.y, left: tagMenu.x }}
          >
            <button
              onClick={() => {
                setTagToRename(tagMenu.tag);
                setTagMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-secondary hover:bg-surface-hover"
            >
              <Pencil className="h-3.5 w-3.5" />
              {t("mySkills.tags.renameTag")}
            </button>
            <button
              onClick={() => {
                setTagToDelete(tagMenu.tag);
                setTagMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-red-600 dark:text-red-400 hover:bg-surface-hover"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("mySkills.tags.deleteTag")}
            </button>
          </div>
        </>
      )}
      <BatchTagDialog
        open={batchTagDialogOpen || groupTagSkills !== null}
        skills={groupTagSkills ?? skills.filter((s) => selectedIds.has(s.id))}
        allTags={allTags}
        onClose={() => {
          setBatchTagDialogOpen(false);
          setGroupTagSkills(null);
        }}
        onApply={(adds, removes) =>
          handleEditTagsForSkills(
            groupTagSkills ?? skills.filter((s) => selectedIds.has(s.id)),
            adds,
            removes
          )
        }
      />

      <BatchPresetDialog
        open={batchPresetDialogOpen || groupPresetSkills !== null}
        skills={groupPresetSkills ?? skills.filter((s) => selectedIds.has(s.id))}
        presets={presets}
        onClose={() => {
          setBatchPresetDialogOpen(false);
          setGroupPresetSkills(null);
        }}
        onApply={(adds, removes, createNames) =>
          handleApplyPresetsForSkills(
            groupPresetSkills ?? skills.filter((s) => selectedIds.has(s.id)),
            adds,
            removes,
            createNames
          )
        }
      />

      <BatchSyncAgentDialog
        open={batchSyncDialogOpen || groupSyncSkills !== null}
        skills={groupSyncSkills ?? skills.filter((s) => selectedIds.has(s.id))}
        tools={tools}
        onClose={() => {
          setBatchSyncDialogOpen(false);
          setGroupSyncSkills(null);
        }}
        onApply={(agentKeys, mode) =>
          handleSyncAgentsForSkills(
            groupSyncSkills ?? skills.filter((s) => selectedIds.has(s.id)),
            agentKeys,
            mode
          )
        }
      />

      <CreatePresetDialog
        open={saveGroupPreset !== null}
        initialName={saveGroupPreset?.initialName ?? ""}
        subtitle={
          saveGroupPreset
            ? t("mySkills.groupHeader.saveAsPresetSubtitle", {
                count: saveGroupPreset.skills.length,
              })
            : undefined
        }
        onClose={() => setSaveGroupPreset(null)}
        onCreate={handleCreatePresetFromGroup}
      />
    </div>
  );
}
