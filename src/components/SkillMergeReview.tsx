import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Binary,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Columns2,
  FileCode2,
  GitMerge,
  Loader2,
  RefreshCw,
  Rows2,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { getErrorMessage } from "../lib/error";
import {
  applySkillUpdateMerge,
  cancelSkillUpdateMerge,
  prepareSkillUpdateMerge,
  type FileResolutionAction,
  type FileResolutionInput,
  type ManagedSkill,
  type MergeFileEntry,
  type MergeFileKind,
  type MergeHunk,
  type MergePlan,
} from "../lib/tauri";
import { cn } from "../utils";
import { SkillCodeEditor } from "./SkillCodeEditor";

interface SkillMergeReviewProps {
  skill: ManagedSkill;
  onClose: () => void;
  onApplied: (updatedSkill: ManagedSkill) => Promise<void> | void;
  onApplyingChange?: (applying: boolean) => void;
}

type DiffLayout = "unified" | "split";
type HunkChoice = "local" | "upstream" | "both";
type GroupKey = "conflicts" | "autoMerged" | "local" | "upstream";

interface FileDecision {
  action?: "keep_local" | "use_upstream" | "delete";
  hunkChoices: Record<string, HunkChoice>;
  manualText?: string;
}

function isConflictKind(kind: MergeFileKind): boolean {
  return (
    kind === "text_conflict" ||
    kind === "modify_delete_conflict" ||
    kind === "binary_conflict"
  );
}

function groupForKind(kind: MergeFileKind): GroupKey {
  if (isConflictKind(kind)) return "conflicts";
  if (kind === "auto_merged") return "autoMerged";
  if (kind === "local_only" || kind === "local_added") return "local";
  return "upstream";
}

function containsConflictMarkers(text: string): boolean {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let sawStart = false;
  let sawMid = false;
  for (const line of lines) {
    if (line.startsWith("<<<<<<< ")) {
      sawStart = true;
      sawMid = false;
    } else if (sawStart && line === "=======") {
      sawMid = true;
    } else if (sawStart && sawMid && line.startsWith(">>>>>>> ")) {
      return true;
    }
  }
  return false;
}

function resolvedLinesForHunk(hunk: MergeHunk, choice?: HunkChoice): string[] | null {
  if (choice === "local") return hunk.local_lines;
  if (choice === "upstream") return hunk.upstream_lines;
  if (choice === "both") return [...hunk.local_lines, ...hunk.upstream_lines];
  if (hunk.kind === "conflict") return null;
  return hunk.merged_lines;
}

function inferActiveHunkChoice(hunk: MergeHunk, decision?: FileDecision): HunkChoice | null {
  const explicit = decision?.hunkChoices[hunk.id];
  if (explicit) return explicit;
  if (hunk.kind === "local_only") return "local";
  if (hunk.kind === "upstream_only") return "upstream";
  return null;
}

function joinLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return "";
  return trailingNewline ? `${lines.join("\n")}\n` : lines.join("\n");
}

function buildManualEditorSeed(entry: MergeFileEntry, decision?: FileDecision): string {
  if (decision?.manualText !== undefined) {
    return decision.manualText;
  }
  if (decision?.action === "keep_local" && entry.local_text !== null) {
    return entry.local_text;
  }
  if (decision?.action === "use_upstream" && entry.upstream_text !== null) {
    return entry.upstream_text;
  }
  if (entry.hunks.length > 0) {
    const out: string[] = [];
    for (const hunk of entry.hunks) {
      const resolved = resolvedLinesForHunk(hunk, decision?.hunkChoices[hunk.id]);
      if (resolved !== null) {
        out.push(...resolved);
      } else {
        out.push("<<<<<<< local");
        out.push(...hunk.local_lines);
        if (hunk.base_lines.length > 0) {
          out.push("||||||| base");
          out.push(...hunk.base_lines);
        }
        out.push("=======");
        out.push(...hunk.upstream_lines);
        out.push(">>>>>>> upstream");
      }
    }
    return joinLines(out, entry.has_trailing_newline);
  }
  return entry.merged_text ?? entry.local_text ?? entry.upstream_text ?? "";
}

function isFileResolved(entry: MergeFileEntry, decision?: FileDecision): boolean {
  if (decision?.manualText !== undefined) {
    return !containsConflictMarkers(decision.manualText);
  }
  if (decision?.action) {
    return true;
  }
  if (entry.kind === "text_conflict") {
    return entry.hunks.every(
      (hunk) => hunk.kind !== "conflict" || decision?.hunkChoices[hunk.id] !== undefined
    );
  }
  if (isConflictKind(entry.kind)) {
    return false;
  }
  return true;
}

function buildResolutionInput(
  entry: MergeFileEntry,
  decision?: FileDecision
): FileResolutionInput {
  if (decision?.manualText !== undefined) {
    return {
      relative_path: entry.relative_path,
      action: "custom_text",
      custom_text: decision.manualText,
    };
  }
  const hasHunkOverrides = decision && Object.keys(decision.hunkChoices).length > 0;
  if (decision?.action && !hasHunkOverrides) {
    return {
      relative_path: entry.relative_path,
      action: decision.action,
      custom_text: null,
    };
  }
  if (
    !hasHunkOverrides &&
    entry.default_resolution &&
    entry.default_resolution !== "custom_text"
  ) {
    return {
      relative_path: entry.relative_path,
      action: entry.default_resolution as FileResolutionAction,
      custom_text: null,
    };
  }

  const lines: string[] = [];
  for (const hunk of entry.hunks) {
    const resolved = resolvedLinesForHunk(hunk, decision?.hunkChoices[hunk.id]);
    if (resolved !== null) {
      lines.push(...resolved);
    }
  }
  return {
    relative_path: entry.relative_path,
    action: "custom_text",
    custom_text: joinLines(lines, entry.has_trailing_newline),
  };
}

function initialDecisionsForPlan(plan: MergePlan): Record<string, FileDecision> {
  const initial: Record<string, FileDecision> = {};
  for (const file of plan.files) {
    const action =
      file.default_resolution === "keep_local" ||
      file.default_resolution === "use_upstream" ||
      file.default_resolution === "delete"
        ? file.default_resolution
        : undefined;
    initial[file.relative_path] = {
      action,
      hunkChoices: {},
    };
  }
  return initial;
}

const KIND_BADGE_TONE: Record<MergeFileKind, string> = {
  text_conflict: "bg-red-500/12 text-red-700 dark:text-red-300",
  modify_delete_conflict: "bg-red-500/12 text-red-700 dark:text-red-300",
  binary_conflict: "bg-red-500/12 text-red-700 dark:text-red-300",
  auto_merged: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  local_only: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  local_added: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  upstream_only: "bg-surface-hover text-secondary",
  upstream_deleted: "bg-surface-hover text-secondary",
};

function createPrepareRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "merge-" + Date.now() + "-" + Math.random().toString(36).slice(2);
}

export function SkillMergeReview({
  skill,
  onClose,
  onApplied,
  onApplyingChange,
}: SkillMergeReviewProps) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [layout, setLayout] = useState<DiffLayout>("unified");
  const [decisions, setDecisions] = useState<Record<string, FileDecision>>({});
  const [manualEditPath, setManualEditPath] = useState<string | null>(null);
  const [manualDraft, setManualDraft] = useState("");
  const [applying, setApplying] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<GroupKey, boolean>>({
    conflicts: false,
    autoMerged: false,
    local: false,
    upstream: true,
  });

  const activeTokenRef = useRef<string | null>(null);
  const pendingRequestIdRef = useRef<string | null>(null);
  const appliedRef = useRef(false);
  const mountedRef = useRef(false);
  const applyingRef = useRef(false);
  const requestGenerationRef = useRef(0);

  const loadPlan = useCallback(async () => {
    setLoading(true);
    setError(null);
    setManualEditPath(null);
    appliedRef.current = false;

    const priorToken = activeTokenRef.current;
    if (priorToken) {
      activeTokenRef.current = null;
      void cancelSkillUpdateMerge(priorToken).catch(() => {});
    }

    const requestId = createPrepareRequestId();
    const requestGeneration = ++requestGenerationRef.current;
    pendingRequestIdRef.current = requestId;
    try {
      const next = await prepareSkillUpdateMerge(skill.id, requestId);
      if (
        !mountedRef.current ||
        requestGenerationRef.current !== requestGeneration ||
        pendingRequestIdRef.current !== requestId
      ) {
        void cancelSkillUpdateMerge(next.plan_token, requestId).catch(() => {});
        return;
      }
      pendingRequestIdRef.current = null;
      activeTokenRef.current = next.plan_token;
      setPlan(next);
      setDecisions(initialDecisionsForPlan(next));
      setSelectedPath(next.files[0]?.relative_path ?? null);
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        requestGenerationRef.current !== requestGeneration ||
        pendingRequestIdRef.current !== requestId
      ) {
        return;
      }
      pendingRequestIdRef.current = null;
      const message = getErrorMessage(err, tRef.current("common.error"));
      setError(
        message.includes("MERGE_SOURCE_GONE")
          ? tRef.current("mySkills.mergeReview.sourceGone")
          : message
      );
      setPlan(null);
    } finally {
      if (
        mountedRef.current &&
        requestGenerationRef.current === requestGeneration
      ) {
        pendingRequestIdRef.current = null;
        setLoading(false);
      }
    }
  }, [skill.id]);

  useEffect(() => {
    mountedRef.current = true;
    void loadPlan();
    return () => {
      mountedRef.current = false;
      requestGenerationRef.current += 1;
      const requestId = pendingRequestIdRef.current;
      pendingRequestIdRef.current = null;
      if (requestId && !applyingRef.current) {
        void cancelSkillUpdateMerge(null, requestId).catch(() => {});
      }
      const token = activeTokenRef.current;
      if (token && !appliedRef.current && !applyingRef.current) {
        activeTokenRef.current = null;
        void cancelSkillUpdateMerge(token).catch(() => {});
      }
    };
  }, [loadPlan]);

  const handleCancel = useCallback(() => {
    if (applyingRef.current) return;
    const requestId = pendingRequestIdRef.current;
    pendingRequestIdRef.current = null;
    if (requestId) {
      void cancelSkillUpdateMerge(null, requestId).catch(() => {});
    }
    const token = activeTokenRef.current;
    if (token && !appliedRef.current) {
      activeTokenRef.current = null;
      void cancelSkillUpdateMerge(token).catch(() => {});
    }
    onClose();
  }, [onClose]);

  const groupedFiles = useMemo(() => {
    const buckets: Record<GroupKey, MergeFileEntry[]> = {
      conflicts: [],
      autoMerged: [],
      local: [],
      upstream: [],
    };
    for (const file of plan?.files ?? []) {
      buckets[groupForKind(file.kind)].push(file);
    }
    return buckets;
  }, [plan]);

  const activeFile = useMemo(
    () => plan?.files.find((f) => f.relative_path === selectedPath) ?? null,
    [plan, selectedPath]
  );

  const unresolvedCount = useMemo(() => {
    if (!plan) return 0;
    return plan.files.filter((file) => !isFileResolved(file, decisions[file.relative_path])).length;
  }, [plan, decisions]);

  const handleSelectHunkChoice = (relativePath: string, hunkId: string, choice: HunkChoice) => {
    setDecisions((prev) => {
      const cur = prev[relativePath] ?? { hunkChoices: {} };
      return {
        ...prev,
        [relativePath]: {
          ...cur,
          action: undefined,
          manualText: undefined,
          hunkChoices: {
            ...cur.hunkChoices,
            [hunkId]: choice,
          },
        },
      };
    });
  };

  const handleSelectFileAction = (
    relativePath: string,
    action: "keep_local" | "use_upstream" | "delete"
  ) => {
    setDecisions((prev) => ({
      ...prev,
      [relativePath]: {
        action,
        hunkChoices: {},
        manualText: undefined,
      },
    }));
  };

  const handleStartManualEdit = (file: MergeFileEntry) => {
    const seed = buildManualEditorSeed(file, decisions[file.relative_path]);
    setManualDraft(seed);
    setManualEditPath(file.relative_path);
  };

  const handleFinishManualEdit = (file: MergeFileEntry) => {
    if (isConflictKind(file.kind) && containsConflictMarkers(manualDraft)) {
      toast.warning(t("mySkills.mergeReview.unresolvedMarkersWarning"));
      return;
    }
    setDecisions((prev) => ({
      ...prev,
      [file.relative_path]: {
        hunkChoices: prev[file.relative_path]?.hunkChoices ?? {},
        manualText: manualDraft,
      },
    }));
    setManualEditPath(null);
  };

  const handleApply = async () => {
    if (!plan || unresolvedCount > 0 || applying) return;
    applyingRef.current = true;
    setApplying(true);
    onApplyingChange?.(true);
    try {
      const resolutions: FileResolutionInput[] = plan.files.map((file) =>
        buildResolutionInput(file, decisions[file.relative_path])
      );
      const res = await applySkillUpdateMerge(skill.id, plan.plan_token, resolutions);
      appliedRef.current = true;
      activeTokenRef.current = null;
      if (!mountedRef.current) return;
      toast.success(t("mySkills.mergeReview.applied", { name: skill.name }));
      await onApplied(res.skill);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const message = getErrorMessage(err, t("common.error"));
      if (message.includes("MERGE_PLAN_STALE")) {
        toast.warning(t("mySkills.mergeReview.staleError"));
        void loadPlan();
      } else {
        toast.error(message);
      }
    } finally {
      applyingRef.current = false;
      if (mountedRef.current) {
        setApplying(false);
        onApplyingChange?.(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[420px] flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border-subtle bg-surface p-8">
        <Loader2 className="h-6 w-6 animate-spin text-accent" />
        <p className="text-[13px] font-medium text-secondary">
          {t("mySkills.mergeReview.preparing")}
        </p>
        <button
          type="button"
          onClick={handleCancel}
          className="app-button-secondary mt-2 h-8 px-3 py-0 text-[12px]"
        >
          {t("mySkills.mergeReview.cancel")}
        </button>
      </div>
    );
  }

  if (error || !plan) {
    return (
      <div className="flex min-h-[380px] flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border-subtle bg-surface p-8 text-center">
        <AlertTriangle className="h-7 w-7 text-amber-600 dark:text-amber-400" />
        <p className="max-w-md text-[13px] text-secondary">{error ?? t("common.error")}</p>
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => { void loadPlan(); }}
            className="app-button-primary h-8 gap-1.5 px-3 py-0 text-[12px]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("mySkills.mergeReview.retry")}
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="app-button-secondary h-8 px-3 py-0 text-[12px]"
          >
            {t("mySkills.mergeReview.cancel")}
          </button>
        </div>
      </div>
    );
  }

  const groupMeta: Array<{ key: GroupKey; label: string; headerTone: string }> = [
    {
      key: "conflicts",
      label: t("mySkills.mergeReview.groups.conflicts"),
      headerTone: "text-red-700 dark:text-red-300",
    },
    {
      key: "autoMerged",
      label: t("mySkills.mergeReview.groups.autoMerged"),
      headerTone: "text-sky-700 dark:text-sky-300",
    },
    {
      key: "local",
      label: t("mySkills.mergeReview.groups.local"),
      headerTone: "text-emerald-700 dark:text-emerald-300",
    },
    {
      key: "upstream",
      label: t("mySkills.mergeReview.groups.upstream"),
      headerTone: "text-secondary",
    },
  ];

  const activeDecision = activeFile ? decisions[activeFile.relative_path] : undefined;
  const activeResolved = activeFile ? isFileResolved(activeFile, activeDecision) : false;
  const editingManually = Boolean(activeFile && manualEditPath === activeFile.relative_path);

  return (
    <div
      data-testid="skill-merge-review"
      className="flex min-h-0 flex-1 flex-col gap-3"
    >
      {/* Top status banner */}
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-[12px]",
          unresolvedCount === 0
            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
            : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
        )}
      >
        <div className="flex items-center gap-2">
          {unresolvedCount === 0 ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <GitMerge className="h-4 w-4 shrink-0" />
          )}
          <span className="font-medium">
            {plan.conflict_count === 0
              ? t("mySkills.mergeReview.zeroConflictsBanner")
              : unresolvedCount === 0
                ? t("mySkills.mergeReview.allResolvedBanner")
                : t("mySkills.mergeReview.unresolvedBanner", { count: unresolvedCount })}
          </span>
        </div>
        <span className="font-mono text-[11px] opacity-80">
          rev {plan.upstream_revision.slice(0, 8)}
        </span>
      </div>

      {/* Main split area: left grouped file tree + right review canvas */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Left file tree */}
        <aside className="flex min-h-0 flex-col overflow-y-auto rounded-xl border border-border-subtle bg-surface p-2">
          {groupMeta.map(({ key, label, headerTone }) => {
            const list = groupedFiles[key];
            if (list.length === 0) return null;
            const collapsed = collapsedGroups[key];
            return (
              <div key={key} className="mb-1.5 last:mb-0">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[11px] font-semibold transition-colors hover:bg-surface-hover",
                    headerTone
                  )}
                >
                  <span className="flex items-center gap-1">
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                    )}
                    {label}
                  </span>
                  <span className="rounded-full bg-surface-active px-1.5 py-0.5 text-[11px]">
                    {list.length}
                  </span>
                </button>
                {!collapsed && (
                  <div className="mt-0.5 space-y-0.5 pl-1">
                    {list.map((file) => {
                      const resolved = isFileResolved(file, decisions[file.relative_path]);
                      const selected = selectedPath === file.relative_path;
                      return (
                        <button
                          key={file.relative_path}
                          type="button"
                          onClick={() => {
                            setManualEditPath(null);
                            setSelectedPath(file.relative_path);
                          }}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors",
                            selected
                              ? "bg-accent/12 font-medium text-accent"
                              : "text-secondary hover:bg-surface-hover"
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate font-mono">
                            {file.relative_path}
                          </span>
                          {isConflictKind(file.kind) ? (
                            resolved ? (
                              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                            )
                          ) : (
                            <span
                              className={cn(
                                "shrink-0 rounded-full px-1.5 py-0.5 text-[11px]",
                                KIND_BADGE_TONE[file.kind]
                              )}
                            >
                              {key === "local"
                                ? t("mySkills.mergeReview.autoKeptBadge")
                                : "·"}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </aside>

        {/* Right inspection / merge canvas */}
        <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface">
          {activeFile ? (
            <>
              {/* File toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-[13px] font-medium text-primary">
                    {activeFile.relative_path}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      KIND_BADGE_TONE[activeFile.kind]
                    )}
                  >
                    {t(`mySkills.mergeReview.kinds.${activeFile.kind}`)}
                  </span>
                  {isConflictKind(activeFile.kind) && (
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                        activeResolved
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                          : "bg-red-500/12 text-red-700 dark:text-red-300"
                      )}
                    >
                      {activeResolved
                        ? t("mySkills.mergeReview.resolvedBadge")
                        : t("mySkills.mergeReview.unresolvedBadge")}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!activeFile.is_binary && !editingManually && (
                    <div className="app-segmented">
                      <button
                        type="button"
                        onClick={() => setLayout("unified")}
                        className={cn(
                          "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                          layout === "unified" && "app-segmented-button-active"
                        )}
                      >
                        <Rows2 className="h-3.5 w-3.5" />
                        {t("mySkills.mergeReview.unified")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLayout("split")}
                        className={cn(
                          "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                          layout === "split" && "app-segmented-button-active"
                        )}
                      >
                        <Columns2 className="h-3.5 w-3.5" />
                        {t("mySkills.mergeReview.split")}
                      </button>
                    </div>
                  )}

                  {!activeFile.is_binary && (
                    <button
                      type="button"
                      onClick={() =>
                        editingManually
                          ? handleFinishManualEdit(activeFile)
                          : handleStartManualEdit(activeFile)
                      }
                      className={cn(
                        editingManually ? "app-button-primary" : "app-button-secondary",
                        "h-7 gap-1.5 px-2.5 py-0 text-[12px]"
                      )}
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      {editingManually
                        ? t("mySkills.mergeReview.doneEditing")
                        : t("mySkills.mergeReview.editManually")}
                    </button>
                  )}
                </div>
              </div>

              {/* Body */}
              <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
                {editingManually ? (
                  <SkillCodeEditor
                    value={manualDraft}
                    filePath={activeFile.relative_path}
                    onChange={setManualDraft}
                    onSave={() => handleFinishManualEdit(activeFile)}
                  />
                ) : activeFile.kind === "binary_conflict" ? (
                  <BinaryConflictCard
                    decision={activeDecision}
                    onChoose={(action) => handleSelectFileAction(activeFile.relative_path, action)}
                  />
                ) : activeFile.kind === "modify_delete_conflict" ? (
                  <div className="space-y-3">
                    <ModifyDeleteCard
                      file={activeFile}
                      decision={activeDecision}
                      onChoose={(action) => handleSelectFileAction(activeFile.relative_path, action)}
                    />
                    {!activeFile.is_binary && (
                      <ModifyDeleteTextPreview file={activeFile} layout={layout} />
                    )}
                  </div>
                ) : activeFile.is_binary ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border-subtle bg-background p-8 text-center text-[13px] text-muted">
                    <Binary className="h-6 w-6" />
                    <p>{t("mySkills.mergeReview.panes.binaryFile")}</p>
                  </div>
                ) : activeDecision?.manualText !== undefined ? (
                  <pre className="overflow-x-auto rounded-xl border border-border-subtle bg-background p-3 font-mono text-[12px] leading-relaxed text-primary">
                    {activeDecision.manualText}
                  </pre>
                ) : (
                  <div className="space-y-2.5">
                    {activeFile.hunks.map((hunk) => (
                      <MergeHunkBlock
                        key={hunk.id}
                        hunk={hunk}
                        layout={layout}
                        choice={inferActiveHunkChoice(hunk, activeDecision)}
                        onChoose={(choice) =>
                          handleSelectHunkChoice(activeFile.relative_path, hunk.id, choice)
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </section>
      </div>

      {/* Bottom commit bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface px-4 py-2.5">
        <div className="text-[12px] text-secondary">
          {unresolvedCount > 0 ? (
            <span className="font-medium text-red-700 dark:text-red-300">
              {t("mySkills.mergeReview.remainingConflicts", { count: unresolvedCount })}
            </span>
          ) : (
            <span className="font-medium text-emerald-700 dark:text-emerald-300">
              {t("mySkills.mergeReview.readyToApply")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCancel}
            disabled={applying}
            className="app-button-secondary h-8 px-3 py-0 text-[12px]"
          >
            {t("mySkills.mergeReview.cancel")}
          </button>
          <button
            type="button"
            data-testid="apply-merge-btn"
            onClick={() => { void handleApply(); }}
            disabled={unresolvedCount > 0 || applying}
            className="app-button-primary h-8 gap-1.5 px-3.5 py-0 text-[12px]"
          >
            {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {applying
              ? t("mySkills.mergeReview.applying")
              : t("mySkills.mergeReview.applyUpdate")}
          </button>
        </div>
      </div>
    </div>
  );
}

function ModifyDeleteCard({
  file,
  decision,
  onChoose,
}: {
  file: MergeFileEntry;
  decision?: FileDecision;
  onChoose: (action: "keep_local" | "use_upstream" | "delete") => void;
}) {
  const { t } = useTranslation();
  const upstreamDeleted = file.local_exists && !file.upstream_exists;

  return (
    <div className="rounded-xl border border-red-500/30 bg-red-500/8 p-4">
      <div className="flex items-start gap-2.5">
        <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-primary">
            {upstreamDeleted
              ? t("mySkills.mergeReview.modifyDelete.upstreamDeletedTitle")
              : t("mySkills.mergeReview.modifyDelete.localDeletedTitle")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {upstreamDeleted ? (
              <>
                <button
                  type="button"
                  onClick={() => onChoose("keep_local")}
                  className={cn(
                    decision?.action === "keep_local"
                      ? "app-button-primary"
                      : "app-button-secondary",
                    "h-8 px-3 py-0 text-[12px]"
                  )}
                >
                  {t("mySkills.mergeReview.modifyDelete.keepLocal")}
                </button>
                <button
                  type="button"
                  onClick={() => onChoose("delete")}
                  className={cn(
                    decision?.action === "delete"
                      ? "app-button-primary"
                      : "app-button-secondary",
                    "h-8 px-3 py-0 text-[12px]"
                  )}
                >
                  {t("mySkills.mergeReview.modifyDelete.acceptDelete")}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onChoose("delete")}
                  className={cn(
                    decision?.action === "delete"
                      ? "app-button-primary"
                      : "app-button-secondary",
                    "h-8 px-3 py-0 text-[12px]"
                  )}
                >
                  {t("mySkills.mergeReview.modifyDelete.keepLocal")}
                </button>
                <button
                  type="button"
                  onClick={() => onChoose("use_upstream")}
                  className={cn(
                    decision?.action === "use_upstream"
                      ? "app-button-primary"
                      : "app-button-secondary",
                    "h-8 px-3 py-0 text-[12px]"
                  )}
                >
                  {t("mySkills.mergeReview.modifyDelete.useUpstream")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function ModifyDeleteTextPreview({
  file,
  layout,
}: {
  file: MergeFileEntry;
  layout: DiffLayout;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "grid gap-3",
        layout === "split" ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1"
      )}
    >
      <div className="rounded-xl border border-border-subtle bg-background p-3">
        <div className="mb-1.5 text-[11px] font-semibold text-secondary">
          {t("mySkills.mergeReview.panes.local")}
        </div>
        <pre className="overflow-x-auto font-mono text-[12px] text-primary">
          {file.local_exists
            ? file.local_text ?? ""
            : t("mySkills.mergeReview.panes.deletedFile")}
        </pre>
      </div>
      <div className="rounded-xl border border-border-subtle bg-background p-3">
        <div className="mb-1.5 text-[11px] font-semibold text-secondary">
          {t("mySkills.mergeReview.panes.upstream")}
        </div>
        <pre className="overflow-x-auto font-mono text-[12px] text-primary">
          {file.upstream_exists
            ? file.upstream_text ?? ""
            : t("mySkills.mergeReview.panes.deletedFile")}
        </pre>
      </div>
    </div>
  );
}

function BinaryConflictCard({
  decision,
  onChoose,
}: {
  decision?: FileDecision;
  onChoose: (action: "keep_local" | "use_upstream") => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-red-500/30 bg-red-500/8 p-4">
      <div className="flex items-start gap-2.5">
        <Binary className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-primary">
            {t("mySkills.mergeReview.binaryConflict.title")}
          </p>
          <p className="mt-1 text-[12px] text-secondary">
            {t("mySkills.mergeReview.binaryConflict.description")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onChoose("keep_local")}
              className={cn(
                decision?.action === "keep_local"
                  ? "app-button-primary"
                  : "app-button-secondary",
                "h-8 px-3 py-0 text-[12px]"
              )}
            >
              {t("mySkills.mergeReview.binaryConflict.keepLocal")}
            </button>
            <button
              type="button"
              onClick={() => onChoose("use_upstream")}
              className={cn(
                decision?.action === "use_upstream"
                  ? "app-button-primary"
                  : "app-button-secondary",
                "h-8 px-3 py-0 text-[12px]"
              )}
            >
              {t("mySkills.mergeReview.binaryConflict.useUpstream")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function MergeHunkBlock({
  hunk,
  layout,
  choice,
  onChoose,
}: {
  hunk: MergeHunk;
  layout: DiffLayout;
  choice: HunkChoice | null;
  onChoose: (choice: HunkChoice) => void;
}) {
  const { t } = useTranslation();

  if (hunk.kind === "context") {
    return (
      <pre className="overflow-x-auto rounded-lg border border-border-subtle bg-background px-3 py-2 font-mono text-[12px] leading-relaxed text-muted">
        {hunk.merged_lines.join("\n")}
      </pre>
    );
  }

  const isConflict = hunk.kind === "conflict";
  const resolved = choice !== null;

  return (
    <div
      data-testid={`merge-hunk-${hunk.id}`}
      className={cn(
        "overflow-hidden rounded-xl border",
        isConflict && !resolved
          ? "border-red-500/40 bg-red-500/5"
          : "border-border-subtle bg-background"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-3 py-1.5">
        <span
          className={cn(
            "text-[11px] font-semibold",
            isConflict && !resolved
              ? "text-red-700 dark:text-red-300"
              : hunk.kind === "local_only"
                ? "text-emerald-700 dark:text-emerald-300"
                : "text-sky-700 dark:text-sky-300"
          )}
        >
          {isConflict
            ? resolved
              ? t("mySkills.mergeReview.resolvedBadge")
              : t("mySkills.mergeReview.unresolvedBadge")
            : hunk.kind === "local_only"
              ? t("mySkills.mergeReview.kinds.local_only")
              : t("mySkills.mergeReview.kinds.upstream_only")}
        </span>
        <div className="flex items-center gap-1.5">
          {(
            [
              ["local", t("mySkills.mergeReview.hunkActions.keepLocal")],
              ["upstream", t("mySkills.mergeReview.hunkActions.useUpstream")],
              ["both", t("mySkills.mergeReview.hunkActions.keepBoth")],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => onChoose(key)}
              className={cn(
                "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                choice === key
                  ? "border-accent bg-accent text-white"
                  : "border-border bg-surface text-secondary hover:bg-surface-hover"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {layout === "split" ? (
        <div className="grid grid-cols-1 divide-y divide-border-subtle md:grid-cols-2 md:divide-x md:divide-y-0">
          <div className="p-2.5">
            <div className="mb-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              {t("mySkills.mergeReview.panes.local")}
            </div>
            <pre className="overflow-x-auto font-mono text-[12px] leading-relaxed text-primary">
              {hunk.local_lines.join("\n")}
            </pre>
          </div>
          <div className="p-2.5">
            <div className="mb-1 text-[11px] font-medium text-sky-700 dark:text-sky-300">
              {t("mySkills.mergeReview.panes.upstream")}
            </div>
            <pre className="overflow-x-auto font-mono text-[12px] leading-relaxed text-primary">
              {hunk.upstream_lines.join("\n")}
            </pre>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border-subtle">
          <div className="bg-emerald-500/8 px-3 py-2">
            <div className="mb-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              {t("mySkills.mergeReview.panes.local")}
            </div>
            <pre className="overflow-x-auto font-mono text-[12px] leading-relaxed text-primary">
              {hunk.local_lines.join("\n")}
            </pre>
          </div>
          <div className="bg-sky-500/8 px-3 py-2">
            <div className="mb-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
              {t("mySkills.mergeReview.panes.upstream")}
            </div>
            <pre className="overflow-x-auto font-mono text-[12px] leading-relaxed text-primary">
              {hunk.upstream_lines.join("\n")}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
