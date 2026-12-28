import { Check, Loader2, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import { usePopover } from "../hooks/usePopover";
import { usePresetMembership, type PresetMembershipOptions } from "../hooks/usePresetMembership";
import { presetStatusText, type PresetStatusResult } from "../lib/presetStatus";
import { getPresetIconOption } from "../lib/presetIcons";
import type { Preset } from "../lib/tauri";

export type PresetBarProps = PresetMembershipOptions;

function PresetPill({
  preset,
  status,
  agentCount,
  loading,
  busy,
  onAdd,
  onRemove,
}: {
  preset: Preset;
  status: PresetStatusResult;
  agentCount: number;
  loading: boolean;
  busy: boolean;
  onAdd: (preset: Preset) => Promise<void>;
  onRemove: (preset: Preset) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { open, setOpen, containerRef, menuClassName } = usePopover({
    width: 224,
    maxHeight: 160,
    align: "left",
  });
  const presetIcon = getPresetIconOption(preset);
  const Icon = presetIcon.icon;
  const canAdd = status.status !== "active";
  const canRemove = status.status === "active" || status.status === "partial";

  return (
    <div ref={containerRef} className={cn("relative inline-flex shrink-0", open && "z-30")}>
      <button
        type="button"
        onClick={() => {
          if (!busy) setOpen(!open);
        }}
        disabled={busy}
        aria-expanded={open}
        aria-haspopup="true"
        title={preset.description ? `${preset.name} — ${preset.description}` : preset.name}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[12px] font-medium transition-colors disabled:opacity-50",
          status.status === "active"
            ? `${presetIcon.activeClass} ${presetIcon.colorClass}`
            : status.status === "partial"
            ? "border-amber-400/50 bg-amber-500/8 text-amber-600 dark:text-amber-400 hover:bg-amber-500/12"
            : "border-border-subtle text-faint hover:border-border hover:text-muted"
        )}
      >
        {loading
          ? <Loader2 className="h-3 w-3 animate-spin" />
          : <Icon className="h-3 w-3" />}
        <span className="max-w-[140px] truncate">{preset.name}</span>
        {status.status === "active" && <Check className="h-3 w-3 shrink-0" />}
        {status.status === "partial" && (
          <span className="rounded-full bg-amber-500/20 px-1.5 py-px text-[11px] font-semibold tabular-nums">
            {status.installed}/{status.total}
          </span>
        )}
      </button>

      {open && (
        <div
          className={cn(
            menuClassName,
            "w-[224px] rounded-lg border border-border bg-surface p-1 shadow-lg"
          )}
        >
          <div className="border-b border-border-faint px-2.5 py-1.5 text-[12px] text-muted tabular-nums">
            {presetStatusText(t, status, agentCount)}
          </div>
          <div className="pt-1">
            {canAdd && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  void onAdd(preset);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-secondary transition-colors hover:bg-surface-hover disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5 text-muted" />
                {status.status === "partial" ? t("presetBar.addRemaining") : t("presetBar.add")}
              </button>
            )}
            {canRemove && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  void onRemove(preset);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-red-600 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("presetBar.remove")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function PresetBar(props: PresetBarProps) {
  const { t } = useTranslation();
  const { statuses, visiblePresets, loadingKey, busy, addPreset, removePreset } =
    usePresetMembership(props);

  if (visiblePresets.length === 0) return null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="shrink-0 text-[12px] text-muted">{t("sidebar.presets")}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {visiblePresets.map((preset) => (
          <PresetPill
            key={preset.id}
            preset={preset}
            status={statuses.get(preset.id)!}
            agentCount={props.agentKeys.length}
            loading={loadingKey?.startsWith(preset.id) ?? false}
            busy={busy}
            onAdd={addPreset}
            onRemove={removePreset}
          />
        ))}
      </div>
    </div>
  );
}
