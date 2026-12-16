import { useEffect, useMemo, useState } from "react";
import { Share2, Square, SquareCheck, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { cn } from "../utils";
import { useOptionalApp } from "../context/AppContext";
import { formatProtectedSkillSummary, planProtectedPresetUndeploy } from "../lib/presetOverlap";
import * as api from "../lib/tauri";
import type { ManagedSkill, Preset, ToolInfo } from "../lib/tauri";
import { getErrorMessage } from "../lib/error";
import { AgentIcon } from "./AgentIcon";

interface Props {
  open: boolean;
  preset: Preset;
  skills: ManagedSkill[];
  tools: ToolInfo[];
  allManagedSkills?: ManagedSkill[];
  allPresets?: Preset[];
  initialToolKey?: string | null;
  onClose: () => void;
  onComplete: () => Promise<void>;
}

export function PresetDeployDialog(props: Props) {
  if (!props.open) return null;
  return (
    <PresetDeployDialogBody
      key={`${props.preset.id}:${props.initialToolKey ?? ""}`}
      {...props}
    />
  );
}

function PresetDeployDialogBody({
  preset,
  skills,
  tools,
  allManagedSkills: allManagedSkillsProp,
  allPresets: allPresetsProp,
  initialToolKey,
  onClose,
  onComplete,
}: Props) {
  const { t } = useTranslation();
  const app = useOptionalApp();
  const allManagedSkills = allManagedSkillsProp ?? app?.managedSkills ?? skills;
  const allPresets = useMemo(
    () => allPresetsProp ?? app?.presets ?? [preset],
    [allPresetsProp, app?.presets, preset]
  );
  const enabledTools = useMemo(
    () => tools.filter((tool) => tool.installed && tool.enabled),
    [tools]
  );
  const codingTools = useMemo(
    () => enabledTools.filter((tool) => tool.category === "coding"),
    [enabledTools]
  );
  const lobsterTools = useMemo(
    () => enabledTools.filter((tool) => tool.category === "lobster"),
    [enabledTools]
  );

  // Opt-in: pre-select only the enabled Agent that opened the dialog, otherwise none.
  const [selected, setSelected] = useState<Set<string>>(() => {
    if (initialToolKey && enabledTools.some((tool) => tool.key === initialToolKey)) {
      return new Set([initialToolKey]);
    }
    return new Set();
  });
  const [busyMode, setBusyMode] = useState<"deploy" | "undeploy" | null>(null);
  const busy = busyMode !== null;

  useEffect(() => {
    if (busy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const coverageByTool = useMemo(() => {
    const map = new Map<string, number>();
    for (const tool of enabledTools) {
      const synced = skills.filter((skill) =>
        skill.targets.some((target) => target.tool === tool.key)
      ).length;
      map.set(tool.key, synced);
    }
    return map;
  }, [enabledTools, skills]);

  const { pendingDeployCount, deployedSelectedCount } = useMemo(() => {
    let toDeploy = 0;
    let toUndeploy = 0;
    for (const toolKey of selected) {
      for (const skill of skills) {
        const deployed = skill.targets.some((target) => target.tool === toolKey);
        if (deployed) toUndeploy += 1;
        else toDeploy += 1;
      }
    }
    return { pendingDeployCount: toDeploy, deployedSelectedCount: toUndeploy };
  }, [selected, skills]);

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleDeploy = async () => {
    if (selected.size === 0 || pendingDeployCount === 0 || busy) return;
    setBusyMode("deploy");
    let added = 0;
    let failed = 0;
    const failures: string[] = [];
    try {
      for (const skill of skills) {
        for (const agentKey of selected) {
          if (skill.targets.some((target) => target.tool === agentKey)) continue;
          try {
            await api.syncSkillToTool(skill.id, agentKey);
            added += 1;
          } catch (e) {
            failed += 1;
            failures.push(getErrorMessage(e, t("common.error")));
          }
        }
      }
      if (added > 0) {
        toast.success(
          t("presetDetail.deployDialog.deployedToast", {
            count: added,
            preset: preset.name,
          })
        );
      } else if (failed === 0) {
        toast.info(t("presetActions.nothingToAdd"));
      }
      if (failed > 0) {
        toast.error(
          [t("presetActions.partialFailedToast", { count: failed }), failures[0]]
            .filter(Boolean)
            .join(" — ")
        );
      }
      await onComplete();
      if (failed === 0) onClose();
    } catch (e) {
      toast.error(getErrorMessage(e, t("common.error")));
    } finally {
      setBusyMode(null);
    }
  };

  const undeployPlan = useMemo(
    () =>
      planProtectedPresetUndeploy({
        preset,
        presets: allPresets,
        managedSkills: allManagedSkills,
        agentKeys: Array.from(selected),
        existsInWorkspace: (skill, agentKey) =>
          skill.targets.some((target) => target.tool === agentKey),
        statusMode: "agent-pair",
      }),
    [allManagedSkills, allPresets, preset, selected]
  );

  const handleUndeploy = async () => {
    if (selected.size === 0 || deployedSelectedCount === 0 || busy) return;
    if (undeployPlan.removable.length === 0 && undeployPlan.preservedSkills.length > 0) {
      const { skillsText, presetsText } = formatProtectedSkillSummary(undeployPlan.preservedSkills);
      toast.info(
        t("presetActions.allProtectedToast", {
          skills: skillsText,
          presets: presetsText,
        })
      );
      return;
    }
    setBusyMode("undeploy");
    let removed = 0;
    let failed = 0;
    const failures: string[] = [];
    try {
      for (const { skill, agentKey } of undeployPlan.removable) {
        try {
          await api.unsyncSkillFromTool(skill.id, agentKey);
          removed += 1;
        } catch (e) {
          failed += 1;
          failures.push(getErrorMessage(e, t("common.error")));
        }
      }
      if (removed > 0 && undeployPlan.preservedSkills.length > 0) {
        const { skillsText, presetsText } = formatProtectedSkillSummary(undeployPlan.preservedSkills);
        toast.success(
          t("presetActions.removedWithProtectedToast", {
            removed,
            kept: undeployPlan.preservedSkills.length,
            skills: skillsText,
            presets: presetsText,
          })
        );
      } else if (removed > 0) {
        toast.success(
          t("presetDetail.deployDialog.undeployedToast", {
            count: removed,
            preset: preset.name,
          })
        );
      } else if (failed === 0) {
        toast.info(t("presetActions.nothingToRemove"));
      }
      if (failed > 0) {
        toast.error(
          [t("presetActions.partialFailedToast", { count: failed }), failures[0]]
            .filter(Boolean)
            .join(" — ")
        );
      }
      await onComplete();
      if (failed === 0) onClose();
    } catch (e) {
      toast.error(getErrorMessage(e, t("common.error")));
    } finally {
      setBusyMode(null);
    }
  };

  const renderGroup = (heading: string, groupTools: ToolInfo[]) => {
    if (groupTools.length === 0) return null;
    return (
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">
          {heading}
        </div>
        <div className="grid gap-1.5 md:grid-cols-2">
          {groupTools.map((tool) => {
            const checked = selected.has(tool.key);
            const synced = coverageByTool.get(tool.key) ?? 0;
            return (
              <button
                key={tool.key}
                type="button"
                disabled={busy}
                aria-pressed={checked}
                onClick={() => toggle(tool.key)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-[12px] transition-colors disabled:opacity-50",
                  checked
                    ? "border-accent-border bg-accent-bg/40"
                    : "border-border-subtle bg-bg-secondary hover:bg-surface-hover"
                )}
              >
                <span className="shrink-0">
                  {checked ? (
                    <SquareCheck className="h-3.5 w-3.5 text-accent" />
                  ) : (
                    <Square className="h-3.5 w-3.5 text-faint" />
                  )}
                </span>
                <AgentIcon
                  agentKey={tool.key}
                  iconOverride={tool.icon}
                  displayName={tool.display_name}
                  className="h-5 w-5"
                />
                <span className="min-w-0 flex-1 truncate font-medium text-secondary">
                  {tool.display_name}
                </span>
                <span className="shrink-0 tabular-nums text-[11px] text-muted">
                  {synced}/{skills.length}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={() => !busy && onClose()}
      />
      <div
        role="dialog"
        aria-label={t("presetDetail.deployDialog.title", { preset: preset.name })}
        className="relative w-full max-w-[480px] rounded-xl border border-border bg-surface p-5 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold text-primary">
            <Share2 className="h-4 w-4 text-accent-light" />
            {t("presetDetail.deployDialog.title", { preset: preset.name })}
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-md p-1 text-muted outline-none transition-colors hover:text-secondary disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-4 text-[12px] text-muted">
          {t("presetDetail.deployDialog.description", { count: skills.length })}
        </p>

        {enabledTools.length === 0 ? (
          <p className="py-4 text-center text-[12px] text-faint">
            {t("mySkills.batchSyncDialog.noAgents")}
          </p>
        ) : (
          <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-0.5">
            {renderGroup(t("sidebar.globalWorkspace"), codingTools)}
            {renderGroup(t("sidebar.lobsterAgents"), lobsterTools)}
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-[13px] font-medium text-tertiary outline-none transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={busy || deployedSelectedCount === 0}
            onClick={handleUndeploy}
            className="rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-[13px] font-medium text-danger outline-none transition-colors hover:bg-danger-bg disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyMode === "undeploy"
              ? t("common.loading")
              : t("presetDetail.deployDialog.undeploy", {
                  count: undeployPlan.removable.length,
                })}
          </button>
          <button
            type="button"
            disabled={busy || pendingDeployCount === 0}
            onClick={handleDeploy}
            className="rounded-lg border border-accent-border bg-accent-dark px-3 py-1.5 text-[13px] font-medium text-white outline-none transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyMode === "deploy"
              ? t("common.loading")
              : t("presetDetail.deployDialog.deploy", { count: pendingDeployCount })}
          </button>
        </div>
      </div>
    </div>
  );
}
