---
slug: web
category: Web app
title: Edit and compile in the browser
description: Compile a TeX file or ZIP, edit project drafts, and download PDF and SVG output.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "f1450c2c61aa"
translatedFrom: "7088d0fc72bc"
---

## Convert files to a PDF {#ブラウザでpdfへ変換}

**Emergency stop** — New requests, views and downloads are blocked. Transfers stop. Running renders return to the queue until an administrator lifts the stop. Even a brief stop returns previews, PDF inspections and document probes to the queue.

1. Open the [web app](/app/) and sign in using the method your administrator provides.
2. Choose files or drop them onto the page.
   - For a self-contained document, choose its `.tex` file.
   - For images, bibliographies, or files referenced with commands such as `\input`, select all the files together or choose the folder under **Project folder**. You can also drop either onto the page, or use one `.zip`. See [supported files and ZIP layout](/en/docs/projects/).
   - If you select only `.tex` files, choose whether each is compiled as its own document or all of them together as one document. Together is preselected when `main.tex` is among them.
   - Hidden files and unsupported file types in a folder are not sent. The page lists them before you convert.
3. A `main.tex` at the top level is the main document (the entrypoint). If there is none and several `.tex` files are found, select the main document.
   - Before upload, the browser checks for missing files. If it finds one, it shows the file and line that refer to it. Choose **Add file** to put it at the expected path, or convert anyway. The check can miss names built with macros.
4. Choose **Convert to PDF**. The results page displays the completed PDF and page previews.

Choose a folder or ZIP and select **Upload without converting** to save a temporary Source without creating a Project or Job. Filter conversion history by status.

The browser counts jobs with unknown status toward the limit of three. If documents are waiting, choose **Send again** when the connection returns. The browser resumes checking accepted jobs.

On a phone, if you convert several documents separately, open **More** on the failed document’s row and select **Choose corrected files**.

To use an engine other than LuaLaTeX, open **Destination and output options** and select **Engine**. The [rendering environment](/app/environment/) lists available engines and shows which support verified PDF and SVG output. pLaTeX and upLaTeX require the Japanese collection on the server.

**Check fonts** Open the uploaded Source or the menu for a saved revision. A check uses the selected engine and fonts. It never downloads or replaces fonts. Save changes as a new revision. **Sample text (optional)** Use up to 32 characters. Some, such as emoji, count as two. Registration alone cannot confirm loading, shaping or PDF embedding. Check the log and PDF.

**[Fonts](/app/fonts/)** Check your storage here. Select a name to see the styles, date added and licence. Check the embedding restrictions for each style before sharing.

In [Admin Fonts](/admin/fonts/), expand an automatic update row to see the history of a shared font you added. Your other update histories appear below the list. Fonts owned by regular users are excluded from weekly updates.

**If deletion was deferred** The server kept the old version and will check again before trying to delete it.

Choose an allowed source. Search Google Fonts and Fontsource by name. For Fontsource, choose a subset. The latest WOFF2 version is used. For GitHub Releases, enter `owner/repository` and choose a file. The latest stable release is selected by default. File uploads have separate permission.

All styles and linked families are added together. Select fonts in conversion options or when saving a revision in the editor. Use LuaLaTeX or XeLaTeX. Variable fonts require LuaLaTeX. Select up to 16 groups. All styles together must fit within 64 files and 64 MiB. Save the revision to use these fonts in the next preview. Existing Jobs keep this version. Disabling blocks new conversions. Jobs and revisions that use it prevent deletion. After you delete a Project, its revisions no longer prevent font deletion.

Before rerunning, check the pinned filenames and versions in the result or the history menu. Rerunning leaves the original PDF unchanged. Unverified versions are never replaced with current ones. Conversion details also show the font family and style when available. See production details for fonts used in the PDF.

Uploads are private. Only administrators can share their own fonts. Share only if redistribution is allowed, because other users can read the original through TeX.

Check the terms for each file before sharing. The app lets you continue even if the terms prohibit sharing. As an administrator, you must decide whether you have permission.

## Edit a project {#ブラウザーで文書を編集する}

1. Open a document in [Projects](/app/projects/) and choose **Edit TeX**. A new project opens with an empty `main.tex`. You can also choose a template.
2. Edit the selected file. The editor saves your draft automatically. Choose **Attach a file** to add an image or bibliography and **Set as main document** to choose which `.tex` file to compile.
3. Leave **Auto compile** on to update the PDF when you pause typing. Choose **Compile** to update it immediately.
4. Choose **Save a revision** to keep the input in the project history. Choose **Edit from this revision** to start editing a saved version. If you have a working draft, the editor asks before replacing it.

Use **⋯** in the code pane to add files. Open **⋯** next to **Compile** for **Save a revision** and **Settings**. The PDF view menu offers zoom and PNG options.

If compilation fails, the editor keeps your draft and the last successful PDF. The preview identifies the draft that produced it. Select an error with a file name and line number to jump to that location. On a phone, switch between **Code**, **PDF**, and **Errors**. If the PDF is slow to display, choose **PNG (lightweight preview)**.

Temporary previews appear only in the editor. Choose **Save PDF** to keep a copy for later.

The editor uses UTF-8 text. For a Shift_JIS or EUC-JP file, open it in a text editor using the original encoding, check the text, and save a UTF-8 copy. Attach the copy with the same file name and confirm the replacement. **Display language** changes the editor language. Your account saves this setting independently of the document’s engine, fonts, and text.

## Get equations and TikZ diagrams as SVGs {#数式や-tikz-を-svg-で取得する}

1. Before converting, open **Destination and output options** and select **Also export math and TikZ as SVG**.
2. Download the PDF as soon as it is ready.
3. If the result shows **Partial success**, the PDF is ready but SVG extraction failed. Save the PDF first, then choose **Retry SVG only** if you still need the SVGs.

The server initially generates a PNG preview for the first page. Opening another page generates its preview. You can download the finished PDF while previews are being prepared. See [Get PDF, PNG, and SVG output](/en/docs/outputs/).

## Open previous documents and results {#以前の文書や結果を開く}

Times use your browser’s time zone. Where the offset changes, match ① or ② beside a time to the offsets below the heading.

- **[History](/app/history/)** shows conversion progress and output files. You can reopen a results page after closing your browser.
- **[Projects](/app/projects/)** lists saved documents and revisions. To compile a previous version, open the revision and choose **Convert again**.
- Open [Storage](/app/storage/) from the account menu. Results appear largest first. You can also sort newest or oldest first before choosing which results to delete. Download inputs outside projects first.
- **[Rendering environment](/app/environment/)** lets you search for LaTeX packages and fonts installed on the server. If you see an inventory warning, the results come from an unverified list. Package searches may also match distribution names and helper files.

History updates automatically. PDFs, previews and logs can expire separately. Expired conversions stay in history until the record expires. Deleting a conversion removes it from history. If conversion fails, check the original message. For saved revisions, follow the file and line link to the editor.

Open a conversion in History. **Production details** shows stage times and flags files and fonts reported by the document. Save the JSON for all recorded entries. Under **Compare PDFs**, choose another conversion of the same project. Metadata, extracted text and page images are checked separately. Unchecked items do not count as matches. Open a changed page in either preview.

Compare PDF font names, embedding and subsets separately from the registered versions pinned to each Job. No new inspection starts. Missing or partial records are skipped.

Owners can see why results are kept and when they expire in conversion and project details. Choose **Review changes** before saving. Check the affected result and compare its current and new deadlines. A count appears if any results expire immediately.

For new conversions, open the project. For one unprotected result, open its details. Choose **Change duration**. In **Retention (hours)**, enter a whole number within the limit, or choose **Inherit duration**. A result inherits the project duration. Storage blocks deletion of final and separately kept results.

After a result expires, you can retry from History if the original input and job are still available and you still have permission to convert.

## Download a Source {#source-downloads}

**Storage → Input files** — Search by part of a file path, project name or ID, or creation date in your device’s time zone. You can combine filters. Search includes linked project inputs eligible for one-off downloads.

Each page shows how many sources the file name search skipped because they had no file list.

Sign in as the Source owner. Open **Source details** from a one-off Job result or go to `/app/sources/<sourceId>/` with a known Source ID. The page shows availability and lets you download the original ZIP or an individual file while the Source is eligible and retained.

Source details lists your conversions for this Source, newest first. Check the separate expiry dates for the Source and results. Choose a conversion by date and engine to open it or save the available PDF, SVG files or combined ZIP. Use the next page for older conversions.

**Download Source and results as ZIP** on a one-off Job result puts the original `source.zip` and the available outputs in one ZIP. For a saved revision, download its Source ZIP from the project page.

For saved projects, the ZIP contains `source.zip` from the exact revision used by the job.

## What you can access {#公開される情報}

- **Signed-in pages.** Sign in to the web app (`/app/`) to view your documents and results in History or on their results pages. Only administrators and owners can use the administration area (`/admin/`). See [Account and document security](/en/docs/security/).
- **Public pages.** If you cannot sign in, check [service status](/status/) or [Troubleshooting](/en/docs/troubleshooting/). Get the CLI from [Downloads](/downloads/) or see the [public API](/en/docs/api/) for integration details.
