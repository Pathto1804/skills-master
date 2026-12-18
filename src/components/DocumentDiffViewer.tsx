import { useEffect, useMemo, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { Columns2, Rows2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useOptionalThemeContext } from "../context/ThemeContext";
import { createSkillEditorTheme, skillSyntaxHighlighting } from "../lib/cmTheme";
import { diffExceedsBudget } from "../lib/diffBudget";
import { cn } from "../utils";

export type DiffLayout = "unified" | "split";

interface DocumentDiffViewerProps {
  original: string;
  updated: string;
  /** Used to enable markdown highlighting for `.md` / `.markdown` files. */
  filePath?: string;
  /** Controlled layout; when omitted a compact Unified/Split switch is shown. */
  layout?: DiffLayout;
  /** Split-only column identities rendered in a 28px header row above the diff. */
  leftLabel?: string;
  rightLabel?: string;
  className?: string;
}

export function DocumentDiffViewer({
  original,
  updated,
  filePath,
  layout,
  leftLabel,
  rightLabel,
  className,
}: DocumentDiffViewerProps) {
  const { t } = useTranslation();
  const themeCtx = useOptionalThemeContext();
  const isDark =
    themeCtx?.resolvedTheme === "dark" ||
    (themeCtx == null &&
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));

  const [internalLayout, setInternalLayout] = useState<DiffLayout>("split");
  const effectiveLayout = layout ?? internalLayout;

  const tooLarge = useMemo(() => diffExceedsBudget(original, updated), [original, updated]);
  const noChanges = !tooLarge && original === updated;
  const markdownEnabled = !!filePath && /\.(md|markdown)$/i.test(filePath);

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tooLarge || noChanges) return;
    const parent = containerRef.current;
    if (!parent) return;

    const readOnlyExtensions = [
      lineNumbers(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      skillSyntaxHighlighting,
      createSkillEditorTheme(isDark),
      EditorState.phrases.of({
        "$ unchanged lines": t("mySkills.localDiff.collapsedUnchanged"),
      }),
      ...(markdownEnabled ? [markdown()] : []),
    ];

    if (effectiveLayout === "unified") {
      const state = EditorState.create({
        doc: updated,
        extensions: [
          ...readOnlyExtensions,
          unifiedMergeView({
            original,
            highlightChanges: true,
            gutter: true,
            allowInlineDiffs: true,
            collapseUnchanged: { margin: 3, minSize: 4 },
            mergeControls: false,
          }),
        ],
      });
      const view = new EditorView({ state, parent });
      return () => {
        view.destroy();
      };
    }

    const merge = new MergeView({
      parent,
      a: { doc: original, extensions: readOnlyExtensions },
      b: { doc: updated, extensions: readOnlyExtensions },
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 4 },
    });
    return () => {
      merge.destroy();
    };
  }, [effectiveLayout, isDark, markdownEnabled, noChanges, original, t, tooLarge, updated]);

  if (tooLarge) {
    return (
      <div className={cn("px-4 py-4 text-[12px] text-muted", className)}>
        {t("common.diffTooLarge")}
      </div>
    );
  }

  if (noChanges) {
    return (
      <div className={cn("rounded-xl border border-border-subtle bg-bg-secondary px-4 py-6 text-center", className)}>
        <div className="text-[13px] font-medium text-secondary">No content changes</div>
      </div>
    );
  }

  return (
    <div
      data-testid="document-diff-viewer"
      className={cn("overflow-hidden rounded-xl border border-border-subtle bg-surface", className)}
    >
      {effectiveLayout === "split" && (leftLabel || rightLabel) && (
        <div
          data-testid="diff-split-header"
          className="grid h-7 grid-cols-2 border-b border-border-subtle bg-bg-secondary text-[11px] font-medium text-muted"
        >
          <div className="flex min-w-0 items-center gap-1.5 px-3">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500/70" />
            <span className="truncate">{leftLabel}</span>
          </div>
          <div className="flex min-w-0 items-center gap-1.5 border-l border-border-subtle px-3">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500/70" />
            <span className="truncate">{rightLabel}</span>
          </div>
        </div>
      )}
      {layout === undefined && (
        <div className="flex items-center justify-end border-b border-border-subtle bg-surface px-2.5 py-1.5">
          <div className="app-segmented">
            <button
              type="button"
              aria-pressed={effectiveLayout === "unified"}
              onClick={() => setInternalLayout("unified")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                effectiveLayout === "unified" && "app-segmented-button-active"
              )}
            >
              <Rows2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.unified")}
            </button>
            <button
              type="button"
              aria-pressed={effectiveLayout === "split"}
              onClick={() => setInternalLayout("split")}
              className={cn(
                "app-segmented-button inline-flex items-center gap-1 py-1 text-[12px]",
                effectiveLayout === "split" && "app-segmented-button-active"
              )}
            >
              <Columns2 className="h-3.5 w-3.5" />
              {t("mySkills.localDiff.split")}
            </button>
          </div>
        </div>
      )}
      <div ref={containerRef} className="cm-skill-editor cm-skill-merge cm-doc-diff-surface" />
    </div>
  );
}
