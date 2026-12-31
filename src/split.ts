// Drag the bars between the sidebar, the editor and the PDF. Widths are remembered.

import { store, stored } from "./settings";

const main = document.querySelector<HTMLElement>("#main")!;
const MIN = { side: 120, editor: 200, preview: 200 }; // as in index.html

for (const bar of main.querySelectorAll<HTMLElement>(".split")) {
  const panel = bar.previousElementSibling as HTMLElement; // the one that changes width
  const isSide = panel.id === "side";
  const row = panel.parentElement!;
  const key = isSide ? "width-side" : "width-group"; // "width-editor", before 0.4.0, was a share of more than the editor and PDF
  // Shares of the window, so the panels keep their proportions when it is resized.
  const set = (share: number | null) => (panel.style.width = share ? `${share * 100}%` : "");
  set(stored<number | null>(key, null));

  const resize = (width: number) => {
    const total = row.clientWidth;
    const others = (isSide ? MIN.editor : 0) + MIN.preview + panel.offsetLeft - row.offsetLeft;
    const share = Math.max(isSide ? MIN.side : MIN.editor, Math.min(width, total - others)) / total;
    set(share);
    store(key, share);
  };
  bar.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault(); // no text selection
    bar.setPointerCapture(e.pointerId); // keeps the drag when the mouse is over the PDF
    bar.classList.add("dragging");
    const from = panel.offsetWidth - e.clientX;
    const move = (m: PointerEvent) => resize(from + m.clientX);
    bar.addEventListener("pointermove", move);
    bar.addEventListener("lostpointercapture", () => {
      bar.classList.remove("dragging");
      bar.removeEventListener("pointermove", move);
    }, { once: true });
  });
  bar.addEventListener("dblclick", () => (set(null), store(key, null)));
  bar.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (step) (e.preventDefault(), resize(panel.offsetWidth + step));
  });
}
