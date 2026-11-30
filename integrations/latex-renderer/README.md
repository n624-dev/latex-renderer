# LaTeX Renderer

Create and revise LaTeX documents, render them as PDFs, and review every page before delivery. Your selected self-hosted LaTeX Renderer installation processes the documents and retains Projects, Jobs, and artifacts. The shared gateway relays requests and files without persistently storing their contents.

In Claude, add LaTeX Renderer from the Connectors Directory once listed, or connect it from the plugin's Connectors tab. Installing the plugin adds the authoring skill. Connecting separately opens the OAuth approval flow where you select your Renderer over HTTPS or pair an outbound agent. The connector uses the fixed URL `https://latex-mcp.n624.jp/mcp`.

Native uploads and downloads require a directory-linked connector, an approved file host, and an eligible Claude account with file transfers enabled. The connector can import a TeX ZIP or loose Source files and request inspection of an attached PDF. Authorized tools can also return short-lived HTTPS download links. The [gateway guide](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md) covers authorization, retention, reconnection, and revocation. See [Privacy](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md#privacy-and-data-handling) for data handling and deletion requests.

The plugin is intended to be free, with no in-app purchases, wherever listing is available. Email <contact@n624.jp> for developer support or privacy requests. Licensed under Apache 2.0.
