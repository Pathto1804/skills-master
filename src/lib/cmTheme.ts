import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Shared syntax palette for every CodeMirror surface (editors and diffs).
 *  Colours come from `--cm-syntax-*` so light/dark themes stay in `index.css`. */
const skillHighlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.heading,
      tags.heading1,
      tags.heading2,
      tags.heading3,
      tags.heading4,
      tags.heading5,
      tags.heading6,
    ],
    color: "var(--cm-syntax-heading)",
    fontWeight: "600",
  },
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
    ],
    color: "var(--cm-syntax-keyword)",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape],
    color: "var(--cm-syntax-string)",
  },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: "var(--cm-syntax-comment)",
    fontStyle: "italic",
  },
  {
    tag: [tags.link, tags.url],
    color: "var(--cm-syntax-link)",
    textDecoration: "underline",
  },
  {
    tag: [tags.monospace, tags.special(tags.monospace), tags.contentSeparator],
    color: "var(--cm-syntax-code)",
  },
  {
    tag: [tags.meta, tags.processingInstruction, tags.list, tags.quote, tags.contentSeparator],
    color: "var(--cm-syntax-meta)",
  },
  {
    tag: tags.strong,
    color: "var(--cm-syntax-strong)",
    fontWeight: "600",
  },
  {
    tag: [tags.emphasis, tags.strikethrough],
    color: "var(--cm-syntax-emphasis)",
    fontStyle: "italic",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom, tags.literal],
    color: "var(--cm-syntax-number)",
  },
  {
    tag: [tags.typeName, tags.className, tags.tagName, tags.namespace],
    color: "var(--cm-syntax-type)",
  },
  {
    tag: [tags.variableName, tags.propertyName, tags.attributeName, tags.labelName],
    color: "var(--cm-syntax-variable)",
  },
  {
    tag: [tags.operator, tags.operatorKeyword],
    color: "var(--cm-syntax-operator)",
  },
  {
    tag: [tags.punctuation, tags.bracket, tags.separator],
    color: "var(--cm-syntax-punctuation)",
  },
  {
    tag: tags.invalid,
    color: "var(--cm-syntax-invalid)",
  },
]);

export const skillSyntaxHighlighting = syntaxHighlighting(skillHighlightStyle);

/** Base CodeMirror chrome; merge/diff colours are refined in `index.css` via
 *  `--cm-diff-*` so both themes and both merge layouts share one palette. */
export function createSkillEditorTheme(isDark: boolean) {
  return EditorView.theme(
    {
      "&": {
        height: "100%",
        backgroundColor: "var(--cm-bg)",
        color: "var(--color-text-secondary)",
      },
      ".cm-scroller": {
        fontFamily:
          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        fontSize: "13px",
        lineHeight: "1.6",
      },
      ".cm-content": {
        padding: "8px 0",
        caretColor: "var(--color-accent)",
      },
      ".cm-gutters": {
        backgroundColor: "var(--cm-gutter-bg)",
        color: "var(--cm-gutter-text)",
        borderRight: "1px solid var(--color-border-faint)",
        fontVariantNumeric: "tabular-nums",
      },
      ".cm-lineNumbers .cm-gutterElement": {
        minWidth: "36px",
        padding: "0 10px 0 12px",
      },
      ".cm-activeLine": {
        backgroundColor: "var(--cm-active-line)",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "var(--cm-active-line)",
        color: "var(--color-text-secondary)",
      },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
        backgroundColor: "var(--cm-selection)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--color-accent)",
      },
    },
    { dark: isDark }
  );
}
