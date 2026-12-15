import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderTree,
  Loader2,
  Search,
  Square,
  SquareCheck,
  SquareMinus,
  X,
} from "lucide-react";
import { cn } from "../utils";
import * as api from "../lib/tauri";
import type { ManagedSkill, Preset, ProjectAgentTarget } from "../lib/tauri";
import { useOptionalApp } from "../context/AppContext";
import { getErrorMessage } from "../lib/error";
import { normalizeSkillSearch, skillSearchMatches } from "../lib/skillSearch";
import { countHiddenSelected } from "../lib/selectionVisibility";
import {
  classifySkill,
  targetsToInstall,
  type PickerContext,
  type ProjectPickerContext,
} from "../lib/skillPickerStatus";
import {
  UNTAGGED_FILTER,
} from "../lib/skillTags";
import { AgentIcon } from "./AgentIcon";
import { SkillPickerRow } from "./SkillPickerRow";
import { ChannelPills } from "./ChannelPills";
import { PresetPicker, type PresetFilterCandidate } from "./PresetPicker";
import { SourcePicker } from "./SourcePicker";
import { TagFilterPills } from "./TagFilterPills";
import { channelLabel, channelsForSkills } from "../lib/skillChannels";
import { getPresetIconOption } from "../lib/presetIcons";
import { buildSourceGroups, getSkillSourceInfo, sourceCandidates } from "../lib/skillSource";

const VISIBLE_TARGET_ICON_LIMIT = 5;
const ADD_SHEET_GROUP_BY_SOURCE_KEY = "skills-master.addSheetGroupBySource";

function readAddSheetGroupBySource(): boolean {
  try {
    return localStorage.getItem(ADD_SHEET_GROUP_BY_SOURCE_KEY) === "true";
  } catch {
    return false;
  }
}

export interface GlobalSheetTarget {
  kind: "global";
  agentKey: string;
  agentDisplayName: string;
  installedSkillIds: Set<string>;
}

export interface ProjectSheetTarget {
  kind: "project";
  projectId: string;
  projectName: string;
  exportTargets: ProjectAgentTarget[];
  /** dir/relative_path names already used in the project, keyed by agent */
  projectSkillDirNamesByAgent: Record<string, string[]>;
  /** managed skill ids already installed in the project, keyed by agent */
  projectCenterSkillIdsByAgent: Record<string, string[]>;
  /** Initial target agent selection (precomputed by caller using last-used > default > empty). */
  initialSelectedAgents: string[];
  /** Persist this selection as the per-project last-used set. */
  onPersistLastUsed: (agents: string[]) => void;
}

export interface PresetSheetTarget {
  kind: "preset";
  preset: Preset;
}

interface Props {
  open: boolean;
  onClose: () => void;
  target: GlobalSheetTarget | ProjectSheetTarget | PresetSheetTarget;
  managedSkills: ManagedSkill[];
  /** Optional preset list override (falls back to AppContext presets when omitted). */
  presets?: Preset[];
  /** Called after one or more skills successfully installed or added. */
  onInstalled: () => Promise<void> | void;
}

export function AddSkillsSheet(props: Props) {
  if (!props.open) return null;
  return createPortal(<AddSkillsSheetBody {...props} />, document.body);
}

function AddSkillsSheetBody({ onClose, target, managedSkills, presets: presetsProp, onInstalled }: Props) {
  const { t } = useTranslation();
  const appPresets = useOptionalApp()?.presets;
  const presets = useMemo(() => presetsProp ?? appPresets ?? [], [presetsProp, appPresets]);
  const [search, setSearch] = useState("");
  const [tagFilters, setTagFilters] = useState<Set<string>>(new Set());
  // Channels (`source_type`) and Sources (the upstream a skill came from) are
  // different filters; My Skills names them the same way.
  const [channelFilters, setChannelFilters] = useState<Set<string>>(new Set());
  const [sourceSelection, setSourceSelection] = useState<Set<string>>(new Set());
  const [presetSelection, setPresetSelection] = useState<Set<string>>(new Set());
  const [groupBySource, setGroupBySource] = useState<boolean>(readAddSheetGroupBySource);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const initialAgents = target.kind === "project" ? target.initialSelectedAgents : [];
  const [selectedAgents, setSelectedAgents] = useState<string[]>(initialAgents);
  const [showInactiveAgents, setShowInactiveAgents] = useState(false);

  const [dirNameMap, setDirNameMap] = useState<Record<string, string>>({});
  const [dirNameMapError, setDirNameMapError] = useState(false);
  const [dirNameMapLoading, setDirNameMapLoading] = useState(target.kind === "project");

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !installing) onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [installing, onClose]);

  // For project mode: precompute slugified dir names for managed skills
  useEffect(() => {
    if (target.kind !== "project") return;
    let cancelled = false;
    const load = async () => {
      const names = managedSkills.map((s) => s.name);
      if (names.length === 0) {
        if (!cancelled) {
          setDirNameMap({});
          setDirNameMapError(false);
          setDirNameMapLoading(false);
        }
        return;
      }
      setDirNameMapLoading(true);
      try {
        const slugified = await api.slugifySkillNames(names);
        if (cancelled) return;
        const map: Record<string, string> = {};
        managedSkills.forEach((s, i) => {
          map[s.id] = slugified[i];
        });
        setDirNameMap(map);
        setDirNameMapError(false);
      } catch {
        if (cancelled) return;
        setDirNameMap({});
        setDirNameMapError(true);
      } finally {
        if (!cancelled) setDirNameMapLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [managedSkills, target.kind]);

  const ctx: PickerContext = useMemo(() => {
    if (target.kind === "global") {
      return {
        kind: "global",
        installedSkillIds: target.installedSkillIds,
      };
    }
    if (target.kind === "preset") {
      return {
        kind: "preset",
        memberSkillIds: new Set(
          managedSkills
            .filter((s) => s.preset_ids.includes(target.preset.id))
            .map((s) => s.id)
        ),
      };
    }
    return {
      kind: "project",
      selectedAgents,
      projectSkillDirNamesByAgent: target.projectSkillDirNamesByAgent,
      projectCenterSkillIdsByAgent: target.projectCenterSkillIdsByAgent,
      dirNameMap,
      dirNameMapError,
    };
  }, [target, managedSkills, selectedAgents, dirNameMap, dirNameMapError]);

  const allTags = useMemo(() => {
    const tags = new Set<string>();
    for (const skill of managedSkills) {
      for (const tag of skill.tags) {
        if (tag.trim()) tags.add(tag);
      }
    }
    return Array.from(tags).sort((a, b) => a.localeCompare(b));
  }, [managedSkills]);

  // Same list, same order as My Skills: the shared pills own both.
  const channels = useMemo(() => channelsForSkills(managedSkills), [managedSkills]);

  const sourceLabel = useCallback((source: string) => channelLabel(t, source), [t]);

  const filtered = useMemo(() => {
    const q = normalizeSkillSearch(search);
    const hasUntagged = tagFilters.has(UNTAGGED_FILTER);
    const tagSelected = tagFilters.size > 0;
    return managedSkills.filter((skill) => {
      if (!skillSearchMatches(q, [skill.name, skill.description])) return false;
      if (channelFilters.size > 0 && !channelFilters.has(skill.source_type)) return false;
      if (tagSelected) {
        const matchUntagged = hasUntagged && skill.tags.length === 0;
        const matchTag = skill.tags.some((tag) => tagFilters.has(tag));
        if (!matchUntagged && !matchTag) return false;
      }
      return true;
    });
  }, [managedSkills, search, channelFilters, tagFilters]);

  // Candidates before the Source / Preset filters are applied, so picking one
  // Source or Preset never hides the others from the menu needed to switch.
  const sourceOptions = useMemo(() => {
    const base =
      presetSelection.size === 0
        ? filtered
        : filtered.filter((skill) => skill.preset_ids.some((id) => presetSelection.has(id)));
    return sourceCandidates(base);
  }, [filtered, presetSelection]);

  const presetOptions = useMemo<PresetFilterCandidate[]>(() => {
    const base =
      sourceSelection.size === 0
        ? filtered
        : filtered.filter((skill) => sourceSelection.has(getSkillSourceInfo(skill).key));
    const counts = new Map<string, number>();
    for (const skill of base) {
      for (const pid of skill.preset_ids) {
        counts.set(pid, (counts.get(pid) ?? 0) + 1);
      }
    }
    return presets
      .filter((preset) => target.kind !== "preset" || preset.id !== target.preset.id)
      .map((preset) => ({
        id: preset.id,
        name: preset.name,
        count: counts.get(preset.id) ?? 0,
      }))
      .filter((candidate) => candidate.count > 0);
  }, [filtered, sourceSelection, presets, target]);

  const visible = useMemo(
    () =>
      filtered.filter((skill) => {
        if (sourceSelection.size > 0 && !sourceSelection.has(getSkillSourceInfo(skill).key)) {
          return false;
        }
        if (presetSelection.size > 0 && !skill.preset_ids.some((id) => presetSelection.has(id))) {
          return false;
        }
        return true;
      }),
    [filtered, sourceSelection, presetSelection]
  );

  // Selected skills the filters have hidden. They are still installed, so the
  // footer has to say so rather than let the count disagree with the rows.
  const hiddenSelectedCount = useMemo(
    () => countHiddenSelected(selectedIds, visible.map((skill) => skill.id)),
    [selectedIds, visible]
  );

  // Sort: available first, then installed/conflict/unavailable (greyed out at bottom)
  const ordered = useMemo(() => {
    const statusOrder = { available: 0, conflict: 1, installed: 2, unavailable: 3 } as const;
    return [...visible].sort((a, b) => {
      const sa = classifySkill(a, ctx);
      const sb = classifySkill(b, ctx);
      if (sa !== sb) return statusOrder[sa] - statusOrder[sb];
      return a.name.localeCompare(b.name);
    });
  }, [visible, ctx]);

  const groupedOrdered = useMemo(
    () => (groupBySource ? buildSourceGroups(ordered) : null),
    [groupBySource, ordered]
  );

  const flatRenderedList = useMemo(
    () => (groupedOrdered ? groupedOrdered.flatMap((group) => group.skills) : ordered),
    [groupedOrdered, ordered]
  );

  // IDs of skills the user can add (status "available") in the current filtered view.
  const availableIds = useMemo(
    () => ordered.filter((s) => classifySkill(s, ctx) === "available").map((s) => s.id),
    [ordered, ctx],
  );
  const allAvailableSelected =
    availableIds.length > 0 && availableIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    if (availableIds.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allAvailableSelected) {
        for (const id of availableIds) next.delete(id);
      } else {
        for (const id of availableIds) next.add(id);
      }
      return next;
    });
  };

  const skillsHaveUntagged = useMemo(
    () => managedSkills.some((s) => s.tags.length === 0),
    [managedSkills],
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Normal click toggles one row and moves the shift-click anchor there.
  const handleRowClick = (skillId: string) => (e: MouseEvent<HTMLDivElement>) => {
    const index = flatRenderedList.findIndex((s) => s.id === skillId);
    if (e.shiftKey && anchorId && index !== -1) {
      const anchorIndex = flatRenderedList.findIndex((s) => s.id === anchorId);
      if (anchorIndex !== -1) {
        const [lo, hi] = anchorIndex <= index ? [anchorIndex, index] : [index, anchorIndex];
        const rangeIds = flatRenderedList
          .slice(lo, hi + 1)
          .map((s) => s.id)
          .filter((id) => availableIds.includes(id));
        if (rangeIds.length > 0) {
          const alreadyAllSelected = rangeIds.every((id) => selectedIds.has(id));
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const id of rangeIds) {
              if (alreadyAllSelected) next.delete(id);
              else next.add(id);
            }
            return next;
          });
          return;
        }
      }
    }
    toggleSelect(skillId);
    setAnchorId(skillId);
  };

  const toggleGroupBySource = () => {
    const next = !groupBySource;
    setGroupBySource(next);
    try {
      localStorage.setItem(ADD_SHEET_GROUP_BY_SOURCE_KEY, String(next));
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  };

  const toggleGroupAvailable = (groupAvailableIds: string[], select: boolean) => {
    if (groupAvailableIds.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of groupAvailableIds) {
        if (select) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const toggleChannelFilter = (channel: string) => {
    setChannelFilters((prev) => {
      const next = new Set(prev);
      if (next.has(channel)) next.delete(channel);
      else next.add(channel);
      return next;
    });
  };

  const toggleTagFilter = (tag: string) => {
    setTagFilters((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  const toggleAgent = (key: string) => {
    setSelectedAgents((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      if (target.kind === "project") {
        target.onPersistLastUsed(next);
      }
      return next;
    });
  };

  const setAllEnabledAgents = (next: string[]) => {
    setSelectedAgents(next);
    if (target.kind === "project") {
      target.onPersistLastUsed(next);
    }
  };

  const selectableSelected = useMemo(
    () => Array.from(selectedIds).filter((id) => {
      const skill = managedSkills.find((s) => s.id === id);
      if (!skill) return false;
      return classifySkill(skill, ctx) === "available";
    }),
    [selectedIds, managedSkills, ctx],
  );

  const projectCtx = ctx.kind === "project" ? (ctx as ProjectPickerContext) : null;
  const projectNamesReady = target.kind !== "project" || dirNameMapError || !dirNameMapLoading;
  const enabledTargets = target.kind === "project"
    ? target.exportTargets.filter((tt) => tt.installed && tt.enabled)
    : [];
  const inactiveTargets = target.kind === "project"
    ? target.exportTargets.filter((tt) => !tt.installed || !tt.enabled)
    : [];

  const renderAgentIcons = (
    agents: { key: string; display_name: string }[],
    options: { dim?: string; limit?: number } = {},
  ) => {
    const dim = options.dim ?? "h-6 w-6";
    const limit = options.limit ?? VISIBLE_TARGET_ICON_LIMIT;
    const visible = agents.slice(0, limit);
    const hiddenCount = agents.length - visible.length;

    return (
      <span className="flex shrink-0 items-center -space-x-1.5">
        {visible.map((agent) => (
          <AgentIcon
            key={agent.key}
            agentKey={agent.key}
            displayName={agent.display_name}
            className={cn(
              dim,
              "rounded-[4px] border border-bg-secondary bg-surface shadow-[0_0_0_1px_var(--color-border-subtle)]",
            )}
          />
        ))}
        {hiddenCount > 0 && (
          <span
            className={cn(
              dim,
              "inline-flex items-center justify-center rounded-[4px] border border-bg-secondary bg-surface text-[10px] font-semibold text-muted shadow-[0_0_0_1px_var(--color-border-subtle)]",
            )}
            title={`+${hiddenCount}`}
          >
            +{hiddenCount}
          </span>
        )}
      </span>
    );
  };

  const ctaLabel = (() => {
    const count = selectableSelected.length;
    if (target.kind === "preset") {
      return count === 0
        ? t("presetDetail.addSheet.ctaEmpty", { preset: target.preset.name })
        : t("presetDetail.addSheet.cta", { count, preset: target.preset.name });
    }
    if (target.kind === "global") {
      return count === 0
        ? t("addFromLibrary.ctaEmpty", { agent: target.agentDisplayName })
        : t("addFromLibrary.ctaGlobal", { count, agent: target.agentDisplayName });
    }
    if (selectedAgents.length === 0) {
      return t("addFromLibrary.ctaNoTarget");
    }
    return count === 0
      ? t("addFromLibrary.ctaEmptyProject", { count: selectedAgents.length })
      : t("addFromLibrary.ctaProject", { count, agentCount: selectedAgents.length });
  })();

  const handleInstall = async () => {
    if (selectableSelected.length === 0) return;
    setInstalling(true);
    let ok = 0;
    let failed = 0;
    const failures: string[] = [];
    try {
      if (target.kind === "preset") {
        await api.setPresetSkillsBatch(target.preset.id, selectableSelected, true);
        toast.success(
          t("presetDetail.addSheet.toastAdded", {
            count: selectableSelected.length,
            preset: target.preset.name,
          })
        );
        setSelectedIds(new Set());
        await onInstalled();
        onClose();
        return;
      }
      if (target.kind === "global") {
        for (const id of selectableSelected) {
          try {
            await api.syncSkillToTool(id, target.agentKey);
            ok++;
          } catch (e) {
            failed++;
            failures.push(getErrorMessage(e, t("common.error")));
          }
        }
      } else {
        if (selectedAgents.length === 0) {
          toast.error(t("addFromLibrary.errors.noTarget"));
          setInstalling(false);
          return;
        }
        if (!projectCtx || !projectNamesReady) return;
        for (const id of selectableSelected) {
          try {
            const skill = managedSkills.find((s) => s.id === id);
            if (!skill) continue;
            const agents = targetsToInstall(skill, projectCtx);
            if (agents.length === 0) continue;
            await api.exportSkillToProject(id, target.projectId, agents);
            ok++;
          } catch (e) {
            failed++;
            failures.push(getErrorMessage(e, t("common.error")));
          }
        }
      }
      if (ok > 0) {
        toast.success(t("addFromLibrary.toastInstalled", { count: ok }));
        setSelectedIds(new Set());
      }
      if (failed > 0) {
        // Surface why. A refusal carries the path it protected and what to do
        // about it (#363); collapsing that to a bare count leaves the user with
        // no idea which skill failed or how to resolve it.
        const detail = failures[0];
        toast.error(
          failed === 1 && detail
            ? detail
            : [t("addFromLibrary.toastFailed", { count: failed }), detail]
                .filter(Boolean)
                .join(" — "),
        );
      }
      await onInstalled();
      if (failed === 0) onClose();
    } catch (e) {
      toast.error(getErrorMessage(e, t("common.error")));
    } finally {
      setInstalling(false);
    }
  };

  const targetSummary = (() => {
    if (target.kind === "preset") {
      const presetIcon = getPresetIconOption(target.preset);
      const PresetIcon = presetIcon.icon;
      return (
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[12px] text-muted">
            <span className="shrink-0">{t("addFromLibrary.targetLabel")}</span>
            <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-[12px] font-medium text-secondary">
              <span
                className={cn(
                  "flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                  presetIcon.colorClass
                )}
              >
                <PresetIcon className="h-3 w-3" />
              </span>
              <span className="truncate">{target.preset.name}</span>
            </span>
          </div>
          <p className="text-[11px] text-muted">{t("presetDetail.addSheet.curationHint")}</p>
        </div>
      );
    }
    if (target.kind === "global") {
      return (
        <div className="flex items-center gap-2 text-[12px] text-muted">
          <span className="shrink-0">{t("addFromLibrary.targetLabel")}</span>
          <span className="inline-flex min-w-0 items-center gap-2 rounded-full border border-border-subtle bg-surface px-2.5 py-1 text-[12px] font-medium text-secondary">
            {renderAgentIcons([{ key: target.agentKey, display_name: target.agentDisplayName }], {
              dim: "h-5 w-5",
              limit: 1,
            })}
            <span className="truncate">{target.agentDisplayName}</span>
          </span>
        </div>
      );
    }

    const allSelected =
      enabledTargets.length > 0 && enabledTargets.every((tt) => selectedAgents.includes(tt.key));
    const toggleAll = () => {
      if (allSelected) {
        setAllEnabledAgents([]);
      } else {
        setAllEnabledAgents(enabledTargets.map((tt) => tt.key));
      }
    };

    return (
      <div className="space-y-2">
        <div className="flex items-start gap-2 text-[12px]">
          <span className="shrink-0 pt-1 text-muted">{t("addFromLibrary.targetLabel")}</span>
          <div className="min-w-0 flex-1">
            {enabledTargets.length === 0 ? (
              <span className="inline-flex items-center rounded-full border border-dashed border-border px-2.5 py-1 italic text-muted">
                {t("addFromLibrary.noTargetSelected")}
              </span>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {enabledTargets.map((tt) => {
                  const active = selectedAgents.includes(tt.key);
                  return (
                    <button
                      key={tt.key}
                      type="button"
                      onClick={() => toggleAgent(tt.key)}
                      aria-pressed={active}
                      title={tt.display_name}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full border py-1 pl-1 pr-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                        active
                          ? "border-accent-border bg-accent-bg text-accent-light"
                          : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary",
                      )}
                    >
                      <span className="relative inline-flex">
                        <AgentIcon
                          agentKey={tt.key}
                          displayName={tt.display_name}
                          className={cn(
                            "h-5 w-5 rounded-full border-0 bg-transparent",
                            !active && "opacity-60",
                          )}
                        />
                        {active && (
                          <span className="absolute -right-0.5 -top-0.5 inline-flex h-3 w-3 items-center justify-center rounded-full bg-accent text-white">
                            <CheckCircle2 className="h-2.5 w-2.5" strokeWidth={3} />
                          </span>
                        )}
                      </span>
                      <span>{tt.display_name}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {enabledTargets.length > 0 && (
            <button
              type="button"
              onClick={toggleAll}
              className="shrink-0 pt-1 text-[12px] text-accent-light transition-colors hover:underline"
            >
              {allSelected ? t("addFromLibrary.clearTargets") : t("addFromLibrary.selectAllTargets")}
            </button>
          )}
        </div>
        {inactiveTargets.length > 0 && (
          <div className="ml-12">
            <button
              type="button"
              onClick={() => setShowInactiveAgents((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-secondary"
            >
              {showInactiveAgents ? (
                <ChevronDown className="h-3 w-3" />
              ) : (
                <ChevronRight className="h-3 w-3" />
              )}
              <span>{t("project.moreAgents", { count: inactiveTargets.length })}</span>
            </button>
            {showInactiveAgents && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {inactiveTargets.map((tt) => (
                  <span
                    key={tt.key}
                    title={t("addFromLibrary.tooltip.unavailable")}
                    className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-full border border-border-subtle bg-background py-1 pl-1 pr-2.5 text-[12px] font-medium text-muted opacity-55"
                  >
                    <AgentIcon
                      agentKey={tt.key}
                      displayName={tt.display_name}
                      className="h-5 w-5 rounded-full border-0 bg-transparent"
                    />
                    <span>{tt.display_name}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  })();

  const rowStatusLabelOverride =
    target.kind === "preset"
      ? { installed: t("presetDetail.addSheet.inPreset") }
      : undefined;
  const rowTooltipOverride =
    target.kind === "preset"
      ? { installed: t("presetDetail.addSheet.inPresetTooltip") }
      : undefined;

  return (
    <div className="fixed inset-0 z-50">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-[1px]"
        onClick={() => !installing && onClose()}
      />
      <div className="absolute right-0 top-0 flex h-full w-full max-w-[480px] flex-col overflow-hidden border-l border-border-subtle bg-bg-secondary shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold text-primary">
              {target.kind === "preset"
                ? t("presetDetail.addSheet.title")
                : t("addFromLibrary.title")}
            </h2>
            <div className="mt-2">{targetSummary}</div>
          </div>
          <button
            onClick={onClose}
            disabled={installing}
            className="shrink-0 rounded-md p-1.5 text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="shrink-0 border-b border-border-subtle px-5 py-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("addFromLibrary.searchPlaceholder")}
              className="app-input w-full pl-9"
              autoFocus
            />
          </div>

          {/* Channels before tags, as My Skills lays them out: the two rows
              never reorder between the page and the drawer. */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <ChannelPills
              channels={channels}
              selected={channelFilters}
              onToggle={toggleChannelFilter}
              className="gap-1.5"
            />
            <SourcePicker
              candidates={sourceOptions}
              selected={sourceSelection}
              onChange={setSourceSelection}
            />
            <PresetPicker
              candidates={presetOptions}
              selected={presetSelection}
              onChange={setPresetSelection}
            />
          </div>

          {(allTags.length > 0 || skillsHaveUntagged) && (
            <TagFilterPills
              tags={allTags}
              selected={tagFilters}
              onToggle={toggleTagFilter}
              onClear={() => setTagFilters(new Set())}
              hasUntagged={skillsHaveUntagged}
              label={t("mySkills.tags.filter")}
              className="mt-2"
            />
          )}
        </div>

        {ordered.length > 0 && (
          <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-5 py-1.5">
            <span className="text-[11px] text-muted">
              {t("addFromLibrary.selectedCount", { count: selectableSelected.length })}
            </span>
            <button
              type="button"
              aria-pressed={groupBySource}
              onClick={toggleGroupBySource}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                groupBySource
                  ? "bg-surface-active text-primary"
                  : "text-muted hover:bg-surface-hover hover:text-secondary"
              )}
            >
              <FolderTree className="h-3 w-3" />
              {t("addFromLibrary.groupBySource")}
            </button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-hide">
          {ordered.length === 0 ? (
            <div className="px-5 py-12 text-center text-[13px] text-muted">
              {managedSkills.length === 0
                ? t("addFromLibrary.emptyLibrary")
                : t("addFromLibrary.emptyMatch")}
            </div>
          ) : groupedOrdered ? (
            <div>
              {groupedOrdered.map((group) => {
                const groupLabel = group.label || t("mySkills.sourcePicker.unknownSource");
                const groupAvailableIds = group.skills
                  .filter((skill) => classifySkill(skill, ctx) === "available")
                  .map((skill) => skill.id);
                const selectedInGroup = groupAvailableIds.filter((id) =>
                  selectedIds.has(id)
                ).length;
                const allGroupSelected =
                  groupAvailableIds.length > 0 && selectedInGroup === groupAvailableIds.length;
                const someGroupSelected =
                  selectedInGroup > 0 && selectedInGroup < groupAvailableIds.length;

                return (
                  <div key={group.key} className="border-b border-border-subtle last:border-b-0">
                    <div className="flex items-center justify-between gap-2 bg-surface/50 px-5 py-2">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={
                          allGroupSelected ? true : someGroupSelected ? "mixed" : false
                        }
                        disabled={groupAvailableIds.length === 0}
                        onClick={() =>
                          toggleGroupAvailable(groupAvailableIds, !allGroupSelected)
                        }
                        className="flex min-w-0 flex-1 items-center gap-2 text-left text-[12px] font-semibold text-secondary disabled:opacity-50"
                      >
                        {allGroupSelected ? (
                          <SquareCheck className="h-3.5 w-3.5 shrink-0 text-accent" />
                        ) : someGroupSelected ? (
                          <SquareMinus className="h-3.5 w-3.5 shrink-0 text-accent" />
                        ) : (
                          <Square className="h-3.5 w-3.5 shrink-0 text-faint" />
                        )}
                        <span className="truncate">{groupLabel}</span>
                      </button>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted">
                        {t("addFromLibrary.groupAvailableSummary", {
                          selected: selectedInGroup,
                          available: groupAvailableIds.length,
                        })}
                      </span>
                    </div>
                    <div className="divide-y divide-border-subtle">
                      {group.skills.map((skill) => {
                        const status = classifySkill(skill, ctx);
                        return (
                          <SkillPickerRow
                            key={`${group.key}:${skill.id}`}
                            skill={skill}
                            status={status}
                            allTags={allTags}
                            sourceLabel={sourceLabel(skill.source_type)}
                            selected={selectedIds.has(skill.id)}
                            onToggle={handleRowClick(skill.id)}
                            statusLabelOverride={rowStatusLabelOverride}
                            tooltipOverride={rowTooltipOverride}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="divide-y divide-border-subtle">
              {ordered.map((skill) => {
                const status = classifySkill(skill, ctx);
                return (
                  <SkillPickerRow
                    key={skill.id}
                    skill={skill}
                    status={status}
                    allTags={allTags}
                    sourceLabel={sourceLabel(skill.source_type)}
                    selected={selectedIds.has(skill.id)}
                    onToggle={handleRowClick(skill.id)}
                    statusLabelOverride={rowStatusLabelOverride}
                    tooltipOverride={rowTooltipOverride}
                  />
                );
              })}
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-border-subtle bg-bg-secondary px-5 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="truncate text-[12px] text-muted">
              {selectableSelected.length > 0
                ? t("addFromLibrary.selectedCount", { count: selectableSelected.length })
                : t("addFromLibrary.shiftHint")}
              {hiddenSelectedCount > 0 &&
                ` ${t("addFromLibrary.hiddenByFilters", { count: hiddenSelectedCount })}`}
            </span>
            <button
              type="button"
              onClick={toggleSelectAll}
              disabled={availableIds.length === 0}
              className="shrink-0 rounded-md px-2.5 py-1 text-[12px] font-medium text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
            >
              {allAvailableSelected
                ? t("addFromLibrary.deselectAllSkills")
                : t("addFromLibrary.selectAllSkills")}
            </button>
          </div>
          <button
            onClick={handleInstall}
            disabled={
              installing ||
              !projectNamesReady ||
              selectableSelected.length === 0 ||
              (target.kind === "project" && selectedAgents.length === 0)
            }
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2.5 text-[13px] font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {installing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {ctaLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
