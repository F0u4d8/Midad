import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import {
  LSPClient, type Transport, serverCompletion, hoverTooltips, signatureHelp,
  formatKeymap, renameKeymap, jumpToDefinitionKeymap, findReferencesKeymap,
} from "@codemirror/lsp-client";

export type LspDiagnostic = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  severity?: 1 | 2 | 3 | 4;
  message: string;
};

let client: LSPClient | null = null;
let currentUri = "";
let onDiagnostics: (d: LspDiagnostic[]) => void = () => {};

const fileUri = (path: string) => "file://" + path.split("/").map(encodeURIComponent).join("/");
// texlab may percent-encode differently (e.g. ",", "@", Arabic), so compare decoded.
const sameUri = (a: string, b: string) => decodeURIComponent(a) === decodeURIComponent(b);

/**
 * texlab support for one file. Started lazily on the first open (texlab is a separate process),
 * rooted at that file's folder so it indexes labels and citations across the project.
 */
// ponytail: one client per session, rooted at the first opened folder; recreate it per project when
// multi-project switching (brick 9) lands. Jumps into *other* files need a custom Workspace (displayFile).
export async function texlab(path: string, diagnostics: typeof onDiagnostics): Promise<Extension> {
  currentUri = fileUri(path);
  onDiagnostics = diagnostics;
  if (!client) {
    const handlers = new Set<(m: string) => void>();
    const transport: Transport = {
      send: (m) => void invoke("lsp_send", { message: m }).catch((e) => console.warn("texlab:", e)),
      subscribe: (h) => handlers.add(h),
      unsubscribe: (h) => handlers.delete(h),
    };
    await listen<string>("lsp", (e) => handlers.forEach((h) => h(e.payload))); // before texlab starts
    client = new LSPClient({
      rootUri: fileUri(path.slice(0, path.lastIndexOf("/"))),
      // texlab's diagnostics are merged with build errors in main.ts instead of
      // serverDiagnostics(), which would overwrite them.
      notificationHandlers: {
        "textDocument/publishDiagnostics": (_c, p) => (sameUri(p.uri, currentUri) && onDiagnostics(p.diagnostics), true),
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
