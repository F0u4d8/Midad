import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { EditorState } from "@codemirror/state";
import { snippetCompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";

type Snippet = { trigger: string; body: string; detail?: string };
let snippets: { trigger: string; completion: Completion }[] = [];

/** Snippets registered by Lua plugins, offered once 2+ letters prefix a trigger. */
export const pluginSnippets = EditorState.languageData.of(() => [{
  autocomplete: (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/[A-Za-z]+/);
    if (!word || (word.text.length < 2 && !ctx.explicit)) return null;
    const options = snippets.filter((s) => s.trigger.startsWith(word.text)).map((s) => s.completion);
    return options.length ? { from: word.from, options, filter: false } : null;
  },
}]);

/** Hook plugin events up to the UI; returns plugin load errors. */
export async function startPlugins(ui: {
  status: (id: string, text: string | null) => void;
  notify: (text: string) => void;
  command: (name: string) => void;
}): Promise<string[]> {
  await listen<{ id: string; text: string | null }>("plugin:status", (e) => ui.status(e.payload.id, e.payload.text));
  await listen<string>("plugin:notify", (e) => ui.notify(e.payload));
  await listen<string>("plugin:command", (e) => ui.command(e.payload));
  const info = await invoke<{ snippets: Snippet[]; errors: string[] }>("plugin_info");
  snippets = info.snippets.map((s) => ({
    trigger: s.trigger,
    completion: snippetCompletion(s.body, { label: s.trigger, detail: s.detail ?? "snippet", type: "text" }),
  }));
  return info.errors;
}

/** Run plugin handlers for an editor event; resolves to their error messages. */
export const emitPlugin = (event: "open" | "save" | "build", data: unknown) =>
  invoke<string[]>("plugin_emit", { event, data });

export const runPluginCommand = (name: string, ctx: unknown) => invoke<string | null>("plugin_run", { name, ctx });
