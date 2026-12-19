import { useState } from "react";
import { ChevronRight, Columns2, Pencil, Rows2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../utils";
import { DocumentDiffViewer, type DiffLayout } from "./DocumentDiffViewer";
import { diffExceedsBudget } from "../lib/diffBudget";
import type { SkillSourceDiffEntry } from "../lib/tauri";

interface Props {
  entries: SkillSourceDiffEntry[];
  /** More files differ than `entries` lists (the backend stops at its limit). */
  truncated?: boolean;
  /** Controlled layout; when omitted a local toolbar switch is rendered. */
  layout?: DiffLayout;
  /** Opens the given file in the skill editor workbench. */
  onEditFile?: (relativePath: string) => void;
  className?: string;
}

const STATUS_TONE: Record<SkillSourceDiffEntry["status"], string> = {
  added: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  removed: "border-red-300 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  modified: "border-sky-300 bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300",
};

/** Up to this many files are all shown open, as before; a longer list starts
 * collapsed and opens one file at a time, so the rendered diffs stay bounded
 * however many files changed (#658). */
const EXPAND_ALL_MAX = 3;

function fitsBudget(entry: SkillSourceDiffEntry): boolean {
  return entry.content_kind !== "text" || !diffExceedsBudget(entry.original_text ?? "", entry.updated_text ?? "");
}

export function SkillSourceDiffViewer({
  entries,
  truncated = false,
  layout: layoutProp,
  onEditFile,
  className,
}: Props) {
  const { t } = useTranslation();
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [internalLayout, setInternalLayout] = useState<DiffLayout>("split");
  const layout = layoutProp ?? internalLayout;

  if (entries.length === 0) {
    return (
      <div className={cn("rounded-xl border border-border-subtle bg-bg-secondary px-4 py-6 text-center", className)}>
        <div className="text-[13px] font-medium text-secondary">{t("mySkills.sourceDiff.noChanges")}</div>
      </div>
    );
  }

  const expandAll = entries.length <= EXPAND_ALL_MAX && entries.every(fitsBudget);

  return (
    <div className={cn("space-y-4", className)}>
      {layoutProp === undefined && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-muted">
            {t("mySkills.sourceDiff.changedFiles", { count: entries.length })}
          </span>
          <div className="app-segmented">
            <button
              type="button"
              aria-pressed={layout === "unified"}
              onClick={() => setInternalLayout("unified")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                layout === "unified" && "app-segmented-button-active"
              )}
            >
              <Rows2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.unified")}
            </button>
            <button
              type="button"
              aria-pressed={layout === "split"}
              onClick={() => setInternalLayout("split")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                layout === "split" && "app-segmented-button-active"
              )}
            >
              <Columns2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.split")}
            </button>
          </div>
        </div>
      )}
      {(truncated || !expandAll) && (
        <div className="text-[12px] text-muted">
          {truncated
            ? t("mySkills.sourceDiff.truncated", { count: entries.length })
            : t("mySkills.sourceDiff.collapsedHint", { count: entries.length })}
        </div>
      )}
      {entries.map((entry) => {
        const open = expandAll || openPath === entry.relative_path;
        const canEdit =
          !!onEditFile && entry.content_kind === "text" && entry.status !== "removed";
        const header = (
          <>
            {!expandAll && (
              <ChevronRight
                className={cn("h-3.5 w-3.5 shrink-0 text-muted transition-transform", open && "rotate-90")}
              />
            )}
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                STATUS_TONE[entry.status]
              )}
            >
              {t(`mySkills.sourceDiff.status.${entry.status}`)}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-secondary" title={entry.relative_path}>
              {entry.relative_path}
            </span>
            {entry.status === "modified" && entry.executable_before !== entry.executable_after && (
              <span className="inline-flex items-center rounded-full border border-border-subtle bg-bg-secondary px-2 py-0.5 text-[11px] text-muted">
                {t("mySkills.sourceDiff.execBit", {
                  before: entry.executable_before ? "0755" : "0644",
                  after: entry.executable_after ? "0755" : "0644",
                })}
              </span>
            )}
          </>
        );
        const headerClass = cn(
          "flex w-full flex-wrap items-center gap-2 bg-surface px-3 py-2 text-left",
          open && "border-b border-border-subtle"
        );
        const editButton = canEdit ? (
          <button
            type="button"
            onClick={() => onEditFile!(entry.relative_path)}
            className="app-button-secondary h-7 shrink-0 gap-1.5 px-2.5 py-0 text-[12px]"
          >
            <Pencil className="h-3 w-3" />
            {t("mySkills.editor.edit")}
          </button>
        ) : null;

        return (
          <div key={entry.relative_path} className="overflow-hidden rounded-xl border border-border-subtle">
            {expandAll ? (
              <div className={headerClass}>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{header}</div>
                {editButton}
              </div>
            ) : (
              <div className={headerClass}>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-md text-left hover:bg-surface-hover"
                  aria-expanded={open}
                  onClick={() => setOpenPath(open ? null : entry.relative_path)}
                >
                  {header}
                </button>
                {editButton}
              </div>
            )}

            {open &&
              (entry.content_kind === "text" ? (
                <DocumentDiffViewer
                  original={entry.original_text ?? ""}
                  updated={entry.updated_text ?? ""}
                  filePath={entry.relative_path}
                  layout={layout}
                  leftLabel={t("mySkills.sourceDiff.localLabel")}
                  rightLabel={t("mySkills.sourceDiff.upstreamLabel")}
                  className="!rounded-none !border-0"
                />
              ) : (
                <div className="px-4 py-4 text-[12px] text-muted">
                  {t(`mySkills.sourceDiff.summary.${entry.content_kind}`)}
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}
