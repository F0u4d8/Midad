import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Unicode "first strong character" rule, the same one `dir="auto"` uses natively. */
export function lineDir(text: string): "rtl" | "ltr" {
  const first = text.match(/\p{L}/u)?.[0];
  return first && RTL.test(first) ? "rtl" : "ltr";
}

const rtlLine = Decoration.line({ attributes: { dir: "rtl" } });

function build(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      if (lineDir(line.text) === "rtl") b.add(line.from, line.from, rtlLine);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

/** Each line gets its own base direction; CodeMirror reads it back via perLineTextDirection. */
export const bidiLines = [
  EditorView.perLineTextDirection.of(true),
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = build(view); }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  ),
];
