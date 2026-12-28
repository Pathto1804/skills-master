import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Layers, Square, SquareCheck, X } from "lucide-react";
import { cn } from "../utils";

export const UNASSIGNED_PRESET_FILTER = "__unassigned__";

export interface PresetFilterCandidate {
  id: string;
  name: string;
  count: number;
}

interface Props {
  candidates: PresetFilterCandidate[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  unassignedCount?: number;
  align?: "left" | "right";
  className?: string;
}

/**
 * Preset multi-select filter for Central Library and AddSkillsSheet, matching
 * SourcePicker's menu interaction and keyboard handling.
 */
export function PresetPicker({
  candidates,
  selected,
  onChange,
  unassignedCount,
  align = "left",
  className,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const showUnassigned =
    unassignedCount !== undefined &&
    (unassignedCount > 0 || selected.has(UNASSIGNED_PRESET_FILTER));
  const nothingToOffer = candidates.length === 0 && !showUnassigned;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };

  return (
    <div className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        aria-expanded={open}
        aria-haspopup="true"
        disabled={nothingToOffer}
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium transition-colors disabled:opacity-40",
          selected.size > 0
            ? "bg-accent text-white dark:bg-accent dark:text-white"
            : "bg-surface-hover text-muted hover:text-secondary"
        )}
      >
        <Layers className="h-3 w-3" />
        {t("addFromLibrary.presetPicker.label")}
        {selected.size > 0 && ` (${selected.size})`}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div
            className={cn(
              "absolute top-full z-50 mt-1 max-h-72 w-64 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface py-1 shadow-2xl",
              align === "right" ? "right-0" : "left-0"
            )}
          >
            {selected.size > 0 && (
              <button
                type="button"
                onClick={() => onChange(new Set())}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-muted hover:bg-surface-hover hover:text-secondary"
              >
                <X className="h-3 w-3" />
                {t("addFromLibrary.presetPicker.clear")}
              </button>
            )}
            {candidates.map((candidate) => {
              const checked = selected.has(candidate.id);
              return (
                <button
                  key={candidate.id}
                  type="button"
                  aria-pressed={checked}
                  onClick={() => toggle(candidate.id)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-secondary hover:bg-surface-hover"
                  title={candidate.name}
                >
                  {checked ? (
                    <SquareCheck className="h-3.5 w-3.5 shrink-0 text-accent" />
                  ) : (
                    <Square className="h-3.5 w-3.5 shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
                  <span className="shrink-0 text-[11px] text-faint">{candidate.count}</span>
                </button>
              );
            })}
            {showUnassigned && (
              <>
                {candidates.length > 0 && (
                  <div className="my-1 border-t border-border-subtle" />
                )}
                <button
                  type="button"
                  aria-pressed={selected.has(UNASSIGNED_PRESET_FILTER)}
                  onClick={() => toggle(UNASSIGNED_PRESET_FILTER)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-secondary hover:bg-surface-hover"
                  title={t("addFromLibrary.presetPicker.unassigned")}
                >
                  {selected.has(UNASSIGNED_PRESET_FILTER) ? (
                    <SquareCheck className="h-3.5 w-3.5 shrink-0 text-accent" />
                  ) : (
                    <Square className="h-3.5 w-3.5 shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {t("addFromLibrary.presetPicker.unassigned")}
                  </span>
                  <span className="shrink-0 text-[11px] text-faint">
                    {unassignedCount ?? 0}
                  </span>
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
