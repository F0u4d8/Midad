// The parts around the editor that work as in VS Code: activity bar, views, bottom panel, search and palette.

import menuSource from "../src-tauri/src/menu.rs?raw";
import { local, onWindows } from "./platform";

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;
const side = $("#side");
const panel = $("#panel");
const views = [...side.querySelectorAll<HTMLElement>("section[data-view]")];
const activity = [...document.querySelectorAll<HTMLElement>("#activity [data-view]")];
const panelTabs = [...panel.querySelectorAll<HTMLElement>("[data-panel]")];

const currentView = () => views.find((v) => !v.hidden)!.dataset.view!;
const markView = () => activity.forEach((b) => b.setAttribute("aria-pressed", String(!side.hidden && b.dataset.view === currentView())));

export function showSide(show = side.hidden) {
  side.hidden = !show;
  markView();
}

export function showView(name: string) {
  for (const v of views) v.hidden = v.dataset.view !== name;
  showSide(true);
  if (name === "search") $<HTMLInputElement>("#search").select();
}

/** Show a tab of the bottom panel; if it is showing already, close the panel. */
export function togglePanel(name: "problems" | "log") {
  const shown = !panel.hidden && !$(`#${name}`).hidden;
  panel.hidden = shown;
  for (const t of panelTabs) {
    t.setAttribute("aria-selected", String(t.dataset.panel === name));
    $(`#${t.dataset.panel}`).hidden = t.dataset.panel !== name;
  }
}

type Command = { id: string; title: string; key: string; shortcut: string };
/** The menu's own titles and shortcuts, so the palette can't disagree with it. */
export const commands: Command[] = [...menuSource.matchAll(/i\("([\w-]+)", "([^"]+)", (?:Some\("([^"]+)"\)|None)\)/g)].map(([, id, title, key = ""]) => ({
  id, shortcut: key, title: id.startsWith("template-") ? `New from Template: ${title}` : local(title.replace(/…$/, "")),
  key: onWindows ? key.replace("CmdOrCtrl", "Ctrl") : key.replace("CmdOrCtrl", "⌘").replace("Shift", "⇧").replace("Alt", "⌥").replace(/\+(?=.)/g, ""),
}));

type Options = {
  run: (command: string) => void;
  has: (command: string) => boolean;
  files: () => string[]; // of the open project, relative
  open: (file: string, line?: number) => void;
  read: (file: string) => Promise<string | null>;
};

export function startWorkbench({ run, has, files, open, read }: Options) {
  for (const b of activity) b.onclick = () => (!side.hidden && currentView() === b.dataset.view ? showSide(false) : showView(b.dataset.view!));
  markView();
  for (const t of panelTabs) t.onclick = () => (t.getAttribute("aria-selected") === "true" || togglePanel(t.dataset.panel as "log"));
  $("#close-panel").onclick = () => (panel.hidden = true);
  document.addEventListener("click", (e) => {
    const id = (e.target as Element).closest<HTMLElement>("[data-command]")?.dataset.command;
    if (id) run(id);
  });
  // A section's title folds it.
  side.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (!target.closest("button")) target.closest("nav h2")?.parentElement!.classList.toggle("closed");
  });

  // Search in the project
  const query = $<HTMLInputElement>("#search");
  const found = $("#found");
  const LIMIT = 500;
  let searching = 0;
  let wait: number | undefined;
  async function search() {
    const mine = ++searching;
    const q = query.value.toLowerCase();
    const out: HTMLElement[] = [];
    let count = 0;
    for (const file of q ? files().filter((f) => /\.(tex|bib|sty|cls)$/.test(f)) : []) {
      const lines = ((await read(file)) ?? "").split("\n");
      if (mine !== searching) return;
      const hits = lines.flatMap((text, i) => (text.toLowerCase().includes(q) ? [{ text, line: i + 1 }] : [])).slice(0, LIMIT - count);
      if (!hits.length) continue;
      count += hits.length;
      const title = document.createElement("h3");
      title.textContent = file;
      out.push(title, ...hits.map(({ text, line }) => {
        const b = document.createElement("button");
        const at = text.toLowerCase().indexOf(q);
        const mark = document.createElement("mark");
        mark.textContent = text.slice(at, at + q.length);
        b.append(text.slice(Math.max(0, at - 20), at).trimStart(), mark, text.slice(at + q.length, at + 200));
        b.title = `Line ${line}`;
        b.dir = "auto";
        b.onclick = () => open(file, line);
        return b;
      }));
    }
    if (mine !== searching) return;
    const total = document.createElement("p");
    total.textContent = !q ? "" : !files().length ? "Open a folder to search in it." : count ? `${count === LIMIT ? "First " : ""}${count} result${count > 1 ? "s" : ""}` : "No results";
    found.replaceChildren(total, ...out);
  }
  query.oninput = () => (clearTimeout(wait), (wait = setTimeout(search, 150)));

  // Go to File (⌘P); with ">" in front, the command palette (F1)
  const dialog = $<HTMLDialogElement>("#palette");
  const input = dialog.querySelector("input")!;
  const list = $("#choices");
  type Choice = { text: string; detail: string; go: () => void };
  let choices: Choice[] = [];
  let at = 0;
  const select = (i: number) => {
    at = Math.max(0, Math.min(i, choices.length - 1));
    [...list.children].forEach((c, n) => c.setAttribute("aria-selected", String(n === at)));
    list.children[at]?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", choices.length ? `choice-${at}` : "");
  };
  const fill = () => {
    const wanted = input.value.replace(/^>/, "").toLowerCase().split(/\s+/).filter(Boolean);
    const all: Choice[] = input.value.startsWith(">")
      ? commands.filter((c) => has(c.id)).map((c) => ({ text: c.title, detail: c.key, go: () => run(c.id) }))
      : files().map((f) => ({ text: f.split("/").pop()!, detail: f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "", go: () => open(f) }));
    choices = all.filter((c) => wanted.every((w) => `${c.detail}/${c.text}`.toLowerCase().includes(w)));
    list.replaceChildren(...choices.map((c, i) => {
      const o = document.createElement("div");
      const detail = document.createElement("small");
      detail.textContent = c.detail;
      o.id = `choice-${i}`;
      o.role = "option";
      o.append(c.text, detail);
      o.onclick = () => (dialog.close(), c.go());
      return o;
    }));
    if (!choices.length) list.textContent = files().length || input.value ? "Nothing matches" : "Open a folder first, or type > for commands";
    select(0);
  };
  input.oninput = fill;
  dialog.onkeydown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) (e.preventDefault(), select(at + step));
    if (e.key === "Enter") (e.preventDefault(), dialog.close(), choices[at]?.go());
  };
  dialog.onclick = (e) => e.target === dialog && dialog.close();
  return (start: "" | ">") => {
    input.value = start;
    input.placeholder = "Go to a file by name, or type > for commands";
    dialog.showModal();
    input.setSelectionRange(1, 1); // type after the ">"
    fill();
  };
}
