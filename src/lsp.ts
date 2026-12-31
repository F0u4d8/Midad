import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Extension } from "@codemirror/state";
import { EditorView, showDialog } from "@codemirror/view";
import {
  LSPClient, LSPPlugin, Workspace, type Transport, type WorkspaceFile,
  serverCompletion, hoverTooltips, signatureHelp,
} from "@codemirror/lsp-client";
import { applyRename, toChanges, type Pos, type TextEdit } from "./edits";

export type LspDiagnostic = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: 1 | 2 | 3 | 4;
  message: string;
};

type Hooks = {
  diagnostics: (d: LspDiagnostic[]) => void; // for the open file only
  display: (path: string) => Promise<EditorView | null>; // open another file (F12 across files)
};

let client: LSPClient | null = null;
let currentUri = "";
let hooks: Hooks;

const fileUri = (path: string) => "file://" + path.split("/").map(encodeURIComponent).join("/");
const languageOf = (path: string) => (path.endsWith(".bib") ? "bibtex" : "latex");
const uriPath = (uri: string) => decodeURIComponent(new URL(uri).pathname);
// texlab may percent-encode differently (e.g. ",", "@", Arabic), so compare decoded.
const sameUri = (a: string, b: string) => decodeURIComponent(a) === decodeURIComponent(b);

/**
 * The library's default workspace, plus `displayFile` so jumps into other files
 * (F12 on a \ref defined in another chapter) open that file in our single editor.
 */
class EditorWorkspace extends Workspace {
  files: WorkspaceFile[] = [];
  private versions: Record<string, number> = {};

  private nextVersion(uri: string) {
    return (this.versions[uri] = (this.versions[uri] ?? -1) + 1);
  }

  syncFiles() {
    const updates: ReturnType<Workspace["syncFiles"]>[number][] = [];
    for (const file of this.files) {
      const view = file.getView();
      const plugin = view && LSPPlugin.get(view);
      if (!plugin || plugin.unsyncedChanges.empty) continue;
      updates.push({ changes: plugin.unsyncedChanges, file, prevDoc: file.doc });
      file.doc = view!.state.doc;
      file.version = this.nextVersion(file.uri);
      plugin.clear();
    }
    return updates;
  }

  openFile(uri: string, languageId: string, view: EditorView) {
    if (this.getFile(uri)) return;
    const file: WorkspaceFile = { uri, languageId, version: this.nextVersion(uri), doc: view.state.doc, getView: () => view };
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri: string) {
    if (!this.getFile(uri)) return;
    this.files = this.files.filter((f) => f.uri !== uri);
    this.client.didClose(uri);
  }

  displayFile(uri: string) {
    return hooks.display(uriPath(uri));
  }
}

const RESTART_MS = 10_000; // at most one restart in this time, if texlab keeps crashing on a file

/** Connect to texlab (a separate process, started by the first message), again if it ever exits. */
let starting: Promise<void> | null = null;
export const start = () => (starting ??= connect());

async function connect() {
  const handlers = new Set<(m: string) => void>();
  const transport: Transport = {
    send: (m) => void invoke("lsp_send", { message: m }).catch((e) => console.warn("texlab:", e)),
    subscribe: (h) => handlers.add(h),
    unsubscribe: (h) => handlers.delete(h),
  };
  await listen<string>("lsp", (e) => handlers.forEach((h) => h(e.payload))); // before texlab starts
  client = new LSPClient({
    workspace: (c) => new EditorWorkspace(c),
    // texlab's diagnostics are merged with build errors in main.ts instead of
    // serverDiagnostics(), which would overwrite them.
    notificationHandlers: {
      "textDocument/publishDiagnostics": (_c, p) => (sameUri(p.uri, currentUri) && hooks.diagnostics(p.diagnostics), true),
    },
    // texlab writes an image's size inside its address ("data:…|width=48,height=48"), which breaks it.
    sanitizeHTML: (html) => html.replace(/(src="data:image\/[^"]*?)(?:\||%7C)width=(\d+),height=(\d+)"/g, '$1" width="$2" height="$3"'),
    // F12, Shift-F12, F2, Cmd-Shift-F live in the native Build menu (main.ts).
    extensions: [serverCompletion(), hoverTooltips(), signatureHelp()],
  }).connect(transport);
  let started = Date.now();
  await listen("lsp-exit", () => {
    client!.disconnect(); // requests wait until it is back
    setTimeout(() => {
      started = Date.now();
      client!.connect(transport); // also hands it the open files again
    }, Math.max(0, started + RESTART_MS - Date.now()));
  });
}

/** Send edits soon after typing. The library only does so for completion and hover, so errors stayed on corrected text. */
let sending = 0;
const sendEdits = EditorView.updateListener.of((u) => {
  if (!u.docChanged) return;
  clearTimeout(sending);
  sending = window.setTimeout(() => client!.sync(), 500);
});

/**
 * texlab support for one file; call `start()` first. texlab finds labels, citations
 * and \input files across the project on its own.
 */
export function texlab(path: string, h: Hooks): Extension {
  currentUri = fileUri(path);
  hooks = h;
  return [client!.plugin(currentUri, languageOf(path)), sendEdits];
}

/**
 * Tell texlab the new text of a file that isn't in the editor ("" if it's gone). It ignores
 * disk changes to files that were open before; reopening hands it the text.
 */
export function changedOnDisk(path: string, text: string) {
  const uri = fileUri(path);
  client?.notification("textDocument/didOpen", { textDocument: { uri, languageId: languageOf(path), version: 0, text } });
  client?.notification("textDocument/didClose", { textDocument: { uri } });
}

/**
 * Rename the label or citation key at the cursor in every file that uses it. The library's own
 * renameSymbol only edits open files, which would leave the other files' references broken.
 * Resolves to a message for the user, or null.
 */
export async function rename(view: EditorView): Promise<string | null> {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return "Save the document first";
  const at = { textDocument: { uri: plugin.uri }, position: plugin.toPosition(view.state.selection.main.head) };
  plugin.client.sync();
  const range = await plugin.client.request<unknown, { start: Pos; end: Pos } | null>("textDocument/prepareRename", at);
  if (!range) return "Put the cursor on a label or citation key to rename it";
  const [span] = toChanges(view.state.doc.toString(), [{ range, newText: "" }]);
  // texlab renames commands too, even built-in ones like \section, which breaks the paper.
  if (view.state.sliceDoc(span.from - 1, span.from) === "\\") return "Put the cursor on a label or citation key to rename it";
  const old = view.state.sliceDoc(span.from, span.to);

  const { close, result } = showDialog(view, {
    label: "New name", input: { name: "name", value: old }, focus: true, submitLabel: "Rename", class: "cm-lsp-rename-panel",
  });
  const form = await result;
  view.dispatch({ effects: close });
  view.focus();
  const name = (form?.elements.namedItem("name") as HTMLInputElement | null)?.value.trim();
  if (!name || name === old) return null;
  if (/[{}\\%#~,]/.test(name)) return "A name can't contain { } \\ % # ~ or a comma";

  if (LSPPlugin.get(view) !== plugin) return null; // another file was opened meanwhile
  plugin.client.sync();
  const answer = await plugin.client.request<unknown, { changes?: Record<string, TextEdit[]> } | null>(
    "textDocument/rename", { ...at, newName: name });
  // Work out every file first: nothing is written unless all of them can be.
  const stale = "Rename stopped: the files changed. Nothing was renamed, try again";
  const doc = view.state.doc;
  const writes: { path: string; contents: string; expected: string }[] = [];
  let here: TextEdit[] = [];
  for (const [uri, edits] of Object.entries(answer?.changes ?? {})) {
    if (sameUri(uri, plugin.uri)) {
      here = edits;
      if (applyRename(doc.toString(), edits, old) === null) return stale;
      continue;
    }
    const path = uriPath(uri);
    const { text, stamp } = await invoke<{ text: string | null; stamp: string }>("read_file", { path });
    const contents = text === null ? null : applyRename(text, edits, old);
    if (contents === null) return stale;
    writes.push({ path, contents, expected: stamp });
  }
  if (LSPPlugin.get(view) !== plugin || !view.state.doc.eq(doc)) return stale;
  view.dispatch({ changes: toChanges(doc.toString(), here), userEvent: "rename" });
  const failed: string[] = [];
  for (const w of writes) {
    try {
      await invoke("write_file", w);
      changedOnDisk(w.path, w.contents);
    } catch (e) {
      failed.push(`${w.path}: ${e}`);
    }
  }
  if (failed.length) return `Renamed, except in ${failed.join("; ")}`;
  return writes.length ? `Renamed here and in ${writes.length} other file${writes.length > 1 ? "s" : ""}` : null;
}

/** Format the document; resolves to a message for the user, or null. */
export async function format(view: EditorView): Promise<string | null> {
  const plugin = LSPPlugin.get(view);
  if (!plugin) return "Save the document first";
  plugin.client.sync();
  const doc = view.state.doc;
  const edits = await plugin.client.request<unknown, TextEdit[] | null>("textDocument/formatting", {
    textDocument: { uri: plugin.uri }, options: { tabSize: view.state.tabSize, insertSpaces: true },
  });
  if (!edits) return "Nothing formatted: .tex files need latexindent installed (it comes with TeX Live / MacTeX)";
  if (LSPPlugin.get(view) === plugin && view.state.doc.eq(doc)) {
    view.dispatch({ changes: toChanges(doc.toString(), edits), userEvent: "format" });
  }
  return null;
}
