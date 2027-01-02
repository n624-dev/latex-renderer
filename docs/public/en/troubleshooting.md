---
slug: troubleshooting
category: Troubleshooting and security
title: Troubleshooting
description: Diagnose problems with sign-in, installation, conversion, and downloads.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "c34fcd5f81f4"
translatedFrom: "ff0af188ed88"
---

## Where to start {#確認する順序}

1. **Check [service status](/status/)** for outages or scheduled maintenance.
2. **Check the existing job.** If you already started a conversion, open the same job in **History** or run `n624-latex jobs get <jobId>`.
3. **Read the diagnostics and log.** In the web app, open **Diagnostics** on the results page. In the CLI, check `.render/errors.json` and the detailed log at `.render/compile.log`. For errors in generated files, edit the source file named in the diagnostic.

Open [Notifications](/admin/notifications/) in the administration menu to see open issues and history. The number counts unseen open issues. Follow the link in each entry to investigate. Marking an entry as seen for everyone leaves the issue open.

Only owners see font notices. A temporary failure in the last 24 hours is separate from confirmed damage. Licence and security alerts stay open until reviewed. Damage and compatibility alerts need a successful recheck. Automatic failures need a successful retry or explicit action.

Administrators can run `n624-latex admin notifications list` or choose `notifications` in the `n624-latex admin` menu. Add `--all` for history. `n624-latex admin notifications get ID` shows one entry. `n624-latex admin notifications seen ID --yes` marks it seen for everyone. It closes after recovery. Only owners see backup alerts.

[Notification delivery](/en/docs/server-setup/#notification-delivery) — The server sends openings and resolutions and tries up to five times. Owners can check failures and queue counts, correct the settings and send a test.

## Common problems {#代表的な問題}

### Installation and sign-in {#インストール-ログイン}

- **The shell cannot find `n624-latex`.**
  Open a new terminal or PowerShell window. If the problem persists, check [PATH on Linux or macOS](/en/docs/client/#linux-macos) or the [Windows installation instructions](/en/docs/windows/#インストール).
- **You cannot sign in to the web app.**
  Use the registered account and sign-in method specified by your administrator (password, OIDC, or Cloudflare Access). For ChatGPT or Claude connection issues, see [Check a Remote MCP connection](/en/docs/mcp/#chatgptなどの接続を確認する).
- **The CLI returns `401` or `403`.**
  Run `n624-latex auth status` to check the saved key. Ask your administrator to confirm that the key is active and has `render:create` and `render:read:own`. If needed, [register the key again](/en/docs/cli/#認証). For self-hosted installations, also check the [server URL (`LATEX_RENDER_BASE_URL`)](/en/docs/cli/#接続先サーバー).

### Uploads and conversion {#アップロード-変換}

- **The ZIP has no main document.**
  The default is `main.tex` at the root. Check whether you included the parent folder in the archive, or specify the main file’s relative path. See [ZIP layout](/en/docs/projects/#構成).
- **The server rejects a file size or extension.**
  Remove unnecessary generated files or unsupported files, or configure `.latexrenderignore`. Check [supported files and limits](/en/docs/projects/#制限).
- **Conversion stays queued, or the connection drops.**
  The server may still be working. Reopen the same results page or job ID before creating another job.
- **A package or font is missing, or compilation times out.**
  Search the [rendering environment](/app/environment/) for available names. For timeouts, look for complex macros, large images, or TikZ diagrams near the point where logging stopped.

### Downloading artifacts {#成果物の取得}

- **The PDF is available, but the SVGs are missing.**
  If the result shows **Partial success**, save the PDF, then choose **Retry SVG only**. See [Retry SVG extraction](/en/docs/outputs/#pdf-はあるが-svg-が失敗した場合).
- **A PNG preview keeps showing that it is being prepared.**
  Wait briefly or reopen the same page. You can download the finalized PDF immediately.
- **The destination is in use or the CLI reports `OUTPUT_BUSY`.**
  Close any viewer that has the output PDF open, or wait for another process writing to the same folder to finish. Then download again.
- **The result has expired or storage is full.**
  Recompile expired results from a saved revision or local files. If you have reached your personal quota, delete finished jobs you no longer need. Contact your administrator if the server reports that its disk is full. You can also [plan and remove saved revisions](/en/docs/cli/#revision-cleanup) that you no longer need.

## Render output storage on a self-hosted server {#output-storage}

Open **System → Status** in Admin Web or run `n624-latex admin system status --json`. Compare **Configured output mode** with **Effective output mode**, then check **Output protection**, the two limit rows, and **Last output check**. **Output fallback or failure reason** gives the reason when one is available. The same checks appear in the setup review, `sudo n624-latex server config status`, and `sudo /usr/bin/n624-latex server setup --plan`.

- **Automatic mode shows Monitoring.** Rendering can continue. The Worker stops jobs when it detects output over the limit, and usage can exceed the limit before detection. Check whether the host has usable loop devices or an existing ext4 or XFS storage filesystem with enforced project quotas. Some LXC guests expose neither. Keep Docker rootless and use the mode that the host can verify.
- **An explicit mode shows Unavailable or the last check failed.** Read the failure reason and check the output and Worker service logs. For prepared storage, check that the mount is present and writable, and that the Worker and the mapped container UID can reach the workspace. Repair the selected mode or choose another in Server Setup. The Worker does not switch from an explicit mode on its own.
- **ZFS, Btrfs, or external storage shows Partial or Monitoring only.** Check the reported shared limits and whether each limit is enforced for the configured allowance. An oversized allocation, asynchronous ZFS project accounting, or quota information hidden by a container host can leave live monitoring as the only check during writes.
- **tmpfs warns about memory or a large document fails.** The preflight compares the TeX memory cap and admission threshold, each with the tmpfs output allowance added, against the host memory limit. Use **Automatic (recommended)** to avoid storing render output in tmpfs.

After fixing host prerequisites, run these commands as root. The service helper stops the activation socket before stopping the Worker, then starts the Worker or its socket according to the configured mode.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Recheck the effective mode and verification result. For mode changes and prerequisites, see [Render output storage](/en/docs/self-hosting/#output-storage).

## A service restarts at its memory limit {#service-memory-limits}

Run `systemctl show -p Result,NRestarts,MemoryCurrent UNIT` and read the service journal with `journalctl -u UNIT`. The public MCP gateway logs to its own journal namespace, so add `--namespace=latex-renderer-mcp-gateway` for it.

- **`Result=oom-kill`.** The kernel killed a process in the unit. A host-wide OOM can cause this even when the unit is below `MemoryMax`.
- **The journal shows `Reached heap limit` or `JavaScript heap out of memory`.** Node.js ran out of JavaScript heap, which `MemoryHigh` caps. The process stops itself, so `Result` shows `core-dump` or `signal` instead of `oom-kill`.
- **The service slows down without restarting.** Its memory use is staying above `MemoryHigh`, and the kernel is reclaiming memory from it.

For an OOM kill, compare changes in `/sys/fs/cgroup/system.slice/<unit>/memory.events` with the kernel log (`journalctl -k`) at the time of the restart. The `oom_kill` counter counts victims of either kind of OOM. An increase in `max` indicates pressure at the unit’s hard limit. Counters can reset when the cgroup is recreated.

- If the log shows `Memory cgroup out of memory`, check that the constrained cgroup is the unit itself. Only raise its `MemoryHigh` and `MemoryMax` with a drop-in if it breached its own limit and the host has RAM to spare.
- If the log shows a global `Out of memory`, reduce load or add RAM. Raising the unit limit will not help.

For the public MCP gateway and the agent, also check whether `GATEWAY_MAX_*` or `RENDERER_RELAY_MAX_*` was raised. See [Service memory limits](/en/docs/self-hosting/#service-memory-limits).

## Jobs wait for server resources {#resource-wait}

A job that waits for server resources stays queued and starts automatically once the conditions are met. Waiting alone does not make it fail. You can cancel it if you no longer need it.

When the Worker is idle and no jobs are waiting, an old reading is normal. Resources will be measured again before the next render.

Administrators can see the unmet conditions, the measured and required values, and the time of the reading under **Start condition** on the [System page](/admin/system/), or in `rendering.admission` from `n624-latex admin system status --json`. To inspect the host, run these commands.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Free RAM is low.** Stop services you do not need or add RAM. If the required free RAM exceeds the host’s RAM, no job can start. A warning appears in this case, so review the setting.
- **Pressure is high.** Look for backups, large copies and swapping with `vmstat 5`. Find the cause before you raise a limit.
- **A reading fails.** If PSI cannot be read, jobs wait up to 30 seconds and then start without that check. The page shows **No reading**.

## Get help {#問い合わせ}

- **Contact your server administrator.** Include the time, the operation that stopped, the error code, and the job ID (`job_...`) if available.
- **Report a bug or suggest an improvement** in the [public issue tracker](https://github.com/n624-dev/latex-renderer/issues). Describe what you were doing, include the steps and conditions needed to reproduce the issue, and share the error code if one appeared. Remove any sensitive information.
- **For private support with the official ChatGPT plugin**, email [contact@n624.jp](mailto:contact@n624.jp). Use the same address for privacy questions or requests to delete connection data. In your first message, describe the operation and include the error code if available.

Keep API keys, cookies, original documents, PDFs, and full unedited logs out of public reports and initial emails.
