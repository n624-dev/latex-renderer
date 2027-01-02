import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";

const assets = new URL("./pdf/", import.meta.url).href;
type Controls = {
  page: HTMLElement;
  previous: HTMLButtonElement;
  next: HTMLButtonElement;
  download: HTMLAnchorElement;
  error: HTMLElement;
};
type PngSource = {
  pdf: string;
  pageCount: number;
  path: (page: number) => string;
  failed: (page: number) => void;
};

type AssetStatus = { missing: boolean };
type AssetKind = "cMapUrl" | "standardFontDataUrl" | "wasmUrl";

/** PDF.js draws a page without the affected text when this data is missing. */
function binaryDataFactory(status: AssetStatus) {
  return class {
    constructor(private readonly urls: Record<AssetKind, string | null>) {}

    async fetch({ kind, filename }: { kind: AssetKind; filename: string }) {
      const response = await fetch(`${this.urls[kind] ?? ""}${filename}`);
      if (response.status === 404) status.missing = true;
      if (!response.ok) throw new Error(`Unable to load ${filename}`);
      return new Uint8Array(await response.arrayBuffer());
    }
  };
}

/** Paint one page at a time and keep the last complete preview on a failed build. */
export class EditorPreview {
  private document?: PDFDocumentProxy;
  private displayed?: PDFDocumentLoadingTask;
  private assetStatus: AssetStatus = { missing: false };
  private loading?: () => Promise<void>;
  private painting?: RenderTask;
  private png?: PngSource;
  private page = 1;
  private generation = 0;
  private pendingDisplay?: number;
  private pngRequest?: AbortController;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly controls: Controls,
    private readonly message: (
      key: "pngUnavailable" | "previewPage",
      args?: Readonly<Record<string, string | number>>,
    ) => string,
    private readonly fallback: (page: number) => void,
  ) {
    const options = { signal: this.lifetime.signal };
    controls.previous.addEventListener(
      "click",
      () => void this.navigate(-1),
      options,
    );
    controls.next.addEventListener(
      "click",
      () => void this.navigate(1),
      options,
    );
  }

  updateLabel() {
    const total = this.document?.numPages ?? this.png?.pageCount;
    if (!total) return;
    this.canvas.setAttribute(
      "aria-label",
      this.message("previewPage", {
        format: this.png ? "PNG" : "PDF",
        page: this.page,
        total,
      }),
    );
  }

  async show(url: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || this.lifetime.signal.aborted) return false;
    const generation = this.startDisplay();
    const current = () => !signal.aborted && generation === this.generation;
    const resource = assets + "pdf.mjs";
    let dispose: (() => Promise<void>) | undefined;
    const abort = () => {
      if (generation === this.generation) this.painting?.cancel();
      this.finishDisplay(generation);
      void dispose?.();
    };
    signal.addEventListener("abort", abort, { once: true });
    const assetStatus: AssetStatus = { missing: false };
    let accepted = false;
    try {
      const pdf = (await import(resource)) as typeof import("pdfjs-dist");
      if (!current()) return false;
      pdf.GlobalWorkerOptions.workerSrc = assets + "pdf.worker.mjs";
      const task = pdf.getDocument({
        url,
        cMapUrl: assets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/",
        iccUrl: assets + "iccs/",
        wasmUrl: assets + "wasm/",
        useWasm: false,
        // Fetch on the page to detect assets removed by a server update.
        useWorkerFetch: false,
        BinaryDataFactory: binaryDataFactory(assetStatus),
        disableAutoFetch: true,
        disableStream: true,
        canvasMaxAreaInBytes: 16 * 1024 * 1024,
      });
      let disposal: Promise<void> | undefined;
      dispose = () => (disposal ??= task.destroy().catch(() => {}));
      this.loading = dispose;
      const document = await task.promise;
      const page = Math.min(this.page, document.numPages);
      if (
        !(await this.paint(document, page, current, assetStatus)) ||
        !current()
      )
        return false;
      const previous = this.displayed;
      delete this.png;
      this.document = document;
      this.displayed = task;
      this.assetStatus = assetStatus;
      this.page = page;
      this.updateLabel();
      this.controls.download.href = url;
      this.controls.download.hidden = false;
      this.controls.error.hidden = true;
      accepted = true;
      void previous?.destroy().catch(() => {});
      return true;
    } catch {
      return false;
    } finally {
      signal.removeEventListener("abort", abort);
      if (this.loading === dispose) delete this.loading;
      this.finishDisplay(generation);
      if (!accepted) void dispose?.();
    }
  }

  async showPng(
    source: PngSource,
    caller: AbortSignal,
    requestedPage = this.page,
  ): Promise<boolean> {
    if (caller.aborted || this.lifetime.signal.aborted) return false;
    const generation = this.startDisplay();
    this.pngRequest = new AbortController();
    const signal = AbortSignal.any([
      caller,
      this.pngRequest.signal,
      AbortSignal.timeout(12000),
    ]);
    const abort = () => this.finishDisplay(generation);
    signal.addEventListener("abort", abort, { once: true });
    const page = Math.min(requestedPage, source.pageCount);
    try {
      const current = () => !caller.aborted && generation === this.generation;
      const painted = await this.paintPng(source, page, signal, generation);
      // A timeout belongs to this request. A cancellation or newer display
      // must leave the current page and its controls alone.
      if (!current()) return false;
      if (!painted || signal.aborted) {
        void this.clearDisplayed();
        source.failed(page);
        return false;
      }
      const previous = this.displayed;
      delete this.document;
      delete this.displayed;
      this.png = source;
      this.page = page;
      this.updateLabel();
      this.controls.download.href = source.pdf;
      this.controls.download.hidden = false;
      void previous?.destroy().catch(() => {});
      return true;
    } finally {
      signal.removeEventListener("abort", abort);
      if (generation === this.generation) delete this.pngRequest;
      this.finishDisplay(generation);
    }
  }

  async assetsMissing(signal: AbortSignal): Promise<boolean> {
    const responses = await Promise.allSettled(
      ["pdf.mjs", "pdf.worker.mjs"].map((file) =>
        fetch(assets + file, { method: "HEAD", cache: "no-store", signal }),
      ),
    );
    return responses.some(
      (result) => result.status === "fulfilled" && result.value.status === 404,
    );
  }

  private async navigate(step: number) {
    if (this.pendingDisplay !== undefined) return;
    const doc = this.document;
    const page = this.page + step;
    if (this.png) {
      if (page < 1 || page > this.png.pageCount) return;
      await this.showPng(this.png, this.lifetime.signal, page);
      return;
    }
    if (!doc || page < 1 || page > doc.numPages) return;
    this.painting?.cancel();
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    try {
      if (await this.paint(doc, page, current, this.assetStatus)) {
        this.page = page;
        this.updateLabel();
        this.controls.error.hidden = true;
        this.updateButtons();
      }
    } catch {
      if (current()) this.fallback(page);
    }
  }

  private async paintPng(
    source: PngSource,
    page: number,
    signal: AbortSignal,
    generation: number,
  ): Promise<boolean> {
    const current = () => !signal.aborted && generation === this.generation;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await fetch(source.path(page), {
          signal,
          redirect: "error",
        });
        if (
          response.status === 503 &&
          response.headers.get("X-Renderer-Error") !== "LOCKDOWN" &&
          attempt < 2
        ) {
          await response.body?.cancel();
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (!current()) return false;
          continue;
        }
        if (
          !response.ok ||
          response.headers.get("content-type") !== "image/png"
        )
          throw new Error(this.message("pngUnavailable"));
        const blob = await response.blob();
        if (!current()) return false;
        const image = await createImageBitmap(blob);
        try {
          if (!current()) return false;
          const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
          this.draw(
            image,
            Math.ceil(image.width * scale),
            Math.ceil(image.height * scale),
          );
          this.controls.error.hidden = true;
          return true;
        } finally {
          image.close();
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  private async paint(
    doc: PDFDocumentProxy,
    number: number,
    current: () => boolean,
    assetStatus: AssetStatus,
  ) {
    if (!current()) return false;
    const page = await doc.getPage(number);
    let candidate: HTMLCanvasElement | undefined;
    let task: RenderTask | undefined;
    try {
      if (!current()) return false;
      const size = page.getViewport({ scale: 1 });
      const available = this.canvas.parentElement?.clientWidth || size.width;
      const scale = Math.min(
        (available * Math.min(devicePixelRatio || 1, 2)) / size.width,
        2048 / Math.max(size.width, size.height),
      );
      const viewport = page.getViewport({ scale });
      candidate = document.createElement("canvas");
      candidate.width = Math.ceil(viewport.width);
      candidate.height = Math.ceil(viewport.height);
      task = page.render({ canvas: candidate, viewport });
      this.painting = task;
      await task.promise;
      if (!current()) return false;
      // The worker reports failed image decoding as a null object.
      if (
        assetStatus.missing ||
        [...page.objs, ...page.commonObjs].some(([, data]) => data === null)
      )
        throw new Error("Incomplete PDF page");
      this.draw(candidate, candidate.width, candidate.height);
      return true;
    } finally {
      if (this.painting === task) delete this.painting;
      if (candidate) candidate.width = candidate.height = 0;
      page.cleanup();
    }
  }

  private draw(image: CanvasImageSource, width: number, height: number) {
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    this.canvas.width = width;
    this.canvas.height = height;
    context.drawImage(image, 0, 0, width, height);
    this.canvas.hidden = false;
  }

  private updateButtons() {
    const count = this.document?.numPages ?? this.png?.pageCount ?? 0;
    this.controls.page.textContent = count ? `${this.page} / ${count}` : "";
    this.controls.previous.disabled =
      this.pendingDisplay !== undefined || !count || this.page < 2;
    this.controls.next.disabled =
      this.pendingDisplay !== undefined || this.page >= count;
  }

  private startDisplay() {
    this.pngRequest?.abort();
    const loading = this.loading;
    delete this.loading;
    void loading?.();
    this.painting?.cancel();
    this.pendingDisplay = ++this.generation;
    this.updateButtons();
    return this.generation;
  }

  private finishDisplay(generation: number) {
    if (this.pendingDisplay !== generation) return;
    delete this.pendingDisplay;
    this.updateButtons();
  }

  private clearDisplayed() {
    const displayed = this.displayed;
    delete this.displayed;
    delete this.document;
    delete this.png;
    this.canvas.hidden = true;
    this.canvas.width = this.canvas.height = 0;
    this.canvas.removeAttribute("aria-label");
    this.controls.download.hidden = true;
    this.controls.download.removeAttribute("href");
    this.updateButtons();
    return displayed?.destroy().catch(() => {});
  }

  async destroy() {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.pngRequest?.abort();
    ++this.generation;
    this.painting?.cancel();
    const loading = this.loading;
    delete this.loading;
    delete this.pendingDisplay;
    await Promise.all([loading?.(), this.clearDisplayed()]);
  }
}
