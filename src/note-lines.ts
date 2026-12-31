// Note lines in the editor: highlighted, with Reply and Resolve on a right-click.

import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { contextMenu } from "./dialogs";
import { isNote } from "./notes";

const line = Decoration.line({ class: "cm-note", attributes: { title: "Right-click to reply or resolve" } });

function build(view: EditorView): DecorationSet {
  const set = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const l = view.state.doc.lineAt(pos);
      if (isNote(l.text)) set.add(l.from, l.from, line);
      pos = l.to + 1;
    }
  }
  return set.finish();
}

export const noteLines = (reply: () => void) => [
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(u: ViewUpdate) { if (u.docChanged || u.viewportChanged) this.decorations = build(u.view); }
  }, { decorations: (p) => p.decorations }),
  EditorView.domEventHandlers({
    contextmenu(e, view) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const l = pos === null ? null : view.state.doc.lineAt(pos);
      if (!l || !isNote(l.text)) return false;
      e.preventDefault();
      void contextMenu([
        { text: "Reply…", action: () => (view.dispatch({ selection: { anchor: l.from } }), reply()) },
        { text: "Resolve (remove the note)", action: () => {
          if (view.state.sliceDoc(l.from, l.to) !== l.text) return;
          const last = l.to === view.state.doc.length;
          view.dispatch({ changes: { from: last && l.from ? l.from - 1 : l.from, to: last ? l.to : l.to + 1 }, userEvent: "delete" });
        } },
      ]);
      return true;
    },
  }),
];
