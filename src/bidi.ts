import { Decoration, type DecorationSet, Direction, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { type EditorState, type Line, Prec, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField } from "@codemirror/state";

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Unicode "first strong character" rule, the same one `dir="auto"` uses natively. */
export function lineDir(text: string): "rtl" | "ltr" {
  const first = text.match(/\p{L}/u)?.[0];
  return first && RTL.test(first) ? "rtl" : "ltr";
}

const LATEX = /(?<!\\)(\$\$?)(?:\\.|[^$\\])+\1|\\(?:[A-Za-z@]+\*?|.)((?:\[[^\]]*\]|\{[^{}]*\})*)/gu;

/**
 * Pieces of an RTL line that must read left to right: $math$ and \commands with their
 * arguments. Arguments holding RTL text stay outside, so they flow with the line.
 */
export function ltrSpans(text: string): [from: number, to: number][] {
  return [...text.matchAll(LATEX)].map((m) => {
    let end = m.index + m[0].length;
    if (m[2] && RTL.test(m[2])) {
      end -= m[2].length;
      for (const [arg] of m[2].matchAll(/\[[^\]]*\]|\{[^{}]*\}/g)) {
        if (RTL.test(arg)) break;
        end += arg.length;
      }
    }
    return [m.index, end];
  });
}

// Lines whose direction the user flipped. Kept while the file is open, never written to it.
class Flip extends RangeValue {
  startSide = -1e8; // stay at the start of the line when typing there
  eq() { return true; }
}
const flip = new Flip();
const flipAt = StateEffect.define<number>();
const flips = StateField.define<RangeSet<Flip>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(flipAt)) continue;
      set = isFlipped(set, e.value)
        ? set.update({ filterFrom: e.value, filterTo: e.value, filter: () => false })
        : set.update({ add: [flip.range(e.value)] });
    }
    return set;
  },
});
function isFlipped(set: RangeSet<Flip>, pos: number) {
  let hit = false;
  set.between(pos, pos, () => ((hit = true), false));
  return hit;
}

function directionOf(state: EditorState, line: Line): "rtl" | "ltr" {
  const auto = lineDir(line.text);
  const flipped = isFlipped(state.field(flips), line.from);
  return flipped ? (auto === "rtl" ? "ltr" : "rtl") : auto;
}

/** Flip the cursor's line, for lines whose first word has the other language. */
export function flipLine(view: EditorView) {
  view.dispatch({ effects: flipAt.of(view.state.doc.lineAt(view.state.selection.main.head).from) });
}

/**
 * Wrap the selection (or start typing) in the other language: \textenglish{} in an Arabic line,
 * \textarabic{} otherwise. Pressed again inside the braces, it moves behind them.
 */
export function otherLanguage(view: EditorView) {
  const { state } = view;
  const { from, to, empty, head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const inside = empty && /\\text(?:english|arabic)\{[^{}]*$/.test(state.sliceDoc(line.from, head));
  const rest = /^[^{}]*\}/.exec(state.sliceDoc(head, line.to));
  if (inside && rest) return view.dispatch({ selection: { anchor: head + rest[0].length } });
  const arabic = line.text.trim() ? directionOf(state, line) === "rtl" : /\\setmainlanguage(\[.*?\])?\{arabic\}/.test(state.doc.toString());
  const open = arabic ? "\\textenglish{" : "\\textarabic{";
  view.dispatch({
    changes: [{ from, insert: open }, { from: to, insert: "}" }],
    selection: { anchor: to + open.length + (empty ? 0 : 1) },
    userEvent: "input",
  });
}

const isolate = Decoration.mark({ attributes: { style: "direction: ltr; unicode-bidi: isolate" }, bidiIsolate: Direction.LTR });
const rtlLine = Decoration.line({ attributes: { dir: "rtl" } });

function build(view: EditorView) {
  const lines = new RangeSetBuilder<Decoration>();
  const isolates = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      if (directionOf(view.state, line) === "rtl") {
        lines.add(line.from, line.from, rtlLine);
        for (const [a, b] of ltrSpans(line.text)) isolates.add(line.from + a, line.from + b, isolate);
      }
      pos = line.to + 1;
    }
  }
  return { lines: lines.finish(), isolates: isolates.finish() };
}

const bidiPlugin = ViewPlugin.fromClass(
  class {
    sets: { lines: DecorationSet; isolates: DecorationSet };
    constructor(view: EditorView) { this.sets = build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.field(flips) !== u.state.field(flips)) this.sets = build(u.view);
    }
  },
  {
    provide: (plugin) => {
      const isolates = (view: EditorView) => view.plugin(plugin)?.sets.isolates ?? Decoration.none;
      return [
        EditorView.decorations.of((view) => view.plugin(plugin)?.sets.lines ?? Decoration.none),
        // Lowest precedence = outermost element, so syntax colors don't split an isolate.
        Prec.lowest([EditorView.decorations.of(isolates), EditorView.bidiIsolatedRanges.of(isolates)]),
      ];
    },
  },
);

/** Each line gets its own base direction; CodeMirror reads it back via perLineTextDirection. */
export const bidiLines = [flips, EditorView.perLineTextDirection.of(true), bidiPlugin];
