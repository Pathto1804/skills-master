import { memo, useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowLeft,
  Binary,
  Columns2,
  ExternalLink,
  FileCode2,
  FileText,
  FileWarning,
  Loader2,
  PanelLeft,
  Plus,
  Save,
  SquareTerminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { listen } from "@tauri-apps/api/event";
import { getErrorMessage } from "../lib/error";
import {
  createSkillFile,
  listSkillFiles,
  openSkillFileExternally,
  readSkillFileForEdit,
  writeSkillFile,
  type EditableSkillFile,
  type SkillFile,
} from "../lib/tauri";
import { cn } from "../utils";
import { ConfirmDialog } from "./ConfirmDialog";
import { SkillCodeEditor, type EditorCursorInfo } from "./SkillCodeEditor";
import { SkillMarkdown } from "./SkillMarkdown";

interface SkillEditorWorkbenchProps {
  skillId: string;
  skillName: string;
  initialFilePath: string;
  /** Container in DetailSheet's compact header where the workbar is portalled. */
  headerPortal: HTMLElement | null;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSkillUpdated?: () => Promise<void> | void;
}

interface EditingFileState {
  relativePath: string;
  savedContent: string;
  draft: string;
  diskHash: string;
  editable: boolean;
  reason: string | null;
}

type PendingAction = { type: "exit" } | { type: "switch"; path: string };

function isMarkdownFile(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

function toEditingState(file: EditableSkillFile): EditingFileState {
  return {
    relativePath: file.relative_path,
    savedContent: file.content,
    draft: file.content,
    diskHash: file.file_hash,
    editable: file.editable,
    reason: file.reason,
  };
}

const MarkdownPreview = memo(function MarkdownPreview({ content }: { content: string }) {
  return (
    <div className="mx-auto max-w-[68ch] px-6 py-5">
      <SkillMarkdown content={content} />
    </div>
  );
});

export function SkillEditorWorkbench({
  skillId,
  skillName,
  initialFilePath,
  headerPortal,
  onExit,
  onDirtyChange,
  onSkillUpdated,
}: SkillEditorWorkbenchProps) {
  const { t } = useTranslation();

  const [active, setActive] = useState<EditingFileState | null>(null);
  const [loadingFile, setLoadingFile] = useState(true);
  const [files, setFiles] = useState<SkillFile[] | null>(null);
  const [viewMode, setViewMode] = useState<"source" | "split">("source");
  const [debouncedPreview, setDebouncedPreview] = useState("");
  const deferredPreview = useDeferredValue(debouncedPreview);
  const [cursorInfo, setCursorInfo] = useState<EditorCursorInfo>({ line: 1, col: 1, lineCount: 1 });
  const [fileRailOpen, setFileRailOpen] = useState(true);
  const [externalConflict, setExternalConflict] = useState<EditableSkillFile | null>(null);
  const [frontmatterWarning, setFrontmatterWarning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [creatingFile, setCreatingFile] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const requestIdRef = useRef(0);
  const activeRef = useRef(active);
  const tRef = useRef(t);
  const dirty = Boolean(active && active.editable && active.draft !== active.savedContent);
  const dirtyRef = useRef(dirty);

  useEffect(() => {
    activeRef.current = active;
    dirtyRef.current = dirty;
  }, [active, dirty]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const refreshFiles = useCallback(async () => {
    try {
      setFiles(await listSkillFiles(skillId));
    } catch {
      setFiles([]);
    }
  }, [skillId]);

  useEffect(() => {
    void refreshFiles();
  }, [refreshFiles]);

  const loadFile = useCallback(
    async (relativePath: string) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      setLoadingFile(true);
      try {
        const file = await readSkillFileForEdit(skillId, relativePath);
        if (requestId !== requestIdRef.current) return;
        setActive(toEditingState(file));
        setDebouncedPreview(file.content);
        setCursorInfo({ line: 1, col: 1, lineCount: file.content.split("\n").length });
        setViewMode("source");
        setFrontmatterWarning(null);
        setExternalConflict(null);
      } catch (error: unknown) {
        if (requestId !== requestIdRef.current) return;
        toast.error(getErrorMessage(error, tRef.current("common.error")));
        onExit();
      } finally {
        if (requestId === requestIdRef.current) setLoadingFile(false);
      }
    },
    [onExit, skillId]
  );

  useEffect(() => {
    void loadFile(initialFilePath);
  }, [initialFilePath, loadFile]);

  const isMarkdown = active ? isMarkdownFile(active.relativePath) : false;

  useEffect(() => {
    if (!active || !active.editable || !isMarkdown || viewMode !== "split") return;
    const timer = window.setTimeout(() => {
      setDebouncedPreview(active.draft);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [active, isMarkdown, viewMode]);

  useEffect(() => {
    let activeListener = true;
    let unlisten: (() => void) | undefined;
    try {
      void Promise.resolve(
        listen("app-files-changed", () => {
          const current = activeRef.current;
          if (!current || !activeListener) return;
          void readSkillFileForEdit(skillId, current.relativePath)
            .then((latest) => {
              if (
                !activeListener ||
                !activeRef.current ||
                activeRef.current.relativePath !== current.relativePath
              ) {
                return;
              }
              if (latest.file_hash === activeRef.current.diskHash) return;
              if (!dirtyRef.current) {
                setActive(toEditingState(latest));
                setDebouncedPreview(latest.content);
                setExternalConflict(null);
              } else {
                setExternalConflict(latest);
              }
            })
            .catch(() => {});
        })
      )
        .then((fn) => {
          if (activeListener) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // Ignore in test environments without Tauri event internals.
    }
    return () => {
      activeListener = false;
      unlisten?.();
    };
  }, [skillId]);

  const handleSave = useCallback(
    async (force = false) => {
      const current = activeRef.current;
      if (!current || !current.editable || saving) return;
      setSaving(true);
      try {
        const res = await writeSkillFile(
          skillId,
          current.relativePath,
          current.draft,
          current.diskHash,
          force
        );
        setActive((prev) =>
          prev && prev.relativePath === current.relativePath
            ? {
                ...prev,
                savedContent: current.draft,
                diskHash: res.file_hash,
              }
            : prev
        );
        setFrontmatterWarning(res.frontmatter_warning);
        setExternalConflict(null);
        toast.success(t("mySkills.editor.saved"));
        void refreshFiles();
        await onSkillUpdated?.();
      } catch (error: unknown) {
        const msg = getErrorMessage(error, t("common.error"));
        if (msg.includes("CONFLICT_EXTERNAL_MODIFIED")) {
          const latest = await readSkillFileForEdit(skillId, current.relativePath).catch(() => null);
          if (latest) {
            setExternalConflict(latest);
          } else {
            toast.error(msg);
          }
        } else {
          toast.error(msg);
        }
      } finally {
        setSaving(false);
      }
    },
    [onSkillUpdated, refreshFiles, saving, skillId, t]
  );

  const handleReloadFromDisk = () => {
    if (!externalConflict) return;
    const latest = externalConflict;
    setActive(toEditingState(latest));
    setDebouncedPreview(latest.content);
    setCursorInfo({ line: 1, col: 1, lineCount: latest.content.split("\n").length });
    setExternalConflict(null);
  };

  const handleOpenExternally = async (relativePath: string) => {
    try {
      await openSkillFileExternally(skillId, relativePath);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    }
  };

  const requestExit = () => {
    if (dirtyRef.current) {
      setPendingAction({ type: "exit" });
    } else {
      onExit();
    }
  };

  const requestOpen = (relativePath: string) => {
    if (relativePath === activeRef.current?.relativePath) return;
    if (dirtyRef.current) {
      setPendingAction({ type: "switch", path: relativePath });
    } else {
      void loadFile(relativePath);
    }
  };

  const handleCreateFile = async () => {
    const trimmed = newFilePath.trim();
    if (!trimmed || creatingFile) return;
    setCreatingFile(true);
    try {
      const res = await createSkillFile(skillId, trimmed, "");
      setNewFileOpen(false);
      setNewFilePath("");
      await refreshFiles();
      await onSkillUpdated?.();
      requestOpen(res.relative_path);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, t("common.error")));
    } finally {
      setCreatingFile(false);
    }
  };

  const activePath = active?.relativePath ?? initialFilePath;
  const saveLabel = t("mySkills.editor.save");
  const exitLabel = t("mySkills.editor.exitEdit");

  const workbar = (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <button
        type="button"
        onClick={requestExit}
        className="app-button-secondary h-7 shrink-0 gap-1.5 px-2 py-0 text-[12px]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        {exitLabel}
      </button>
      <button
        type="button"
        onClick={() => setFileRailOpen((prev) => !prev)}
        aria-label={t("mySkills.editor.toggleFileRail")}
        aria-pressed={fileRailOpen}
        title={t("mySkills.editor.toggleFileRail")}
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors outline-none hover:bg-surface-hover",
          fileRailOpen ? "bg-surface-active text-secondary" : "text-muted"
        )}
      >
        <PanelLeft className="h-3.5 w-3.5" />
      </button>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px]">
        <span className="shrink-0 truncate font-medium text-secondary">{skillName}</span>
        <span className="text-faint">/</span>
        <span className="min-w-0 truncate font-mono text-muted" title={activePath}>
          {activePath}
        </span>
        {dirty && (
          <span
            className="flex shrink-0 items-center"
            title={t("mySkills.editor.unsaved")}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            <span className="sr-only">{t("mySkills.editor.unsaved")}</span>
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {active?.editable && isMarkdown && (
          <div className="app-segmented">
            <button
              type="button"
              aria-pressed={viewMode === "source"}
              onClick={() => setViewMode("source")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                viewMode === "source" && "app-segmented-button-active"
              )}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              {t("mySkills.editor.sourceOnly")}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "split"}
              onClick={() => {
                if (active) setDebouncedPreview(active.draft);
                setViewMode("split");
              }}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                viewMode === "split" && "app-segmented-button-active"
              )}
            >
              <Columns2 className="h-3.5 w-3.5" />
              {t("mySkills.editor.splitPreview")}
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => { void handleOpenExternally(activePath); }}
          aria-label={t("mySkills.editor.openExternally")}
          title={t("mySkills.editor.openExternally")}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors outline-none hover:bg-surface-hover hover:text-secondary"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </button>
        {active?.editable && (
          <button
            type="button"
            onClick={() => { void handleSave(false); }}
            disabled={!dirty || saving}
            className="app-button-primary h-7 gap-1.5 px-2.5 py-0 text-[12px]"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {saveLabel}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      {headerPortal ? createPortal(workbar, headerPortal) : null}
      <div className="flex min-h-0 flex-1 flex-col bg-bg-secondary dark:bg-background">
        {externalConflict && (
          <div
            data-testid="external-conflict-banner"
            className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300"
          >
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {t("mySkills.editor.externalModified")}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleReloadFromDisk}
                className="app-button-secondary h-7 px-2.5 py-0 text-[12px]"
              >
                {t("mySkills.editor.reloadFromDisk")}
              </button>
              <button
                type="button"
                onClick={() => { void handleSave(true); }}
                className="app-button-primary h-7 px-2.5 py-0 text-[12px]"
              >
                {t("mySkills.editor.overwriteDisk")}
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          {fileRailOpen && (
            <aside className="flex w-[220px] shrink-0 flex-col border-r border-border-subtle bg-surface">
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-border-faint px-3">
                <span className="app-section-title truncate">{t("mySkills.editor.fileRail")}</span>
                <button
                  type="button"
                  onClick={() => setNewFileOpen((prev) => !prev)}
                  aria-label={t("mySkills.detail.newFile")}
                  title={t("mySkills.detail.newFile")}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors outline-none hover:bg-surface-hover hover:text-secondary"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
              {newFileOpen && (
                <form
                  className="shrink-0 space-y-1.5 border-b border-border-faint p-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleCreateFile();
                  }}
                >
                  <input
                    type="text"
                    value={newFilePath}
                    onChange={(e) => setNewFilePath(e.target.value)}
                    placeholder={t("mySkills.detail.newFilePlaceholder")}
                    className="app-input h-8 w-full font-mono text-[12px]"
                    autoFocus
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="submit"
                      disabled={!newFilePath.trim() || creatingFile}
                      className="app-button-primary h-7 flex-1 px-2 py-0 text-[12px]"
                    >
                      {creatingFile ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        t("common.create")
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNewFileOpen(false);
                        setNewFilePath("");
                      }}
                      className="app-button-secondary h-7 px-2 py-0 text-[12px]"
                    >
                      {t("common.cancel")}
                    </button>
                  </div>
                </form>
              )}
              <div className="min-h-0 flex-1 overflow-y-auto py-1 scrollbar-hide">
                {files === null ? (
                  <div className="px-3 py-2 text-[12px] text-muted">{t("common.loading")}</div>
                ) : (
                  files.map((file) => {
                    const current = file.relative_path === active?.relativePath;
                    return (
                      <button
                        key={file.relative_path}
                        type="button"
                        onClick={() => requestOpen(file.relative_path)}
                        className={cn(
                          "flex w-full min-w-0 items-center gap-1.5 px-3 py-1.5 text-left text-[12px] transition-colors outline-none",
                          current
                            ? "bg-accent-bg text-primary"
                            : "text-muted hover:bg-surface-hover hover:text-secondary"
                        )}
                      >
                        {file.executable ? (
                          <SquareTerminal className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span
                          className="min-w-0 flex-1 truncate font-mono"
                          title={file.relative_path}
                        >
                          {file.relative_path}
                        </span>
                        {current && dirty && (
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </aside>
          )}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {loadingFile ? (
              <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("common.loading")}
              </div>
            ) : active && !active.editable ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
                {active.reason === "too_large" ? (
                  <FileWarning className="h-6 w-6 text-muted" />
                ) : (
                  <Binary className="h-6 w-6 text-muted" />
                )}
                <div className="text-[13px] text-secondary">
                  {active.reason === "too_large"
                    ? t("mySkills.editor.fileTooLarge")
                    : t("mySkills.detail.fileBinary")}
                </div>
                <button
                  type="button"
                  onClick={() => { void handleOpenExternally(active.relativePath); }}
                  className="app-button-secondary h-8 gap-1.5 px-3 py-0 text-[12px]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t("mySkills.editor.openExternally")}
                </button>
              </div>
            ) : active ? (
              <div className="flex min-h-0 flex-1">
                <SkillCodeEditor
                  key={active.relativePath}
                  value={active.draft}
                  filePath={active.relativePath}
                  seamless
                  className="h-full min-h-0 min-w-0 flex-1 rounded-none border-0"
                  onChange={(next) =>
                    setActive((prev) => (prev ? { ...prev, draft: next } : null))
                  }
                  onSave={() => { void handleSave(false); }}
                  onCursorChange={setCursorInfo}
                />
                {viewMode === "split" && isMarkdown && (
                  <div className="min-h-0 w-1/2 shrink-0 overflow-y-auto border-l border-border-subtle bg-surface scrollbar-hide">
                    <MarkdownPreview content={deferredPreview} />
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-border-subtle bg-surface px-3 text-[11px] text-muted">
          <div className="flex min-w-0 items-center gap-2">
            {frontmatterWarning ? (
              <span
                className="flex min-w-0 items-center gap-1 text-amber-600 dark:text-amber-400"
                title={frontmatterWarning}
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                <span className="truncate">{t("mySkills.editor.frontmatterWarning")}</span>
              </span>
            ) : (
              <span className="truncate font-mono" title={activePath}>
                {activePath}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3 tabular-nums">
            <span>
              {t("mySkills.editor.cursorPosition", {
                line: cursorInfo.line,
                col: cursorInfo.col,
                count: cursorInfo.lineCount,
              })}
            </span>
            <span className="hidden sm:inline">{t("mySkills.editor.saveShortcut")}</span>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingAction !== null}
        tone="warning"
        title={t("mySkills.editor.discardTitle")}
        message={t("mySkills.editor.discardMessage")}
        confirmLabel={t("mySkills.editor.discardConfirm")}
        onClose={() => setPendingAction(null)}
        onConfirm={async () => {
          const action = pendingAction;
          setPendingAction(null);
          if (!action) return;
          if (action.type === "exit") {
            onExit();
          } else {
            await loadFile(action.path);
          }
        }}
      />
    </>
  );
}
