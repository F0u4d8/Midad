import { invoke } from "@tauri-apps/api/core";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { contextMenu } from "./dialogs";
import { languagesOf, words } from "./prose";
import { settings } from "./settings";

const setMarks = StateEffect.define<DecorationSet>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
const wavy = Decoration.mark({ class: "cm-misspelled", attributes: { title: "Right-click for suggestions" } });

const known = new Map<string, boolean>(); // word -> misspelled, for the languages in `knownFor`
let knownFor = "";

/** Check the document and underline misspelled words. Cheap to repeat: each word is asked about once. */
export async function checkSpelling(view: EditorView, isTex: boolean) {
  const { doc } = view.state;
  const langs = settings.spell.join();
  if (langs !== knownFor) {
    known.clear();
    knownFor = langs;
  }
  const found = isTex && langs ? words(doc.toString()) : [];
  const fresh = [...new Set(found.map((w) => w.text))].filter((w) => !known.has(w));
  for (const arabic of [true, false]) {
    const list = fresh.filter((w) => languagesOf(w, ["ar"]).length > 0 === arabic);
    const using = list.length ? languagesOf(list[0], settings.spell) : [];
    const bad = using.length ? new Set(await invoke<string[] | null>("spell_check", { words: list, langs: using })) : new Set();
    if (langs !== knownFor) return;
    for (const w of list) known.set(w, bad.has(w));
  }
  if (!view.state.doc.eq(doc)) return; // typed meanwhile: another check is on its way
  const { head } = view.state.selection.main;
  const bad = found.filter((w) => known.get(w.text) && !(view.hasFocus && w.to === head)); // not the word being typed
  const before = view.state.field(marks, false);
  const set = Decoration.set(bad.map((w) => wavy.range(w.from, w.to)));
  if (before && same(before, set)) return;
  view.dispatch({ effects: setMarks.of(set) });
}

function same(a: DecorationSet, b: DecorationSet) {
  if (a.size !== b.size) return false;
  const x = a.iter(), y = b.iter();
  for (; x.value; x.next(), y.next()) if (x.from !== y.from || x.to !== y.to) return false;
  return true;
}

function misspelledAt(state: EditorState, pos: number) {
  let hit: { from: number; to: number } | null = null;
  state.field(marks, false)?.between(pos, pos, (from, to) => void (hit = { from, to }));
  return hit as { from: number; to: number } | null;
}

async function suggest(view: EditorView, { from, to }: { from: number; to: number }, at?: { x: number; y: number }) {
  const word = view.state.sliceDoc(from, to);
  const guesses = (await invoke<string[] | null>("spell_guesses", { word, langs: languagesOf(word, settings.spell) })) ?? [];
  const replace = (text: string) => {
    if (view.state.sliceDoc(from, to) !== word) return;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input" });
    view.focus();
  };
  await contextMenu([
    ...(guesses.length ? guesses.map((g) => ({ text: g, action: () => replace(g) })) : [{ text: "No suggestions", action: () => {}, enabled: false }]),
    { text: `Add “${word}” to macOS Dictionary`, action: async () => {
      await invoke("spell_learn", { word });
      known.set(word, false);
      await checkSpelling(view, true);
    } },
  ], at);
}

/** ⌘;: select the next misspelled word and offer corrections. False if there is none. */
export function nextMisspelled(view: EditorView): boolean {
  const { to: after } = view.state.selection.main;
  const all: { from: number; to: number }[] = [];
  view.state.field(marks, false)?.between(0, view.state.doc.length, (from, to) => void all.push({ from, to }));
  const next = all.find((m) => m.to > after) ?? all[0];
  if (!next) return false;
  view.dispatch({ selection: { anchor: next.from, head: next.to }, scrollIntoView: true });
  view.focus();
  requestAnimationFrame(() => {
    const c = view.coordsAtPos(next.from);
    void suggest(view, next, c ? { x: c.left, y: c.bottom } : undefined);
  });
  return true;
}

export const spelling = [
  marks,
  EditorView.domEventHandlers({
    contextmenu(e, view) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const hit = pos === null ? null : misspelledAt(view.state, pos);
      if (!hit) return false;
      e.preventDefault();
      void suggest(view, hit);
      return true;
    },
  }),
];
