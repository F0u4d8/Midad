import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message, open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Compartment, EditorState } from "@codemirror/state";
import { listen } from "@tauri-apps/api/event";
import {
  EditorView, keymap, type KeyBinding, lineNumbers, highlightActiveLineGutter, highlightSpecialChars,
  dropCursor, highlightActiveLine,
} from "@codemirror/view";
import {
  StreamLanguage, foldGutter, indentOnInput, syntaxHighlighting, defaultHighlightStyle,
  bracketMatching, foldKeymap,
} from "@codemirror/language";
import { defaultKeymap, history, historyKeymap, redo, toggleComment, undo } from "@codemirror/commands";
import {
  searchKeymap, highlightSelectionMatches, openSearchPanel, findNext, findPrevious, gotoLine,
} from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { lintGutter, lintKeymap, nextDiagnostic, openLintPanel, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { oneDark } from "@codemirror/theme-one-dark";
import { bidiLines } from "./bidi";
import { explain, isFile, parseLog, undefinedKeys, type Problem } from "./diagnostics";
import type { Spot } from "./pdf";
import type { LspDiagnostic } from "./lsp";
import { isInside, magicRoot } from "./paths";
import { emitPlugin, pluginSnippets, runPluginCommand, startPlugins } from "./plugins";

// Keys owned by the native menu (src-tauri/src/menu.rs). The editor must not bind them too,
// or one keypress would run the action twice.
const MENU_KEYS = new Set(["Mod-z", "Mod-y", "Mod-Shift-z", "Mod-f", "Mod-g", "Mod-Shift-g", "Mod-l",
  "Mod-/", "Mod-Shift-l", "Mod-Shift-m", "F8"]);
const notMenu = (km: readonly KeyBinding[]) => km.filter((b) => !MENU_KEYS.has(b.key ?? "") && !MENU_KEYS.has(b.mac ?? ""));

// basicSetup minus drawSelection/rectangularSelection/crosshairCursor:
// the OS draws the caret and selection, so bidi selection and cursor feel native.
// ponytail: this drops visible multi-cursors; add drawSelection back behind a setting if users want them.
const setup = [
  lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
  dropCursor(), indentOnInput(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(), closeBrackets(), autocompletion(), highlightActiveLine(), highlightSelectionMatches(),
  lintGutter(), // ⌘⇧M: problem list, F8: next problem
  keymap.of(notMenu([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap,
    ...completionKeymap, ...lintKeymap])),
];

const AUTOSAVE_MS = 1000;
const statusEl = document.querySelector<HTMLElement>("#status")!;
const logEl = document.querySelector<HTMLElement>("#log")!;
const filesEl = document.querySelector<HTMLElement>("#files")!;

// Follow macOS light/dark. Each new EditorState picks up the current theme.
const darkMode = matchMedia("(prefers-color-scheme: dark)");
const theme = new Compartment();
const editorTheme = () => theme.of(darkMode.matches ? oneDark : []);

let project: { dir: string; files: string[] } | null = null; // open folder (⌘⇧O)
let path: string | null = null; // file in the editor
let root: string | null = null; // main document that gets built (may differ when editing an \input file)
let pdfPath: string | null = null;
let buildProblems: Problem[] = []; // from the last build (brick 3)
let lspDiags: LspDiagnostic[] = []; // from texlab, for the open file
const pluginStatus = new Map<string, string>(); // midad.status(id, text)
let notice = ""; // midad.notify / plugin errors, shown briefly
let noticeTimer: number | undefined;
let dirty = false;
let crlf = false; // the file uses Windows line endings (CodeMirror works with \n)
let stamp: string | null = null; // the file's content as last read or written, see write_file
const states = new Map<string, EditorState>(); // files visited before, to keep their undo history
let error = "";
let timer: number | undefined;
let buildMsg = "";

type Build = { ok: boolean; pdf: string; log: string; ms: number };

const extensions = [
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
  state: EditorState.create({ extensions: [extensions, editorTheme()] }),
});
darkMode.addEventListener("change", () => view.dispatch({ effects: theme.reconfigure(darkMode.matches ? oneDark : []) }));

const baseName = (p: string) => p.split("/").pop()!;

function render() {
  const name = path ? baseName(path) : "Untitled";
  document.title = `${dirty ? "● " : ""}${name} — Midad`;
  const builds = root && root !== path ? `builds ${baseName(root)}` : "";
  statusEl.textContent = error ||
    [path ?? "Untitled — ⌘S to choose where to save", builds, buildMsg, ...pluginStatus.values(), notice].filter(Boolean).join("  ·  ");
  statusEl.classList.toggle("error", !!error);
  for (const b of filesEl.querySelectorAll<HTMLElement>("button")) {
    b.classList.toggle("current", `${project?.dir}/${b.dataset.path}` === path);
  }
}

const contents = () => (crlf ? view.state.doc.toString().replace(/\n/g, "\r\n") : view.state.doc.toString());

let writing: Promise<"ok" | "failed" | "conflict"> = Promise.resolve("ok");
async function write(): Promise<"ok" | "failed" | "conflict"> {
  if (!path || !dirty) return "ok";
  dirty = false; // edits made while writing set it back to true
  try {
    const text = contents();
    stamp = await invoke<string>("write_file", { path, contents: text, expected: stamp });
    error = "";
    build();
    emit("save", { path, text });
    return "ok";
  } catch (e) {
    dirty = true;
    if (e === "conflict") return "conflict";
    error = `Save failed: ${e}`;
    return "failed";
  } finally {
    render();
  }
}

/** Resolves to true once the text is safely on disk (or nothing needed saving). */
// ponytail: untitled buffers only save on ⌘S; add a recovery file if people lose drafts to crashes.
async function save(ask = false): Promise<boolean> {
  clearTimeout(timer);
  if (!path) return ask ? saveAs() : !dirty;
  writing = writing.then(write); // one at a time, so a caller also waits for an autosave in progress
  const result = await writing;
  return result === "conflict" ? resolveConflict() : result === "ok";
}

let conflict: Promise<boolean> | null = null; // one dialog, however many saves hit the conflict
let keepEditing = false; // the user cancelled that dialog
function resolveConflict() {
  keepEditing = false;
  return (conflict ??= (async () => {
    const p = path!;
    const choice = await message(
      `Another program changed “${baseName(p)}” since you opened it. Keep your version and overwrite that change, or reload the file and lose your unsaved edits?`,
      { title: "File changed on disk", kind: "warning", buttons: { yes: "Keep My Version", no: "Reload", cancel: "Cancel" } },
    );
    if (choice === "Keep My Version") {
      stamp = null; // write without the check
      return (await (writing = writing.then(write))) === "ok";
    }
    if (choice === "Reload") {
      dirty = false;
      conflict = null; // text typed while reloading may need its own dialog
      await openPath(p, view.state.doc.lineAt(view.state.selection.main.head).number);
      return !error;
    }
    keepEditing = true;
    error = `Not saved: ${baseName(p)} was changed by another program`;
    render();
    return false;
  })().finally(() => (conflict = null)));
}

/** Call before replacing or closing the document. False: keep it, its text isn't safe yet. */
async function leave(): Promise<boolean> {
  keepEditing = false;
  if (await save()) return true;
  if (keepEditing) return false;
  const choice = await message(
    path ? `“${baseName(path)}” couldn't be saved. ${error}` : "Save this untitled document? Its text will be lost otherwise.",
    { title: "Unsaved changes", kind: "warning", buttons: { yes: "Save As…", no: "Don't Save", cancel: "Cancel" } },
  );
  if (choice === "Save As…") return !!(await saveCopy());
  if (choice !== "Don't Save") return false;
  dirty = false;
  return true;
}

/** Put another document in the editor, remembering the old one's undo history. */
function show(p: string | null, state: EditorState) {
  if (path) states.set(path, view.state);
  view.setState(state);
  view.dispatch({ effects: theme.reconfigure(darkMode.matches ? oneDark : []) }); // may have changed since
  path = p;
  dirty = false;
  error = "";
  buildProblems = [];
  lspDiags = [];
}

/** File → New: an empty untitled document (⌘S asks where to save it). */
async function newFile() {
  if (!(await leave())) return;
  opening++; // a file still loading must not replace this one
  show(null, EditorState.create({ extensions: [extensions, editorTheme()] }));
  crlf = false;
  stamp = null;
  render();
  view.focus();
}

/** Ask for a file name and write the text there. Null if cancelled or failed. */
async function saveCopy(): Promise<string | null> {
  const target = await saveDialog({
    defaultPath: path ?? undefined,
    filters: [{ name: "LaTeX", extensions: ["tex", "bib", "sty", "cls"] }],
  });
  if (!target) return null;
  await writing;
  dirty = false; // edits made while writing set it back to true
  try {
    await invoke("write_file", { path: target, contents: contents(), expected: null }); // the dialog asked about replacing
    return target;
  } catch (e) {
    dirty = true;
    error = `Save failed: ${e}`;
    render();
    return null;
  }
}

/** File → Save As (also the first save of an untitled document). False if cancelled or failed. */
async function saveAs(): Promise<boolean> {
  const target = await saveCopy();
  if (!target) return false;
  if (!root || root === path) root = target;
  await openPath(target, view.state.doc.lineAt(view.state.selection.main.head).number); // rebinds texlab, builds
  await refreshTree();
  return !error;
}

async function openFile() {
  const picked = await open({
    filters: [{ name: "LaTeX or zipped project", extensions: ["tex", "bib", "sty", "cls", "zip"] }],
  });
  if (picked) await openAny(picked);
}

/** Open whatever the user picked, dropped or double-clicked: a LaTeX file, a zipped project or a folder. */
async function openAny(p: string) {
  if (/\.(tex|bib|sty|cls)$/i.test(p)) return openPath(p);
  if (!/\.zip$/i.test(p)) return openProject(p);
  if (!(await leave())) return;
  flash(`Extracting ${baseName(p)}…`);
  try {
    const dir = await invoke<string>("unzip", { path: p });
    await openProject(dir);
    flash(`Extracted to ${dir}`);
  } catch (e) {
    error = `Couldn't open ${baseName(p)}: ${e}`;
    render();
  }
}

type Listing = { files: string[]; root: string | null };

/** ⌘⇧O: show a folder's LaTeX files in the sidebar and open its main document. */
async function openFolder() {
  const dir = await open({ directory: true });
  if (dir) await openProject(dir);
}

async function openProject(dir: string) {
  if (!(await leave())) return;
  try {
    const p = await invoke<Listing>("open_project", { dir });
    project = { dir, files: p.files };
    filesEl.hidden = false;
    renderTree();
    root = p.root && `${dir}/${p.root}`; // never keep building the previous project
    if (root) await openPath(root);
    else await newFile();
  } catch (e) {
    error = `Open folder failed: ${e}`;
  }
  render();
}

/** Pick up files created, renamed or deleted since the sidebar was drawn. */
async function refreshTree() {
  if (!project) return;
  const { dir } = project;
  const p = await invoke<Listing>("open_project", { dir }).catch(() => null); // folder gone: keep the old list
  if (!p || project.dir !== dir || p.files.join("\n") === project.files.join("\n")) return;
  project.files = p.files;
  renderTree();
  render();
}

/** Sidebar: nested <details> per folder (native disclosure), one button per file. */
function renderTree() {
  if (!project) return;
  type Node = { [name: string]: Node | string };
  const tree: Node = {};
  for (const f of project.files) {
    const parts = f.split("/");
    let node = tree;
    for (const d of parts.slice(0, -1)) node = (node[d + "/"] ??= {}) as Node;
    node[parts[parts.length - 1]] = f;
  }
  const add = (node: Node, parent: HTMLElement) => {
    for (const [name, v] of Object.entries(node)) {
      if (typeof v === "string") {
        const b = document.createElement("button");
        b.textContent = name;
        b.dataset.path = v;
        b.title = v;
        parent.append(b);
      } else {
        const d = document.createElement("details");
        const s = document.createElement("summary");
        d.open = true;
        s.textContent = name.slice(0, -1);
        d.append(s);
        add(v, d);
        parent.append(d);
      }
    }
  };
  const title = document.createElement("h2");
  title.textContent = baseName(project.dir);
  filesEl.replaceChildren(title);
  add(tree, filesEl);
}

filesEl.addEventListener("click", (e) => {
  const rel = (e.target as HTMLElement).closest("button")?.dataset.path;
  if (rel && project) openPath(`${project.dir}/${rel}`);
});

/** Text of a file that isn't UTF-8, converted by the encoding the user picks; null if cancelled. */
async function readLegacy(p: string): Promise<string | null> {
  const choice = await message(
    `“${baseName(p)}” isn't UTF-8 text, so Midad must convert it. Which encoding does it use? It is saved as UTF-8 once you edit it.`,
    { title: "Old text encoding", buttons: { yes: "Western (Windows-1252)", no: "Arabic (Windows-1256)", cancel: "Cancel" } },
  );
  const encoding = { "Western (Windows-1252)": "windows-1252", "Arabic (Windows-1256)": "windows-1256" }[choice as string];
  return encoding ? new TextDecoder(encoding).decode(await invoke<ArrayBuffer>("read_bytes", { path: p })) : null;
}

let opening = 0; // the latest openPath wins if several overlap
async function openPath(p: string, line?: number, buildAfter = true) {
  if (!(await leave())) return;
  const mine = ++opening;
  const had = stamp;
  try {
    const file = await invoke<{ text: string | null; stamp: string }>("read_file", { path: p });
    const text = file.text ?? (await readLegacy(p));
    if (text === null) return;
    const { start, texlab } = await import("./lsp"); // texlab starts with the first opened file
    await start();
    if (mine !== opening) return;
    await writing;
    while (dirty) if (!(await leave())) return; // typed while the file was loading
    if (mine !== opening) return;
    // Reopening the current file, and those edits were just saved to it: read it again.
    if (p === path && stamp !== had) return void openPath(p, line, buildAfter);
    const lsp = texlab(p, {
      diagnostics: (d) => ((lspDiags = d), refreshDiagnostics()),
      // F12 into another file: open it here, then the LSP client moves the cursor
      display: async (target) => (await openPath(target, undefined, false), path === target ? view : null),
    });
    if (path) states.set(path, view.state);
    const before = states.get(p);
    show(p, before?.doc.eq(before.toText(text)) ? before : EditorState.create({ doc: text, extensions: [extensions, editorTheme(), lsp] }));
    refreshDiagnostics(); // a remembered state still shows old ones
    crlf = text.includes("\r\n");
    stamp = file.stamp;
    // Which document to build: "% !TEX root = ..." wins, then a file with \documentclass;
    // \input parts (and .bib files) keep building the current main document.
    const magic = magicRoot(p, text);
    const related = root && (isInside(p, root.slice(0, root.lastIndexOf("/"))) || (project && isInside(p, project.dir)));
    if (magic) root = magic;
    else if (/^[^%\n]*\\documentclass/m.test(text)) root = p;
    else if (!related && p.endsWith(".tex")) root = p;
    if (line) goToLine(line);
    view.focus();
    if (buildAfter) build();
    emit("open", { path: p, text });
  } catch (e) {
    error = `Open failed: ${e}`;
  }
  render();
}

/** Back from another app: reload the open file if it changed there and has no unsaved edits. */
async function syncWithDisk() {
  await refreshTree();
  const p = path;
  const before = opening;
  if (!p || dirty || conflict) return;
  const file = await invoke<{ stamp: string }>("read_file", { path: p }).catch(() => null); // deleted: keep the text
  if (!file || p !== path || dirty || opening !== before || file.stamp === stamp) return;
  await openPath(p, view.state.doc.lineAt(view.state.selection.main.head).number);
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
    const missing = b.ok ? undefinedKeys(b.log) : [];
    for (const { kind, key, line } of missing) {
      // TeX names no file: mark it only if the open file has that key on that line.
      if (line <= view.state.doc.lines && view.state.doc.line(line).text.includes(key)) {
        buildProblems.push({ severity: "warning", file: "", line, message: `Undefined \\${kind}`, token: key });
      }
    }
    refreshDiagnostics();
    const err = problems.find((p) => p.severity === "error");
    const warnings = problems.filter((p) => p.severity === "warning").length;
    const errors = problems.filter((p) => p.severity === "error").length;
    const where = err && `${err.file}:${err.line}: ${err.message} ${err.token ?? ""}`;
    if (b.ok) {
      const { showPdf, onSyncClick } = await import("./pdf"); // pdf.js loads on first build, not at startup
      await showPdf(await invoke<ArrayBuffer>("read_bytes", { path: b.pdf }));
      onSyncClick(syncFromPdf);
      pdfPath = b.pdf;
      // TeX went on after its errors, so the PDF is there but may be wrong in those places.
      buildMsg = (err ? `Built with ${errors} error${errors > 1 ? "s" : ""}: ${where}` : `Built in ${(b.ms / 1000).toFixed(1)}s`) + (warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : "") +
        (missing.length ? ` · Undefined: ${[...new Set(missing.map((m) => `\\${m.kind}{${m.key}}`))].join(", ")}` : "");
    } else if (err) {
      buildMsg = `Error in ${where}`;
    } else {
      buildMsg = "Build failed: " + (explain(b.log) ?? b.log.split("\n").find((l) => /error/i.test(l)) ?? "see log");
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

function showPdf(reveal: boolean) {
  if (!pdfPath) return flash("No PDF yet: build the document first (⌘B)");
  invoke("show_pdf", { path: pdfPath, reveal }).catch((e) => flash(`${e}`));
}

const lspCommand = (name: "jumpToDefinition" | "findReferences") =>
  async () => (await import("@codemirror/lsp-client"))[name](view);

/** Rename and Format report back in the status bar. */
const lspEdit = (name: "rename" | "format") => async () => {
  try {
    const text = await (await import("./lsp"))[name](view);
    if (text) flash(text);
  } catch (e) {
    flash(`${name === "rename" ? "Rename" : "Format"} failed: ${e instanceof Error ? e.message : e}`);
  }
};

const zoom = async (step: number | "fit") => pdfPath && (await import("./pdf")).zoom(step);

/** Native menu items (src-tauri/src/menu.rs) by id. */
const menuActions: Record<string, () => unknown> = {
  new: newFile,
  open: openFile,
  "open-folder": openFolder,
  save: () => save(true),
  "save-as": saveAs,
  "open-pdf": () => showPdf(false),
  "reveal-pdf": () => showPdf(true),
  undo: () => undo(view),
  redo: () => redo(view),
  find: () => openSearchPanel(view),
  "find-next": () => findNext(view),
  "find-prev": () => findPrevious(view),
  "goto-line": () => gotoLine(view),
  comment: () => toggleComment(view),
  build,
  "sync-pdf": syncToPdf,
  log: () => (logEl.hidden = !logEl.hidden),
  problems: () => openLintPanel(view),
  "next-problem": () => nextDiagnostic(view),
  definition: lspCommand("jumpToDefinition"),
  references: lspCommand("findReferences"),
  rename: lspEdit("rename"),
  format: lspEdit("format"),
  sidebar: () => project && (filesEl.hidden = !filesEl.hidden),
  preview: () => document.body.classList.toggle("no-preview"),
  "zoom-in": () => zoom(1.1),
  "zoom-out": () => zoom(1 / 1.1),
  "zoom-fit": () => zoom("fit"),
};
listen<string>("menu", (e) => menuActions[e.payload]?.());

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

// Closing or quitting (⌘Q comes here too): save, or ask about text that can't be saved.
getCurrentWindow().onCloseRequested(async (e) => {
  if (!(await leave())) e.preventDefault();
});
getCurrentWindow().onDragDropEvent(({ payload }) => payload.type === "drop" && payload.paths[0] && openAny(payload.paths[0]));
// Opened from Finder or the command line, before or while Midad runs.
const takeOpened = async () => {
  const p = await invoke<string | null>("take_opened");
  if (p) await openAny(p);
};
listen("opened", takeOpened).then(takeOpened);
getCurrentWindow().onFocusChanged(({ payload: focused }) => focused && syncWithDisk());

render();
view.focus();
