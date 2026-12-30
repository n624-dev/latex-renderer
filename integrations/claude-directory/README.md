# LaTeX Renderer

Create and edit LaTeX documents, compile them to PDF, and check compiler messages and page previews. The plugin adds a skill that guides Claude through writing, compiling, and reviewing a document, and it connects to a LaTeX Renderer server that you choose.

## What the tools can do

- **Create:** make projects, drafts, and saved revisions, and compile them to PDF.
- **Read:** show projects, source files, compiler messages, page previews, and quality checks.
- **Change:** edit, replace, or remove files in a draft or project, discard a draft, rename a project, choose the adopted revision and final version, and change how long results are kept. A shorter time can delete results immediately.
- **Send:** pass your LaTeX source and the files you choose to attach through the shared gateway to your server. Tools can return temporary download links for your PDF and source files.
- **Stop:** cancel a running conversion.
- **Delete:** delete projects, saved revisions, and conversion results. Deleting a project hides it and permanently deletes its draft, change descriptions, and PDF review notes.

Two permissions are optional when you connect. One covers stopping conversions. The other covers deleting projects, saved revisions, or results and changing the final version or how long results are kept. Without them, those tools are not available.

The tools cannot publish documents to other sites, send email or messages, make payments, or change who can access your account or projects.

## Connect your server

You need an account on a compatible LaTeX Renderer server and its HTTPS address. Ask your administrator for both if you do not run the server yourself.

1. After installing the plugin, open the Connectors tab and connect to `https://latex-mcp.n624.jp/mcp`.
2. Enter your server address and sign in.
3. Review the permissions and approve access.

For a private server with an outbound agent, choose **Get a connection code** on the gateway page and enter the code under **AI connections** on your server. See the [connection guide](https://latex-render.n624.jp/en/docs/ai-connections/) for details.

## Files and privacy

Your server stores projects, render jobs, and outputs. The shared gateway relays tool requests, source files, and attachments to it. The gateway stores connection and authorization records and passes results back to your client without permanently storing document contents.

With file transfers enabled on a supported account and directory connector, you can import a TeX ZIP or individual files, inspect an attached PDF, and download results.

See the [user guide](https://latex-render.n624.jp/en/docs/), [troubleshooting guide](https://latex-render.n624.jp/en/docs/troubleshooting/), [privacy policy](https://latex-render.n624.jp/en/privacy/), and [terms of service](https://latex-render.n624.jp/en/terms/). For help or privacy requests, email <contact@n624.jp>.
