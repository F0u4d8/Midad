import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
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
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, snippet } from "@codemirror/autocomplete";
import { lintGutter, lintKeymap, nextDiagnostic, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { bidiLines, flipLine, otherLanguage } from "./bidi";
import { addEntry, bibFiles, cleanDoi } from "./cite";
import { checkPaper, citedIn, codeOf, type Issue, type Source } from "./check";
import { explain, isFile, parseLog, undefinedKeys, type Problem } from "./diagnostics";
import { ask, askLimits, contextMenu, pick, type Item, open, save as saveDialog } from "./dialogs";
import { formulaPreview, setPreamble } from "./formula";
import * as github from "./github";
import { figure, graphicxAt, imageStem, isImage, table } from "./insert";
import { locate, type Clicked } from "./locate";
import { checkLimits, limitsEdit, parseLimits } from "./limits";
import { noteLines } from "./note-lines";
import { inVerbatim, noteLine, notesIn } from "./notes";
import { outline } from "./outline";
import type { Spot } from "./pdf";
import type { LspDiagnostic } from "./lsp";
import { isInside, magicRoot, resolveFrom, slashes } from "./paths";
import { local, missing, onWindows } from "./platform";
import { isBrowserKey, isShortcut } from "./shortcuts";
import { emitPlugin, pluginSnippets, runPluginCommand, startPlugins } from "./plugins";
import { doisOf, guessTitle, isAbout } from "./paper";
import { fromCrossref, fromOpenAlex, fromZotero, merge, type Paper } from "./search";
import * as refs from "./refs";
import { addChange, parseReviews, pointsIn, quotable, responseTex } from "./respond";
import { openSettings, settings, store, stored } from "./settings";
import "./split";
import { checkSpelling, nextMisspelled, spelling } from "./spell";
import { dark, light } from "./theme";
import { commands, showSide, startWorkbench, togglePanel } from "./workbench";

// "./templates/thesis.tex" -> text; File → New from Template opens it with the id "template-thesis".
const templates = import.meta.glob<string>("./templates/*.tex", { query: "?raw", import: "default", eager: true });

// Keys owned by the native menu (src-tauri/src/menu.rs). The editor must not bind them too,
// or one keypress would run the action twice. (Mod-Shift-l: selects matches with cursors we don't draw.)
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
const noPdfEl = document.querySelector<HTMLElement>("#no-pdf")!;
const sideEl = document.querySelector<HTMLElement>("#side")!;
const filesEl = document.querySelector<HTMLElement>("#files")!;
const outlineEl = document.querySelector<HTMLElement>("#outline")!;
const notesEl = document.querySelector<HTMLElement>("#notes")!;
const noFolderEl = document.querySelector<HTMLElement>("#no-folder")!;
const tabsEl = document.querySelector<HTMLElement>("#tabs")!;
const crumbsEl = document.querySelector<HTMLElement>("#crumbs")!;
const pdfNameEl = document.querySelector<HTMLElement>("#pdf-name")!;
const problemsEl = document.querySelector<HTMLElement>("#problems")!;
const countsEl = document.querySelector<HTMLElement>("#counts")!;
const cursorEl = document.querySelector<HTMLElement>("#cursor")!;
const languageEl = document.querySelector<HTMLElement>("#language")!;

// Follow macOS light/dark. Each new EditorState picks up the current theme.
const darkMode = matchMedia("(prefers-color-scheme: dark)");
const theme = new Compartment();
const editorTheme = () => theme.of(darkMode.matches ? dark : light);

let project: { dir: string; files: string[] } | null = null; // open folder (⌘⇧O)
let path: string | null = null; // file in the editor
let root: string | null = null; // main document that gets built (may differ when editing an \input file)
let pdfPath: string | null = null;
let allProblems: Problem[] = []; // from the last build, in every file
let tabs: string[] = []; // open files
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
  noteLines(() => void addNote()), // before spelling: both answer a right-click
  spelling,
  formulaPreview,
  EditorView.domEventHandlers({
    paste: (e) => pasteSpecial(e),
    // At the end of a wrapped line, CodeMirror's next redraw moves the caret back into the text,
    // and the dialog or search box that took the focus then ignores typing. Unset the line side
    // first (not during the event: a panel can take the focus in the middle of an update).
    blur: (_, v) => queueMicrotask(() => {
      const { head, empty, assoc } = v.state.selection.main;
      if (empty && assoc) v.dispatch({ selection: { anchor: head } });
    }),
  }),
  EditorView.updateListener.of((u) => {
    if (u.docChanged || u.selectionSet) (soon(), showCursor());
    if (!u.docChanged) return;
    dirty = true;
    render();
    clearTimeout(timer);
    if (settings.autosave) timer = setTimeout(save, AUTOSAVE_MS);
  }),
];

const view = new EditorView({
  parent: document.querySelector("#editor")!,
  state: EditorState.create({ extensions: [extensions, editorTheme()] }),
});
darkMode.addEventListener("change", () => view.dispatch({ effects: theme.reconfigure(darkMode.matches ? dark : light) }));

const baseName = (p: string) => p.split("/").pop()!;
const dirName = (p: string) => p.slice(0, p.lastIndexOf("/"));
const extOf = (p: string) => (isImage(p) || /\.(pdf|eps)$/i.test(p) ? "image" : p.split(".").pop()!.toLowerCase());
function showCursor() {
  const { head } = view.state.selection.main;
  const line = view.state.doc.lineAt(head);
  cursorEl.textContent = `Ln ${line.number}, Col ${head - line.from + 1}`;
}
const currentLine = () => view.state.doc.lineAt(view.state.selection.main.head).number;

let idleTimer: number | undefined;
/** Work that can wait until typing pauses. */
function soon() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    void syncDraft();
    rememberSession();
    checkSpelling(view, !path || path.endsWith(".tex")).catch((e) => console.warn("spelling:", e));
    refreshOutline().catch((e) => console.warn("outline:", e));
  }, 400);
}

let booting = true; // the last session is being restored: don't overwrite what it is restored from
let drafted = false; // a draft file exists
let drafting: Promise<unknown> = Promise.resolve();
/** Keep a copy of text that no save covers (untitled, autosave off, failed save) in case Midad dies. */
function syncDraft() {
  if (booting) return drafting;
  const text = view.state.doc.toString();
  const keep = dirty && (path ? !settings.autosave || !!error : !!text);
  if (!keep && !drafted) return drafting;
  drafted = keep;
  const draft = keep ? JSON.stringify({ path, text, stamp }) : null;
  return (drafting = drafting.then(() => invoke("write_draft", { draft })).catch((e) => console.warn("draft:", e)));
}

function rememberSession() {
  if (!booting) store("session", { project: project?.dir ?? null, path, line: currentLine() });
}

let recent = stored<string[]>("recent", []);
function setRecent(paths: string[]) {
  recent = paths.slice(0, 10);
  store("recent", recent);
  invoke("set_recent", { paths: recent }).catch((e) => console.warn("recent:", e));
}
const addRecent = (p: string) => recent[0] !== p && setRecent([p, ...recent.filter((r) => r !== p)]);

let drawn = ""; // what the tabs and the path above the editor show
function renderTabs() {
  const now = JSON.stringify([tabs, path, dirty, project?.dir]);
  if (now === drawn) return;
  drawn = now;
  tabsEl.replaceChildren(...[...tabs, ...(path ? [] : [null])].map((p) => {
    const tab = document.createElement("div");
    const name = document.createElement("button");
    const close = document.createElement("button");
    tab.className = "tab";
    tab.classList.toggle("active", p === path);
    tab.classList.toggle("dirty", p === path && dirty);
    name.textContent = p ? baseName(p) : "Untitled";
    name.title = p ?? "Not saved yet";
    name.dataset.ext = p ? extOf(p) : "tex";
    if (p === path) name.ariaCurrent = "true";
    name.onclick = () => p && p !== path && openTab(p);
    close.className = "close";
    close.textContent = "×";
    close.ariaLabel = `Close ${name.textContent}`;
    close.onclick = () => closeTab(p);
    tab.onauxclick = (e) => e.button === 1 && closeTab(p);
    tab.append(name, close);
    return tab;
  }));
  tabsEl.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const inside = path && project && isInside(path, project.dir);
  const parts = !path ? ["Untitled"] : inside ? [baseName(project!.dir), ...path.slice(project!.dir.length + 1).split("/")] : path.split("/").slice(-2);
  crumbsEl.title = path ?? "Untitled";
  crumbsEl.replaceChildren(...parts.map((part) => Object.assign(document.createElement("span"), { textContent: part })));
  languageEl.textContent = !path || path.endsWith(".tex") ? "LaTeX" : path.endsWith(".bib") ? "BibTeX" : "LaTeX Style";
}

async function openTab(p: string) {
  const was = root;
  await openPath(p, undefined, false);
  if (root !== was) build();
}

async function closeTab(p: string | null) {
  if (p === path) {
    const i = p ? tabs.indexOf(p) : tabs.length;
    const next = tabs[i + 1] ?? tabs[i - 1];
    if (next) await openTab(next);
    else await newFile("", !!project);
    if (p && path === p) return; // the user kept it
  }
  tabs = tabs.filter((t) => t !== p);
  render();
}

function render() {
  const name = path ? baseName(path) : "Untitled";
  renderTabs();
  showCursor();
  pdfNameEl.textContent = root ? baseName(root).replace(/\.\w+$/, ".pdf") : "PDF";
  document.title = `${dirty ? "● " : ""}${name} — Midad`;
  const builds = path && root && root !== path ? `builds ${baseName(root)}` : "";
  statusEl.textContent = error ||
    [path ? "" : local("⌘S to choose where to save"), builds, buildMsg, ...pluginStatus.values(), notice].filter(Boolean).join("  ·  ");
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
    soon(); // updates the draft
    render();
  }
}

/** Resolves to true once the text is safely on disk (or nothing needed saving). */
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
    soon();
    render();
    return false;
  })().finally(() => (conflict = null)));
}

/** Call before replacing or closing the document. False: keep it, its text isn't safe yet. */
async function leave(): Promise<boolean> {
  keepEditing = false;
  if (path && dirty && !settings.autosave) {
    const choice = await message(`Save your changes to “${baseName(path)}”?`,
      { title: "Unsaved changes", kind: "warning", buttons: { yes: "Save", no: "Don't Save", cancel: "Cancel" } });
    if (choice === "Don't Save") return !(dirty = false);
    if (choice !== "Save") return false;
  }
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
  view.dispatch({ effects: theme.reconfigure(darkMode.matches ? dark : light) }); // may have changed since
  path = p;
  dirty = false;
  error = "";
  lspDiags = [];
  soon();
}

/** Nothing of the paper that was open before may stay beside another one. */
function clearPreview() {
  if (pdfPath) void import("./pdf").then((pdf) => { if (!pdfPath) return pdf.clearPdf(); });
  pdfPath = null;
  noPdfEl.hidden = false;
  buildMsg = "";
  allProblems = [];
  logEl.textContent = "";
}

/** File → New: an untitled document (⌘S asks where to save it), outside any project unless `inProject`. */
async function newFile(text = "", inProject = false) {
  if (!(await leave())) return;
  opening++; // a file still loading must not replace this one
  if (!inProject) {
    project = root = null;
    tabs = [];
    noFolderEl.hidden = false;
    filesEl.replaceChildren();
  }
  if (!root) clearPreview();
  show(null, EditorState.create({ doc: text, extensions: [extensions, editorTheme()] }));
  dirty = !!text;
  crlf = false;
  stamp = null;
  render();
  view.focus();
  emit("open", { text });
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

/** `file` (from the last session) is opened instead of the main document if it still exists. */
async function openProject(dir: string, file?: string | null, line?: number) {
  if (!(await leave())) return;
  dir = dir.replace(/(.)\/+$/, "$1"); // Finder hands over folders as "paper/"; "paper//main.tex" confuses texlab
  try {
    const p = await invoke<Listing>("open_project", { dir });
    if (project?.dir !== dir) (clearPreview(), (tabs = []));
    project = { dir, files: p.files };
    noFolderEl.hidden = true;
    showSide(true);
    renderTree();
    addRecent(dir);
    root = p.root && `${dir}/${p.root}`; // never keep building the previous project
    const known = file && isInside(file, dir) && p.files.includes(file.slice(dir.length + 1));
    if (known) await openPath(file, line);
    else if (root) await openPath(root);
    else await newFile("", true);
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
  if (!p || project?.dir !== dir || p.files.join("\n") === project.files.join("\n")) return;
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
  const add = (node: Node, parent: HTMLElement, folder = "") => {
    for (const [name, v] of Object.entries(node)) {
      if (typeof v === "string") {
        const b = document.createElement("button");
        b.textContent = name;
        b.dataset.path = v;
        b.title = v;
        b.dataset.ext = extOf(v);
        parent.append(b);
      } else {
        const d = document.createElement("details");
        const s = document.createElement("summary");
        d.open = true;
        s.textContent = name.slice(0, -1);
        s.dataset.path = folder + name.slice(0, -1);
        d.append(s);
        add(v, d, folder + name);
        parent.append(d);
      }
    }
  };
  const title = document.createElement("h2");
  title.textContent = baseName(project.dir);
  const plus = document.createElement("button");
  plus.textContent = "+";
  plus.title = "New file…";
  plus.ariaLabel = "New file";
  plus.onclick = () => createFile("");
  title.append(plus);
  filesEl.replaceChildren(title);
  add(tree, filesEl);
}

filesEl.addEventListener("click", (e) => {
  const rel = (e.target as HTMLElement).closest("button")?.dataset.path;
  if (rel) openFromProject(rel);
});

function openFromProject(rel: string, line?: number) {
  if (!project) return;
  const p = `${project.dir}/${rel}`;
  if (/\.(png|jpe?g|gif|svg|eps|pdf)$/i.test(rel)) previewImage(p).catch((e) => flash(`Can't show ${rel}: ${e}`));
  else if (line && p === path) (goToLine(line), view.focus());
  else openPath(p, line, !line);
}

filesEl.addEventListener("contextmenu", (e) => {
  if (!project) return;
  e.preventDefault();
  const target = e.target as HTMLElement;
  const rel = target.closest<HTMLElement>("[data-path]")?.dataset.path;
  const folder = target.closest("summary") ? `${rel}/` : rel?.includes("/") ? `${dirName(rel)}/` : "";
  const items: Item[] = [{ text: "New File…", action: () => createFile(folder) }];
  if (rel) {
    items.push(
      { text: "Rename…", action: () => renameItem(rel) },
      { text: "Move to Trash", action: () => trashItem(rel) },
      { text: "Show in Finder", action: () => invoke("show_pdf", { path: `${project!.dir}/${rel}`, reveal: true }) },
    );
  }
  void contextMenu(items);
});

/** Figures open in a dialog; Escape or a click closes it. */
async function previewImage(p: string) {
  if (/\.eps$/i.test(p)) return flash("EPS images can't be previewed. Convert them to PDF or PNG");
  const data = await invoke<ArrayBuffer>("read_bytes", { path: p });
  const dialog = document.createElement("dialog");
  dialog.className = "image";
  const title = document.createElement("h3");
  title.textContent = baseName(p);
  let url = "";
  if (/\.pdf$/i.test(p)) {
    const canvas = document.createElement("canvas");
    await (await import("./pdf")).drawPage(data, canvas);
    dialog.append(title, canvas);
  } else {
    url = URL.createObjectURL(new Blob([data], { type: /\.svg$/i.test(p) ? "image/svg+xml" : "" }));
    const img = document.createElement("img");
    img.alt = baseName(p);
    img.src = url;
    await img.decode();
    dialog.append(title, img);
  }
  dialog.onclick = () => dialog.close();
  dialog.onclose = () => (dialog.remove(), URL.revokeObjectURL(url));
  document.body.append(dialog);
  dialog.showModal();
}

/** A name typed by the user, as a path inside the project; null (with a message) if it can't be used. */
function checkName(name: string): string | null {
  const ok = !name.split("/").some((part) => !part || part.startsWith(".")) && !/[\\:]/.test(name);
  if (!ok) flash("That name can't be used. Names can't start with a dot or contain \\ or :");
  return ok ? name : null;
}

async function createFile(folder: string) {
  if (!project) return;
  const { dir } = project;
  const typed = await ask("New File", "Name (use / to put it in a folder)", `${folder}untitled.tex`, "Create");
  const name = typed && checkName(typed);
  if (!name) return;
  const target = `${dir}/${/\.\w+$/.test(name) ? name : `${name}.tex`}`;
  try {
    await invoke("create_file", { path: target });
    await refreshTree();
    await openPath(target);
  } catch (e) {
    flash(`Can't create ${name}: ${e}`);
  }
}

/** Drop everything remembered about a file or folder that moved or went away. */
async function forget(from: string, files: string[]) {
  const gone = (p: string) => p === from || isInside(p, from);
  for (const p of states.keys()) if (gone(p)) states.delete(p);
  const { changedOnDisk } = await import("./lsp");
  for (const p of files) if (gone(p) && p !== path && /\.(tex|bib)$/.test(p)) changedOnDisk(p, "");
}

async function renameItem(rel: string) {
  if (!project) return;
  const { dir } = project;
  const files = project.files.map((f) => `${dir}/${f}`);
  const typed = await ask("Rename", "New name", baseName(rel), "Rename");
  if (!typed || typed === baseName(rel) || !checkName(typed)) return;
  if (typed.includes("/")) return flash("A name can't contain /");
  const ext = files.includes(`${dir}/${rel}`) && !/\.\w+$/.test(typed) ? rel.match(/\.\w+$/)?.[0] ?? "" : "";
  const from = `${dir}/${rel}`;
  const to = `${dirName(from)}/${typed}${ext}`;
  const moved = (p: string) => (p === from ? to : isInside(p, from) ? to + p.slice(from.length) : p);
  const open = path && moved(path) !== path ? path : null;
  if (open && !(await save())) return; // its text must be on disk before the file moves
  await writing;
  try {
    await invoke("rename_path", { from, to });
  } catch (e) {
    return flash(`Can't rename ${rel}: ${e}`);
  }
  if (root) root = moved(root);
  tabs = tabs.map(moved);
  if (open) {
    const line = currentLine();
    path = moved(open); // text typed since then goes to the new name
    await openPath(path, line);
  }
  await forget(from, files);
  await refreshTree();
  flash(/\.(tex|bib)$/.test(rel) || !ext ? "Renamed. Check the \\input, \\includegraphics and \\bibliography commands that used the old name" : "Renamed");
}

async function trashItem(rel: string) {
  if (!project) return;
  const { dir } = project;
  const files = project.files.map((f) => `${dir}/${f}`);
  const from = `${dir}/${rel}`;
  const move = local("Move to Trash");
  const choice = await message(local(`Move “${rel}” to the Trash?`), { title: move, kind: "warning", buttons: { ok: move, cancel: "Cancel" } });
  if (choice !== move) return;
  const gone = (p: string | null) => p === from || (!!p && isInside(p, from));
  if (gone(path)) clearTimeout(timer); // an autosave would bring the file back
  await writing;
  try {
    if (gone(path) && dirty && !(await save())) return; // the Trash gets the latest text
    await invoke("trash", { path: from });
  } catch (e) {
    return flash(`Can't delete ${rel}: ${e}`);
  }
  if (gone(root)) root = null;
  tabs = tabs.filter((t) => !gone(t));
  if (gone(path)) {
    dirty = false;
    path = null;
    if (root) await openPath(root);
    else await newFile("", true);
  }
  await forget(from, files);
  await refreshTree();
}

/** A file's text, as in the editor if it's open there; null if it can't be read. */
const readText = async (p: string) =>
  p === path ? view.state.doc.toString() : (await invoke<{ text: string | null } | null>("read_file", { path: p }).catch(() => null))?.text ?? null;

let outlined = ""; // what the sidebar shows
let outlining = 0;
/** Sections of the main document, below the files. */
async function refreshOutline() {
  const rootText = root?.endsWith(".tex") ? await readText(root) : null;
  setPreamble(rootText ?? "");
  if (sideEl.hidden) return;
  const mine = ++outlining;
  const main = path && root?.endsWith(".tex") ? root : path; // an untitled document has only itself
  const notes: { text: string; detail: string; file: string; line: number }[] = [];
  const read = (from: typeof readText) => async (file: string) => {
    const text = await from(file);
    for (const n of notesIn(text ?? "")) notes.push({ text: `${n.who}: ${n.text}`, detail: n.date, file, line: n.line });
    return text;
  };
  const items = main?.endsWith(".tex") ? await outline(main, read(readText)) : await outline("", read(async (p) => (p ? null : view.state.doc.toString())));
  const now = JSON.stringify([items, notes]);
  if (mine !== outlining || now === outlined) return;
  outlined = now;
  const title = document.createElement("h2");
  title.textContent = "Outline";
  const notesTitle = document.createElement("h2");
  notesTitle.textContent = `Notes (${notes.length})`;
  notesEl.replaceChildren(...(notes.length ? [notesTitle] : []), ...notes.map((n) => {
    const b = document.createElement("button");
    b.textContent = n.text;
    b.title = `${n.text}\n${n.detail}`;
    b.dir = "auto";
    b.onclick = () => (!n.file || n.file === path ? goToLine(n.line) : openPath(n.file, n.line, false));
    return b;
  }));
  outlineEl.replaceChildren(...(items.length ? [title] : []), ...items.map((h) => {
    const b = document.createElement("button");
    b.textContent = b.title = h.title;
    b.dir = "auto";
    b.style.setProperty("--level", String(h.level));
    b.onclick = () => (!h.file || h.file === path ? goToLine(h.line) : openPath(h.file, h.line, false));
    return b;
  }));
}

/** Insert a snippet at the cursor, on lines of its own. */
function insertBlock(template: string) {
  const { from, to } = view.state.selection.main;
  const [first, last] = [view.state.doc.lineAt(from), view.state.doc.lineAt(to)];
  const before = view.state.sliceDoc(first.from, from).trim() ? "\n" : "";
  const after = view.state.sliceDoc(to, last.to).trim() ? "\n" : "";
  snippet(before + template + after)(view, null, from, to);
  view.focus();
}

/** Spreadsheet cells become a table, images become figures. False: paste as usual. */
function pasteSpecial(e: ClipboardEvent): boolean {
  const data = e.clipboardData;
  if (!data || (path && !path.endsWith(".tex"))) return false;
  const text = data.getData("text/plain");
  // Tabs alone could be indented code; a spreadsheet also offers its cells as an HTML table.
  const cells = /<table/i.test(data.getData("text/html")) && text.includes("\t") ? table(text) : null;
  if (cells) {
    e.preventDefault();
    insertBlock(cells);
    flash("Pasted as a table. Press Tab to go from the caption to the label");
    return true;
  }
  const files = [...data.files];
  const images = files.filter((f) => f.type.startsWith("image/") && f.type !== "image/svg+xml");
  if (!images.length || (text.trim() && !files.some((f) => text.includes(f.name)))) return false; // text with a picture of itself
  e.preventDefault();
  void addFigures(async () => {
    const out = [];
    for (const f of images) {
      const from = await invoke<string>("paste_image", new Uint8Array(await f.arrayBuffer()), { headers: { ext: f.type.slice(6) } });
      // A screenshot arrives as "image.png".
      out.push({ from, stem: /^image\.\w+$/i.test(f.name) ? "figure" : imageStem(f.name) });
    }
    return out;
  });
  return true;
}

/** Copy images to figures/ beside the main document and insert a figure for each. */
async function addFigures(images: () => Promise<{ from: string; stem: string }[]>) {
  const here = path;
  if (!here || !root) return flash("Save the document first, so Midad knows where the images belong");
  if (!here.endsWith(".tex")) return flash("Open the .tex file the figure belongs in first");
  const dir = dirName(root); // TeX looks for images from the main document's folder
  try {
    for (const { from, stem } of await images()) {
      const file = isInside(from, dir) && /\.(png|jpe?g|pdf)$/i.test(from) ? from.slice(dir.length + 1)
        : `figures/${await invoke<string>("add_image", { from, dir: `${dir}/figures`, stem })}`;
      if (path !== here) return flash(`Saved ${file}, but another document is open now`);
      const at = here === root ? graphicxAt(view.state.doc.toString()) : null;
      if (at !== null) view.dispatch({ changes: { from: at, insert: "\n\\usepackage{graphicx}" } });
      insertBlock(figure(file));
      const missing = here !== root && graphicxAt((await readText(root!)) ?? "") !== null;
      flash(missing ? `Added ${file}. Put \\usepackage{graphicx} in ${baseName(root!)} to show it` : `Added ${file}. Press Tab to go from the caption to the label`);
    }
  } catch (e) {
    flash(`Couldn't add the image: ${e}`);
  }
  await refreshTree();
}

/** Papers by title or author, in Zotero and online, for the user to choose from. */
async function findPaper(query: string): Promise<Paper | null> {
  flash("Searching…");
  const [zotero, a, b] = await Promise.allSettled([
    invoke<string | null>("search_zotero", { query }).then((json) => (json ? fromZotero(json) : [])), // null: not running
    invoke<string>("search_papers", { query, crossref: false }).then(fromOpenAlex),
    invoke<string>("search_papers", { query, crossref: true }).then(fromCrossref),
  ]);
  const papers = (r: PromiseSettledResult<Paper[]>) => (r.status === "fulfilled" ? r.value : []);
  const found = merge(papers(a), papers(b), papers(zotero));
  if (!found.length && a.status === "rejected" && b.status === "rejected") throw a.reason;
  if (!found.length) {
    flash("No paper found. Try fewer words, or its DOI");
    return null;
  }
  const blocked = zotero.status === "rejected" && zotero.reason === "blocked"
    ? [{ text: "Zotero is open, but Midad can't search it", detail: "In Zotero, open Settings → Advanced and turn on “Allow other applications on this computer to communicate with Zotero”" }] : [];
  const i = await pick("Which paper?", [...found.map((p) => ({ text: p.title, detail: p.detail })), ...blocked]);
  return i === null ? null : found[i] ?? null;
}

/** Edit → Add Citation. `guess` is filled in for the user to check. */
async function addCitation(guess = "") {
  if (!path || !root) return flash("Save the document first, so Midad knows where the .bib file belongs");
  const typed = await ask("Add Citation", "Title, author or DOI", guess, "Find");
  if (!typed) return;
  const here = path;
  try {
    const doi = cleanDoi(typed);
    const paper = doi ? { doi, bibtex: "" } : await findPaper(typed);
    if (!paper) return;
    if (!paper.bibtex) flash("Looking up the DOI…");
    await cite(paper.bibtex || (await invoke<string>("fetch_bibtex", { doi: paper.doi })), paper.doi, here);
  } catch (e) {
    flash(`Couldn't add the citation: ${e instanceof Error ? e.message : e}`);
  }
}

/** Cite the paper in a PDF file: by its DOI, or by its title if there's none to be sure of. */
async function citePdf(file: string) {
  if (!path || !root) return flash("Save the document first, so Midad knows where the .bib file belongs");
  const here = path;
  flash(`Reading ${baseName(file)}…`);
  let guess = "";
  try {
    const page = await (await import("./pdf")).readFirstPage(await invoke<ArrayBuffer>("read_bytes", { path: file }));
    guess = guessTitle(page);
    for (const doi of doisOf(page)) {
      const entry = await invoke<string>("fetch_bibtex", { doi }).catch(() => "");
      if (isAbout(entry, page)) return await cite(entry, doi, here);
    }
  } catch (e) {
    console.warn("pdf:", e); // damaged or locked: the user can still type the title
  }
  await addCitation(guess || baseName(file).replace(/\.pdf$/i, "").replace(/[_-]+/g, " "));
}

/** Dropped files: images become figures, papers get cited, projects open. */
async function dropped(paths: string[]) {
  const pdfs = paths.filter((p) => /\.pdf$/i.test(p) && !(project && isInside(p, project.dir))); // the project's own are figures
  const images = paths.filter((p) => isImage(p) && !pdfs.includes(p)); // they go where the cursor is
  if (!pdfs.length && !images.length) return openAny(paths[0]);
  if (pdfs.length) {
    const many = pdfs.length > 1;
    const choice = path?.endsWith(".bib") ? "Cite" : await message(many ? `Cite these ${pdfs.length} papers, or insert them as figures?` : `Cite the paper “${baseName(pdfs[0])}”, or insert it as a figure?`,
      { title: "PDF dropped", buttons: { yes: "Cite", no: "Insert as Figure", cancel: "Cancel" } });
    if (choice === "Cite") for (const p of pdfs) await citePdf(p);
    else if (choice === "Insert as Figure") images.push(...pdfs);
  }
  if (images.length) await addFigures(async () => images.map((from) => ({ from, stem: imageStem(from) })));
}

/** Put a BibTeX entry in the .bib file and \cite it in the open file, if that's still `here`. Throws. */
async function cite(entry: string, doi: string, here: string) {
  if (!root) return;
  const doc = view.state.doc.toString();
  if (path === here && here.endsWith(".bib")) {
    const { text, key, added } = addEntry(doc, entry, doi);
    const from = doc.trimEnd().length;
    if (added) view.dispatch({ changes: { from, to: doc.length, insert: text.slice(from) }, scrollIntoView: true });
    return flash(added ? `Added ${key}` : `${key} is already in this file`);
  }
  type Source = { text: string | null; stamp: string };
  const readFile = (p: string) => invoke<Source>("read_file", { path: p }).catch(() => null);
  const named = bibFiles(root, root === path ? doc : (await readFile(root))?.text ?? "");
  const inProject = project?.files.filter((f) => f.endsWith(".bib")).map((f) => `${project!.dir}/${f}`) ?? [];
  const choices = [...named, ...(named.length || inProject.length !== 1 ? [] : inProject)];
  let bib = choices[0] ?? `${dirName(root)}/refs.bib`;
  let old: Source | null = null;
  for (const c of choices) if ((old = await readFile(c))) { bib = c; break; }
  old ??= await readFile(bib);
  if (old?.text === null) throw new Error(`${baseName(bib)} isn't UTF-8. Open and edit it once, so Midad converts it`);
  const { text, key, added } = addEntry(old?.text ?? "", entry, doi);
  if (added) {
    await invoke("write_file", { path: bib, contents: text, expected: old?.stamp ?? null });
    (await import("./lsp")).changedOnDisk(bib, text);
    await refreshTree();
  }
  if (path !== here) return flash(`Added ${key} to ${baseName(bib)}`);
  const { from, to } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  const before = view.state.sliceDoc(line.from, from);
  const inCite = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\])*\{[^{}]*$/.test(before); // add to the \cite the cursor is in
  const insert = !inCite ? `\\cite{${key}}` : (/[{,]\s*$/.test(before) ? "" : ",") + key + (/^\s*[},]/.test(view.state.sliceDoc(to, line.to)) ? "" : ",");
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input" });
  view.focus();
  flash(`${added ? "Added" : "Already had"} ${key} in ${baseName(bib)}` +
    (named.length ? "" : `. To print the references, put \\bibliographystyle{plain}\\bibliography{${baseName(bib).replace(/\.bib$/, "")}} before \\end{document}`));
}

type Export = { ok: boolean; pdf?: string; log: string; files: string[]; outside: string[] };

async function bibsOf(main: string, tex: Source[]): Promise<Source[]> {
  const bibs: Source[] = [];
  for (const file of new Set(tex.flatMap((s) => bibFiles(main, s.text)))) {
    const text = await readText(file);
    if (text !== null) bibs.push({ file, text });
  }
  return bibs;
}

/** Everything to fix before submitting, plus the files the paper uses (staged for the export). */
async function inspect(main: string): Promise<{ files: string[]; issues: Issue[] }> {
  const r = await invoke<Export>("prepare_export", { path: main, project: project?.dir ?? null, ...engine() });
  const tex: Source[] = [];
  await outline(main, async (file) => { // reads every \input file, in order
    const text = await readText(file);
    if (text !== null) tex.push({ file, text });
    return text;
  });
  const bibs = await bibsOf(main, tex);
  const limits = parseLimits(tex[0]?.text ?? "");
  const pages = limits.pages && r.ok && r.pdf ? await (await import("./pdf")).countPages(await invoke<ArrayBuffer>("read_bytes", { path: r.pdf })) : null;
  const issues = [
    ...(r.ok ? [] : [{ text: "The paper doesn't build" }]),
    ...parseLog(r.log).filter((p) => p.severity === "error").map((p) => ({ text: `${p.message} ${p.token ?? ""}`.trim(), file: resolveFrom(main, p.file), line: p.line })),
    ...[...new Set(undefinedKeys(r.log).map((u) => `Undefined: \\${u.kind}{${u.key}}`))].map((text) => ({ text })),
    ...r.outside.map((f) => ({ text: `Not included, because it is outside the project folder: ${f}` })),
    ...checkLimits(limits, tex, pages),
    ...checkPaper(tex, bibs),
  ];
  return { files: r.files, issues };
}
const where = (i: Issue) => (i.file ? `${baseName(i.file)}:${i.line}` : "");

/** Review → Check Paper. */
async function checkNow() {
  if (!root?.endsWith(".tex")) return flash("Open the paper you want to check first");
  if (!(await save(true))) return;
  flash("Checking the paper…");
  try {
    await showIssues("Before you submit", (await inspect(root)).issues);
  } catch (e) {
    flash(`Couldn't check the paper: ${e}`);
  }
}

/** A list of problems; choosing one goes there. */
async function showIssues(title: string, issues: Issue[]) {
  if (!issues.length) return flash("No problems found");
  flash(`${issues.length} thing${issues.length > 1 ? "s" : ""} to check`);
  const i = await pick(title, issues.map((p) => ({ text: p.text, detail: where(p) })), "Done");
  const { file, line } = i === null ? {} as Issue : issues[i];
  if (file) await (file === path ? goToLine(line!) : openPath(file, line, false));
}

const MAX_LOOKUPS = 60; // title searches per check; Crossref is a free public service
let checkingRefs = false;
/** Review → Check References Online: retractions, published preprints, missing DOIs, duplicates. */
async function checkRefs() {
  if (checkingRefs) return flash("Still checking the references…");
  if (!root?.endsWith(".tex")) return flash("Open the paper first");
  const main = root;
  checkingRefs = true;
  const show = (text: string) => (pluginStatus.set("refs", text), render());
  try {
    const tex: Source[] = [];
    await outline(main, async (file) => {
      const text = await readText(file);
      if (text !== null) tex.push({ file, text });
      return text;
    });
    const cited = citedIn(tex.map((s) => codeOf(s.text)).join("\n"));
    const all = (await bibsOf(main, tex)).flatMap(refs.entriesOf).filter((e) => cited.has(e.key) || cited.has("*"));
    if (!all.length) return flash("The paper cites nothing from a .bib file yet");
    show(`Checking ${all.length} reference${all.length > 1 ? "s" : ""} online…`);
    const issues = refs.duplicates(all);
    const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
    for (const some of chunks(all.filter((e) => e.doi && !e.doi.includes(",")), 40)) { // Crossref separates DOIs with commas
      const found = new Map(refs.works(await invoke<string>("lookup_dois", { dois: some.map((e) => e.doi) })).map((w) => [w.DOI.toLowerCase(), w]));
      for (const e of some) {
        const w = found.get(e.doi.toLowerCase());
        if (w) issues.push(...refs.judge(e, w));
      }
    }
    const preprints = all.filter((e) => e.arxiv && !e.doi);
    const settled = new Set<refs.Entry>();
    for (const some of chunks(preprints, 50)) {
      const found = refs.arxivDois(await invoke<string>("lookup_arxiv", { ids: some.map((e) => e.arxiv) }));
      for (const e of some) {
        const doi = found.get(e.arxiv);
        if (doi) (issues.push(refs.published(e, doi)), settled.add(e));
      }
    }
    const unknown = all.filter((e) => refs.wantsDoi(e) && !settled.has(e));
    for (const some of chunks(unknown.slice(0, MAX_LOOKUPS), 3)) {
      await Promise.all(some.map(async (e) => {
        const w = refs.sameWork(e, refs.works(await invoke<string>("search_papers", { query: `${e.title} ${e.author.split(/\s+and\s+/)[0]}`, crossref: true })));
        if (w) issues.push(e.arxiv ? refs.published(e, w.DOI, w["container-title"]?.[0]) : refs.noDoi(e, w.DOI));
      }));
    }
    if (unknown.length > MAX_LOOKUPS) issues.push({ text: `${unknown.length - MAX_LOOKUPS} more references have no DOI and weren't looked up. Add DOIs, then check again` });
    pluginStatus.delete("refs");
    await showIssues("References to check", issues);
  } catch (e) {
    flash(`Couldn't check the references: ${e}`);
  } finally {
    checkingRefs = false;
    pluginStatus.delete("refs");
    render();
  }
}

/** Review → Add Note: a comment line above the cursor's line, for co-authors. */
async function addNote() {
  const here = path;
  if (here && !here.endsWith(".tex")) return flash("Notes go in .tex files");
  if (inVerbatim(view.state.doc.toString(), view.state.selection.main.head)) return flash("A note here would be printed. Put it above the verbatim text");
  if (!settings.name) {
    const name = await ask("Add Note", "Your name, so co-authors know who wrote it", "", "Next");
    if (!name) return;
    settings.name = name;
    store("settings", settings);
  }
  const text = await ask("Add Note", "Only people who open the LaTeX see it, never the PDF", "", "Add");
  if (!text || path !== here) return;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const replying = notesIn(line.text).length > 0;
  const note = noteLine(settings.name, new Date().toLocaleDateString("sv"), text); // sv: 2026-12-24, in local time
  view.dispatch({ changes: replying ? { from: line.to, insert: `\n${note}` } : { from: line.from, insert: `${note}\n` }, userEvent: "input" });
  view.focus();
}

/** Review → Journal Limits. */
async function setLimits() {
  if (!root?.endsWith(".tex")) return flash("Open the paper first");
  if (path !== root) await openPath(root, undefined, false); // the limits are kept in the main document
  if (path !== root) return;
  const now = await askLimits(parseLimits(view.state.doc.toString()));
  if (!now || path !== root) return;
  view.dispatch({ changes: limitsEdit(view.state.doc.toString(), now), userEvent: "input" });
  flash("Saved. Check Paper now compares the paper with these limits");
}

/** Review → Respond to Reviewers: a letter with an answer to fill in for each comment. */
async function respond() {
  if (!root?.endsWith(".tex")) return flash("Open the paper first");
  const file = `${dirName(root)}/response.tex`;
  if (await invoke("read_file", { path: file }).catch(() => null)) return openPath(file);
  const text = await ask("Respond to Reviewers", "Paste the reviewers' comments", "", "Create Response", true);
  const points = parseReviews(text ?? "");
  if (!points.length) return;
  try {
    await invoke("create_file", { path: file }); // fails rather than replace a file
    await invoke("write_file", { path: file, contents: responseTex(points), expected: null });
    await refreshTree();
    await openPath(file);
    flash(`${points.length} comment${points.length > 1 ? "s" : ""} to answer. In the paper, select changed text and choose Review → Quote in Response`);
  } catch (e) {
    flash(`Couldn't create the response: ${e}`);
  }
}

/** Review → Quote in Response: put the selected text under the answer to a comment, with where it is. */
async function quoteInResponse() {
  if (!root?.endsWith(".tex") || !path) return flash("Open the paper first");
  const main = root, here = path;
  if (baseName(here) === "response.tex") return flash("Select the changed text in the paper, not in the response");
  const { from, to } = view.state.selection.main;
  if (from === to) return flash("Select the changed text first");
  const quote = quotable(view.state.sliceDoc(from, to));
  if (!quote) return flash("Select whole sentences: this cuts a command or formula in half");
  const line = view.state.doc.lineAt(from).number;
  const file = `${dirName(main)}/response.tex`;
  const read = () => invoke<{ text: string | null; stamp: string }>("read_file", { path: file }).catch(() => null);
  const points = pointsIn((await read())?.text ?? "");
  if (!points.length) return flash("Create the response first: Review → Respond to Reviewers");
  const i = await pick("Which comment does this answer?", points.map((p) => ({ text: p.text.slice(0, 160), detail: p.id })));
  if (i === null) return;
  try {
    // The heading may be in the file that includes this one, so mark the place and read the whole paper in order.
    const mark = "\u0001";
    const all = await outline(main, async (p) => {
      const text = await readText(p);
      return p !== here || text === null ? text : [...text.split("\n").slice(0, line - 1), `\\section{${mark}}`, ...text.split("\n").slice(line - 1)].join("\n");
    });
    const heading = all[all.findIndex((h) => h.title === mark) - 1];
    const spot = pdfPath ? await invoke<Spot | null>("synctex_view", { pdf: pdfPath, file: here, line }).catch(() => null) : null;
    const at = [heading && `“${heading.title}”`, spot && `page ${spot.page}`].filter(Boolean).join(", ") || "Changed text";
    const now = await read(); // it may have changed while choosing
    const text = now?.text ? addChange(now.text, points[i].id, quote, at) : null;
    if (!now || !text) return flash(`${points[i].id} isn't in response.tex any more`);
    await invoke("write_file", { path: file, contents: text, expected: now.stamp });
    flash(`Added to ${points[i].id} in response.tex`);
  } catch (e) {
    flash(`Couldn't add it to the response: ${e}`);
  }
}

let comparing = false;
/** Review → Show Changes for Reviewers: a PDF that marks what changed since an earlier version. */
async function showChanges() {
  if (comparing) return flash("Still comparing the last two versions…");
  if (!root?.endsWith(".tex")) return flash("Open the paper first");
  if (!(await save(true))) return;
  const main = root;
  comparing = true;
  try {
    if (!(await invoke<boolean>("latexdiff_ready"))) {
      const choice = await message("Midad needs latexdiff, the standard tool for marking changes in LaTeX papers. Download it now? It's 0.3 MB, and only needed once.",
        { title: "Set Up Change Marking", buttons: { ok: "Download", cancel: "Cancel" } });
      if (choice !== "Download") return;
      await invoke("latexdiff_install");
    }
    type Version = { id: string; time: number; author: string; subject: string };
    const versions = await invoke<Version[]>("paper_versions", { dir: project && isInside(main, project.dir) ? project.dir : dirName(main) });
    const n = versions.length && (await pick("Show changes since which version?", [
      ...versions.map((v) => ({ text: v.subject, detail: `${new Date(v.time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · ${v.author}` })),
      { text: "An older .tex file…" },
    ]));
    if (n === null) return;
    const version = versions[n]?.id ?? null;
    const old = version ? null : await open({ title: "Choose the older version of the main .tex file", filters: [{ name: "LaTeX", extensions: ["tex"] }] });
    if (!version && !old) return;
    const target = await saveDialog({ defaultPath: main.replace(/\.tex$/, "-changes.pdf"), filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!target) return;
    pluginStatus.set("changes", "Marking the changes…");
    render();
    const r = await invoke<{ ok: boolean; same: boolean; log: string }>("build_changes", { path: main, project: project?.dir ?? null, version, old, target, ...engine() });
    if (r.same) return flash("Nothing changed since that version");
    if (!r.ok) {
      logEl.textContent = r.log;
      return flash("The marked-up PDF couldn't be built. Click here for the log");
    }
    flash(`Saved ${baseName(target)}`);
    await invoke("show_pdf", { path: target, reveal: false });
  } catch (e) {
    await message(`${e}`, { title: "Show Changes", kind: "error" });
  } finally {
    comparing = false;
    pluginStatus.delete("changes");
    render();
  }
}

/** File → Export for Submission: a zip with only the files the paper uses. */
async function exportZip() {
  if (!root?.endsWith(".tex")) return flash("Open the paper you want to export first");
  if (!(await save(true))) return;
  const main = root;
  flash("Checking the paper…");
  try {
    const { files, issues } = await inspect(main);
    const list = issues.map((i) => [where(i), i.text].filter(Boolean).join(": "));
    if (list.length) {
      const more = list.length > 12 ? `\n…and ${list.length - 12} more` : "";
      const choice = await message(`${list.slice(0, 12).join("\n")}${more}`,
        { title: "Problems in this paper", kind: "warning", buttons: { ok: "Export Anyway", cancel: "Cancel" } });
      if (choice !== "Export Anyway") return flash("Export cancelled");
    }
    const name = project ? baseName(project.dir) : baseName(main).replace(/\.tex$/, "");
    const target = await saveDialog({ defaultPath: `${dirName(project?.dir ?? main)}/${name}-submission.zip`, filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (!target) return flash("Export cancelled");
    await invoke("finish_export", { target });
    flash(`Exported ${files.length} file${files.length === 1 ? "" : "s"} to ${baseName(target)}`);
    await invoke("show_pdf", { path: target, reveal: true });
  } catch (e) {
    flash(`Export failed: ${e}`);
  }
}

const exportName = (main: string, ext: string) =>
  `${dirName(project?.dir ?? main)}/${project ? baseName(project.dir) : baseName(main).replace(/\.tex$/, "")}.${ext}`;

/** File → Export as PDF: build the paper and save a copy of its PDF. */
async function exportPdf() {
  if (!root?.endsWith(".tex")) return flash("Open the paper you want to export first");
  if (!(await save(true))) return;
  const target = await saveDialog({ defaultPath: exportName(root, "pdf"), filters: [{ name: "PDF", extensions: ["pdf"] }] });
  if (!target) return;
  const pdf = await build(); // the one on screen may be older than the text
  if (!pdf) return flash("Not exported: the PDF couldn't be built");
  try {
    await invoke("copy_pdf", { from: pdf, to: target });
    flash(`Exported ${baseName(target)}`);
    await invoke("show_pdf", { path: target, reveal: true });
  } catch (e) {
    flash(`Export failed: ${e}`);
  }
}

let wording = false;
/** File → Export as Word: text, equations, tables, figures and references, in Word's own layout. */
async function exportWord() {
  if (wording) return flash("Still exporting to Word…");
  if (!root?.endsWith(".tex")) return flash("Open the paper you want to export first");
  if (!(await save(true))) return;
  const main = root;
  wording = true;
  const show = (text: string) => (pluginStatus.set("word", text), render());
  try {
    if (!(await invoke<boolean>("pandoc_ready"))) {
      const choice = await message("Midad needs Pandoc, a free document converter, to make Word files. Download it now? It's about 45 MB, and only needed once.",
        { title: "Set Up Word Export", buttons: { ok: "Download", cancel: "Cancel" } });
      if (choice !== "Download") return;
      show("Downloading Pandoc…");
      await invoke("pandoc_install");
    }
    const target = await saveDialog({ defaultPath: exportName(main, "docx"), filters: [{ name: "Word", extensions: ["docx"] }] });
    if (!target) return;
    show("Exporting to Word…");
    const notes = await invoke<string>("export_word", { path: main, project: project?.dir ?? null, target, ...engine() });
    if (notes) logEl.textContent = notes;
    flash(`Exported ${baseName(target)}${notes ? ", but some things couldn't be converted. Click here for the list" : ""}`);
    await invoke("show_pdf", { path: target, reveal: true });
  } catch (e) {
    await message(`${e}`, { title: "Export as Word", kind: "error" });
  } finally {
    wording = false;
    pluginStatus.delete("word");
    render();
  }
}

let githubBusy = false;
/** Run one GitHub menu command at a time; its result shows in the status bar, a failure in a dialog. */
async function onGithub(busy: string, run: (dir: string) => Promise<string | null>, needs: { project?: boolean; gh?: boolean } = {}) {
  if (githubBusy) return flash("Still working with GitHub…");
  if (needs.project !== false && !project) return flash("Open the paper's folder first (⌘⇧O): GitHub keeps whole folders");
  githubBusy = true;
  const show = (text: string) => (pluginStatus.set("github", text), render());
  try {
    if (needs.gh !== false && !(await invoke<boolean>("github_ready"))) {
      if (!(await github.confirmInstall())) return;
      show("Downloading the GitHub CLI…");
      await invoke("github_install");
    }
    show(busy);
    const text = await run(project?.dir ?? "");
    if (text) flash(text);
  } catch (e) {
    await message(`${e}`, { title: "GitHub", kind: "error" });
  } finally {
    githubBusy = false;
    pluginStatus.delete("github");
    render();
  }
}

/** What goes to GitHub is what's on disk, so save first; then show what came back. */
const uploading = (run: (dir: string) => Promise<string | null>) => async (dir: string) => {
  if (path && !(await save())) return error || "Not synced: the open file isn't saved";
  try {
    return await run(dir);
  } finally {
    if (project?.dir === dir) {
      await syncWithDisk();
      void build(); // another file of the paper may have changed
    }
  }
};

async function openFromGithub() {
  const dir = await github.clone();
  if (!dir) return null;
  await openProject(dir);
  return `Downloaded to ${dir}`;
}

// What "let this project run programs" is remembered for.
const trustKey = () => project?.dir ?? (root && dirName(root));
const engine = () => ({ texlive: settings.texlive, trusted: settings.texlive && settings.trusted.includes(trustKey() ?? "") });

const applyFontSize = () => {
  document.documentElement.style.setProperty("--editor-size", `${settings.fontSize}px`);
  view.requestMeasure();
};

async function showSettings() {
  const hasTexlive = await invoke<boolean>("has_texlive");
  let built = JSON.stringify(engine());
  openSettings(trustKey(), hasTexlive, () => {
    applyFontSize();
    if (settings.autosave && path && dirty) void save();
    soon();
    if (built === JSON.stringify(engine())) return;
    built = JSON.stringify(engine());
    void build();
  });
}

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
    if (!tabs.includes(p)) tabs.push(p);
    crlf = text.includes("\r\n");
    stamp = file.stamp;
    // Which document to build: "% !TEX root = ..." wins, then a file with \documentclass;
    // \input parts (and .bib files) keep building the current main document.
    const magic = magicRoot(p, text);
    const related = root && (isInside(p, root.slice(0, root.lastIndexOf("/"))) || (project && isInside(p, project.dir)));
    const built = root;
    if (magic) root = magic;
    else if (/^[^%\n]*\\documentclass/m.test(text)) root = p;
    else if (!related && p.endsWith(".tex")) root = p;
    if (root !== built) allProblems = []; // another paper's
    refreshDiagnostics(); // a remembered state still shows old ones
    if (!project || !isInside(p, project.dir)) addRecent(p);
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

/** Double-click or ⌘-click in the PDF: open the source file at that word or line. */
async function syncFromPdf(page: number, x: number, y: number, clicked?: Clicked) {
  if (!pdfPath) return;
  const hit = await invoke<{ file: string; line: number } | null>("synctex_edit", { pdf: pdfPath, page, x, y });
  if (!hit) return;
  if (hit.file === path) goToLine(hit.line);
  else await openPath(hit.file, hit.line, false);
  if (!clicked || path !== hit.file) return;
  const word = locate(view.state.doc.toString(), hit.line, clicked);
  if (word) view.dispatch({ selection: { anchor: word.from, head: word.to }, effects: EditorView.scrollIntoView(word.from, { y: "center" }) });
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
/** Resolves to the PDF's path, or null if there is no new one. */
async function build(): Promise<string | null> {
  const built = root;
  if (!built?.endsWith(".tex")) return null;
  buildMsg = "Building…";
  render();
  try {
    const b = await invoke<Build>("build", { path: built, ...engine() });
    if (root !== built) return null; // user switched documents mid-build
    logEl.textContent = b.log;
    const problems = parseLog(b.log);
    const missing = b.ok ? undefinedKeys(b.log) : [];
    allProblems = [...problems, ...missing.map(({ kind, key, line }) => ({ severity: "warning" as const, file: "", line, message: `Undefined \\${kind}`, token: key }))];
    refreshDiagnostics();
    const err = problems.find((p) => p.severity === "error");
    const warnings = problems.filter((p) => p.severity === "warning").length;
    const errors = problems.filter((p) => p.severity === "error").length;
    const where = err && `${err.file}:${err.line}: ${err.message} ${err.token ?? ""}`;
    if (b.ok) {
      const { showPdf, onSyncClick } = await import("./pdf"); // pdf.js loads on first build, not at startup
      const data = await invoke<ArrayBuffer>("read_bytes", { path: b.pdf });
      if (root !== built) return null;
      await showPdf(data);
      onSyncClick(syncFromPdf);
      pdfPath = b.pdf;
      if (root !== built) { // switched while the PDF was loading
        if (!root) clearPreview();
        return null;
      }
      noPdfEl.hidden = true;
      // TeX went on after its errors, so the PDF is there but may be wrong in those places.
      buildMsg = (err ? `Built with ${errors} error${errors > 1 ? "s" : ""}: ${where}` : `Built in ${(b.ms / 1000).toFixed(1)}s`) + (warnings ? ` · ${warnings} warning${warnings > 1 ? "s" : ""}` : "") +
        (missing.length ? ` · Undefined: ${[...new Set(missing.map((m) => `\\${m.kind}{${m.key}}`))].join(", ")}` : "");
    } else if (err) {
      buildMsg = `Error in ${where}`;
    } else {
      buildMsg = "Build failed: " + (explain(b.log) ?? b.log.split("\n").find((l) => /error/i.test(l)) ?? "see log");
    }
    emit("build", { ok: b.ok, ms: b.ms, pdf: b.pdf });
    render();
    return b.ok ? b.pdf : null;
  } catch (e) {
    if (e === "cancelled" || root !== built) return null; // a newer build or document owns the status now
    buildMsg = `Build failed: ${e}`;
  }
  render();
  return null;
}

/** The Build button and ⌘B. Every save builds; an untitled document asks where to go first. */
function buildNow() {
  if (!path || dirty) return save(true);
  return root?.endsWith(".tex") ? build() : flash("Open a .tex document to build a PDF");
}

function flash(text: string) {
  notice = local(text);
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
  new: () => newFile(),
  ...Object.fromEntries(Object.entries(templates).map(([file, text]) => [`template-${baseName(file).replace(".tex", "")}`, () => newFile(text)])),
  "clear-recent": () => setRecent([]),
  settings: showSettings,
  export: exportZip,
  "export-pdf": exportPdf,
  "export-word": exportWord,
  check: checkNow,
  changes: showChanges,
  "check-refs": checkRefs,
  note: addNote,
  limits: setLimits,
  respond,
  quote: quoteInResponse,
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
  build: buildNow,
  "add-doi": () => addCitation(),
  spelling: () => nextMisspelled(view) || flash("No misspelled words"),
  "other-language": () => (otherLanguage(view), view.focus()),
  "flip-line": () => flipLine(view),
  "sync-pdf": syncToPdf,
  log: () => togglePanel("log"),
  problems: () => togglePanel("problems"),
  palette: () => palette(">"),
  "go-to-file": () => palette(""),
  "next-problem": () => nextDiagnostic(view),
  "github-sync": () => onGithub("Syncing with GitHub…", uploading(github.sync)),
  "github-publish": () => onGithub("Publishing to GitHub…", uploading(github.publish)),
  "github-invite": () => onGithub("Inviting…", github.invite),
  "github-view": () => onGithub("Opening GitHub…", (dir) => invoke<null>("github_open", { dir }), { gh: false }),
  "github-clone": () => onGithub("Downloading from GitHub…", openFromGithub, { project: false }),
  "github-account": () => onGithub("Connecting to GitHub…", github.account, { project: false }),
  definition: lspCommand("jumpToDefinition"),
  references: lspCommand("findReferences"),
  rename: lspEdit("rename"),
  format: lspEdit("format"),
  sidebar: () => (showSide(), soon()),
  "find-pdf": async () => (pdfPath ? (await import("./pdf")).openFind() : flash("No PDF yet: build the document first (⌘B)")),
  preview: () => document.body.classList.toggle("no-preview"),
  "zoom-in": () => zoom(1.1),
  "zoom-out": () => zoom(1 / 1.1),
  "zoom-fit": () => zoom("fit"),
};
/** Menu shortcuts, and the plugins' once they have loaded: [menu item, key]. */
const shortcuts = commands.filter((c) => c.shortcut && !missing(c.id)).map((c) => [c.id, c.shortcut]);
const runMenu = (id: string) => void (document.querySelector("dialog[open]") || menuActions[id]?.()); // a dialog comes first
listen<string>("menu", (e) => runMenu(e.payload));
const palette = startWorkbench({
  run: runMenu,
  has: (id) => id in menuActions && id !== "palette" && !missing(id),
  files: () => project?.files ?? [],
  open: (f, line) => openFromProject(f, line),
  read: (f) => (project ? readText(`${project.dir}/${f}`) : Promise.resolve(null)),
});
listen<string>("recent", async ({ payload: p }) => {
  await openAny(p);
  if (/^Open/.test(error)) setRecent(recent.filter((r) => r !== p)); // it's gone
});

startPlugins({
  status: (id, text) => (text ? pluginStatus.set(id, text) : pluginStatus.delete(id), render()),
  notify: flash,
  command: runCommand,
  shortcut: (id, key) => shortcuts.push([id, key]),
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
  // For an undefined key TeX names no file: mark it only if the open file has that key on that line.
  const here = (p: Problem) => (p.file ? path && isFile(path, p.file) : p.line <= doc.lines && doc.line(p.line).text.includes(p.token!));
  const fromBuild: Diagnostic[] = allProblems.filter(here).map((p) => {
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
  renderProblems();
}

/** The Problems panel: the whole paper's, from the last build, and texlab's for the open file. */
function renderProblems() {
  const known = [root, path, ...(project?.files.map((f) => `${project!.dir}/${f}`) ?? [])].filter((f) => f !== null);
  const list = [
    ...allProblems.map((p) => ({ ...p, message: p.token ? `${p.message}: ${p.token}` : p.message, at: p.file ? known.find((f) => isFile(f, p.file)) : undefined })),
    ...lspDiags.map((d) => ({ severity: (d.severity ?? 1) > 1 ? "warning" as const : "error" as const, file: "", line: d.range.start.line + 1, message: d.message, at: path ?? undefined })),
  ];
  const errors = list.filter((p) => p.severity === "error").length;
  countsEl.textContent = `⊗ ${errors}  ⚠ ${list.length - errors}`;
  countsEl.ariaLabel = `${errors} errors, ${list.length - errors} warnings`;
  const none = document.createElement("p");
  none.textContent = "No problems found.";
  problemsEl.replaceChildren(...(list.length ? list.map((p) => {
    const b = document.createElement("button");
    const where = document.createElement("small");
    const file = p.at ?? p.file;
    where.textContent = `${file ? `${baseName(file)} ` : ""}[Ln ${p.line}]`;
    b.className = p.severity;
    b.append(p.message, where);
    b.onclick = () => (!p.at ? undefined : p.at === path ? (goToLine(p.line), view.focus()) : openPath(p.at, p.line, false));
    return b;
  }) : [none]));
}

document.querySelector("#build")!.addEventListener("click", () => (view.focus(), void buildNow()));
statusEl.addEventListener("click", () => togglePanel("log"));
countsEl.addEventListener("click", () => togglePanel("problems"));

// macOS would "correct" what is typed in one-line boxes (Replace, Rename, Add Citation): label -> Label.
document.addEventListener("focusin", ({ target }) => {
  if (!(target instanceof HTMLInputElement)) return;
  target.spellcheck = false;
  target.setAttribute("autocorrect", "off");
  target.setAttribute("autocapitalize", "off");
});

if (onWindows) {
  // WebView2 keeps key presses from the menu: hand it those it has a shortcut for.
  window.addEventListener("keydown", (e) => {
    const typing = e.getModifierState("AltGraph"); // AltGr counts as Ctrl+Alt
    const id = typing || document.querySelector("dialog[open]") ? undefined : shortcuts.find(([, key]) => isShortcut(e, key))?.[0];
    if (!id && !isBrowserKey(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (id) void invoke("menu_key", { id });
  }, true);
  for (const el of document.querySelectorAll<HTMLElement>("[title], small")) {
    if (el.title) el.title = local(el.title);
    if (el.ariaLabel) el.ariaLabel = local(el.ariaLabel);
    if (el.localName === "small") el.textContent = local(el.textContent!);
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-command='changes'], #spell-languages")) el.hidden = true;
}

// Closing or quitting (⌘Q comes here too): save, or ask about text that can't be saved.
getCurrentWindow().onCloseRequested(async (e) => {
  if (!(await leave())) return e.preventDefault();
  dirty = false;
  rememberSession();
  await syncDraft(); // nothing left to recover
});
getCurrentWindow().onDragDropEvent(({ payload }) => {
  if (payload.type !== "drop" || !payload.paths[0] || document.querySelector("dialog[open]")) return;
  dropped(payload.paths.map(slashes)).catch((e) => flash(`Couldn't use the dropped file: ${e instanceof Error ? e.message : e}`));
});
// Opened from Finder or the command line, before or while Midad runs.
const takeOpened = async () => {
  const p = await invoke<string | null>("take_opened");
  if (p) await openAny(p);
};
const booted: Promise<void> = listen("opened", () => booted.then(takeOpened)).then(boot);
getCurrentWindow().onFocusChanged(({ payload: focused }) => focused && syncWithDisk());

/** Startup: the file Midad was opened with, or the last project; plus text that was never saved. */
async function boot() {
  type Session = { project: string | null; path: string | null; line: number };
  type Draft = { path: string | null; text: string; stamp: string | null };
  try {
    const handed = await invoke<string | null>("take_opened");
    const draft = await invoke<string | null>("read_draft");
    const last = stored<Session | null>("session", null);
    if (!handed && settings.reopen && last) {
      if (last.project) await openProject(last.project, last.path, last.line);
      else if (last.path) await openPath(last.path, last.line);
      if (error) flash(`${baseName(last.project ?? last.path!)} can't be reopened`);
      error = "";
    }
    if (draft) await restore(JSON.parse(draft) as Draft);
    booting = false;
    if (handed) await openAny(handed);
  } catch (e) {
    flash(`Couldn't restore the last session: ${e}`);
  }
  booting = false;
  soon();
  render();

  async function restore(d: Draft) {
    drafted = true;
    if (d.path) await openPath(d.path);
    if (d.path && path === d.path) {
      if (view.state.doc.toString() === d.text) return;
      stamp = d.stamp; // if the file changed since, saving asks which version to keep
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: d.text } });
    } else {
      error = "";
      await newFile(d.text, true);
    }
    flash("Recovered text that wasn't saved");
  }
}

setRecent(recent); // fills the menu
applyFontSize();
render();
view.focus();
