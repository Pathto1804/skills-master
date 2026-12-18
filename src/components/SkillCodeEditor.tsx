import { useEffect, useRef } from "react";
import { Compartment, EditorState, Transaction } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { useOptionalThemeContext } from "../context/ThemeContext";
import { createSkillEditorTheme, skillSyntaxHighlighting } from "../lib/cmTheme";
import { cn } from "../utils";

export interface EditorCursorInfo {
  line: number;
  col: number;
  lineCount: number;
}

interface SkillCodeEditorProps {
  value: string;
  filePath: string;
  readOnly?: boolean;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
  onCursorChange?: (info: EditorCursorInfo) => void;
  /** Drops the outer corner radius and border so the editor sits flush in a workbench. */
  seamless?: boolean;
  className?: string;
}

const EXTERNAL_SYNC_ANNOTATION = Transaction.userEvent.of("external-sync");

function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

export function SkillCodeEditor({
  value,
  filePath,
  readOnly = false,
  onChange,
  onSave,
  onCursorChange,
  seamless = false,
  className,
}: SkillCodeEditorProps) {
  const themeCtx = useOptionalThemeContext();
  const isDark =
    themeCtx?.resolvedTheme === "dark" ||
    (themeCtx == null &&
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark"));

  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorChangeRef = useRef(onCursorChange);
  const lastEmittedValueRef = useRef(value);
  const lastCursorRef = useRef<EditorCursorInfo | null>(null);
  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
    onCursorChangeRef.current = onCursorChange;
  }, [onChange, onSave, onCursorChange]);

  const langCompRef = useRef(new Compartment());
  const readOnlyCompRef = useRef(new Compartment());
  const themeCompRef = useRef(new Compartment());
  const initialValueRef = useRef(value);
  const initialFilePathRef = useRef(filePath);
  const initialReadOnlyRef = useRef(readOnly);
  const initialDarkRef = useRef(isDark);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const langExt = isMarkdownPath(initialFilePathRef.current) ? markdown() : [];
    const state = EditorState.create({
      doc: initialValueRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        bracketMatching(),
        highlightSelectionMatches(),
        skillSyntaxHighlighting,
        EditorView.lineWrapping,
        langCompRef.current.of(langExt),
        readOnlyCompRef.current.of([
          EditorState.readOnly.of(initialReadOnlyRef.current),
          EditorView.editable.of(!initialReadOnlyRef.current),
        ]),
        themeCompRef.current.of(createSkillEditorTheme(initialDarkRef.current)),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            const info: EditorCursorInfo = {
              line: line.number,
              col: head - line.from + 1,
              lineCount: update.state.doc.lines,
            };
            const prev = lastCursorRef.current;
            if (
              !prev ||
              prev.line !== info.line ||
              prev.col !== info.col ||
              prev.lineCount !== info.lineCount
            ) {
              lastCursorRef.current = info;
              onCursorChangeRef.current?.(info);
            }
          }
          if (!update.docChanged) return;
          if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent) === "external-sync")) {
            return;
          }
          const nextValue = update.state.doc.toString();
          lastEmittedValueRef.current = nextValue;
          onChangeRef.current(nextValue);
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;
    const initialHead = view.state.selection.main.head;
    const initialLine = view.state.doc.lineAt(initialHead);
    const initialInfo: EditorCursorInfo = {
      line: initialLine.number,
      col: initialHead - initialLine.from + 1,
      lineCount: view.state.doc.lines,
    };
    lastCursorRef.current = initialInfo;
    onCursorChangeRef.current?.(initialInfo);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (value === lastEmittedValueRef.current) return;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      lastEmittedValueRef.current = value;
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        annotations: EXTERNAL_SYNC_ANNOTATION,
      });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: langCompRef.current.reconfigure(isMarkdownPath(filePath) ? markdown() : []),
    });
  }, [filePath]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(createSkillEditorTheme(isDark)),
    });
  }, [isDark]);

  return (
    <div
      ref={containerRef}
      data-testid="skill-code-editor"
      className={cn(
        "cm-skill-editor min-h-[320px] flex-1 overflow-hidden bg-surface",
        seamless ? "rounded-none border-0" : "rounded-xl border border-border-subtle",
        className
      )}
    />
  );
}
