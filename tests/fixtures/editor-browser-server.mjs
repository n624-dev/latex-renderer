import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createRequire } from "node:module";
import { URL } from "node:url";

const require = createRequire(
  new URL("../../apps/admin-web/package.json", import.meta.url),
);
const { createAdaptorServer } = require("@hono/node-server");
const projectId = `project_${"a".repeat(32)}`;
const draftPath = `/app/api/v1/projects/${projectId}/draft`;

/**
 * Build one page for each entry. A "cmap" page selects a font with a predefined
 * CMap and an "image" page draws a CCITT image, so PDF.js requests another
 * asset when it draws the page.
 */
function makePdf(pages = ["plain"]) {
  const plain = "0 0 0 rg\n10 10 50 50 re f\n";
  const cmap = "BT /F1 24 Tf 20 100 Td <3042> Tj ET\n";
  const image = "q 50 0 0 50 20 100 cm /I1 Do Q\n";
  const pageIds = pages.map((_, index) => 7 + index * 2);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /UniJIS-UTF16-H /DescendantFonts [4 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 5 0 R >>",
    "<< /Type /FontDescriptor /FontName /Fixture /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
    // One V0 code for each white row, then the end of the block.
    "<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter [/ASCIIHexDecode /CCITTFaxDecode] /DecodeParms [null << /K -1 /Columns 8 /Rows 8 >>] /Length 9 >>\nstream\nFF001001>\nendstream",
    ...pages.flatMap((page, index) => {
      const stream = { plain, cmap, image }[page];
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 250] /Resources << /Font << /F1 3 0 R >> /XObject << /I1 6 0 R >> >> /Contents ${8 + index * 2} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
      ];
    }),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(
    pdf +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}

/** Serve the built Web application with a test-only, in-memory API. */
export async function startEditorBrowserFixture({
  saveConflict = false,
  renderFailure = false,
  nextEditorAssetsDirectory,
  onRequest,
} = {}) {
  // Serve the emitted scripts with native Node. Vitest's import rewriting
  // changes the function strings sent by the application.
  const { createWebApp } = require("./dist/app.js");
  const { createEditorAssets } = require("./dist/editor-assets.js");
  const distribution = {
    version: "1.0.0",
    archiveName: "fixture.zip",
    archive: new Uint8Array(),
  };
  let app = createWebApp(distribution);
  const nextApp =
    nextEditorAssetsDirectory &&
    createWebApp(
      distribution,
      undefined,
      createEditorAssets(nextEditorAssetsDirectory),
    );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
    "base64",
  );
  const state = {
    text: "\\documentclass{article}\n\\begin{document}\nOriginal\n\\end{document}",
    version: 1,
    pages: ["plain"],
    job: null,
  };
  const draft = () => ({
    version: state.version,
    entrypoint: "main.tex",
    engine: "lualatex",
    files: [{ path: "main.tex" }],
  });
  const json = (value, status = 200) =>
    globalThis.Response.json(value, { status });
  async function respond(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    if (path === "/auth/config")
      return json({ backend: "native", methods: [{ id: "password" }] });
    if (path === "/auth/password/login" && method === "POST")
      return json({ error: { code: "INVALID_CREDENTIALS" } }, 401);
    if (path === "/auth/session") return json({ csrfToken: "fixture-csrf" });
    if (path === "/app/api/v1/me") return json({ isAdmin: false });
    if (path === "/app/api/v1/environment")
      return json({ engines: ["lualatex"] });
    if (path === draftPath.slice(0, -6))
      return json({ displayName: "Sample project", revisions: [] });
    if (path === draftPath) return json(draft());
    if (path === draftPath + "/file") {
      if (method === "GET")
        return json({ text: state.text, version: state.version });
      if (method === "PUT") {
        const input = await request.json();
        if (saveConflict || state.version !== input.version)
          return json({ error: { code: "DRAFT_VERSION_CONFLICT" } }, 409);
        state.text = input.text;
        state.version++;
        return json(draft());
      }
    }
    if (path === draftPath + "/preview") {
      if (method === "GET")
        return json({
          latest: state.job,
          successful:
            !renderFailure && state.job
              ? { ...state.job, pageCount: state.pages.length }
              : null,
        });
      if (method === "POST") {
        const { version } = await request.json();
        if (version !== state.version)
          return json({ error: { code: "DRAFT_VERSION_CONFLICT" } }, 409);
        state.job = {
          jobId: `job_${String(version).padStart(32, "0")}`,
          version,
          status: renderFailure ? "failed" : "succeeded",
        };
        return json(state.job);
      }
    }
    if (path.startsWith("/app/api/v1/jobs/") && state.job) {
      const jobPath = `/app/api/v1/jobs/${state.job.jobId}`;
      if (path === jobPath)
        return json({
          status: state.job.status,
          pdfPageCount: state.pages.length,
        });
      if (path === jobPath + "/artifacts/errors.json")
        return json({
          errors: [
            {
              file: "main.tex",
              line: 2,
              message: "Undefined control sequence",
            },
          ],
        });
      if (path === jobPath + "/artifacts/result.pdf")
        return new globalThis.Response(makePdf(state.pages), {
          headers: { "Content-Type": "application/pdf" },
        });
      if (
        state.pages.some(
          (_, index) => path === `${jobPath}/previews/page-${index + 1}.png`,
        )
      )
        return new globalThis.Response(png, {
          headers: { "Content-Type": "image/png" },
        });
    }
    return app.fetch(request);
  }
  const server = createAdaptorServer({
    fetch: async (request) => {
      const started = Date.now();
      const response = await respond(request);
      onRequest?.({
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
        cacheControl: response.headers.get("Cache-Control"),
        elapsedMs: Date.now() - started,
      });
      return response;
    },
    overrideGlobalObjects: false,
    hostname: "127.0.0.1",
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    editorPath: `/app/projects/${projectId}/edit/`,
    state,
    activateUpdate() {
      if (!nextApp) throw new Error("No candidate editor assets configured");
      app = nextApp;
    },
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
