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
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { markdown } from "@codemirror/lang-markdown";
import { useOptionalThemeContext } from "../context/ThemeContext";
import { cn } from "../utils";

interface SkillCodeEditorProps {
  value: string;
  filePath: string;
  readOnly?: boolean;
  onChange: (nextValue: string) => void;
  onSave?: () => void;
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
  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
  }, [onChange, onSave]);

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
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        EditorView.lineWrapping,
        langCompRef.current.of(langExt),
        readOnlyCompRef.current.of([
          EditorState.readOnly.of(initialReadOnlyRef.current),
          EditorView.editable.of(!initialReadOnlyRef.current),
        ]),
        themeCompRef.current.of(EditorView.theme({}, { dark: initialDarkRef.current })),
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
          if (!update.docChanged) return;
          if (update.transactions.some((tr) => tr.annotation(Transaction.userEvent) === "external-sync")) {
            return;
          }
          onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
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
      effects: themeCompRef.current.reconfigure(EditorView.theme({}, { dark: isDark })),
    });
  }, [isDark]);

  return (
    <div
      ref={containerRef}
      data-testid="skill-code-editor"
      className={cn(
        "cm-skill-editor min-h-[320px] flex-1 overflow-hidden rounded-xl border border-border-subtle bg-surface",
        className
      )}
    />
  );
}
