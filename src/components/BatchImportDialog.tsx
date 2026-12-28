import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  DownloadCloud,
  Loader2,
  Pencil,
  Plus,
  Search,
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
import { previewSelections } from "../lib/gitPreview";
import { AgentIcon } from "./AgentIcon";

interface SelectionItem {
  rel_path: string;
  name: string;
  description: string | null;
  already_installed: boolean;
  selected: boolean;
}

interface RenamingState {
  relPath: string;
  value: string;
  original: string;
}

interface Props {
  open: boolean;
  mode: BatchImportMode;
  sourceLabel: string;
  suggestedName: string;
  suggestedTags?: string[];
  previewSkills: GitSkillPreview[];
  /** When provided, check only matching paths (relative to repo root, leading `skills/`/`skill/` ignored) and sort them first. */
  initialSelectedPaths?: string[];
  presets: Preset[];
  allTags: string[];
  tools: ToolInfo[];
  loading: boolean;
  onClose: () => void;
  onConfirm: (items: SkillInstallItem[], options: BatchImportOptions) => Promise<void>;
}

type PresetChoiceMode = "none" | "existing" | "new";

const FILTER_THRESHOLD = 4;

export function BatchImportDialog(props: Props) {
  if (!props.open) return null;
  const resetKey = `${props.mode}:${props.sourceLabel}:${props.previewSkills.map((s) => s.rel_path).join("|")}:${(props.initialSelectedPaths ?? []).join("|")}`;
  return <BatchImportDialogBody key={resetKey} {...props} />;
}

function BatchImportDialogBody({
  mode,
  sourceLabel,
  suggestedName,
  suggestedTags = [],
  previewSkills,
  initialSelectedPaths,
  presets,
  allTags,
  tools,
  loading,
  onClose,
  onConfirm,
}: Props) {
  const { t } = useTranslation();
  const [selections, setSelections] = useState<SelectionItem[]>(() => {
    if (initialSelectedPaths) {
      return previewSelections(previewSkills, initialSelectedPaths).map((skill) => ({
        rel_path: skill.rel_path,
        name: skill.name,
        description: skill.description,
        already_installed: skill.already_installed,
        selected: skill.selected,
      }));
    }
    const allExisting =
      previewSkills.length > 0 && previewSkills.every((skill) => skill.already_installed);
    return previewSkills
      .map((skill) => ({
        rel_path: skill.rel_path,
        name: skill.name,
        description: skill.description,
        already_installed: skill.already_installed,
        selected: allExisting ? true : !skill.already_installed,
      }))
      .sort((a, b) => Number(a.already_installed) - Number(b.already_installed));
  });
  const [filterQuery, setFilterQuery] = useState("");
  const [renaming, setRenaming] = useState<RenamingState | null>(null);
  // Strict opt-in defaults: no preset, no tags, collapsed & unchecked agent deploy.
  const [presetMode, setPresetMode] = useState<PresetChoiceMode>("none");
  const [selectedPresetId, setSelectedPresetId] = useState<string>(() => presets[0]?.id ?? "");
  const [newPresetName, setNewPresetName] = useState<string>(() => suggestedName);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [deployExpanded, setDeployExpanded] = useState(false);
  const [selectedTools, setSelectedTools] = useState<Set<string>>(() => new Set());
  const tagInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const skipRenameBlurRef = useRef(false);

  useEffect(() => {
    if (renaming?.relPath) {
      renameInputRef.current?.focus();
    }
  }, [renaming?.relPath]);

  useEffect(() => {
    if (loading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (renaming !== null || document.activeElement === renameInputRef.current) return;
      if (document.activeElement === tagInputRef.current) return;
      if (document.activeElement === filterInputRef.current && filterQuery.length > 0) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loading, renaming, filterQuery, onClose]);

  const showFilter = selections.length >= FILTER_THRESHOLD;
  const trimmedFilter = filterQuery.trim().toLowerCase();

  const filteredSelections = useMemo(() => {
    if (!showFilter || !trimmedFilter) return selections;
    return selections.filter((item) => {
      if (item.name.toLowerCase().includes(trimmedFilter)) return true;
      if (item.rel_path.toLowerCase().includes(trimmedFilter)) return true;
      return (item.description ?? "").toLowerCase().includes(trimmedFilter);
    });
  }, [selections, showFilter, trimmedFilter]);

  const filteredPaths = useMemo(
    () => new Set(filteredSelections.map((item) => item.rel_path)),
    [filteredSelections]
  );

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

  const activePresetName = useMemo(() => {
    if (presetMode === "existing") {
      return presets.find((p) => p.id === selectedPresetId)?.name ?? null;
    }
    if (presetMode === "new" && trimmedNewPreset && !duplicatePreset) {
      return trimmedNewPreset;
    }
    return null;
  }, [presetMode, presets, selectedPresetId, trimmedNewPreset, duplicatePreset]);

  const footerSummary = useMemo(() => {
    if (selectedItems.length === 0) {
      return t("install.batchImportDialog.footerNoneSelected");
    }
    const parts = [
      t("install.batchImportDialog.footerImportCount", { count: selectedItems.length }),
    ];
    if (activePresetName) {
      parts.push(t("install.batchImportDialog.footerPreset", { name: activePresetName }));
    }
    if (tags.length > 0) {
      parts.push(t("install.batchImportDialog.footerTags", { count: tags.length }));
    }
    if (selectedTools.size > 0) {
      parts.push(t("install.batchImportDialog.footerDeploy", { count: selectedTools.size }));
    }
    return parts.join(" · ");
  }, [selectedItems.length, activePresetName, tags.length, selectedTools.size, t]);

  const toggleSkillSelected = (relPath: string, nextSelected?: boolean) => {
    setSelections((prev) =>
      prev.map((item) =>
        item.rel_path === relPath
          ? { ...item, selected: nextSelected ?? !item.selected }
          : item
      )
    );
  };

  const startRename = (item: SelectionItem) => {
    if (loading || !item.selected) return;
    skipRenameBlurRef.current = false;
    setRenaming({ relPath: item.rel_path, value: item.name, original: item.name });
  };

  const commitRename = () => {
    if (!renaming) return;
    const nextName = renaming.value.trim() || renaming.original;
    setSelections((prev) =>
      prev.map((item) =>
        item.rel_path === renaming.relPath ? { ...item, name: nextName } : item
      )
    );
    setRenaming(null);
  };

  const cancelRename = () => {
    skipRenameBlurRef.current = true;
    setRenaming(null);
  };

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
      selectedItems.map((item) => ({
        rel_path: item.rel_path,
        name:
          renaming && renaming.relPath === item.rel_path
            ? renaming.value.trim() || renaming.original
            : item.name,
      })),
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
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-import-dialog-title"
        className="relative flex h-[min(600px,82vh)] w-full max-w-[860px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
      >
        <header className="shrink-0 border-b border-border-subtle px-6 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h2
                id="batch-import-dialog-title"
                className="text-[14px] font-semibold text-primary"
              >
                {mode === "git"
                  ? t("install.batchImportDialog.gitTitle")
                  : t("install.batchImportDialog.localTitle")}
              </h2>
              <p
                className="mt-1 truncate text-[12px] font-medium text-tertiary"
                title={sourceLabel}
              >
                {sourceLabel}
              </p>
              <p className="mt-1 text-[12px] text-muted">
                {t("install.batchImportDialog.description")}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="rounded-md p-1 text-muted transition-colors hover:bg-surface-hover hover:text-secondary disabled:opacity-50"
              aria-label={t("common.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          {/* Left main column: Skill list */}
          <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
            <div className="shrink-0 space-y-2.5 border-b border-border-subtle px-6 py-3">
              {showFilter && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                  <input
                    ref={filterInputRef}
                    type="text"
                    value={filterQuery}
                    disabled={loading}
                    onChange={(e) => setFilterQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape" && filterQuery.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        setFilterQuery("");
                      }
                    }}
                    placeholder={t("install.batchImportDialog.filterPlaceholder")}
                    aria-label={t("install.batchImportDialog.filterPlaceholder")}
                    className="app-input h-9 w-full bg-background pl-8 pr-8 text-[13px]"
                  />
                  {filterQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterQuery("");
                        filterInputRef.current?.focus();
                      }}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted transition-colors hover:text-secondary"
                      aria-label={t("install.batchImportDialog.clearFilter")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setSelections((prev) => {
                        const hasNewInFiltered = filteredSelections.some(
                          (item) => !item.already_installed
                        );
                        return prev.map((s) => {
                          if (!filteredPaths.has(s.rel_path)) return s;
                          if (hasNewInFiltered && s.already_installed) return s;
                          return { ...s, selected: true };
                        });
                      })
                    }
                    disabled={loading || filteredSelections.length === 0}
                    className="text-[12px] font-medium text-accent-light hover:underline disabled:opacity-50"
                  >
                    {t("install.batchImportDialog.selectAll")}
                  </button>
                  <span className="text-faint">·</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelections((prev) =>
                        prev.map((s) =>
                          filteredPaths.has(s.rel_path) ? { ...s, selected: false } : s
                        )
                      )
                    }
                    disabled={loading || filteredSelections.length === 0}
                    className="text-[12px] font-medium text-muted hover:underline disabled:opacity-50"
                  >
                    {t("install.batchImportDialog.deselectAll")}
                  </button>
                </div>
                <div className="flex items-center gap-2 text-[12px] tabular-nums text-muted">
                  {showFilter && trimmedFilter && (
                    <>
                      <span>
                        {t("install.batchImportDialog.filteredCount", {
                          count: filteredSelections.length,
                        })}
                      </span>
                      <span className="text-faint">·</span>
                    </>
                  )}
                  <span>
                    {t("install.batchImportDialog.selectedCount", {
                      selected: selectedItems.length,
                      total: selections.length,
                    })}
                  </span>
                </div>
              </div>
            </div>

            <div className="md:flex-1 md:overflow-y-auto">
              {selections.length === 0 ? (
                <p className="px-6 py-12 text-center text-[13px] text-muted">
                  {t("install.batchImportDialog.empty")}
                </p>
              ) : filteredSelections.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
                  <p className="text-[13px] text-muted">
                    {t("install.batchImportDialog.filterEmpty")}
                  </p>
                  <button
                    type="button"
                    onClick={() => setFilterQuery("")}
                    className="text-[12px] font-medium text-accent-light hover:underline"
                  >
                    {t("install.batchImportDialog.clearFilter")}
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {filteredSelections.map((item) => {
                    const isRenaming = renaming?.relPath === item.rel_path;
                    return (
                      <div
                        key={item.rel_path}
                        onClick={() => {
                          if (loading || isRenaming) return;
                          toggleSkillSelected(item.rel_path);
                        }}
                        className={cn(
                          "group flex items-start gap-3 px-6 py-3 transition-colors",
                          !loading && !isRenaming && "cursor-pointer hover:bg-surface-hover/60",
                          !item.selected && "opacity-60"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={item.selected}
                          disabled={loading}
                          aria-label={item.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => toggleSkillSelected(item.rel_path, e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-2">
                            {isRenaming ? (
                              <input
                                ref={renameInputRef}
                                type="text"
                                value={renaming.value}
                                disabled={loading}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  setRenaming((prev) =>
                                    prev ? { ...prev, value: e.target.value } : prev
                                  )
                                }
                                onBlur={() => {
                                  if (skipRenameBlurRef.current) {
                                    skipRenameBlurRef.current = false;
                                    return;
                                  }
                                  commitRename();
                                }}
                                onKeyDown={(e) => {
                                  if (e.nativeEvent.isComposing) return;
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitRename();
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    cancelRename();
                                  }
                                }}
                                placeholder={t("install.batchImportDialog.namePlaceholder")}
                                aria-label={t("install.batchImportDialog.namePlaceholder")}
                                className="app-input h-8 min-w-0 flex-1 bg-background py-1 text-[13px]"
                              />
                            ) : (
                              <>
                                <span
                                  className="min-w-0 truncate text-[13px] font-medium text-primary"
                                  title={item.name}
                                >
                                  {item.name}
                                </span>
                                {item.already_installed && (
                                  <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                                    {t("install.batchImportDialog.alreadyInstalled")}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  disabled={loading || !item.selected}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startRename(item);
                                  }}
                                  aria-label={t("install.batchImportDialog.renameSkill", {
                                    name: item.name,
                                  })}
                                  title={t("install.batchImportDialog.rename")}
                                  className={cn(
                                    "ml-auto shrink-0 rounded-md p-1 text-muted transition-opacity hover:bg-surface-active hover:text-secondary focus:opacity-100",
                                    "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                                    "disabled:cursor-not-allowed disabled:opacity-0 group-hover:disabled:opacity-35"
                                  )}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                          {item.description ? (
                            <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-muted">
                              {item.description}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right curation sidebar: Preset -> Tags -> Deploy */}
          <aside className="w-full shrink-0 border-t border-border-subtle bg-bg-secondary dark:bg-background md:w-[320px] md:overflow-y-auto md:border-t-0 md:border-l">
            <div className="divide-y divide-border-subtle">
              {/* 1. Optional Preset curation (strict opt-in, default none) */}
              <section className="px-5 py-4">
                <label className="mb-2.5 block text-[12px] font-medium text-tertiary">
                  {t("install.batchImportDialog.presetLabel")}
                </label>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-border-subtle bg-surface p-1">
                  {(
                    [
                      {
                        id: "none" as const,
                        label: t("install.batchImportDialog.presetNone"),
                        disabled: false,
                      },
                      {
                        id: "existing" as const,
                        label: t("install.batchImportDialog.presetExisting"),
                        disabled: presets.length === 0,
                      },
                      {
                        id: "new" as const,
                        label: t("install.batchImportDialog.presetNew"),
                        disabled: false,
                      },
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
                    className="app-input mt-3 w-full bg-surface text-[13px]"
                  >
                    {presets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.name}
                      </option>
                    ))}
                  </select>
                )}

                {presetMode === "new" && (
                  <div className="mt-3 space-y-2">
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
              </section>

              {/* 2. Optional Tags (strict opt-in) */}
              <section className="px-5 py-4">
                <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-tertiary">
                  <Tag className="h-3.5 w-3.5 text-accent-light" />
                  <span>{t("install.batchImportDialog.tagsLabel")}</span>
                </div>
                {availableQuickTags.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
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
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addTag(tagInput);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setTagInput("");
                        }
                      }}
                      placeholder={t("mySkills.tags.addTag")}
                      className="h-7 w-32 rounded-full border border-border-subtle bg-surface px-2.5 text-[12px] text-secondary outline-none focus:border-accent"
                    />
                    {tagAutocomplete.length > 0 && (
                      <div className="absolute left-0 top-8 z-20 min-w-[140px] max-w-[220px] rounded-md border border-border-subtle bg-surface p-1 shadow-lg">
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
                    className="inline-flex items-center rounded-full border border-border-subtle bg-surface p-1 text-muted transition-colors hover:border-accent hover:text-accent-light disabled:opacity-50"
                    title={t("mySkills.batchTagDialog.addButton")}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>
              </section>

              {/* 3. Optional Deploy to Agents (collapsed by default, unchecked) */}
              <section className="px-5 py-4">
                <button
                  type="button"
                  onClick={() => setDeployExpanded((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 text-left text-[12px] font-medium text-tertiary transition-colors hover:text-secondary"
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
                  <div className="mt-3 space-y-2.5">
                    <p className="text-[11px] leading-relaxed text-muted">
                      {t("install.batchImportDialog.deployNote")}
                    </p>
                    {deployableTools.length === 0 ? (
                      <p className="text-[12px] text-faint">
                        {t("install.batchImportDialog.noAgents")}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {deployableTools.map((tool) => {
                          const checked = selectedTools.has(tool.key);
                          return (
                            <button
                              key={tool.key}
                              type="button"
                              disabled={loading}
                              onClick={() => toggleDeployTool(tool.key)}
                              className={cn(
                                "flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left text-[12px] transition-colors",
                                checked
                                  ? "border-accent-border bg-surface text-primary"
                                  : "border-border-subtle bg-surface/60 text-secondary hover:bg-surface-hover"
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
                                className="h-4 w-4 shrink-0"
                              />
                              <span className="min-w-0 flex-1 break-words">
                                {tool.display_name}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          </aside>
        </div>

        <footer className="shrink-0 flex flex-col gap-3 border-t border-border-subtle bg-surface px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 truncate text-[12px] text-muted" title={footerSummary}>
            {footerSummary}
          </p>
          <div className="flex shrink-0 items-center justify-end gap-2">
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
        </footer>
      </div>
    </div>
  );
}
