## Scope

This policy covers the public LaTeX Renderer plugin and connection service (gateway) operated by n624-dev. Your AI service, such as ChatGPT or Claude, and the Renderer you connect to each have their own operator and privacy policy.

## Connections and documents

To carry out approved requests on the right server and account, the gateway records server and user identifiers and their association, connection methods, public keys, endpoints, app registration and return destinations, permissions, expiry, revocation and connection status. It uses browser cookies to manage connections and retains verification data for codes and tokens.

For HTTPS connections, the gateway stores encrypted credentials issued by Renderer. The agent’s private key stays on your server. You sign in at your Renderer. The gateway does not require you to register your name, email address or Renderer password.

Depending on your requests, the gateway relays tool inputs, TeX source, attachments, PDFs, previews and diagnostics. Renderer fetches ChatGPT attachments on the HTTPS route. The gateway fetches them on the agent route. The gateway processes content in transit and may temporarily hold transfer progress and results in memory. It does not persist document or attachment contents, generated files, compiler log contents or tool request and response bodies. The connected Renderer manages document and output storage and deletion.

## Operations and support

To limit demand, the gateway counts app registration and authorization requests in one-minute windows by source IP address, generally grouping IPv6 addresses by /64 network. Operational records for troubleshooting and maintenance include request IDs, method and route categories, response status, duration, the requesting app’s host when available, cleanup results and error categories. Gateway request logs omit query strings, headers and request and response bodies.

Traffic to the website and the gateway passes through Cloudflare, which processes connection data such as IP addresses under [its own privacy policy](https://www.cloudflare.com/privacypolicy/).

We use your sender address and correspondence to respond to support requests. For privacy questions or requests to remove connection information, email contact@n624.jp. Please leave out documents, PDFs, codes, credentials and download links.

## Retention and your choices

Access lasts up to 30 days from initial approval. Open [connection management](https://latex-mcp.n624.jp/oauth/connection) in the browser used for approval and select **Disconnect** to stop new requests through that connection at the gateway. Notification to Renderer can take longer. If the gateway reports that HTTPS access could not be revoked, revoke it on Renderer too. Jobs already accepted, saved documents and downloaded files remain.

After disconnection or expiry, select **Forget connection** to remove the approval and any profile no longer in use. Expired entries remain visible for seven days. Automatic cleanup keeps the identifier mapping needed to recognize your account when you reconnect. Pending revocation records, including those from method changes, can stay for up to 30 days before scheduled cleanup. Server and app registrations are managed separately from individual approvals.

Under the standard configuration, gateway operational logs are rotated and removed by file with a seven-day retention target. A successful backup removes encrypted gateway database backups that are at least seven days old. Deleting a connection does not immediately remove it from earlier backups.
