import { Decoration, type DecorationSet, Direction, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { Prec, RangeSetBuilder } from "@codemirror/state";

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

const isolate = Decoration.mark({ attributes: { style: "direction: ltr; unicode-bidi: isolate" }, bidiIsolate: Direction.LTR });
const rtlLine = Decoration.line({ attributes: { dir: "rtl" } });

function build(view: EditorView) {
  const lines = new RangeSetBuilder<Decoration>();
  const isolates = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      if (lineDir(line.text) === "rtl") {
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
      if (u.docChanged || u.viewportChanged) this.sets = build(u.view);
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
export const bidiLines = [EditorView.perLineTextDirection.of(true), bidiPlugin];
