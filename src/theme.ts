// Editor colors after VS Code's Light and Dark Modern themes.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

type Colors = {
  bg: string; fg: string; gutter: string; line: string; selection: string; match: string; widget: string; border: string;
  command: string; argument: string; math: string; comment: string; number: string; bracket: string; error: string;
};

const make = (dark: boolean, c: Colors): Extension => [
  EditorView.theme({
    "&": { color: c.fg, backgroundColor: c.bg },
    ".cm-content": { caretColor: c.fg },
    ".cm-content ::selection": { backgroundColor: c.selection },
    ".cm-gutters": { backgroundColor: c.bg, color: c.gutter, border: "none" },
    ".cm-activeLine": { backgroundColor: "transparent", boxShadow: `inset 0 1px ${c.line}, inset 0 -1px ${c.line}` },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: c.fg },
    ".cm-selectionMatch": { backgroundColor: c.match },
    "&.cm-focused .cm-matchingBracket": { backgroundColor: "transparent", outline: `1px solid ${c.gutter}` },
    ".cm-panels": { backgroundColor: c.widget, color: c.fg },
    ".cm-tooltip": { backgroundColor: c.widget, color: c.fg, border: `1px solid ${c.border}`, borderRadius: "4px" },
    ".cm-tooltip-autocomplete > ul > li": { padding: "2px 6px" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: dark ? "#04395e" : "#005fb8", color: "#fff" },
  }, { dark }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: t.tagName, color: c.command },
    { tag: t.atom, color: c.argument },
    { tag: t.keyword, color: c.math },
    { tag: t.special(t.variableName), color: c.argument },
    { tag: t.comment, color: c.comment },
    { tag: t.number, color: c.number },
    { tag: t.bracket, color: c.bracket },
    { tag: t.invalid, color: c.error },
  ])),
];

export const dark = make(true, {
  bg: "#1f1f1f", fg: "#cccccc", gutter: "#6e7681", line: "#2b2b2b", selection: "#264f78", match: "#343a40", widget: "#202020", border: "#454545",
  command: "#569cd6", argument: "#9cdcfe", math: "#c586c0", comment: "#6a9955", number: "#b5cea8", bracket: "#d4d4d4", error: "#f44747",
});
export const light = make(false, {
  bg: "#ffffff", fg: "#3b3b3b", gutter: "#6e7681", line: "#eeeeee", selection: "#add6ff", match: "#e5ebf1", widget: "#f8f8f8", border: "#c8c8c8",
  command: "#0000ff", argument: "#0070c1", math: "#af00db", comment: "#008000", number: "#098658", bracket: "#3b3b3b", error: "#cd3131",
});
