import { useEffect, useMemo, useState } from "react";
import { Share2, Square, SquareCheck, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import { AgentIcon } from "./AgentIcon";
import { SegmentedTabs } from "./SegmentedTabs";
import type { ManagedSkill, ToolInfo } from "../lib/tauri";

export type BatchSyncAgentMode = "deploy" | "undeploy";

interface Props {
  open: boolean;
  skills: ManagedSkill[];
  tools: ToolInfo[];
  /** Agents pre-checked when opening (deploy-only or deploy mode). */
  initialAgents?: string[];
  /** Lock dialog to deploy mode and hide the deploy/undeploy mode switch. */
  deployOnly?: boolean;
  title?: string;
  description?: string;
  applyLabel?: string;
  onClose: () => void;
  /** Deploys missing targets or undeploys existing targets for selected skills across chosen agents. */
  onApply: (agentKeys: string[], mode: BatchSyncAgentMode) => Promise<void>;
}

/**
 * Batch explicit Agent deployment / undeployment dialog for selected Library
 * skills. Two explicit modes prevent ambiguous tri-state toggles.
 */
export function BatchSyncAgentDialog({
  open,
  skills,
  tools,
  initialAgents,
  deployOnly = false,
  title,
  description,
  applyLabel,
  onClose,
  onApply,
}: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<BatchSyncAgentMode>("deploy");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialAgents ?? []));
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setMode("deploy");
      setSelected(new Set(initialAgents ?? []));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || loading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, loading, onClose]);

  const rows = useMemo(() => {
    return tools
      .filter((tool) => tool.installed && tool.enabled)
      .map((tool) => {
        const synced = skills.filter((skill) =>
          skill.targets.some((target) => target.tool === tool.key)
        ).length;
        return {
          key: tool.key,
          displayName: tool.display_name,
          synced,
          missing: skills.length - synced,
        };
      });
  }, [tools, skills]);

  const pendingCount = useMemo(
    () =>
      rows
        .filter((row) => selected.has(row.key))
        .reduce((sum, row) => sum + (mode === "deploy" ? row.missing : row.synced), 0),
    [mode, rows, selected]
  );

  if (!open) return null;

  const handleModeChange = (nextMode: BatchSyncAgentMode) => {
    if (loading || nextMode === mode) return;
    setMode(nextMode);
    setSelected(new Set());
  };

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleApply = async () => {
    if (selected.size === 0 || pendingCount === 0 || loading) return;
    setLoading(true);
    try {
      await onApply(Array.from(selected), mode);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  const dialogTitle = title ?? t("mySkills.batchSyncDialog.title", { count: skills.length });
  const dialogDescription =
    description ??
    (mode === "deploy"
      ? t("mySkills.batchSyncDialog.description")
      : t("mySkills.batchSyncDialog.undeployDescription"));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={() => !loading && onClose()}
      />
      <div
        role="dialog"
        aria-label={dialogTitle}
        className="relative w-full max-w-[440px] rounded-xl border border-border bg-surface p-5 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold text-primary">
            <Share2 className="h-4 w-4 text-accent-light" />
            {dialogTitle}
          </h2>
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="rounded-md p-1 text-muted outline-none transition-colors hover:text-secondary disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!deployOnly && (
          <SegmentedTabs
            className="mb-3"
            value={mode}
            onChange={handleModeChange}
            tabs={[
              { key: "deploy", label: t("mySkills.batchSyncDialog.modeDeploy") },
              { key: "undeploy", label: t("mySkills.batchSyncDialog.modeUndeploy") },
            ]}
          />
        )}

        <p className="mb-3 text-[12px] text-muted">{dialogDescription}</p>

        {rows.length === 0 ? (
          <p className="text-[12px] text-faint">{t("mySkills.batchSyncDialog.noAgents")}</p>
        ) : (
          <div className="grid gap-1.5 md:grid-cols-2">
            {rows.map((row) => {
              const checked = selected.has(row.key);
              const disabled = mode === "deploy" ? row.missing === 0 : row.synced === 0;
              return (
                <button
                  key={row.key}
                  type="button"
                  onClick={() => toggle(row.key)}
                  disabled={disabled || loading}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-[12px] transition-colors",
                    checked ? "border-border bg-surface" : "border-border-subtle bg-bg-secondary",
                    disabled ? "opacity-55" : "hover:bg-surface-hover"
                  )}
                  title={
                    disabled
                      ? mode === "deploy"
                        ? t("mySkills.batchSyncDialog.allSynced")
                        : t("mySkills.batchSyncDialog.noneSynced")
                      : undefined
                  }
                >
                  <span className="shrink-0">
                    {checked ? (
                      <SquareCheck className="h-3.5 w-3.5 text-accent" />
                    ) : (
                      <Square className="h-3.5 w-3.5 text-faint" />
                    )}
                  </span>
                  <AgentIcon
                    agentKey={row.key}
                    displayName={row.displayName}
                    className="h-5 w-5 rounded-[4px]"
                  />
                  <span className="min-w-0 flex-1 truncate font-medium text-secondary">
                    {row.displayName}
                  </span>
                  <span className="shrink-0 tabular-nums text-[11px] text-muted">
                    {t("mySkills.syncSummary", { synced: row.synced, total: skills.length })}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-5">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-[13px] font-medium text-tertiary outline-none transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={loading || pendingCount === 0}
            className={cn(
              "rounded-lg px-3 py-1.5 text-[13px] font-medium outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              mode === "deploy"
                ? "border border-accent-border bg-accent-dark text-white hover:bg-accent"
                : "border border-border-subtle bg-surface text-danger hover:bg-danger-bg"
            )}
          >
            {loading
              ? t("common.loading")
              : mode === "deploy"
                ? (applyLabel ?? t("mySkills.batchSyncDialog.apply", { count: pendingCount }))
                : t("mySkills.batchSyncDialog.applyUndeploy", { count: pendingCount })}
          </button>
        </div>
      </div>
    </div>
  );
}
