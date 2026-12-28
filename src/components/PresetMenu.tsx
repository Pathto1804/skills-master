import { ChevronDown, Layers, Loader2, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import { usePopover } from "../hooks/usePopover";
import { usePresetMembership, type PresetMembershipOptions } from "../hooks/usePresetMembership";
import { presetStatusText } from "../lib/presetStatus";
import { getPresetIconOption } from "../lib/presetIcons";

/** Compact Preset dropdown for the "All Agents" overview header. */
export function PresetMenu(props: PresetMembershipOptions) {
  const { t } = useTranslation();
  const { open, setOpen, containerRef, menuClassName, maxHeight } = usePopover({
    width: 280,
    maxHeight: 360,
    align: "right",
  });
  const { statuses, visiblePresets, loadingKey, busy, addPreset, removePreset } =
    usePresetMembership(props);

  if (visiblePresets.length === 0) return null;

  return (
    <div ref={containerRef} className={cn("relative shrink-0", open && "z-30")}>
      <button
        type="button"
        onClick={() => {
          if (!busy) setOpen(!open);
        }}
        disabled={busy}
        aria-expanded={open}
        aria-haspopup="true"
        className="app-toolbar-button app-toolbar-button-secondary disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Layers className="h-3.5 w-3.5" />}
        {t("presetBar.menu")}
        <ChevronDown className="h-3.5 w-3.5 text-muted" />
      </button>

      {open && (
        <div
          className={cn(
            menuClassName,
            "w-[280px] divide-y divide-border-faint overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface shadow-lg"
          )}
          style={{ maxHeight }}
        >
          {visiblePresets.map((preset) => {
            const status = statuses.get(preset.id)!;
            const presetIcon = getPresetIconOption(preset);
            const Icon = presetIcon.icon;
            const loading = loadingKey?.startsWith(preset.id) ?? false;
            const canAdd = status.status !== "active";
            const canRemove = status.status === "active" || status.status === "partial";

            return (
              <div key={preset.id} className="flex items-center gap-2.5 px-3 py-2">
                <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-surface", presetIcon.colorClass)}>
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-secondary" title={preset.name}>
                    {preset.name}
                  </div>
                  <div className="truncate text-[11px] text-muted tabular-nums">
                    {presetStatusText(t, status, props.agentKeys.length)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canAdd && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void addPreset(preset)}
                      title={status.status === "partial" ? t("presetBar.addRemaining") : t("presetBar.add")}
                      aria-label={status.status === "partial" ? t("presetBar.addRemaining") : t("presetBar.add")}
                      className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {canRemove && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void removePreset(preset)}
                      title={t("presetBar.remove")}
                      aria-label={t("presetBar.remove")}
                      className="rounded-md p-1.5 text-muted transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
