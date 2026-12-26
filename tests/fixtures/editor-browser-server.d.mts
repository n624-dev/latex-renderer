export interface EditorBrowserRequest {
  method: string;
  path: string;
  status: number;
  cacheControl: string | null;
  elapsedMs: number;
}

export function startEditorBrowserFixture(options?: {
  saveConflict?: boolean;
  renderFailure?: boolean;
  nextEditorAssetsDirectory?: URL;
  onRequest?(event: EditorBrowserRequest): void;
}): Promise<{
  origin: string;
  editorPath: string;
  state: Readonly<{ text: string; version: number }> & {
    /** Pages in the PDF served for the latest Job. */
    pages: Array<"plain" | "cmap" | "image">;
    /** The latest preview Job. */
    job: { jobId: string; version: number; status: string } | null;
  };
  activateUpdate(): void;
  close(): Promise<void>;
}>;
