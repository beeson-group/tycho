import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

export async function pages(url: string, parent: HTMLElement, width: number, live: () => boolean): Promise<void> {
  const task = getDocument({ url });
  try {
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages && live(); n++) {
      const page = await doc.getPage(n);
      const unit = page.getViewport({ scale: 1 });
      const scale = (Math.max(320, width) * Math.min(2, window.devicePixelRatio || 1)) / unit.width;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      canvas.setAttribute('aria-label', `Page ${n}`);
      await page.render({ canvas, viewport, background: '#fff' }).promise;
      if (live()) parent.append(canvas);
    }
  } finally {
    void task.destroy();
  }
}
