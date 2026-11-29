# Tagged Japanese PDF

Use a tagged PDF when the reader needs to navigate text by headings, interpret figures and tables, or read in an order that follows the document structure. Ask for the intended use before choosing a format.

Check the connected Runtime for a verified tagged profile. The Japanese template uses LuaLaTeX, the Japanese collection, and the `article` class. Test package compatibility before changing the class or packages in an existing document. Keep the original saved revision.

- Use real headings and lists. Check that the reading order follows the argument.
- Describe informative figures in the context of the adjacent text. Identify decorative graphics as such. Check alt text against the original figure.
- Identify data-table headers, including when a table spans pages.
- Review how fractions, subscripts, integrals, and matrices are represented and read.
- Record the exact PDF digest. Keep machine checks, checks in a reader or assistive technology, and comparison with the original content separate.

The [Japanese example](../assets/japanese-tagged.tex) is available as the `japanese-tagged` guide topic. Use `list_authoring_profiles` for the profile version, package scope and Runtime evidence. Check the saved entrypoint with `check_document_requirements`. Save changes as a new revision and compare the content and appearance before adopting it.

Use the [semantic fixture](../assets/japanese-tagged-semantics.tex) via the `japanese-tagged-semantics` topic to exercise advanced table and MathML tagging. Its extra packages require separate Runtime testing.

1. Download the canonical Job PDF and verify its SHA-256. Request the quality report for that Job and hash to inspect the PDF syntax and structure observations.
2. Open that PDF in Adobe Acrobat Reader with NVDA on Windows. Record both versions and the navigation steps. Read from the start, move by heading and list item, then navigate through table cells across the page break. Check that 「温度（摂氏）」 applies to both measurement columns and that 「開始」 and 「終了」 apply to their respective cells on each page. The repeated headers should preserve these associations without interrupting reading.
3. Compare the informative figure’s description with its axes, units and endpoints (20 °C at 0 min and 24 °C at 2 min). Verify that the decorative line is skipped. Record which source was compared and whether any description was AI-generated.
4. Review MathML for inline subscripts, the fraction and its denominator, integral limits and exponent, matrix rows and columns, and both branches of the piecewise function. Compare each interpretation with the source and its definitions of the variables. Record unsupported navigation or speech separately from the structure comparison.

Use `record_project_pdf_review` on a saved profile revision to attach `accessibility.readingOrder` and item-level `accessibility.content` evidence. Identify each item and page in the record. Use `not_checked` where no comparison was made and `unsupported` where the viewer or assistive technology cannot carry out a check. The most recent accessibility record for the exact target is available in the Job quality report. PDF/UA and PDF/A conformance require their own validation.

See the [LaTeX Project tagging instructions](https://tagging-project.latex-project.org/documentation/usage-instructions).
