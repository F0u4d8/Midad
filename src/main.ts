import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { EditorState } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter, highlightSpecialChars,
  dropCursor, highlightActiveLine,
} from "@codemirror/view";
import {
  StreamLanguage, foldGutter, indentOnInput, syntaxHighlighting, defaultHighlightStyle,
  bracketMatching, foldKeymap,
} from "@codemirror/language";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { bidiLines } from "./bidi";

// basicSetup minus drawSelection/rectangularSelection/crosshairCursor:
// the OS draws the caret and selection, so bidi selection and cursor feel native.
// ponytail: this drops visible multi-cursors; add drawSelection back behind a setting if users want them.
const setup = [
  lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
  dropCursor(), indentOnInput(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(), closeBrackets(), autocompletion(), highlightActiveLine(), highlightSelectionMatches(),
  keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap]),
];

const AUTOSAVE_MS = 1000;
const statusEl = document.querySelector<HTMLElement>("#status")!;

let path: string | null = null;
let dirty = false;
let error = "";
let timer: number | undefined;

const extensions = [
  keymap.of([
    { key: "Mod-o", run: () => (openFile(), true) },
    { key: "Mod-s", run: () => (save(true), true) },
  ]),
  setup,
  StreamLanguage.define(stex),
  EditorView.lineWrapping,
  bidiLines, // Arabic lines flow RTL, LaTeX lines LTR
  EditorView.updateListener.of((u) => {
    if (!u.docChanged) return;
    dirty = true;
    render();
    clearTimeout(timer);
    timer = setTimeout(save, AUTOSAVE_MS);
  }),
];

const view = new EditorView({
  parent: document.querySelector("#editor")!,
  state: EditorState.create({ extensions }),
});

function render() {
  const name = path?.split(/[\\/]/).pop() ?? "Untitled";
  document.title = `${dirty ? "● " : ""}${name} — Midad`;
  statusEl.textContent = error || (path ?? "Untitled — ⌘S to choose where to save");
  statusEl.classList.toggle("error", !!error);
}

// ponytail: untitled buffers only save on ⌘S; add a recovery file if people lose unsaved drafts.
async function save(ask = false) {
  clearTimeout(timer);
  if (!path) {
    if (!ask) return;
    path = await saveDialog({ filters: [{ name: "LaTeX", extensions: ["tex"] }] });
    if (!path) return render();
  }
  if (!dirty) return;
  dirty = false; // edits made while writing set it back to true
  try {
    await invoke("write_file", { path, contents: view.state.doc.toString() });
    error = "";
  } catch (e) {
    dirty = true;
    error = `Save failed: ${e}`;
  }
  render();
}

async function openFile() {
  await save();
  const picked = await open({
    filters: [{ name: "LaTeX", extensions: ["tex", "bib", "sty", "cls"] }],
  });
  if (!picked) return;
  try {
    const text = await invoke<string>("read_file", { path: picked });
    view.setState(EditorState.create({ doc: text, extensions }));
    path = picked;
    dirty = false;
    error = "";
  } catch (e) {
    error = `Open failed: ${e}`;
  }
  render();
}

// Flush pending edits before the window closes.
getCurrentWindow().onCloseRequested(() => save());

render();
view.focus();
