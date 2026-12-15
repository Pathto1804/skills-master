import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  DownloadCloud,
  Loader2,
  Plus,
  Square,
  SquareCheck,
  Tag,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import type {
  BatchImportOptions,
  GitSkillPreview,
  Preset,
  SkillInstallItem,
  ToolInfo,
} from "../lib/tauri";
import type { BatchImportMode } from "../lib/batchImport";
import { AgentIcon } from "./AgentIcon";

interface SelectionItem {
  rel_path: string;
  name: string;
  description: string | null;
  already_installed: boolean;
  selected: boolean;
}

interface Props {
  open: boolean;
  mode: BatchImportMode;
  sourceLabel: string;
  suggestedName: string;
  suggestedTags?: string[];
  previewSkills: GitSkillPreview[];
  presets: Preset[];
  allTags: string[];
  tools: ToolInfo[];
  loading: boolean;
  onClose: () => void;
  onConfirm: (items: SkillInstallItem[], options: BatchImportOptions) => Promise<void>;
}

type PresetChoiceMode = "none" | "existing" | "new";

export function BatchImportDialog(props: Props) {
  if (!props.open) return null;
  const resetKey = `${props.mode}:${props.sourceLabel}:${props.previewSkills.map((s) => s.rel_path).join("|")}`;
  return <BatchImportDialogBody key={resetKey} {...props} />;
}

function BatchImportDialogBody({
  mode,
  sourceLabel,
  suggestedName,
  suggestedTags = [],
  previewSkills,
  presets,
  allTags,
  tools,
  loading,
  onClose,
  onConfirm,
}: Props) {
  const { t } = useTranslation();
  const [selections, setSelections] = useState<SelectionItem[]>(() => {
    const allExisting =
      previewSkills.length > 0 && previewSkills.every((skill) => skill.already_installed);
    return previewSkills.map((skill) => ({
      rel_path: skill.rel_path,
      name: skill.name,
      description: skill.description,
      already_installed: skill.already_installed,
      selected: allExisting ? true : !skill.already_installed,
    }));
  });
  // Strict opt-in defaults: no tags, no preset, collapsed & unchecked agent deploy.
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [presetMode, setPresetMode] = useState<PresetChoiceMode>("none");
  const [selectedPresetId, setSelectedPresetId] = useState<string>(() => presets[0]?.id ?? "");
  const [newPresetName, setNewPresetName] = useState<string>(() => suggestedName);
  const [deployExpanded, setDeployExpanded] = useState(false);
  const [selectedTools, setSelectedTools] = useState<Set<string>>(() => new Set());
  const tagInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (loading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.activeElement === tagInputRef.current) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loading, onClose]);

  const tagAutocomplete = useMemo(() => {
    const needle = tagInput.trim().toLowerCase();
    if (!needle) return [];
    return allTags
      .filter((tag) => !tags.includes(tag) && tag.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [allTags, tags, tagInput]);

  const availableQuickTags = useMemo(
    () => suggestedTags.filter((tag) => tag.trim() && !tags.includes(tag.trim())),
    [suggestedTags, tags]
  );

  const deployableTools = useMemo(
    () => tools.filter((tool) => tool.installed && tool.enabled),
    [tools]
  );

  const trimmedNewPreset = newPresetName.trim();
  const duplicatePreset = useMemo(
    () =>
      presetMode === "new" && trimmedNewPreset
        ? presets.find((p) => p.name.trim() === trimmedNewPreset) ?? null
        : null,
    [presetMode, trimmedNewPreset, presets]
  );

  const selectedItems = useMemo(
    () => selections.filter((item) => item.selected),
    [selections]
  );

  const addTag = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setTags((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
    setTagInput("");
    tagInputRef.current?.focus();
  };

  const toggleDeployTool = (key: string) => {
    setSelectedTools((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const canSubmit =
    !loading &&
    selectedItems.length > 0 &&
    (presetMode !== "existing" || Boolean(selectedPresetId)) &&
    (presetMode !== "new" || (Boolean(trimmedNewPreset) && !duplicatePreset));

  const handleConfirm = async () => {
    if (!canSubmit) return;
    const options: BatchImportOptions = {};
    if (tags.length > 0) options.tags = tags;
    if (presetMode === "existing" && selectedPresetId) {
      options.preset_id = selectedPresetId;
    } else if (presetMode === "new" && trimmedNewPreset) {
      options.new_preset_name = trimmedNewPreset;
    }
    if (selectedTools.size > 0) {
      options.deploy_tools = Array.from(selectedTools);
    }
    await onConfirm(
      selectedItems.map((item) => ({ rel_path: item.rel_path, name: item.name })),
      options
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={() => {
          if (!loading) onClose();
        }}
      />
      <div className="relative flex max-h-[88vh] w-full max-w-lg flex-col rounded-xl border border-border bg-surface p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold text-primary">
            {mode === "git"
              ? t("install.batchImportDialog.gitTitle")
              : t("install.batchImportDialog.localTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="rounded-md p-1 text-muted transition-colors hover:text-secondary disabled:opacity-50"
            aria-label={t("common.close")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-1 truncate text-[12px] font-medium text-tertiary" title={sourceLabel}>
          {sourceLabel}
        </p>
        <p className="mb-3 text-[12px] text-muted">
          {t("install.batchImportDialog.description")}
        </p>

        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelections((prev) => prev.map((s) => ({ ...s, selected: true })))}
              disabled={loading || selections.length === 0}
              className="text-[12px] text-accent-light hover:underline disabled:opacity-50"
            >
              {t("install.batchImportDialog.selectAll")}
            </button>
            <span className="text-faint">·</span>
            <button
              type="button"
              onClick={() => setSelections((prev) => prev.map((s) => ({ ...s, selected: false })))}
              disabled={loading || selections.length === 0}
              className="text-[12px] text-muted hover:underline disabled:opacity-50"
            >
              {t("install.batchImportDialog.deselectAll")}
            </button>
          </div>
          <span className="text-[12px] tabular-nums text-muted">
            {t("install.batchImportDialog.selectedCount", {
              selected: selectedItems.length,
              total: selections.length,
            })}
          </span>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto pr-1">
          {selections.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-muted">
              {t("install.batchImportDialog.empty")}
            </p>
          ) : (
            <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
              {selections.map((item, idx) => (
                <div
                  key={item.rel_path}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors",
                    item.selected
                      ? "border-accent-border bg-accent-bg/40"
                      : "border-border-subtle bg-background opacity-65"
                  )}
                >
                  <input
                    type="checkbox"
                    checked={item.selected}
                    disabled={loading}
                    onChange={(e) =>
                      setSelections((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, selected: e.target.checked } : s))
                      )
                    }
                    className="h-4 w-4 shrink-0 accent-accent"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={item.name}
                        onChange={(e) =>
                          setSelections((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, name: e.target.value } : s))
                          )
                        }
                        disabled={!item.selected || loading}
                        placeholder={t("install.batchImportDialog.namePlaceholder")}
                        className="app-input min-w-0 flex-1 bg-background py-1 text-[13px]"
                      />
                      {item.already_installed && (
                        <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          {t("install.batchImportDialog.alreadyInstalled")}
                        </span>
                      )}
                    </div>
                    {item.description ? (
                      <p className="mt-1 truncate text-[12px] text-muted">{item.description}</p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Optional Tags (strict opt-in) */}
          <div className="rounded-lg border border-border-subtle bg-background p-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-tertiary">
              <Tag className="h-3.5 w-3.5 text-accent-light" />
              <span>{t("install.batchImportDialog.tagsLabel")}</span>
            </div>
            <p className="mb-2 text-[11px] text-muted">
              {t("install.batchImportDialog.tagsHint")}
            </p>
            {availableQuickTags.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-faint">
                  {t("install.batchImportDialog.quickAddTag")}
                </span>
                {availableQuickTags.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={loading}
                    onClick={() => addTag(chip)}
                    className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface px-2 py-0.5 text-[11px] font-medium text-secondary transition-colors hover:border-accent-border hover:text-accent-light"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    {chip}
                  </button>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full bg-accent-bg px-2 py-0.5 text-[12px] font-medium text-accent-light"
                >
                  {tag}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => setTags((prev) => prev.filter((item) => item !== tag))}
                    className="hover:text-primary"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
              <div className="relative">
                <input
                  ref={tagInputRef}
                  type="text"
                  value={tagInput}
                  disabled={loading}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTag(tagInput);
                    } else if (e.key === "Escape") {
                      setTagInput("");
                    }
                  }}
                  placeholder={t("mySkills.tags.addTag")}
                  className="h-6 w-32 rounded-full border border-border-subtle bg-surface px-2.5 text-[12px] text-secondary outline-none focus:border-accent"
                />
                {tagAutocomplete.length > 0 && (
                  <div className="absolute left-0 top-7 z-20 min-w-[140px] max-w-[220px] rounded-md border border-border-subtle bg-surface p-1 shadow-lg">
                    {tagAutocomplete.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => addTag(suggestion)}
                        className="w-full truncate rounded-md px-2 py-1 text-left text-[12px] text-secondary hover:bg-surface-hover"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => addTag(tagInput)}
                disabled={loading || !tagInput.trim()}
                className="inline-flex items-center rounded-full border border-border-subtle p-1 text-muted transition-colors hover:border-accent hover:text-accent-light disabled:opacity-50"
                title={t("mySkills.batchTagDialog.addButton")}
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Optional Preset curation (strict opt-in, default none) */}
          <div className="rounded-lg border border-border-subtle bg-background p-3">
            <label className="mb-2 block text-[12px] font-medium text-tertiary">
              {t("install.batchImportDialog.presetLabel")}
            </label>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-border-subtle bg-surface p-1">
              {(
                [
                  { id: "none" as const, label: t("install.batchImportDialog.presetNone"), disabled: false },
                  {
                    id: "existing" as const,
                    label: t("install.batchImportDialog.presetExisting"),
                    disabled: presets.length === 0,
                  },
                  { id: "new" as const, label: t("install.batchImportDialog.presetNew"), disabled: false },
                ]
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  disabled={loading || option.disabled}
                  onClick={() => setPresetMode(option.id)}
                  className={cn(
                    "rounded-md px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-45",
                    presetMode === option.id
                      ? "bg-surface-active text-primary"
                      : "text-muted hover:text-secondary"
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {presetMode === "existing" && presets.length > 0 && (
              <select
                value={selectedPresetId}
                disabled={loading}
                onChange={(e) => setSelectedPresetId(e.target.value)}
                className="app-input mt-2.5 w-full bg-surface text-[13px]"
              >
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
            )}

            {presetMode === "new" && (
              <div className="mt-2.5 space-y-1.5">
                <input
                  type="text"
                  value={newPresetName}
                  disabled={loading}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  placeholder={t("install.batchImportDialog.presetNewPlaceholder")}
                  className="app-input w-full bg-surface text-[13px]"
                />
                {duplicatePreset && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[12px] text-amber-600 dark:text-amber-400">
                    <span>
                      {t("install.batchImportDialog.presetDuplicateHint", {
                        name: duplicatePreset.name,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPresetMode("existing");
                        setSelectedPresetId(duplicatePreset.id);
                      }}
                      className="font-medium underline hover:opacity-80"
                    >
                      {t("install.batchImportDialog.presetSwitchToExisting")}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Optional Deploy to Agents (collapsed by default, unchecked) */}
          <div className="rounded-lg border border-border-subtle bg-background">
            <button
              type="button"
              onClick={() => setDeployExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-[12px] font-medium text-tertiary transition-colors hover:text-secondary"
              aria-expanded={deployExpanded}
            >
              <span className="flex items-center gap-1.5">
                {deployExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                {t("install.batchImportDialog.deployLabel")}
              </span>
              {selectedTools.size > 0 && (
                <span className="rounded-full bg-accent-bg px-2 py-0.5 text-[11px] font-medium text-accent-light">
                  {selectedTools.size}
                </span>
              )}
            </button>
            {deployExpanded && (
              <div className="border-t border-border-subtle px-3 py-2.5">
                <p className="mb-2 text-[11px] text-muted">
                  {t("install.batchImportDialog.deployNote")}
                </p>
                {deployableTools.length === 0 ? (
                  <p className="text-[12px] text-faint">
                    {t("install.batchImportDialog.noAgents")}
                  </p>
                ) : (
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {deployableTools.map((tool) => {
                      const checked = selectedTools.has(tool.key);
                      return (
                        <button
                          key={tool.key}
                          type="button"
                          disabled={loading}
                          onClick={() => toggleDeployTool(tool.key)}
                          className={cn(
                            "flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-[12px] transition-colors",
                            checked
                              ? "border-accent-border bg-surface text-primary"
                              : "border-border-subtle bg-surface/40 text-secondary hover:bg-surface-hover"
                          )}
                        >
                          {checked ? (
                            <SquareCheck className="h-3.5 w-3.5 shrink-0 text-accent" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0 text-faint" />
                          )}
                          <AgentIcon
                            agentKey={tool.key}
                            displayName={tool.display_name}
                            className="h-4 w-4"
                          />
                          <span className="min-w-0 flex-1 truncate">{tool.display_name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 flex justify-end gap-2 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:text-secondary disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canSubmit}
            className="app-button-primary"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <DownloadCloud className="h-3.5 w-3.5" />
            )}
            {t("install.batchImportDialog.confirm", { count: selectedItems.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
