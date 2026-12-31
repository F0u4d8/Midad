// Shows the formula being typed, without waiting for a build.

import { StateField, type EditorState } from "@codemirror/state";
import { showTooltip, type Tooltip } from "@codemirror/view";
import { macrosOf, mathAt } from "./math";
import { settings } from "./settings";

let katex: typeof import("katex").default | null = null;
let loading = false;
let shared: Record<string, string> = {}; // commands defined in the main document
let last = ""; // the last formula that worked, shown while a half-typed one doesn't

/** The main document's text, whose \newcommands chapters use too. */
export const setPreamble = (tex: string) => void (shared = macrosOf(tex));

async function load(done: () => void) {
  if (loading) return;
  loading = true;
  await import("katex/dist/katex.min.css");
  katex = (await import("katex")).default;
  done();
}

function tooltip(state: EditorState): Tooltip | null {
  const { main } = state.selection;
  const f = settings.equations && main.empty ? mathAt(state.doc.toString(), main.head) : null;
  if (!f) {
    last = "";
    return null;
  }
  return {
    pos: f.from,
    above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-formula";
      dom.dir = "ltr";
      const draw = () => {
        try {
          // KaTeX escapes the text itself; `trust` stays off, so \href and the like do nothing.
          last = katex!.renderToString(f.tex, { displayMode: f.display, macros: { ...shared, ...macrosOf(state.doc.toString()) }, strict: false, maxExpand: 500 });
          dom.classList.remove("stale");
        } catch {
          dom.classList.add("stale");
        }
        dom.innerHTML = last;
        dom.hidden = !last;
      };
      if (katex) draw();
      else void load(draw);
      return { dom };
    },
  };
}

export const formulaPreview = StateField.define<Tooltip | null>({
  create: () => null, // not before the cursor moves
  update: (now, tr) => (tr.docChanged || tr.selection ? tooltip(tr.state) : now),
  provide: (f) => showTooltip.from(f),
});
