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

class RetiredAssetsError extends Error {}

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

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly controls: Controls,
    private readonly message: (
      key: "pngUnavailable" | "pdfUnavailable",
    ) => string,
    /** The displayed PDF cannot show this page without its old release. */
    private readonly retired: (page: number) => void,
  ) {
    controls.previous.addEventListener("click", () => void this.navigate(-1));
    controls.next.addEventListener("click", () => void this.navigate(1));
  }

  async show(url: string, signal: AbortSignal): Promise<boolean> {
    const generation = this.startDisplay();
    const current = () => !signal.aborted && generation === this.generation;
    const resource = assets + "pdf.mjs";
    let dispose: (() => Promise<void>) | undefined;
    const abort = () => {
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
      this.controls.download.href = url;
      this.controls.download.hidden = false;
      this.controls.error.hidden = true;
      accepted = true;
      void previous?.destroy().catch(() => {});
      return true;
    } catch (error) {
      if (current()) this.report(error);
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
    signal: AbortSignal,
    requestedPage = this.page,
  ): Promise<boolean> {
    const generation = this.startDisplay();
    const abort = () => this.finishDisplay(generation);
    signal.addEventListener("abort", abort, { once: true });
    const page = Math.min(requestedPage, source.pageCount);
    try {
      if (
        !(await this.paintPng(source, page, signal, generation)) ||
        signal.aborted ||
        generation !== this.generation
      )
        return false;
      const previous = this.displayed;
      delete this.document;
      delete this.displayed;
      this.png = source;
      this.controls.download.href = source.pdf;
      this.controls.download.hidden = false;
      void previous?.destroy().catch(() => {});
      return true;
    } finally {
      signal.removeEventListener("abort", abort);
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
      if (page > 0 && page <= this.png.pageCount)
        await this.paintPng(this.png, page, AbortSignal.timeout(12000));
      return;
    }
    if (!doc || page < 1 || page > doc.numPages) return;
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    try {
      if (await this.paint(doc, page, current, this.assetStatus)) {
        this.page = page;
        this.controls.error.hidden = true;
        this.updateButtons();
      }
    } catch (error) {
      if (!current()) return;
      if (error instanceof RetiredAssetsError) this.retired(page);
      else this.report(error);
    }
  }

  private async paintPng(
    source: PngSource,
    page: number,
    signal: AbortSignal,
    generation = ++this.generation,
  ): Promise<boolean> {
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
          if (signal.aborted || generation !== this.generation) return false;
          continue;
        }
        if (
          !response.ok ||
          response.headers.get("content-type") !== "image/png"
        )
          throw new Error(this.message("pngUnavailable"));
        const image = await createImageBitmap(await response.blob());
        try {
          if (generation !== this.generation || signal.aborted) return false;
          const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
          this.canvas.width = Math.ceil(image.width * scale);
          this.canvas.height = Math.ceil(image.height * scale);
          this.canvas
            .getContext("2d")
            ?.drawImage(image, 0, 0, this.canvas.width, this.canvas.height);
          this.canvas.hidden = false;
          this.canvas.setAttribute(
            "aria-label",
            `PNG ${page} / ${source.pageCount}`,
          );
          this.controls.error.hidden = true;
          this.page = page;
          this.updateButtons();
          return true;
        } finally {
          image.close();
        }
      }
    } catch (error) {
      if (
        generation === this.generation &&
        (!signal.aborted ||
          (signal.reason instanceof DOMException &&
            signal.reason.name === "TimeoutError"))
      )
        this.report(error);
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
    if (!current()) return false;
    const size = page.getViewport({ scale: 1 });
    const available = this.canvas.parentElement?.clientWidth || size.width;
    const scale = Math.min(
      (available * Math.min(devicePixelRatio || 1, 2)) / size.width,
      2048 / Math.max(size.width, size.height),
    );
    const viewport = page.getViewport({ scale });
    const candidate = document.createElement("canvas");
    candidate.width = Math.ceil(viewport.width);
    candidate.height = Math.ceil(viewport.height);
    this.painting?.cancel();
    const task = page.render({ canvas: candidate, viewport });
    this.painting = task;
    try {
      await task.promise;
      if (!current()) return false;
      // The worker loads image decoders itself and reports a failure as null.
      const undecoded = [...page.objs, ...page.commonObjs].some(
        ([, data]) => data === null,
      );
      if (assetStatus.missing || undecoded) {
        if (await this.assetsMissing(AbortSignal.timeout(5000)))
          throw new RetiredAssetsError(this.message("pdfUnavailable"));
        if (!current()) return false;
      }
      this.canvas.width = candidate.width;
      this.canvas.height = candidate.height;
      this.canvas.getContext("2d")?.drawImage(candidate, 0, 0);
      this.canvas.hidden = false;
      this.canvas.setAttribute("aria-label", `PDF ${number} / ${doc.numPages}`);
      return true;
    } finally {
      if (this.painting === task) delete this.painting;
      candidate.width = candidate.height = 0;
      page.cleanup();
    }
  }

  private updateButtons() {
    const count = this.document?.numPages ?? this.png?.pageCount ?? 0;
    this.controls.page.textContent = count ? `${this.page} / ${count}` : "";
    this.controls.previous.disabled =
      this.pendingDisplay !== undefined || this.page < 2;
    this.controls.next.disabled =
      this.pendingDisplay !== undefined || this.page >= count;
  }

  private report(error: unknown) {
    this.controls.error.textContent =
      error instanceof Error ? error.message : this.message("pdfUnavailable");
    this.controls.error.hidden = false;
  }

  private startDisplay() {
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

  async destroy() {
    ++this.generation;
    this.painting?.cancel();
    await this.loading?.();
    await this.displayed?.destroy().catch(() => {});
  }
}
