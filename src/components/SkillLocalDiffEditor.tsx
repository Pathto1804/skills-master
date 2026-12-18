import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState, Transaction } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { AlertTriangle, Columns2, FileWarning, Loader2, RotateCcw, Rows2, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useOptionalThemeContext } from "../context/ThemeContext";
import { getErrorMessage } from "../lib/error";
import { createSkillEditorTheme, skillSyntaxHighlighting } from "../lib/cmTheme";
import {
  getSkillLocalDiff,
  readSkillFileForEdit,
  resetSkillToBaseline,
  writeSkillFile,
  type LocalDiff,
  type ManagedSkill,
  type SkillSourceDiffEntry,
} from "../lib/tauri";
import { cn } from "../utils";
import { ConfirmDialog } from "./ConfirmDialog";

interface SkillLocalDiffEditorProps {
  skill: ManagedSkill;
  onSkillUpdated: () => Promise<void> | void;
  className?: string;
}

type DiffLayout = "unified" | "split";

const STATUS_TONE: Record<SkillSourceDiffEntry["status"], string> = {
  added: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  removed: "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300",
  modified: "border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
};

function normalizeLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

export function SkillLocalDiffEditor({
  skill,
  onSkillUpdated,
  className,
}: SkillLocalDiffEditorProps) {
  const { t } = useTranslation();
  const themeCtx = useOptionalThemeContext();
  const isDark =
    themeCtx?.resolvedTheme === "dark" ||
    (themeCtx == null &&
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));

  const [diff, setDiff] = useState<LocalDiff | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [layout, setLayout] = useState<DiffLayout>("unified");
  const [draftText, setDraftText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [diskHash, setDiskHash] = useState("");
  const [saving, setSaving] = useState(false);
  const [resettingFile, setResettingFile] = useState(false);
  const [resetAllOpen, setResetAllOpen] = useState(false);
  const [externalConflict, setExternalConflict] = useState(false);
  const [frontmatterWarning, setFrontmatterWarning] = useState<string | null>(null);

  const loadDiff = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getSkillLocalDiff(skill.id);
      setDiff(next);
      setSelectedPath((prev) => {
        if (prev && next.entries.some((e) => e.relative_path === prev)) {
          return prev;
        }
        return next.entries[0]?.relative_path ?? null;
      });
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
      setDiff(null);
    } finally {
      setLoading(false);
    }
  }, [skill.id, t]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff, skill.updated_at]);

  const activeEntry = useMemo(
    () => diff?.entries.find((e) => e.relative_path === selectedPath) ?? null,
    [diff, selectedPath]
  );

  const isTextEditable = Boolean(
    activeEntry &&
      activeEntry.content_kind === "text" &&
      (activeEntry.status === "modified" || activeEntry.status === "added")
  );
  const isDirty = isTextEditable && draftText !== savedText;

  // Load disk hash and authoritative LF text whenever the active editable entry changes.
  useEffect(() => {
    setExternalConflict(false);
    setFrontmatterWarning(null);
    if (!activeEntry) {
      setDraftText("");
      setSavedText("");
      setDiskHash("");
      return;
    }
    if (activeEntry.content_kind !== "text") {
      setDraftText("");
      setSavedText("");
      setDiskHash("");
      return;
    }
    if (activeEntry.status === "removed") {
      setDraftText("");
      setSavedText("");
      setDiskHash("");
      return;
    }

    let cancelled = false;
    const fallbackText = normalizeLf(activeEntry.updated_text ?? "");
    setDraftText(fallbackText);
    setSavedText(fallbackText);

    readSkillFileForEdit(skill.id, activeEntry.relative_path)
      .then((res) => {
        if (cancelled) return;
        if (res.editable) {
          setDraftText(res.content);
          setSavedText(res.content);
          setDiskHash(res.file_hash);
        }
      })
      .catch(() => {
        // Keep entry snapshot text; save will validate hash on disk.
      });

    return () => {
      cancelled = true;
    };
  }, [skill.id, activeEntry]);

  const handleSave = useCallback(
    async (force = false) => {
      if (!activeEntry || !isTextEditable || saving) return;
      setSaving(true);
      try {
        const res = await writeSkillFile(
          skill.id,
          activeEntry.relative_path,
          draftText,
          diskHash,
          force
        );
        setDiskHash(res.file_hash);
        setSavedText(draftText);
        setExternalConflict(false);
        setFrontmatterWarning(res.frontmatter_warning);
        toast.success(t("mySkills.editor.saved"));
        await Promise.all([onSkillUpdated(), loadDiff()]);
      } catch (error: unknown) {
        const msg = getErrorMessage(error, t("common.error"));
        if (msg.includes("CONFLICT_EXTERNAL_MODIFIED")) {
          setExternalConflict(true);
        } else {
          toast.error(msg);
        }
      } finally {
        setSaving(false);
      }
    },
    [activeEntry, diskHash, draftText, isTextEditable, loadDiff, onSkillUpdated, saving, skill.id, t]
  );

  const handleResetFile = async () => {
    if (!activeEntry || resettingFile) return;
    setResettingFile(true);
    try {
      await resetSkillToBaseline(skill.id, activeEntry.relative_path);
      toast.success(t("mySkills.localDiff.fileReverted", { path: activeEntry.relative_path }));
      await Promise.all([onSkillUpdated(), loadDiff()]);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setResettingFile(false);
    }
  };

  const handleResetAll = async () => {
    await resetSkillToBaseline(skill.id, null);
    toast.success(t("mySkills.localDiff.skillReverted"));
    await onSkillUpdated();
  };

  if (loading && !diff) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border-subtle bg-surface py-12 text-[13px] text-muted">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        {t("common.loading")}
      </div>
    );
  }

  if (!diff || !diff.has_baseline || diff.entries.length === 0) {
    return (
      <div className={cn("rounded-xl border border-border-subtle bg-surface px-4 py-8 text-center", className)}>
        <div className="text-[13px] font-medium text-secondary">
          {t("mySkills.localDiff.noChanges")}
        </div>
      </div>
    );
  }

  const baseText = normalizeLf(activeEntry?.original_text ?? "");

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface",
        className
      )}
    >
      {/* Top Action Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="app-segmented">
            <button
              type="button"
              onClick={() => setLayout("unified")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1.5 py-1 text-[12px]",
                layout === "unified" && "app-segmented-button-active"
              )}
            >
              <Rows2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.unified")}
            </button>
            <button
              type="button"
              onClick={() => setLayout("split")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1.5 py-1 text-[12px]",
                layout === "split" && "app-segmented-button-active"
              )}
            >
              <Columns2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.split")}
            </button>
          </div>
          {diff.truncated && (
            <span className="text-[12px] text-amber-600 dark:text-amber-400">
              {t("mySkills.localDiff.truncated", { count: diff.entries.length })}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isTextEditable && (
            <button
              type="button"
              onClick={() => void handleSave(false)}
              disabled={!isDirty || saving}
              className="app-button-primary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              {t("mySkills.editor.save")}
            </button>
          )}
          {activeEntry && (
            <button
              type="button"
              onClick={() => void handleResetFile()}
              disabled={resettingFile}
              className="app-button-secondary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
            >
              {resettingFile ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RotateCcw className="h-3 w-3" />
              )}
              {t("mySkills.localDiff.revertFile")}
            </button>
          )}
          <button
            type="button"
            onClick={() => setResetAllOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-red-300 bg-danger-bg px-2.5 text-[12px] font-medium text-red-700 transition-colors hover:bg-red-500/15 dark:border-red-900 dark:text-red-300"
          >
            <RotateCcw className="h-3 w-3" />
            {t("mySkills.localDiff.revertAll")}
          </button>
        </div>
      </div>

      {externalConflict && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {t("mySkills.editor.externalModified")}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadDiff()}
              className="app-button-secondary h-7 px-2.5 py-0 text-[12px]"
            >
              {t("mySkills.editor.reloadFromDisk")}
            </button>
            <button
              type="button"
              onClick={() => void handleSave(true)}
              className="app-button-primary h-7 px-2.5 py-0 text-[12px]"
            >
              {t("mySkills.editor.overwriteDisk")}
            </button>
          </div>
        </div>
      )}

      {frontmatterWarning && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{frontmatterWarning}</span>
        </div>
      )}

      {/* Changed Files Strip */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border-subtle bg-bg-secondary px-3.5 py-2">
        {diff.entries.map((entry) => {
          const active = entry.relative_path === activeEntry?.relative_path;
          return (
            <button
              key={entry.relative_path}
              type="button"
              onClick={() => setSelectedPath(entry.relative_path)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] transition-colors",
                active
                  ? "border-accent-border bg-accent-bg text-primary"
                  : "border-border-subtle bg-surface text-muted hover:bg-surface-hover hover:text-secondary"
              )}
            >
              <span
                className={cn(
                  "rounded-full border px-1.5 py-0.5 text-[11px] font-medium",
                  STATUS_TONE[entry.status]
                )}
              >
                {t(`mySkills.sourceDiff.status.${entry.status}`)}
              </span>
              <span className="font-mono">{entry.relative_path}</span>
              {active && isDirty && (
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" title={t("mySkills.editor.unsaved")} />
              )}
            </button>
          );
        })}
      </div>

      {/* Main Diff / Merge Editor */}
      {activeEntry && activeEntry.content_kind === "text" ? (
        <>
          {layout === "split" && (
            <div
              data-testid="local-diff-split-header"
              className="grid h-7 shrink-0 grid-cols-2 border-b border-border-subtle bg-bg-secondary text-[11px] font-medium text-muted"
            >
              <div className="flex min-w-0 items-center gap-1.5 px-3">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500/70" />
                <span className="truncate">{t("mySkills.localDiff.baseline")}</span>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 border-l border-border-subtle px-3">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/70" />
                <span className="truncate">{t("mySkills.localDiff.local")}</span>
              </div>
            </div>
          )}
          <MergeCodeMirrorSurface
            key={`${activeEntry.relative_path}:${layout}`}
            filePath={activeEntry.relative_path}
            layout={layout}
            baseText={baseText}
            localText={draftText}
            readOnly={!isTextEditable}
            isDark={isDark}
            revertHunkLabel={t("mySkills.localDiff.revertHunk")}
            collapsedLabel={t("mySkills.localDiff.collapsedUnchanged")}
            onChange={setDraftText}
            onSave={() => void handleSave(false)}
          />
        </>
      ) : activeEntry ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-bg-secondary px-4 py-10 text-center">
          <FileWarning className="h-6 w-6 text-muted" />
          <div className="text-[13px] text-secondary">
            {t(`mySkills.sourceDiff.summary.${activeEntry.content_kind}`)}
          </div>
          <button
            type="button"
            onClick={() => void handleResetFile()}
            disabled={resettingFile}
            className="app-button-secondary h-8 gap-1.5 px-3 py-0 text-[12px]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("mySkills.localDiff.revertFile")}
          </button>
        </div>
      ) : null}

      <ConfirmDialog
        open={resetAllOpen}
        title={t("mySkills.localDiff.revertAllTitle")}
        message={t("mySkills.localDiff.revertAllConfirm", { name: skill.name })}
        confirmLabel={t("mySkills.localDiff.revertAll")}
        onClose={() => setResetAllOpen(false)}
        onConfirm={handleResetAll}
      />
    </div>
  );
}

interface MergeSurfaceProps {
  filePath: string;
  layout: DiffLayout;
  baseText: string;
  localText: string;
  readOnly: boolean;
  isDark: boolean;
  revertHunkLabel: string;
  collapsedLabel: string;
  onChange: (next: string) => void;
  onSave: () => void;
}

const SYNC_ANNOTATION = Transaction.userEvent.of("merge-external-sync");

function MergeCodeMirrorSurface({
  filePath,
  layout,
  baseText,
  localText,
  readOnly,
  isDark,
  revertHunkLabel,
  collapsedLabel,
  onChange,
  onSave,
}: MergeSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const localViewRef = useRef<EditorView | null>(null);
  const baseViewRef = useRef<EditorView | null>(null);
  const localThemeCompRef = useRef<Compartment | null>(null);
  const baseThemeCompRef = useRef<Compartment | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const isDarkRef = useRef(isDark);
  const latestLocalTextRef = useRef(localText);
  const lastEmittedValueRef = useRef(localText);

  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
  }, [onChange, onSave]);

  useEffect(() => {
    latestLocalTextRef.current = localText;
  }, [localText]);

  useEffect(() => {
    isDarkRef.current = isDark;
    const themeExt = createSkillEditorTheme(isDark);
    if (localViewRef.current && localThemeCompRef.current) {
      localViewRef.current.dispatch({
        effects: localThemeCompRef.current.reconfigure(themeExt),
      });
    }
    if (baseViewRef.current && baseThemeCompRef.current) {
      baseViewRef.current.dispatch({
        effects: baseThemeCompRef.current.reconfigure(themeExt),
      });
    }
  }, [isDark]);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const langExt = isMarkdownPath(filePath) ? markdown() : [];
    const phrases = EditorState.phrases.of({
      "$ unchanged lines": collapsedLabel,
    });
    const localThemeComp = new Compartment();
    const baseThemeComp = new Compartment();
    localThemeCompRef.current = localThemeComp;
    baseThemeCompRef.current = baseThemeComp;
    const currentTheme = createSkillEditorTheme(isDarkRef.current);

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
    ]);

    const sharedLocalExtensions = [
      lineNumbers(),
      highlightActiveLine(),
      history(),
      drawSelection(),
      skillSyntaxHighlighting,
      EditorView.lineWrapping,
      langExt,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      localThemeComp.of(currentTheme),
      phrases,
      saveKeymap,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        const nextText = update.state.doc.toString();
        latestLocalTextRef.current = nextText;
        if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent) === "merge-external-sync")) {
          return;
        }
        lastEmittedValueRef.current = nextText;
        onChangeRef.current(nextText);
      }),
    ];

    if (layout === "unified") {
      const state = EditorState.create({
        doc: latestLocalTextRef.current,
        extensions: [
          ...sharedLocalExtensions,
          unifiedMergeView({
            original: baseText,
            highlightChanges: true,
            gutter: true,
            allowInlineDiffs: true,
            collapseUnchanged: { margin: 3, minSize: 4 },
            mergeControls: readOnly
              ? false
              : (type, action) => {
                  if (type === "accept") {
                    const spacer = document.createElement("span");
                    spacer.style.display = "none";
                    return spacer;
                  }
                  const btn = document.createElement("button");
                  btn.type = "button";
                  btn.className = "cm-diff-revert-btn";
                  btn.textContent = revertHunkLabel;
                  btn.onmousedown = action;
                  return btn;
                },
          }),
        ],
      });
      const view = new EditorView({ state, parent });
      localViewRef.current = view;
      baseViewRef.current = null;
      return () => {
        view.destroy();
        localViewRef.current = null;
        baseViewRef.current = null;
      };
    }

    const merge = new MergeView({
      parent,
      a: {
        doc: baseText,
        extensions: [
          lineNumbers(),
          drawSelection(),
          skillSyntaxHighlighting,
          EditorView.lineWrapping,
          langExt,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          baseThemeComp.of(currentTheme),
          phrases,
        ],
      },
      b: {
        doc: latestLocalTextRef.current,
        extensions: sharedLocalExtensions,
      },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 4 },
      revertControls: readOnly ? undefined : "a-to-b",
      renderRevertControl: () => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cm-diff-revert-btn";
        btn.textContent = "←";
        btn.title = revertHunkLabel;
        return btn;
      },
    });
    localViewRef.current = merge.b;
    baseViewRef.current = merge.a;

    return () => {
      merge.destroy();
      localViewRef.current = null;
      baseViewRef.current = null;
    };
  }, [baseText, collapsedLabel, filePath, layout, readOnly, revertHunkLabel]);

  useEffect(() => {
    if (localText === lastEmittedValueRef.current) return;
    const view = localViewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (localText !== current) {
      lastEmittedValueRef.current = localText;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: localText },
        annotations: SYNC_ANNOTATION,
      });
    }
  }, [localText]);

  return (
    <div
      ref={containerRef}
      data-testid="skill-local-diff-editor"
      className="cm-skill-editor cm-skill-merge min-h-[360px] flex-1 overflow-hidden bg-surface"
    />
  );
}
