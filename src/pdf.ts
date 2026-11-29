import { GlobalWorkerOptions, getDocument, type PDFDocumentLoadingTask } from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerSrc;

const container = document.querySelector<HTMLDivElement>("#pdf")!;
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
// PDFViewer only renders visible pages, so long documents stay cheap.
const viewer = new PDFViewer({ container, eventBus, linkService });
linkService.setViewer(viewer);

let current: PDFDocumentLoadingTask | null = null;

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
