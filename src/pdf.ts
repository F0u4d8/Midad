// The legacy build also runs on the older WebKit of macOS versions before the newest one.
import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import { onWindows } from "./platform";
import type { Clicked } from "./locate";
import type { FirstPage } from "./paper";
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerSrc;

const container = document.querySelector<HTMLDivElement>("#pdf")!;
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
// PDFViewer only renders visible pages, so long documents stay cheap.
const findController = new PDFFindController({ eventBus, linkService });
const viewer = new PDFViewer({ container, eventBus, linkService, findController });
linkService.setViewer(viewer);

let current: PDFDocumentLoadingTask | null = null;

// A wider panel shows a bigger page, unless the user chose a zoom.
let refit: number | undefined;
new ResizeObserver(() => {
  clearTimeout(refit);
  refit = setTimeout(() => {
    if (current && container.clientWidth && viewer.currentScaleValue === "page-width") viewer.currentScaleValue = "page-width";
  }, 100);
}).observe(container);

/** A typeset line from SyncTeX: PDF points, origin at the page's top-left. */
export type Spot = { page: number; x: number; y: number; w: number; h: number };

let onSync: ((page: number, x: number, y: number, clicked?: Clicked) => void) | null = null;
export function onSyncClick(fn: typeof onSync) {
  onSync = fn;
}

/** The word a double-click selected, with the text around it on the page. */
function clickedWord(): Clicked | undefined {
  const s = getSelection();
  const layer = s?.anchorNode?.parentElement?.closest(".textLayer");
  if (!s?.rangeCount || !layer || !s.toString().trim()) return;
  const range = s.getRangeAt(0);
  const texts: Text[] = [];
  const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode()); ) texts.push(n as Text);
  const i = texts.indexOf(range.startContainer as Text);
  if (i < 0) return;
  const word = s.toString().trim();
  const node = texts[i].data;
  const join = (t: Text[]) => t.map((x) => x.data).join(" ");
  return {
    word,
    before: `${join(texts.slice(Math.max(0, i - 20), i))} ${node.slice(0, range.startOffset)}`,
    after: `${node.slice(range.startOffset + word.length)} ${join(texts.slice(i + 1, i + 21))}`,
  };
}

// Double-click a word, or ⌘-click, in the PDF -> source (inverse search).
container.addEventListener("click", (e) => (onWindows ? e.ctrlKey : e.metaKey) && syncAt(e));
container.addEventListener("dblclick", (e) => {
  const clicked = e.metaKey || (onWindows && e.ctrlKey) ? undefined : clickedWord();
  if (clicked) syncAt(e, clicked);
});
function syncAt(e: MouseEvent, clicked?: Clicked) {
  if (!onSync) return;
  const div = (e.target as Element).closest<HTMLElement>(".page");
  if (!div) return;
  e.preventDefault();
  const page = Number(div.dataset.pageNumber);
  const pv = viewer.getPageView(page - 1);
  const r = div.getBoundingClientRect();
  const [px, py] = pv.viewport.convertToPdfPoint(e.clientX - r.left - div.clientLeft, e.clientY - r.top - div.clientTop);
  const [x0, , , y1] = pv.pdfPage.view;
  onSync(page, px - x0, y1 - py, clicked);
}

const bar = document.querySelector<HTMLFormElement>("#pdf-find")!;
const query = bar.querySelector("input")!;
const count = bar.querySelector("output")!;

function find(previous: boolean) {
  eventBus.dispatch("find", {
    source: bar, type: "again", query: query.value, findPrevious: previous, highlightAll: true,
    caseSensitive: false, entireWord: false, matchDiacritics: false,
  });
}
type Matches = { matchesCount: { current: number; total: number } };
const showCount = ({ matchesCount: { current, total } }: Matches) =>
  (count.textContent = !query.value ? "" : total ? `${current} of ${total}` : "Not found");
eventBus.on("updatefindmatchescount", showCount);
eventBus.on("updatefindcontrolstate", showCount);

function closeFind() {
  bar.hidden = true;
  eventBus.dispatch("findbarclose", { source: bar });
}
bar.addEventListener("submit", (e) => (e.preventDefault(), find(false)));
bar.addEventListener("click", (e) => {
  const { value } = e.target as HTMLButtonElement;
  if (value === "prev") find(true);
  if (value === "close") closeFind();
});
bar.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeFind();
  else if (e.key === "Enter" && e.shiftKey) (e.preventDefault(), find(true));
});

/** View → Find in PDF. */
export function openFind() {
  bar.hidden = false;
  query.focus();
  query.select();
}

/** Draw the first page of a PDF figure, for the image preview. */
export async function drawPage(data: ArrayBuffer, canvas: HTMLCanvasElement) {
  const task = getDocument({ data });
  const page = await (await task.promise).getPage(1);
  const natural = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(4, 1600 / Math.max(natural.width, natural.height)) });
  Object.assign(canvas, { width: viewport.width, height: viewport.height });
  await page.render({ canvas, viewport }).promise;
  await task.destroy();
}

export async function countPages(data: ArrayBuffer): Promise<number> {
  const task = getDocument({ data });
  const { numPages } = await task.promise;
  await task.destroy();
  return numPages;
}

/** The first page's text and what the file says about itself, to recognise a paper. */
export async function readFirstPage(data: ArrayBuffer): Promise<FirstPage> {
  const task = getDocument({ data });
  try {
    const doc = await task.promise;
    const { info, metadata } = await doc.getMetadata();
    const lines: FirstPage["lines"] = [];
    let open = false; // the last line goes on
    for (const item of (await (await doc.getPage(1)).getTextContent()).items) {
      if (!("str" in item)) continue;
      const upright = Math.abs(item.transform[1]) < 0.1; // arXiv's stamp runs up the margin in big letters
      const size = upright ? Math.round(item.height) : 0;
      const last = lines[lines.length - 1];
      if (open && last) {
        last.text += item.str;
        last.size = Math.max(last.size, size);
      } else {
        lines.push({ text: item.str, size });
      }
      open = !item.hasEOL;
    }
    const meta = (name: string) => String(metadata?.get(name) ?? "");
    return { title: String((info as { Title?: string }).Title ?? ""), doi: (meta("prism:doi") || meta("dc:identifier")).replace(/^doi:\s*/i, ""), lines };
  } finally {
    await task.destroy();
  }
}

/** View → Zoom In/Out PDF (factor) or Fit Width. */
export function zoom(step: number | "fit") {
  if (step === "fit") viewer.currentScaleValue = "page-width";
  else viewer.currentScale = Math.min(5, Math.max(0.25, viewer.currentScale * step));
}

/** Scroll to a SyncTeX spot and flash it (forward search). */
export function reveal(s: Spot) {
  const pv = viewer.getPageView(s.page - 1);
  if (!pv) return;
  const [x0, , , y1] = pv.pdfPage.view;
  // XYZ with null zoom keeps the current zoom; leave some room above the line.
  viewer.scrollPageIntoView({ pageNumber: s.page, destArray: [null, { name: "XYZ" }, x0, y1 - s.y + 60, null] });
  const [ax, ay] = pv.viewport.convertToViewportPoint(x0 + s.x, y1 - s.y);
  const [bx, by] = pv.viewport.convertToViewportPoint(x0 + s.x + s.w, y1 - s.y - s.h);
  const flash = document.createElement("div");
  flash.className = "sync-flash";
  Object.assign(flash.style, {
    left: `${Math.min(ax, bx)}px`, top: `${Math.min(ay, by)}px`,
    width: `${Math.abs(bx - ax)}px`, height: `${Math.abs(by - ay)}px`,
  });
  pv.div.append(flash);
  setTimeout(() => flash.remove(), 1500);
}

/** Take the PDF away: another paper is open now. */
export async function clearPdf() {
  closeFind();
  viewer.setDocument(null as never); // its types leave out null, which it accepts
  linkService.setDocument(null);
  const old = current;
  current = null;
  await old?.destroy();
}

/** Show a (re)built PDF, keeping zoom and scroll position. */
export async function showPdf(data: ArrayBuffer) {
  const task = getDocument({ data });
  const doc = await task.promise;
  const { scrollTop, scrollLeft } = container;
  const scale = current ? viewer.currentScaleValue : "page-width";

  eventBus.on("pagesinit", () => {
    viewer.currentScaleValue = scale;
    container.scrollTo(scrollLeft, scrollTop);
  }, { once: true });

  viewer.setDocument(doc);
  linkService.setDocument(doc);
  await current?.destroy();
  current = task;
}
