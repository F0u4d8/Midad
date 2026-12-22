// The legacy build also runs on the older WebKit of macOS versions before the newest one.
import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import workerSrc from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerSrc;

const container = document.querySelector<HTMLDivElement>("#pdf")!;
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
// PDFViewer only renders visible pages, so long documents stay cheap.
const viewer = new PDFViewer({ container, eventBus, linkService });
linkService.setViewer(viewer);

let current: PDFDocumentLoadingTask | null = null;

/** A typeset line from SyncTeX: PDF points, origin at the page's top-left. */
export type Spot = { page: number; x: number; y: number; w: number; h: number };

let onSync: ((page: number, x: number, y: number) => void) | null = null;
export function onSyncClick(fn: typeof onSync) {
  onSync = fn;
}

// ⌘-click in the PDF -> source (inverse search).
container.addEventListener("click", (e) => {
  if (!e.metaKey || !onSync) return;
  const div = (e.target as Element).closest<HTMLElement>(".page");
  if (!div) return;
  e.preventDefault();
  const page = Number(div.dataset.pageNumber);
  const pv = viewer.getPageView(page - 1);
  const r = div.getBoundingClientRect();
  const [px, py] = pv.viewport.convertToPdfPoint(e.clientX - r.left - div.clientLeft, e.clientY - r.top - div.clientTop);
  const [x0, , , y1] = pv.pdfPage.view;
  onSync(page, px - x0, y1 - py);
});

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
  const [ax, ay, bx, by] = pv.viewport.convertToViewportRectangle([x0 + s.x, y1 - s.y, x0 + s.x + s.w, y1 - s.y - s.h]);
  const flash = document.createElement("div");
  flash.className = "sync-flash";
  Object.assign(flash.style, {
    left: `${Math.min(ax, bx)}px`, top: `${Math.min(ay, by)}px`,
    width: `${Math.abs(bx - ax)}px`, height: `${Math.abs(by - ay)}px`,
  });
  pv.div.append(flash);
  setTimeout(() => flash.remove(), 1500);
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
