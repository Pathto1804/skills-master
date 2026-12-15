import { useEffect, useMemo, useRef, useState } from "react";
import { Layers, Plus, Square, SquareCheck, SquareMinus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import type { ManagedSkill, Preset } from "../lib/tauri";
import { getPresetIconOption } from "../lib/presetIcons";

interface Props {
  open: boolean;
  skills: ManagedSkill[];
  presets: Preset[];
  onClose: () => void;
  onApply: (adds: string[], removes: string[], createNames: string[]) => Promise<void>;
}

type MembershipState = "all" | "mixed" | "none";

export function BatchPresetDialog({ open, skills, presets, onClose, onApply }: Props) {
  const { t } = useTranslation();
  const [changes, setChanges] = useState<Record<string, "add" | "remove">>({});
  const [newNames, setNewNames] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setChanges({});
      setNewNames([]);
      setInput("");
    }
  }, [open]);

  useEffect(() => {
    if (!open || loading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (e.target === inputRef.current) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, loading, onClose]);

  const rows = useMemo(
    () =>
      presets.map((preset) => {
        const count = skills.filter((s) => s.preset_ids.includes(preset.id)).length;
        const initial: MembershipState =
          skills.length > 0 && count === skills.length
            ? "all"
            : count === 0
              ? "none"
              : "mixed";
        return { preset, count, initial };
      }),
    [presets, skills]
  );

  if (!open) return null;

  const existingNamesLower = new Set(presets.map((p) => p.name.trim().toLowerCase()));
  const trimmedInput = input.trim();
  const canQueueInput =
    trimmedInput.length > 0 &&
    !existingNamesLower.has(trimmedInput.toLowerCase()) &&
    !newNames.some((n) => n.toLowerCase() === trimmedInput.toLowerCase());

  const queueNewName = () => {
    if (!canQueueInput) return;
    setNewNames((prev) => [...prev, trimmedInput]);
    setInput("");
    inputRef.current?.focus();
  };

  const togglePreset = (presetId: string, initial: MembershipState) => {
    setChanges((prev) => {
      const currentChange = prev[presetId];
      const visualState: MembershipState =
        currentChange === "add" ? "all" : currentChange === "remove" ? "none" : initial;

      const next = { ...prev };
      if (visualState === "all") {
        if (initial === "none") delete next[presetId];
        else next[presetId] = "remove";
      } else {
        if (initial === "all") delete next[presetId];
        else next[presetId] = "add";
      }
      return next;
    });
  };

  const adds = Object.entries(changes)
    .filter(([, op]) => op === "add")
    .map(([id]) => id);
  const removes = Object.entries(changes)
    .filter(([, op]) => op === "remove")
    .map(([id]) => id);
  const finalNewNames = canQueueInput ? [...newNames, trimmedInput] : newNames;
  const hasChanges = adds.length > 0 || removes.length > 0 || finalNewNames.length > 0;

  const handleApply = async () => {
    if (!hasChanges || loading) return;
    setLoading(true);
    try {
      await onApply(adds, removes, finalNewNames);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={() => !loading && onClose()}
      />
      <div
        role="dialog"
        aria-label={t("mySkills.batchPresetDialog.title", { count: skills.length })}
        className="relative w-full max-w-[440px] rounded-xl border border-border bg-surface p-5 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold text-primary">
            <Layers className="h-4 w-4 text-accent-light" />
            {t("mySkills.batchPresetDialog.title", { count: skills.length })}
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

        <p className="mb-3 text-[12px] text-muted">
          {t("mySkills.batchPresetDialog.description")}
        </p>

        <div className="space-y-4">
          {rows.length === 0 ? (
            <p className="text-[12px] text-faint">{t("mySkills.detail.noPresets")}</p>
          ) : (
            <div className="max-h-[45vh] space-y-1 overflow-y-auto pr-0.5">
              {rows.map(({ preset, count, initial }) => {
                const change = changes[preset.id];
                const state: MembershipState =
                  change === "add" ? "all" : change === "remove" ? "none" : initial;
                const Icon = getPresetIconOption(preset).icon;

                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="checkbox"
                    aria-checked={state === "all" ? true : state === "mixed" ? "mixed" : false}
                    disabled={loading}
                    onClick={() => togglePreset(preset.id, initial)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-surface-hover disabled:opacity-50",
                      change ? "border-accent-border bg-accent-bg/30" : "border-border-subtle bg-bg-secondary"
                    )}
                  >
                    <span className="shrink-0">
                      {state === "all" ? (
                        <SquareCheck className="h-3.5 w-3.5 text-accent" />
                      ) : state === "mixed" ? (
                        <SquareMinus className="h-3.5 w-3.5 text-accent-light" />
                      ) : (
                        <Square className="h-3.5 w-3.5 text-faint" />
                      )}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate font-medium text-secondary">
                      {preset.name}
                    </span>
                    <span className="shrink-0 tabular-nums text-[11px] text-muted">
                      {count}/{skills.length}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-tertiary">
              {t("mySkills.batchPresetDialog.newPresetLabel")}
            </label>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                disabled={loading}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    queueNewName();
                  }
                }}
                placeholder={t("preset.namePlaceholder")}
                className="flex-1 rounded-lg border border-border-subtle bg-background px-2.5 py-1.5 text-[13px] text-secondary placeholder-faint outline-none transition-colors focus:border-border"
              />
              <button
                type="button"
                disabled={loading || !canQueueInput}
                onClick={queueNewName}
                className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-bg-secondary px-2.5 py-1.5 text-[12px] font-medium text-secondary transition-colors hover:bg-surface-hover disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                {t("common.add")}
              </button>
            </div>
            {newNames.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {newNames.map((name) => (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1 rounded-full bg-accent-bg px-2 py-0.5 text-[11px] font-medium text-accent-light"
                  >
                    + {name}
                    <button
                      type="button"
                      onClick={() => setNewNames((prev) => prev.filter((item) => item !== name))}
                      className="rounded-full hover:text-primary"
                      aria-label={t("common.remove")}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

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
            disabled={loading || !hasChanges}
            onClick={handleApply}
            className="rounded-lg border border-accent-border bg-accent-dark px-3 py-1.5 text-[13px] font-medium text-white outline-none transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading ? t("common.loading") : t("common.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
