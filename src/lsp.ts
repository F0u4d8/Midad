import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Extension } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import {
  LSPClient, LSPPlugin, Workspace, type Transport, type WorkspaceFile,
  serverCompletion, hoverTooltips, signatureHelp,
  formatKeymap, renameKeymap, jumpToDefinitionKeymap, findReferencesKeymap,
} from "@codemirror/lsp-client";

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

/**
 * texlab support for one file. texlab starts lazily on the first open (separate process)
 * and finds labels, citations and \input files across the project on its own.
 */
export async function texlab(path: string, h: Hooks): Promise<Extension> {
  currentUri = fileUri(path);
  hooks = h;
  if (!client) {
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
      extensions: [
        serverCompletion(),
        hoverTooltips(),
        signatureHelp(),
        keymap.of([...formatKeymap, ...renameKeymap, ...jumpToDefinitionKeymap, ...findReferencesKeymap]),
      ],
    }).connect(transport);
  }
  return client.plugin(currentUri, path.endsWith(".bib") ? "bibtex" : "latex");
}
