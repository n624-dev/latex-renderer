# Reviewing the final PDF

A successful compile establishes that TeX produced output. Record the remaining checks separately.

1. **Diagnostics.** Read errors and warnings, including font substitution, missing glyphs, unresolved references, bibliography problems, and text outside its box. In `get_render_diagnostics`, pass `diagnostics.coverage.nextOffset` as `offset` to continue. Where a message shows `logLine`, use it as `startLine` in `read_render_log`, or read the downloaded log. Check the log if the output indicates omitted warnings. Use `texPass.isFinal` where available to distinguish an intermediate warning from one in the final TeX pass.
2. **Pages.** Get the declared page count from the PDF and track the physical pages actually reviewed. Retrieve pages using the Remote or Local workflow. Check hierarchy, clipping, spacing, blank areas, and page breaks. Zoom in when subscripts, thin lines, or table labels are too small. After re-rendering, check every page of the final PDF, including later pages whose page breaks may have shifted.
3. **Content.** Match signs, bounds, subscripts, variable names, table values, graph labels, and units to the source. Check that required material is present and excluded material stays excluded. Keep ambiguous source material explicit.
4. **Delivery.** Record the saved revision, Job, and PDF digest when available. Supply the PDF from that Job. Identify uninspected pages, warnings accepted by the user, and any content you could not verify.

An intentional blank area, a ragged paragraph, or a font that is present but unused may be appropriate. Assess the actual document and the user's requirements.

When the connection offers PDF inspection tools, use these with the exact Job ID and PDF digest.

- `request_render_quality_report` checks PDF structure, page information, fonts, extracted text, and outlines without recompiling TeX. Poll `get_render_quality_report` and use its `report.nextCursors` for remaining chunks. Use visual review and source comparison to establish the correctness of the content.
- When particular fonts are required and the tool accepts `renderedPdf`, call `check_document_requirements` again after the quality report is ready. Pass the exact Job ID and PDF digest, and a `postScriptName` for each font if you know it. `not_listed` in `renderedPdfFonts` means that the PDF does not name that font, so look for a substitution. `listed` does not show where the font is used, and embedded figures can add names. Treat `not_checked` as open and review the pages.
- Request both quality reports before calling `compare_render_quality`. Raster sampling pairs physical pages at up to 512 pixels on the longest side. Compare the text and mathematics with the source.
- `get_render_preview_sheet` lays out up to four physical pages from left to right in the requested order. Poll with the same page list. Use full-size pages or crops for small details.
- `get_render_preview_crop` uses a physical page number and 0–1 fractions from the displayed page’s top left. It renders the requested region at bounded resolution. When the tool accepts `compareTo`, supply a second Job ID and PDF digest to compare crops. The same page number and rectangle apply to both PDFs, and you should check whether the regions correspond. The second crop’s status is in `comparison`. Images arrive in primary then comparison order, with unavailable crops skipped.
- `locate_render_source` uses unrotated points from the page’s top left before any viewer rotation or cropping. Repeat the same query until ready. It requires a retained source map for that PDF.
