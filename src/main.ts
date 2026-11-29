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
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { bidiLines } from "./bidi";
import { isFile, parseLog, type Problem } from "./diagnostics";

// basicSetup minus drawSelection/rectangularSelection/crosshairCursor:
// the OS draws the caret and selection, so bidi selection and cursor feel native.
// ponytail: this drops visible multi-cursors; add drawSelection back behind a setting if users want them.
const setup = [
  lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
  dropCursor(), indentOnInput(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(), closeBrackets(), autocompletion(), highlightActiveLine(), highlightSelectionMatches(),
  lintGutter(), // ⌘⇧M: problem list, F8: next problem
  keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
    ...completionKeymap, ...lintKeymap]),
];

const AUTOSAVE_MS = 1000;
const statusEl = document.querySelector<HTMLElement>("#status")!;
const logEl = document.querySelector<HTMLElement>("#log")!;

let path: string | null = null;
let dirty = false;
let error = "";
let timer: number | undefined;
let buildMsg = "";

type Build = { ok: boolean; pdf: string; log: string; ms: number };

const extensions = [
  keymap.of([
    { key: "Mod-o", run: () => (openFile(), true) },
    { key: "Mod-s", run: () => (save(true), true) },
    { key: "Mod-b", run: () => (build(), true) },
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
  statusEl.textContent = error || [path ?? "Untitled — ⌘S to choose where to save", buildMsg].filter(Boolean).join("  ·  ");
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
    build();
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
    build();
  } catch (e) {
    error = `Open failed: ${e}`;
  }
  render();
}

// Every save triggers a build; the Rust side kills any build still running.
async function build() {
  const built = path;
  if (!built?.endsWith(".tex")) return;
  buildMsg = "Building…";
  render();
  try {
    const b = await invoke<Build>("build", { path: built });
    if (path !== built) return; // user switched files mid-build
    logEl.textContent = b.log;
    const problems = parseLog(b.log);
    showProblems(problems.filter((p) => isFile(built, p.file)));
    const err = problems.find((p) => p.severity === "error");
    const warnings = problems.filter((p) => p.severity === "warning").length;
    if (b.ok) {
      const { showPdf } = await import("./pdf"); // pdf.js loads on first build, not at startup
      await showPdf(await invoke<ArrayBuffer>("read_bytes", { path: b.pdf }));
      buildMsg = `Built in ${(b.ms / 1000).toFixed(1)}s` + (warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : "");
    } else if (err) {
      buildMsg = `Error in ${err.file}:${err.line}: ${err.message} ${err.token ?? ""}`;
    } else {
      buildMsg = "Build failed: " + (b.log.split("\n").find((l) => /error/i.test(l)) ?? "see log");
    }
  } catch (e) {
    if (e === "cancelled") return; // a newer build owns the status now
    buildMsg = `Build failed: ${e}`;
  }
  render();
}

/** Squiggles + gutter markers. Underlines just the culprit command when TeX told us which one. */
// ponytail: line numbers are from the last saved build; edits typed since then can shift them slightly.
function showProblems(problems: Problem[]) {
  const doc = view.state.doc;
  const diagnostics: Diagnostic[] = problems.map((p) => {
    const line = doc.line(Math.min(Math.max(p.line, 1), doc.lines));
    const at = p.token ? line.text.lastIndexOf(p.token) : -1;
    return {
      from: at >= 0 ? line.from + at : line.from,
      to: at >= 0 ? line.from + at + p.token!.length : line.to,
      severity: p.severity,
      message: p.token ? `${p.message}: ${p.token}` : p.message,
    };
  });
  view.dispatch(setDiagnostics(view.state, diagnostics));
}

statusEl.addEventListener("click", () => (logEl.hidden = !logEl.hidden));

// Flush pending edits before the window closes.
getCurrentWindow().onCloseRequested(() => save());

render();
view.focus();
