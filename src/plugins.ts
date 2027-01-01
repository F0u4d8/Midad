import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { EditorState } from "@codemirror/state";
import { snippetCompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";

type Snippet = { trigger: string; body: string; detail?: string };
let snippets: { trigger: string; block: boolean; completion: Completion }[] = [];

function snippetSource(ctx: CompletionContext) {
  const word = ctx.matchBefore(/[A-Za-z]+/);
  if (!word || (word.text.length < 2 && !ctx.explicit)) return null;
  const before = ctx.state.sliceDoc(ctx.state.doc.lineAt(word.from).from, word.from);
  // \item is a command and \begin{tab an argument: texlab completes those.
  if (/\\$|\\[A-Za-z]+\*?\{$/.test(before)) return null;
  // Whole blocks only pop up at the start of a line, so Enter after "... the item" stays a line break.
  const inProse = !ctx.explicit && /\S/.test(before);
  const options = snippets.filter((s) => s.trigger.startsWith(word.text) && !(inProse && s.block)).map((s) => s.completion);
  return options.length ? { from: word.from, options, filter: false } : null;
}

/** Snippets registered by Lua plugins, offered once 2+ letters prefix a trigger. */
// The array must be created once: CodeMirror tells sources apart by identity and
// restarts the completion forever if it gets a new function on every lookup.
const snippetData = [{ autocomplete: snippetSource }];
export const pluginSnippets = EditorState.languageData.of(() => snippetData);

/** Hook plugin events up to the UI; returns plugin load errors. */
export async function startPlugins(ui: {
  status: (id: string, text: string | null) => void;
  notify: (text: string) => void;
  command: (name: string) => void;
  shortcut: (id: string, key: string) => void;
}): Promise<string[]> {
  await listen<{ id: string; text: string | null }>("plugin:status", (e) => ui.status(e.payload.id, e.payload.text));
  await listen<string>("plugin:notify", (e) => ui.notify(e.payload));
  await listen<string>("plugin:command", (e) => ui.command(e.payload));
  const info = await invoke<{ snippets: Snippet[]; commands?: { name: string; key: string | null }[]; errors: string[] }>("plugin_info");
  snippets = info.snippets.map((s) => ({
    trigger: s.trigger,
    block: s.body.includes("\n"),
    completion: snippetCompletion(s.body, { label: s.trigger, detail: s.detail ?? "snippet", type: "text" }),
  }));
  for (const c of info.commands ?? []) if (c.key) ui.shortcut(`plugin:${c.name}`, c.key);
  return info.errors;
}

/** Run plugin handlers for an editor event; resolves to their error messages. */
export const emitPlugin = (event: "open" | "save" | "build", data: unknown) =>
  invoke<string[]>("plugin_emit", { event, data });

export const runPluginCommand = (name: string, ctx: unknown) => invoke<string | null>("plugin_run", { name, ctx });
