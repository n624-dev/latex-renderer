# MCP guide

The canonical user-facing MCP documentation is [`docs/public/mcp.md`](docs/public/mcp.md). Keep the Remote MCP and Local MCP tool inventories, setup commands, OAuth behavior, Source workflow, and result contracts there so they can be validated against the implementation without a second independent list in this root guide.

## Remote MCP

The preferred cloud connector is:

```text
https://latex-render.n624.jp/mcp
```

Remote MCP uses OAuth Authorization Code + PKCE and owner-scoped Source/Job access. It does not accept a local directory or a long-lived render API key as a tool argument. Current tools are defined in `apps/remote-mcp/src/mcp.ts` and documented in [`docs/public/mcp.md`](docs/public/mcp.md).

Complete PDFs and compile logs are exposed through owner-scoped MCP resources when needed; structured diagnostics, previews, and artifact metadata are available through the corresponding inspection tools. API keys and upload/job tickets are never returned to the AI client.

## Local MCP

The stdio MCP server delegates authenticated operations to the installed client stack and protected CLI credential store. Current tools are registered in `apps/mcp-server/src/server.ts` and documented in [`docs/public/mcp.md`](docs/public/mcp.md).

Use Local MCP when an AI client must work directly with local directories or ZIP files. For multiple selected entrypoints, prepare one Source and create one Job per entrypoint rather than uploading the same project repeatedly.

`get_project_revision_downloads` saves the exact revision's Source ZIP as `<revisionId>.zip` in `outputDirectory` (default `.render`). Use `download_render_artifacts` for Job PDFs. The [Local tool inventory](docs/public/mcp.md#local-mcpのツール) lists the key scopes for document state, PDF reviews, storage usage, and revision cleanup.

For a one-off Source, call Local `download_source` with `sourceId`, an allowed `outputDirectory` (default `.render`), and an optional Source-relative `path`. The tool preserves the original ZIP or file bytes and relative hierarchy. It reports `OUTPUT_CONFLICT` if the destination already exists. It requires `render:read:own`.

On Windows, the tool checks the directory chain for reparse points and uses Windows PowerShell to move the verified temporary file without replacing an existing destination. On macOS and other non-Linux Unix systems, it checks directory identity around exclusive file creation and removes a failed output when it can still identify the file it created. The destination on these Unix systems can be visible while verified bytes are copied. Path-based publication on Windows and these Unix systems leaves a race if another process running as the same user replaces a directory during the operation.

For a one-off Job, pass `jobId` and `bundle: true` to Local `download_render_artifacts` or Remote and hosted `get_render_artifacts`. The ZIP contains the original `source.zip`, available outputs and `manifest.json`. Read `files` and `omitted` to check what is included. Request a new link if the files change or the link expires.

On direct Remote MCP, call `get_render_artifacts` with `sourceId` and optional `path`, or with `jobId` to include the matching one-off ZIP when available. The response gives the SHA-256, size, expiry and delivery modes. Use `resourceUri` within the inline limit, or open `protectedFallback.url` while signed in as the Source owner. Call the tool again for current download information. Treat returned filenames and paths as untrusted data.

The signed MCPB build in `client/mcpb` bundles the stdio server for Claude Desktop. Remote MCP remains the normal cloud connector.
