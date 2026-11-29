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
import type { Spot } from "./pdf";
import type { LspDiagnostic } from "./lsp";
import { emitPlugin, pluginSnippets, runPluginCommand, startPlugins } from "./plugins";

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

let path: string | null = null; // file in the editor
let root: string | null = null; // main document that gets built (may differ when editing an \input file)
let pdfPath: string | null = null;
let buildProblems: Problem[] = []; // from the last build (brick 3)
let lspDiags: LspDiagnostic[] = []; // from texlab, for the open file
const pluginStatus = new Map<string, string>(); // midad.status(id, text)
let notice = ""; // midad.notify / plugin errors, shown briefly
let noticeTimer: number | undefined;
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
    { key: "Mod-j", run: () => (syncToPdf(), true) },
  ]),
  setup,
  StreamLanguage.define(stex),
  EditorView.lineWrapping,
  bidiLines, // Arabic lines flow RTL, LaTeX lines LTR
  pluginSnippets,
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
  statusEl.textContent = error ||
    [path ?? "Untitled — ⌘S to choose where to save", buildMsg, ...pluginStatus.values(), notice].filter(Boolean).join("  ·  ");
  statusEl.classList.toggle("error", !!error);
}

// ponytail: untitled buffers only save on ⌘S; add a recovery file if people lose unsaved drafts.
async function save(ask = false) {
  clearTimeout(timer);
  if (!path) {
    if (!ask) return;
    path = await saveDialog({ filters: [{ name: "LaTeX", extensions: ["tex"] }] });
    if (!path) return render();
    root ??= path;
  }
  if (!dirty) return;
  dirty = false; // edits made while writing set it back to true
  try {
    const text = view.state.doc.toString();
    await invoke("write_file", { path, contents: text });
    error = "";
    build();
    emit("save", { path, text });
  } catch (e) {
    dirty = true;
    error = `Save failed: ${e}`;
  }
  render();
}

async function openFile() {
  const picked = await open({
    filters: [{ name: "LaTeX", extensions: ["tex", "bib", "sty", "cls"] }],
  });
  if (picked) await openPath(picked);
}

async function openPath(p: string, line?: number, buildAfter = true) {
  await save();
  try {
    const text = await invoke<string>("read_file", { path: p });
    const { texlab } = await import("./lsp"); // texlab starts with the first opened file
    buildProblems = [];
    lspDiags = [];
    view.setState(EditorState.create({
      doc: text,
      extensions: [extensions, await texlab(p, (d) => ((lspDiags = d), refreshDiagnostics()))],
    }));
    path = p;
    dirty = false;
    error = "";
    // The main document is the last opened file with \documentclass; \input parts build through it.
    // ponytail: no "% !TEX root = main.tex" comment yet; add it if people open a part before its main file.
    if (/\\documentclass/.test(text) || !root) root = p;
    if (line) goToLine(line);
    if (buildAfter) build();
    emit("open", { path: p, text });
  } catch (e) {
    error = `Open failed: ${e}`;
  }
  render();
}

function goToLine(n: number) {
  const line = view.state.doc.line(Math.min(Math.max(n, 1), view.state.doc.lines));
  view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  view.focus();
}

/** ⌘-click in the PDF: open the source file at that line. */
async function syncFromPdf(page: number, x: number, y: number) {
  if (!pdfPath) return;
  const hit = await invoke<{ file: string; line: number } | null>("synctex_edit", { pdf: pdfPath, page, x, y });
  if (!hit) return;
  if (hit.file === path) goToLine(hit.line);
  else await openPath(hit.file, hit.line, false);
}

/** ⌘J: show the cursor's line in the PDF. */
async function syncToPdf() {
  if (!pdfPath || !path) return;
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  try {
    const spot = await invoke<Spot | null>("synctex_view", { pdf: pdfPath, file: path, line });
    if (spot) (await import("./pdf")).reveal(spot);
  } catch (e) {
    buildMsg = `Sync failed: ${e}`;
    render();
  }
}

// Every save triggers a build; the Rust side kills any build still running.
async function build() {
  const built = root;
  if (!built?.endsWith(".tex")) return;
  buildMsg = "Building…";
  render();
  try {
    const b = await invoke<Build>("build", { path: built });
    if (root !== built) return; // user switched documents mid-build
    logEl.textContent = b.log;
    const problems = parseLog(b.log);
    buildProblems = problems.filter((p) => path && isFile(path, p.file));
    refreshDiagnostics();
    const err = problems.find((p) => p.severity === "error");
    const warnings = problems.filter((p) => p.severity === "warning").length;
    if (b.ok) {
      const { showPdf, onSyncClick } = await import("./pdf"); // pdf.js loads on first build, not at startup
      await showPdf(await invoke<ArrayBuffer>("read_bytes", { path: b.pdf }));
      onSyncClick(syncFromPdf);
      pdfPath = b.pdf;
      buildMsg = `Built in ${(b.ms / 1000).toFixed(1)}s` + (warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : "");
    } else if (err) {
      buildMsg = `Error in ${err.file}:${err.line}: ${err.message} ${err.token ?? ""}`;
    } else {
      buildMsg = "Build failed: " + (b.log.split("\n").find((l) => /error/i.test(l)) ?? "see log");
    }
    emit("build", { ok: b.ok, ms: b.ms, pdf: b.pdf });
  } catch (e) {
    if (e === "cancelled") return; // a newer build owns the status now
    buildMsg = `Build failed: ${e}`;
  }
  render();
}

function flash(text: string) {
  notice = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ((notice = ""), render()), 5000);
  render();
}

/** Run plugin handlers; their errors show in the status bar instead of breaking anything. */
function emit(event: "open" | "save" | "build", data: unknown) {
  emitPlugin(event, data)
    .then((errors) => errors.length && flash(`Plugin error: ${errors[0]}`))
    .catch((e) => flash(`Plugin error: ${e}`));
}

/** Plugins menu item: pass the selection to Lua; a returned string replaces it. */
async function runCommand(name: string) {
  const sel = view.state.selection.main;
  const ctx = {
    path,
    text: view.state.doc.toString(),
    line: view.state.doc.lineAt(sel.head).number,
    selection: { from: sel.from, to: sel.to, text: view.state.sliceDoc(sel.from, sel.to) },
  };
  try {
    const out = await runPluginCommand(name, ctx);
    if (typeof out === "string") view.dispatch(view.state.replaceSelection(out));
  } catch (e) {
    flash(`${name}: ${e}`);
  }
  view.focus();
}

startPlugins({
  status: (id, text) => (text ? pluginStatus.set(id, text) : pluginStatus.delete(id), render()),
  notify: flash,
  command: runCommand,
}).then((errors) => errors.length && flash(errors.join("; ")));

const LSP_SEVERITY = ["error", "error", "warning", "info", "hint"] as const;

/**
 * Squiggles + gutter markers from both sources: build errors and texlab (undefined refs, syntax...).
 * Build errors underline just the culprit command when TeX told us which one.
 */
// ponytail: build line numbers are from the last saved build; edits typed since can shift them slightly.
function refreshDiagnostics() {
  const doc = view.state.doc;
  const pos = ({ line, character }: { line: number; character: number }) => {
    const l = doc.line(Math.min(line + 1, doc.lines));
    return Math.min(l.from + character, l.to);
  };
  const fromLsp: Diagnostic[] = lspDiags.map((d) => {
    const from = pos(d.range.start);
    return { from, to: Math.max(from, pos(d.range.end)), severity: LSP_SEVERITY[d.severity ?? 1], message: d.message, source: "texlab" };
  });
  const fromBuild: Diagnostic[] = buildProblems.map((p) => {
    const line = doc.line(Math.min(Math.max(p.line, 1), doc.lines));
    const at = p.token ? line.text.lastIndexOf(p.token) : -1;
    return {
      from: at >= 0 ? line.from + at : line.from,
      to: at >= 0 ? line.from + at + p.token!.length : line.to,
      severity: p.severity,
      message: p.token ? `${p.message}: ${p.token}` : p.message,
    };
  });
  view.dispatch(setDiagnostics(view.state, [...fromBuild, ...fromLsp]));
}

statusEl.addEventListener("click", () => (logEl.hidden = !logEl.hidden));

// Flush pending edits before the window closes.
getCurrentWindow().onCloseRequested(() => save());

render();
view.focus();
