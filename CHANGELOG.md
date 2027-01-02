# Changelog

## Unreleased

- Administrators can choose a sign-in method before creating a user and search by name when applying retention to existing data. Settings show units and clearer limits. Service account dialogs explain when API keys work again.
- PDF comparisons show the date and time first on phones. TeX settings hide unknown locations, and Japanese progress messages use the available width.

- Admin key and account details now separate JSON from the summary, explain job permissions and group sign-in details on small screens. Confirmation dialogs distinguish disabling a service account from revoking its keys.
- API keys keep their expiry label on phones even when they never expire. The user, job and input file lists show Clear only when a filter is active.
- Admin settings show retention periods in the same unit during editing and review. They identify where each value came from. Admin dialogs now show the page error icon only when an error occurs.
- Software and TeX updates share a progress bar and show upcoming steps more compactly on phones. Closed logs no longer retain the previous page width in Firefox. Software updates explain when Node.js and Corepack were restored and where to check the cause.

- Fixed Fontsource selections and updates failing before inspection for fonts such as Abel. Downloads still use the exact npm version and verified file hash.

- Fixed an issue also present in v1.12.2 that could prevent an Agent from registering with the public MCP Gateway. The Gateway returned HTTP 400 even when the Agent sent the required empty request.

- Font lists show the source and separate disabled status from the name. Regular users see which fonts are excluded from automatic updates. Admin history shows result icons, aligned dates and what happens after a deferred deletion, without repeating the typefaces.

- PDF comparison adds seconds for conversions in the same minute and puts distinguishing details first for ties. The full selection stays readable on phones and is preserved when loading more results. Japanese file extension hints keep “または” together. Changed page links have one underline. Conversion errors, history and editor messages have more consistent spacing on phones.
- Clarified font versions, automatic updates and API key permissions. Public MCP confirmation shows the product icon and explains selected font access. Sign-out errors appear above the page title.
- Editor file read errors name the file and explain how to retry. File alerts, PNG previews and conversion notices wrap more evenly. Save all PDFs now clarifies which PDFs are included when only some conversions succeed.
- Added private font preparation for MCP connections with explicit permission. Searches use the same providers and isolated Worker checks as the web app. A retry can recover the registered font ID without another download.
- Fixed a 503 error when isolated workers could not read the code needed to inspect and load fonts, extract font archives or check server icons.
- Public MCP connections over HTTPS and Agent can use a privately registered font in a render. Cancelling a request or disconnecting stops pending work. Existing connections keep their current permissions.
- Admin job deletion now shows the same user, time and duplicate markers as the list. Job and input file searches hide Clear until a filter is active. Compact durations and aligned copy buttons improve readability on phones.
- Compare current and proposed backup limits side by side. The confirmation lists which backups will be deleted and which will remain, and shows a deletion warning only when backups will be deleted immediately.
- Storage cleanup aligns checkboxes with row labels, shows how many revisions or results you are deleting, and hides zero shared space. Input search results use a shorter file name heading.
- Sign-out failures now show the same retry guidance and technical details in the app, administration and API guide. Access requests have their own heading and status icons. The sign-in menu leaves room for the server name on small screens and at 200% zoom. Admin pages align the account name with the right edge of the content. Convert to PDF and Administration sit next to the name on their respective pages. Theme buttons now fit longer translations on narrow screens.
- Conversion results hide empty pinned font lists and leave more space below listed fonts. The Source details link aligns with the ZIP button when it wraps. Review the current and new deadlines before saving a change. PDF comparisons show shorter page links and clearer page counts. API keys with no expiry now say “Never” in English.
- Administrators can choose a country by name to sort TeX languages. The dialog shows the detected country separately. The TeX page also clarifies security warnings and removes repeated update information.
- Keep failed conversion controls in place while More opens below the row. Prevent a new batch submission while selected retries still need confirmation.
- Keep the More menu within the page margins on small screens for admin jobs and input files.
- Improved Japanese line breaks in font update notices, history, embedding restrictions and storage usage on small screens.

- Local MCP now names a missing allowed folder, keeps other folders available, and uses the missing folder once it appears. `jobs retry-svg --json` now reports `success: false` when the retry fails.
- On Windows, setup now registers MCP with Codex and Claude Code installed through npm, and installing or removing the client keeps %variables% in your user PATH.
- Fixed saving and reading the admin CLI key on Windows, and made an unreadable saved key distinct from a missing one.
- Keep failed conversion actions together when opening More on desktop. Keep pixel values with their units in PDF comparisons and improve line breaks in storage dates on small screens.
- Editor file dialogs open in the center and keep duplicate names ready to correct. File errors include an icon. The PDF save button has more space, and the preview menu stays on screen when the toolbar wraps. File and language lists use plural headings.
- The project editor now explains which file name extensions are allowed when adding, attaching or renaming a file, and removes old file errors when the next file action starts.
- Fixed Project editor line numbers and error positions in files with mixed line endings, and kept the line endings of unchanged lines when saving.
- The editor no longer reports a conflict with your own changes when a save reply is lost, and it shows PNG or a retry button when a PDF preview takes too long.
- If a preview fails to load, the editor clears the previous page and offers to retry without recompiling.
- An open conversion page now shows the new SVG files, notice and actions when its SVG output is retried from another tab, the admin page or MCP.
- Retrying a Job or converting saved input again after a lost response no longer creates a duplicate Job, and errors from buttons inside administration dialogs now appear in the dialog.
- Apply the confirmed local backup retention limits even when the off-host upload fails, while still reporting the failed upload.
- Sign-out now leaves the page only after it succeeds and prompts you to try again if it fails. A canceled, expired or failed external sign-in returns to the login page with an explanation.
- Remote MCP rechecks the current connection and its permissions before registering a personal font. An interrupted Agent approval leaves font downloads disabled for that connection.
- Cancelling, abandoning or failing to complete a new HTTPS connection or sign-in renewal through the public gateway now also revokes the unused approval in Renderer, with retries if Renderer is unreachable.
- Ticket key revocation, API key expiry and audit log filters now accept UTC offsets and compare entered times correctly. Ticket key revocation on the server explains invalid or ambiguous dates.

- Clear the delivery failure notice when the failed event kind is no longer selected.
- Record name and email edits as `user.updated` in the audit log, and use `user.role_changed` only when the role changes. Changing both records two entries.
- Deleting a Project now releases the fonts selected only by its revisions, so they can be deleted and their storage reclaimed once no Job uses them. Scheduled cleanup also fixes Projects deleted earlier.
- Downloads and native uploads through the public MCP gateway now wait and continue when the agent is busy with other operations instead of stopping partway.
- Stop downloading an older weekly or monthly TeX image again after automatic updates have skipped it.
- Audit entries removed under a retention period saved in Admin no longer reappear without their original actor and reason, even after the period is extended.
- Show TeX errors raised in .bbl, .toc, .aux and other non-.tex files, with the input to correct for generated files.
- Find PDF positions for chapters late in long documents, and mark incomplete SyncTeX results.
- Updates no longer change a job time limit of 180 or 300 seconds to 420, no longer add the Admin API URL on Cloudflare deployments that leave it out, and no longer risk stopping the Node.js update watch when many packages change at once.
- Fixed SVG output for documents that use ./ or ../ paths or contain no formulas or diagrams, and kept the output limit error code for PDF-only jobs.
- Weekly font updates now run on standard installations when an administrator allows downloads from the source and enables weekly updates for a family they own. Fonts owned by regular users are excluded from weekly updates. Downloads remain off by default. Local files can still be added with downloads off.
- Running setup again or updating the client now keeps the saved Skill and MCP choices instead of turning both integrations back on. Options given on the command line still take precedence.
- Fixed LAN HTTPS certificate renewal getting stuck when a saved certificate order had expired or no longer existed at the certificate authority.
- On narrow phones, sign-in and access requests group the four navigation links in pairs. Direct MCP approval gives the server name the space left by the account. The setup guide links to weekly font updates and backup requirements. Update commands wrap in copyable examples.

- Backup confirmations keep timestamps and sizes readable on narrow screens. Administration dialogs stack labels above dated values on phones.
- On narrow Administration screens, job deletion keeps document names above their timestamps and numbers. Job actions, TeX updates, sign-in addresses and service account headings wrap more clearly. API key details show translated key types and give permissions the full column width.

- Failed conversions keep More beside Edit TeX when expanded, with details aligned below More. On narrow phones, both buttons keep their padding and successful rows still fit all three actions in Japanese and English. Dialog buttons move to the next line when space is tight. PDF comparison labels have more room.
- Administration now numbers results, input files and distinct owners within each retention preview. Expand a row to check the full target and owner IDs. Sizes and deadlines stay together on narrow screens.
- The admin CLI and setup terminal distinguish default font download settings from current access. The CLI labels saved preferences and the fixed value for removing old versions, and shows separate limits for targets and their histories. Swedish and Norwegian font update messages distinguish interruptions from cancellations.
- Administrators can expand a shared font’s automatic update row to see their own history. Other histories remain below the list. The table shows the times, operation, result and details, including why old versions were kept or removed. Target and history limits remain separate. Japanese check messages keep “バージョン” together on narrow screens.
- Server setup keeps recovery point timestamps together. Confirmation dialogs show the time zone once when they contain a date and omit it otherwise. Long owner labels wrap more evenly, and delivery checkboxes align with the first line. System actions look disabled while the connection is down.
- Connection notices in server setup, Administration and the app leave the page content visible. System shows when resources will be measured again.
- Server setup keeps settings locked while disconnected or awaiting recovery. The overview omits unrelated font guidance and ambiguous setting summaries. Recovery points show their creation time instead of an internal ID. The recovery button comes before instructions for checking logs.
- Public guides keep commands, options and API paths together. Long examples scroll horizontally. Download headings and sign-in controls fit narrow screens, and connection notices sit below the public status details.
- MCP connection lists explain each granted permission. Expand a private server or unnamed account to check its identifier before approving or disconnecting.

- The internal Debian font adapter follows one HTTPS redirect per file to `cdn-fastly.deb.debian.org` with the same path. Signature, size and SHA-256 checks still apply.
- Administrators can use Fontsource in the browser. Regular users with download access can explicitly select it in MCP. Weekly updates exclude fonts owned by regular users.
- GitHub Releases font downloads now accept a direct response or one redirect to GitHub’s release asset host. Both paths verify the file size and SHA-256.

- The render key form and CLI offer personal font downloads as an unchecked option. Existing keys, API and CLI grants are unchanged. Permission groups resize with the dialog on narrow screens in WebKit. Checkboxes and status icons align with the first line of text. Notifications use consistent columns, backup cleanup results appear below the time, and the system page explains when measurements refresh. The TeX page explains pending security checks and shows the build warning once near Apply.

- Font lists show style counts for personal and shared fonts. Details show the date added and include licence text when available. Sharing links each embedding restriction to the affected styles. For manual uploads, the automatic updates table keeps dashes in the result and date columns on desktop. Phones show labelled values and hide both inapplicable fields.

- Web time zone labels use JST for Asia/Tokyo and KST for Asia/Seoul in every language. Other regions and fixed offsets at GMT+9 show only GMT+9.

- Web pages and dialogs keep each date and time together, including AM or PM and daylight saving markers. On narrow screens the whole timestamp can move to the next line. File download buttons stay within their rows, and the user list adapts to the space available when zoomed in.
- Conversion actions stay together on narrow screens. Expanded results and downloads align with their headings. Input history identifies unavailable results, and read-only revision details use Close.
- The web app uses document names, dates and font versions in place of internal IDs. Font checks keep the original text and explain the limit only when an edit exceeds it. The editor shows when it last connected while retrying.
- Users can add personal font files and administrators can add shared files when downloads are off or the update manager is unavailable. External downloads and access for regular users default to off.

- On desktop, conversion history for an input file wraps long document names and keeps engine names on one line.

- Font details and shared font tables keep short counts together on narrow screens. Group names stay separated from the count when they wrap. Fontsource search shows localized subset names. When Fontsource is paused after a restore, its automatic update details show the same notice.

- On phones, long revision names wrap beside the menu. The conversion status and save time share the line below.

- On phones, dates move below long document names in the admin job list, overview, recent conversions and conversion history. Revision history gives conversion results and actions more room. The retention review shows how many deadlines will change and how many items will expire immediately.

- Shared font actions are in the row menu. For both personal and shared fonts, the menu explains why a font in use cannot be deleted. Expand a font name to see why automatic updates are off. Search results show full licence names and count the visible files for the selected GitHub release. Both upload and search ask before sharing.

- On phones, admin details and job deletion confirmations keep adjacent values apart. Shared font tables keep versions, sizes and style counts readable. Font details scroll separately from the Close button.

- On narrow screens, the API key and signing key dialogs leave room for the expiry date and time. Long server setup commands scroll horizontally on one line.

- On narrow screens, the button for choosing files again stays aligned with the document list. Project, final version and conversion detail menus stay on screen when actions wrap.

- Web pages and dialogs show the time zone once. Dates follow the display language. Times include minutes, with seconds in audit and operation logs. Numbered offsets distinguish repeated times when clocks change.

- The browser API can list eligible GitHub release files and search Fontsource by name for administrators. Fontsource selections use the current WOFF2 package. Font groups now report deletion restrictions and reasons for inactive updates.

- Search Google Fonts and Fontsource by name and GitHub Releases by repository. Choose a subset or release file and follow progress in one dialog. Admin groups linked fonts and shows why updates or deletion are unavailable.

- Admin tables separate status, times and reasons. Audit logs show setting changes below each event. The API reference separates HTTP headers from requests.

- On phones, the backup limits table gives suggested values more room. The Japanese TeX label for building a missing version on the server is shorter.

- On phones, open **More** on a failed document to choose corrected files. Row actions now line up. Storage search, deletion previews, final versions, input history and saved results show separate fields side by side. The message about closing the page has more space above the first document.

- Admin System offers Pause and can resume workers stopped by either pause or drain. Both commands remain available through the API and CLI. Jobs and Overview show the user or render credential name when known. Access request actions align with their heading.

- Backup Overview includes the verification schedule. Each stored backup has a status, failed checks keep the actions in place, and limit previews separate backups to delete from backups to keep.

- Connected the font services to startup, weekly checks and protected retirement. New external registrations retain a provider search key with the verified generation.

- Added signed-in browser requests for font search, selection, progress and cancellation. The Worker checks every file before a family can be added. Sharing requires confirmation. Each group reports whether automatic updates are active, off or unknown. Saving a preference does not trigger an immediate update.

- The app wraps long licence text and shows embedding restrictions before sharing a font. Font transfers keep the chosen name visible. Disabling and deleting a font have separate confirmations. Administrators decide whether to share it. Imports reject duplicate final filenames regardless of case. Internal font intake supports variable-only Fontsource families.

- Administration labels sign-in IDs, clarifies access requests and shows document names and creation times before bulk deletion. Version details stay with the version on small screens. The TeX security warning is clearer and the menu hides zero notification counts.

- OTC uploads retain their original name and use a .ttc filename for TeX. Conflicting names stop the entire import. Internal downloads now queue additions, report specific failures and reuse a daily Google Fonts index. External downloads default to off.

- Internal font intake now checks an entire distribution and reserves space for every style in the selected family. Families sharing a collection stay together across files. Updates, rollback and removal apply to the whole group. Saved documents retain their original versions.

- Added an internal Google Fonts name index and download checks for Google Fonts, GitHub Releases and Fontsource. External downloads default to off.

- The Worker checks uploaded fonts in isolation. Each face keeps its embedded version, licence information when readable and original embedding flags. Missing metadata and nonzero flags no longer block inspection. Diagnostics identify explicit embedding restrictions reported during conversion.

- Administrators can save external font permissions for Google Fonts, GitHub Releases and Fontsource in one audited Admin API request. Debian cannot be selected. Existing settings and font records are preserved. Downloads and access for regular users default to off, with Google Fonts preselected. Saving does not start downloads, registration or automatic updates, lift a restore pause or grant API or MCP permissions.

- **Fonts** in the app shows account usage and private families. **Fonts** in Administration manages shared families, download permissions and Fontsource restore checks. Expand a font to see its update status and operation history. Both pages offer search and file selection only when the server permits them. System flags a Fontsource pause after restore and links to Fonts. Shared font alerts and automatic update failures with unknown scope open Administration.

- Batch conversions show unconfirmed retries separately from failed documents. **Check again** reuses the original requests. Recent conversions refresh on acceptance, and conversion details align results without a preview and use matching pinned font names.

- The Backups page now shows creation dates, sizes and verification or deletion status. Verification in progress or waiting no longer triggers a warning. Setup and cleanup previews identify backups by date.

- Admins can see each user’s sign-in methods. Owners can review matching email addresses before choosing and confirming a link. Empty notification lists, TeX updates and PDF production details now use shorter summaries.

- Admin System describes start conditions in words and omits unsupported checks. Missing readings remain visible. When a render is queued and readings are stale, the warning points to the Worker logs. Settings and Backups remain in the navigation menu.

- Administrators can preview, change and reset the server name and icon in Settings. The browser fits PNG, JPEG and WebP images into a square with transparent padding. Reloading after a conflict keeps the draft name for review. Changes are audited. An icon upload cannot overwrite a change saved during inspection. Remote MCP approval shows the destination host alongside the server identity.
- Admin Overview flags a Fontsource pause after restore and links to Fonts. System groups HTTP services with other services, labels start conditions on small screens and separates the active signing key from revocation instructions. Storage alerts identify missing data storage readings even when Docker space is shown.

- CLI confirmations name the operation once. Sign-in reviews show the provider, external ID, request time and role, and distinguish a new account from a link. Key replacement identifies the service account. Pickers hide repeated details and show the year for dates outside the current year. Only lowercase `y` accepts a `[y/N]` prompt.

- Disposable HTTPS update rehearsals verify the Debian package handoff and the installed services. They confirm the trial runtime before submitting a render job. Failure reports distinguish service checks, restart steps, rendering and volume cleanup without exposing guest errors.

- Admin Web labels old readings and results with the time of the last measurement. Admin Web and the admin status text explain when measurements resume and when to check the Worker logs. Queued work, resource shortages and capacity risks remain visible. The warning about starting below the render memory limit stays in Server Setup. JSON still includes all findings.

- TeX advisories and update progress show shorter summaries. Conversion details omit missing measurements and keep hashes in expandable sections. Account details and storage confirmations show fewer repeated identifiers.

- Sign-in approvals in the admin web interface show the full provider address, sign-in ID and request time. When linking an existing account, owners can check its role and distinguish accounts with the same name and email.

- Wide screens keep update steps, notification channels and other labels near their values. The notification setup command stays on one line and scrolls horizontally when needed.

- **Convert to PDF** at `/app/` handles single documents and batches. Each document stays in one row for selection, progress and results. Separate TeX files use their own names without the extension for new projects by default. When every PDF is ready and fits in the ZIP, **Save all PDFs** becomes the primary action. Failed rows show the reason before the actions to edit TeX or choose corrected files. A retry with a missing reply keeps its place in the three-job limit. Retrying checks the original request even after a change of selection. Retry failures, cancel unfinished conversions or save successful PDFs together in a ZIP up to 512 MiB. Administrators can identify API keys by name, owner and service account or register inputs without rendering. The destination shows who owns the results even when options are closed. Both former administration URLs redirect with their query strings intact.

- Interactive cleanup and output retention review a fresh plan for the chosen targets before applying it. The menu can look up submitted cleanups during the same connection. Both CLIs honor explicit PDF availability even without stage records.

- Interactive admin approval and rejection verify the selected request against its details and show the issuer and external account ID. Approval identifies the account being linked. Notification selection preserves filters across pages. Both CLIs check current result availability before offering downloads. Esc returns to the previous menu. Ctrl+C and end of input exit. Invalid choices redraw the current list.

- After each successful local backup, the server checks the latest archive when it holds the decryption key. The verifier can wait up to 30 minutes for resources or updates. The check itself has a 30-minute limit. It finds pending archives after a restart or when the key returns, even if creation history is missing. A pruning failure still triggers a notification and leaves the completed archive eligible for verification. A failed check applies only to an archive already present at its start. Older host policies that cannot confirm the result show an unknown status. A failed check can be retried manually. Owners see failures and resolutions separately from creation, including through existing backup notification destinations. Web and terminal status explain when the key is kept off the server.

- The rendering environment table now shows only the engine and its PDF and SVG verification results.

- Owners can see whether webhook and email delivery are enabled even when delivery fails. Admin Notifications shows queue counts only when messages are pending. Expand **Set up destinations** to copy the server setup command.

- App and administration pages show their menus and controls once sign-in is verified. Owners see Backups with the first menu. The account name sits beside the menu arrow. Notification and request counts appear beside their labels without moving the links. Going back checks the account and role again before showing saved screens and unsaved edits. A loading message appears after half a second. A reload button appears on failure or after ten seconds, even if scripts cannot run. The public API guide keeps its guest navigation when scripts are unavailable.

- Browsers now reuse versioned Web fonts, styles, scripts, guide search indexes and the site icon across pages. The original favicon URL supports conditional requests.

- When input or output is redirected, server help shows the required restore archive, restore approval ID and ticket key ID.

- In a terminal, select recent jobs, projects, saved revisions and sources with the arrow keys and Enter. Move `>` through a scrolling list or enter a number. Local dates and translated statuses line up beside document names. Matching names and dates show a short ID. Download opens recent jobs directly, and deletion asks for confirmation after selection.
- Server commands for HTTPS relay changes, configuration and ticket signing keys can now show a plan and accept a single lowercase `y`. Interactive reviews keep approval values internal. Interactive restore requires the exact backup name. Scripts can keep using explicit approval IDs.

- The admin CLI can select users, accounts, API keys, jobs, sources, notifications and TeX operations. Key details include expired and revoked keys. Expired keys can still be revoked. Write-only callers can confirm a known ID when reads are denied. Review the target before rotating a key or applying a retention plan. Server restore offers recovery even when local archives cannot be listed, and ticket key removal explains which keys must stay.

- Managed TeX Runtime builds now include the native Debian `libatomic1` package needed by the packaged Node executable for isolated font loading on amd64 and arm64.

- Periodic update cleanup now preserves the root group and private permissions on the release retention ledger so rollback checks can still verify the previous release.

- Narrow Admin screens now stack font update and TeX policy values below their labels. Japanese status messages clarify which backup leases and security advisories were checked.

- Update minimatch to 11.0.25 for ESLint and typescript-eslint (GHSA-p9q2-3w37-w9wr).

- [Permission changes since v1.12.2 Stable](docs/public/en/updates.md) are available in all 18 languages. Both personal font permissions start unchecked. Administrators must allow downloads and separately enable access for regular users. MCP permissions do not control browser downloads or retirement of old font versions.

- Overlapping HTTPS sign-in callbacks from the same browser now share one code exchange and show the same confirmation page, even if the first request disconnects. This applies to new public MCP connections, sign-in renewal and switching to HTTPS.

- The public MCP gateway now serves browser and Apple touch icons without sign-in. Browsers can cache them for one day.

- Offline MCP tests now cover personal font preview, separate approval, one-time execution, cancellation and owner-only result lookup over Local, direct Remote, public HTTPS and Agent connections.

- The self-hosted connection guide now explains how to connect through the public directory first and when to use manual setup in all 18 languages.

- Offline tests now follow a font generation through 720 hours on both clocks, retirement and cleanup in isolated storage.

- Offline Web and CLI tests now cover personal font review in all 18 languages. Only an explicit result check can show registration. These tests use a separate preparation workflow.

- Application updates and rollbacks can now use the full minute of lock waiting either at request time or before deployment. This lets short tasks such as recovery point cleanup finish. Scheduling the Update Manager restart after success has its own one-minute wait.

- Offline direct Remote, HTTPS and Agent tests now cover personal font confirmation through private registration and cancellation.

- Offline Web and render API tests now cover private font registration in SQLite and authenticated result lookup after a lost confirmation reply.

- Remote MCP now accepts eight simultaneous attachment imports by default and allows 45 seconds per download batch. Operators can tune import and relay limits, temporary PDF capacity, inspection queues, timeouts and retry delays. Existing explicit gateway transfer limits still apply unless overridden for attachments.

- An explicit offline font preparation check can now register approved private additions and record the operation in one SQLite transaction. Inspection alone leaves fonts unpublished. Production registration through this path remains disabled.

- Offline Local MCP tests now cover personal font confirmation, cancellation, connection expiry and read-only result lookup through the internal HTTP handler.

- Offline Remote and public MCP tests now match personal font preparation replies and cancellation outcomes over the existing HTTPS and Agent handlers.

- Public MCP now checks current permissions for the operations shown by `get_renderer_capabilities`, just as it does for `tools/list` on HTTPS and Agent connections. The check works even when a profile has only one dispatch slot.

- Offline font preparation now passes a single-use inspection result through SQLite after Worker cleanup. Only the waiting API can consume it for the original request, approval and Worker lease. Browser sessions are rechecked through the final transaction within 15 seconds. Restored requests cannot resume, and offline API startup clears them.

- Offline personal font preparation now binds the displayed files, licences, uses, storage charge and expiry to one confirmation. An attempt does not establish registration or availability.

- Local MCP can explain missing permissions and how to get a new render API key in 18 languages when the server explicitly identifies private font preparation. Other operations do not prompt for these permissions.

- Offline font preparation can hold a single-use confirmation across requests in one process. Public operations and downloads remain disabled for this flow.

- Connection approval labels the server and places Allow connection above Deny. Remote and public MCP add an unchecked permission for personal font downloads and registration (`mcp:fonts:prepare`). Existing connections, legacy `mcp` grants and API keys gain no access. To opt in, reconnect, select the permission on Renderer, approve and refresh the tool list. Reconnecting or refreshing a token alone adds nothing.

- [Offline font preparation checks](docs/remote-font-preparation-grants.md) recheck the user, current grant and document access at the Renderer before acquisition and when committing a test record.

- Offline font preparation can recheck document access, selected fonts, Runtime evidence and independent reviews together. Public font checks and downloads are unchanged.

- Local MCP adds `prepare_personal_fonts` for provider search, inspection and private registration. Pass the returned `fontIds` to an existing render tool. The server must allow downloads. A new render key needs explicit `render:fonts:prepare`, `render:create`, `render:project:read`, `render:fonts:read` and `render:fonts:write` permissions. Rotation, updates and reconnection add no permissions.

- Owners can see when data grew during a failed backup in the Admin Web audit log and Admin CLI text output.

- The saved revision menu shows pinned font filenames, versions and IDs before rerendering. Revision history and font checks retain these records even when an update removes the old version from ordinary lookup.

- After `projects render` and `jobs retry`, the CLI automatically shows the accepted Job’s pinned font versions and IDs in the terminal or menu when the server returns them. No extra request is needed. If the details are missing, use `jobs manifest` to check.

- Backups retry the SQLite copy once when database growth reaches the file limit and a fresh space check passes. A second growth failure is recorded internally.

- Saved revision renders and whole-Job retries accept `Prefer: render-font-receipt-v1`. Owners with `render:read:own` can see the accepted Job's fixed font IDs and versions in the reply.

- Font checks for saved revisions now recognize a previously published font after an update switches new selections to another version.

- Internal backup status keeps the last confirmed creation failure visible while the next run waits. It reports a fixed reason and includes the next automatic start when the host timer supplies it.

- Backup failure notifications now cover a confirmed failure first detected during a retry. When a failure is first reported, webhooks can include the reason and next scheduled automatic backup time as optional fields. Email explains the available details in the destination language. The new `data_growth` reason indicates that the amount of data increased during the backup.

- Owners can see the previous backup failure and the next known automatic start in Admin Web and the Admin API. The new `data_growth` category means the data grew during the backup. The failure stays visible during a queued or running backup and clears on success.

- Your font update history keeps successful updates and shows when a removed version can no longer be restored. Admin Web and CLI text explain why. The Admin API and CLI JSON mark these entries with `retired: true`.

- The API can retire an eligible font generation in one transaction after 30 continuous days without references on both clocks. It preserves verified history. File cleanup runs separately.

- Administration omits the fixed retirement value. The CLI labels it as fixed and the Admin API preserves it for compatibility. The last recorded deferral reason and check time remain visible even with shortened history.

- Web conversion results and history menus show the registered filenames, versions and IDs pinned for a rerun, even after a font update. Job details also show the family and style when available. The PDF font report remains separate.
- Managed backups record archive creation, inspection and publication and the end of font reads before upload. Font retirement requires matching backup creation and verification records for the same archive in the current deployment generation. An ongoing or failed upload does not block retirement. Upload failures still trigger notifications.

- Your font update history in Admin Web, the Admin API and the CLI now explains when a change in storage location interrupted an update. Older cancellations keep their original status.

- Owners who can read backup status and audit logs can see `data_growth` on failed backup completions in the Admin API and CLI JSON when the run ID is confirmed. Audit exports stay unchanged.

- Backups now protect Sources, Job outputs and font files through the last copy even if the lock helper exits. An interruption before the lease becomes readable no longer blocks later cleanup.
- Internal checks now detect managed backup leases even when the snapshot has no files to copy. Ordinary cleanup still protects only the files listed in each lease.

- Admin API and Worker each check for interrupted font updates at startup. Rendering can continue while a live operation holds the lock or recovery is pending.
- An offline Worker check can now reload every face of an existing selection and a privately prepared batch together. It discards the cache and leaves publication, Jobs and saved revisions unchanged.

- Upgrading from v1.12.0 preserves registered fonts and saved selections. A previous guided restore pauses Fontsource downloads for administrator confirmation. After an interrupted upgrade, retry the same release through the latest migration before taking a new backup.
- Offline font preparation can pass a complete private batch to a separately authorized load check once. The check preserves registration order and leaves existing Jobs and saved selections unchanged.

- An offline Worker on a separate SQLite connection can use a single-use approval to check every prepared font face. Only the original API call can accept the result after verified cleanup.
- Internal font update recovery respects a live Worker’s lock on the current storage directory. If the directory changes, recovery can cancel a verified pending update and record why. Published fonts, saved selections and existing Jobs stay unchanged.

- Internal font updates keep verified files private until the entire set passes the Worker checks and switches in one transaction. Backups preserve prepared files and source metadata.
- Internal font diagnostics now clear a damage notification only after a fresh check of every local file for that registration. Repair and compatibility notifications keep their own checks.
- Offline font preparation can privately stage one confirmed Debian main font after signed metadata checks, a storage reservation and a single restricted Worker inspection.

- Offline font preparation can stage supplied GitHub Releases WOFF and WOFF2 files or one reviewed font per ZIP inspection. Each inspection consumes a separate approval. The whole plan stays private.

- Administrators can save separate weekly and security update preferences for their own existing font targets through the Admin API or in the CLI. The audit log identifies the saved settings and the font update target. Saving starts no downloads or updates. Only normal updates can run automatically.

- Offline Google Fonts preparation can stage confirmed TTF and OTF styles from one approved family privately after a single Worker batch.

- Offline WOFF and WOFF2 inspection can consume a single database-backed approval before the Worker starts the reader.

- Internal font updates can check XeLaTeX family selection and loading for static Regular TTF and OTF files before switching or rolling back.

- The setup terminal directs administrators to **Fonts** for download permissions and to the Admin CLI for personal settings, quota and history.

- Internal font inspection can verify one reviewed member of a supplied GitHub ZIP or Debian package through the restricted Worker. Inspection alone grants no permission to publish.

- Weekly normal font updates require the administrator to allow downloads from the source and the owner to enable both the target and normal updates. Automatic safety checks preserve pins and restore pauses. Each attempt needs a successful scheduled check less than 24 hours old and an idle application updater with no nominated candidate. Each check can start one attempt. Internal recovery can distinguish a committed update from an interruption without taking over live work. Application updates and controller switches always take priority.

- New references restart the 30-day wait. Backup leases block retirement only while held. Full backups preserve older font files and proofs. The server defers retirement if it cannot confirm the protection of referenced files.

- Administrators can review their own font update targets, saved settings, storage quota and recent operations with `n624-latex admin system font-updates`. The check uses local records and makes no changes.

- Offline font preparation can verify supplied, reviewed TTF and OTF files through the restricted Worker. It exchanges storage holds for private staging charges and prevents duplicate attempts across restarts.

- Administrators can check stored Fontsource files and confirm a restore gap once in **Fonts** or the Admin CLI. Confirmation is audited, preserves every known hash and leaves download permissions unchanged.

- The disposable Debian restore rehearsal now checks LuaLaTeX font loading and cancellation against the candidate Runtime on amd64 and arm64.

- The public authoring plugin now declares the full MCP URL as its OAuth resource. Its listing includes updated review cases, English policy links and release notes.

- Guided restore keeps known Fontsource hashes and reports when downloads and updates need administrator confirmation. Restored fonts and documents stay usable.

- Remote and public MCP now name `inlineSource` and optional `outputs` up front in `create_render` help. The listing explains the three input options and UTF-8 limit. Remote and Local render tools describe the PDF default and optional SVG output. Attachment and font diagnosis descriptions explain what the tools return.

- Font checks verify GitHub release metadata and file hashes even when licence information is missing. Fontsource retains the first inspected hash for each versioned file.
- Font imports reject conflicting face information for identical files in one batch. Font preparation checks the selected registrations again at confirmation.

- Owners can select email or webhook delivery separately for seven font events. Alerts depend on the available update, review and diagnostic records. Existing selections stay unchanged.

- Added internal single-Worker font repair with quarantine, exact-hash recovery and verified cache regeneration. Automatic repair remains disabled. Lost manual originals require the same bytes from a backup.

- Added offline verification of Debian InRelease or detached Release signatures, streamed plain indexes and reviewed font packages before restricted inspection. Debian downloads need trusted host inputs and a matching signed index.

- Added restricted Worker extraction and inspection for manual font ZIPs and reviewed ZIP and Debian members. The reader skips bounded Debian package changelogs without opening them. Manual ZIP inspection remains internal.

- Added offline preparation for reviewed Google Fonts families pinned to one commit.

- Added internal font update records and checks that protect referenced registrations during cleanup, backup and restore.

- Web users can check fonts on uploaded Sources and saved revisions. The check shows conflicts, TeX guidance and optional sample results without changing font selections or starting a Job.

- CLI `fonts check --diagnosis` adds read-only TeX guidance for Sources and saved revisions. Use `--characters` for an optional glyph sample. Default reports and Job diagnostics are unchanged.

- Added restricted Worker inspection for WOFF, WOFF2 including transformed TrueType tables, and unchanged OTC collections.

- Added an internal Worker handoff for independently reviewed WOFF and WOFF2 files. It preserves the original, decoded bytes and inspection evidence.

- The disposable Debian rehearsal now checks WOFF, transformed WOFF2 and one reviewed member each from a GitHub ZIP and a Debian XZ package between separate API and Worker accounts, including rejection of repeated claims.

- Backups and restore checks now cover font registration evidence, including original files, unpack options, licences and supporting documents. Cleanup preserves files shared by registrations or held by a backup.

- Offline font preparation checks the exact source, file hashes and inspection results without a bundled allowlist.

- Uploads and unsigned imports require separate API and Worker accounts. If their identities cannot be verified, intake stops before registration.

- Administrators can share their own ready fonts, including existing uploads and unsigned imports, without a separate licence record. All users can then read the original through TeX. Existing Jobs and revisions keep their selected files.

- Local, direct Remote and public MCP now accept optional `check.diagnosis` in `search_fonts` for read-only TeX guidance and sample glyph checks. Omit it for the previous report.

- Added optional local TeX and glyph diagnostics to Web and public API font checks. Existing requests keep their original reports.

- Skipped image and security advisory workflows no longer post failure notices to the Base review issue (#742).

- Added internal offline diagnosis for missing fonts, visible registrations and TeX environment requirements. Existing font reports are unchanged.

- Added offline font preparation policy and single-use confirmation checks.

- Update cleanup now preserves recovery points, release generations and rollback assets while setup or ingress recovery awaits completion. Interrupted deletions resume only after the journal checks pass.

- Application updates, automatic and manual rollback, direct deployment and host preparation now check for pending setup and ingress reload journals before host changes and again before switching releases. Interrupted writes and uncertain metadata stop the operation for local review.

- Managed Node.js and Corepack refresh now waits for setup or ingress reload recovery before collecting or switching generations. Boot can still restore an interrupted trial to the confirmed runtime.

- Updater activation now checks for pending setup or ingress recovery before stopping the controller and again before switching slots. A conflict between checks leaves the previous selection available for recovery.

- Independent APT Updater upgrades, recovery and host tool replacement now pause for pending setup or ingress reload journals, interrupted writes and uncertain metadata. Conflicting files stay in place for local review.

- Stopped ingress recovery now records its decision in the protected reload journal. A separate internal check rejects copied records and changes to the release, confirmed runtime, host package or boot lock.

- Standalone Admin Web and CLI now separate HTTPS route checks from policy, update eligibility and recovery. The authenticated update socket now supports one read-only check with the existing helper. Older helpers and unverifiable results show unavailable. System shows local inspection and setup recovery commands.

- The installed HTTPS update guard now checks both bundled Python tools in each Updater slot against the matching release commit. Automatic HTTPS updates remain disabled.

- Startup can now recover interrupted managed ingress file changes before HTTPS starts. Conflicting transactions block startup. The disposable Debian amd64 compact rehearsal now checks a custom HTTPS candidate and requires scheduled verification of a seeded commit before testing expiry. Automatic HTTPS publication remains disabled.

- Standalone HTTP reconciliation and backup restore now stop before changing services or live files when setup or ingress reload has a pending journal, an interrupted journal write or uncertain ownership.

- Server setup and ingress policy changes now stop when an ingress reload or interrupted journal write needs recovery. Conflicting files stay in place for review.

- The new post-boot HTTPS recovery check runs as root. Its only write exception under `ProtectSystem=strict` is `/etc/latex-renderer/installation-transaction`. It grants no user permissions.

- Only `backup request` gains read access to `LoadState`, `UnitFileState`, `ActiveState` and `NextElapseUSecRealtime` on `latex-renderer-backup.timer` for the next automatic backup time. It cannot change timers, query other timers or list jobs.

- Managed backup verification now reports success only after cleanup finishes and the server saves the verification receipt.

- Daily Base reviews now count reviewed TeX Live fix statements for exact upstream package revisions and flag changed evidence for investigation. The reviewed list is empty pending verification (#528, #559).

- Published `--daily-review` scans report related library coverage and query GHSA and OSV only for reviewed public releases. No current mapping qualifies, so both readers stay idle (#528, #559).

- Published `--daily-review` scans now include recent CTAN references for manual investigation even without TeX inventories. Only collection gaps affect notices. Ordinary scans and gates are unchanged (#528, #559).

- Scheduled and manual Base scans on the main repository's `main` branch now combine findings and optional investigations in one notice. The notifier skips a repeat only when recent scan fingerprints match continuously back to a verified bot delivery on the open issue. Recurring findings and uncertain history still notify (#528, #559).

- Published `--daily-review` scans now provide count-only summaries, a separate review signal and a SHA-256 state fingerprint. Use `--notice-checkpoint` to prepare a local checkpoint (#528, #559).

- HTTPS hostname return remains limited to isolated internal tests. It is unavailable in the CLI and Web setup.

- Fixed ingress recovery so an interrupted retry cannot roll back a committed configuration on the next retry or boot. Recovery leaves edited files untouched.

- Daily Base publication now includes eligible TeX inventories from the validated receipt directory. A recorded assignment with a missing registry tag requires a fresh plan (#528, #559).

- The internal standalone ingress preload now supports stopped recovery under a fresh mutation lock. It preserves conflicting journals and refuses uncertain authentication changes without reading their contents. Startup and updates remain unchanged.
- The internal ingress preload now verifies online recovery under a fresh lock. It checks serving routes, TLS and the running LAN front against the selected release.
- The internal ingress apply provider now checks the managed installation and an unprivileged candidate before guarded publication. It preserves conflicting journals and limits reloads to the dedicated ingress service. Production dispatch, startup and updates remain disconnected.
- The checked ingress launcher can now lend an existing exclusive mutation lock to one nested operation. A failed loan blocks the operation and leaves the owner's lock intact. No production caller uses this path yet.
- The APT server package now includes and verifies the host modules for stopped recovery, online recovery and apply. The selected release supplies its own entry and service assets. Startup and updates remain unchanged.

- Published `--daily-review` scans now rank recent CVEProject leads with scan and tracker evidence and report partial discovery and rate limits separately (#528, #559).

- Connected published `--daily-review` scans to anonymous publication pins, signed TeX Live comparisons and CVE lookups from daily evidence (#528, #559).

- Moved TeX inventory assembly into a CI helper to keep scanner dependencies out of the privileged image manager. The ordinary publication CLI remains unchanged (#528, #559).
- Added a read-only GitHub publication pin reader with shared time and rate limits for optional TeX inventory scans (#528, #559).
- Added TeX inventory reads from retained OCI indexes verified against independent publication pins (#528, #559).
- Added `sudo n624-latex server auth return` for root to restore a previous sign-in policy or confirmed retained OIDC secret in a private, unrecorded terminal. OIDC requires a fresh provider check and local approval.
- Added read-only recovery of exact archived Base index and child manifest bytes against an independent parent pin (#528, #559).
- Added an offline prototype for carrying bounded TeX inventory bundles in new OCI indexes. Publication remains unchanged (#528, #559).
- Added offline bundles and an optional trusted loader for reusing native Base TeX inventories against registry identities in published scans (#528, #559).
- The internal Linux LAN HTTPS check now verifies the running front's startup configuration digest before probing. Setup and updates do not run the check yet.
- Admin now accepts a single-use OIDC recovery pairing form and handles recovery callbacks separately from sign-in.
- Added script-free recovery pairing at `/login/recovery/` in all 18 languages. Browsers now show the provider address and a link after pairing so the form stays on the same origin. Non-HTML clients retain the `303` redirect.
- Newly generated managed standalone Nginx configurations keep OIDC start and callback traffic out of temporary files and location logs, limit request bodies to 256 bytes and allow larger authorization redirects.
- Added bounded offline decoding of CVE record ZIPs against an independently supplied change list for TeX engine review (#528, #559).
- OIDC recovery accepts an optional authorization response `iss` and checks it against the exact destination issuer before code exchange. Ordinary sign-in is unchanged.
- Added offline selection of dated TeX engine CVE leads and tracked changes, with separate review of unmapped products and support for backfill behind newer live records (#528, #559).
- Added an internal Linux socket for single-use OIDC return pairing and callbacks.
- Added an offline, single-use browser pairing helper for OIDC returns. Recovery states stay separate from sign-in.
- Added an optional CVE review queue that resumes deferred lookups and retains validated engine evidence across daily scans (#528, #559).
- Added an opt-in published Base review that shares KEV priorities across Debian findings and optional TeX engine CVE checks (#528, #559).
- Added optional TeX engine CVE evidence from one shared batch of prioritized public records across native Base platforms (#528, #559).
- Added a daily review helper that prioritizes known exploited CVEs and reports Trivy exclusions with review deadlines (#528, #559).
- Added optional reuse of verified native Base TeX inventories for daily revision comparisons (#528, #559).
- Added optional Debian tracker evidence for installed Base packages and reviewed libraries (#528, #559).
- Added separate internal transactions for returning to a previous sign-in policy or a confirmed retained OIDC secret. Both check systemd recovery ordering and recover interrupted cleanup. A secret return requires fresh provider acceptance and starts an unconfirmed activation.
- Added offline matching of Base TeX engine binaries to CNA product and version evidence for review (#528, #559).
- Root administrators can use `server auth oidc` to check retention, confirm the current secret after a fresh owner sign-in or discard the previous local copy. Rotation retains at most one confirmed previous secret. Disabling OIDC removes it.
- Added offline review of Debian PDF, image and font packages with source and release-specific tracker evidence (#528, #559).
- Guided restore now checks owner sign-in methods before replacing data and rejects changes to approved authentication settings or credentials. Restore cannot verify the original password pepper. An owner must sign in with a fresh session before reopening access.
- Authentication changes now check that an active owner has a valid login name and password hash format or a registered external identity that matches an enabled provider and issuer.
- Added offline comparison of each Base platform's TeX inventory with verified upstream revisions and issue-specific fix references (#528, #559).
- Added offline verification of the TeX Live signer, signed database checksum and release before comparing package revisions (#528, #559).
- Added a bounded public TeX Live archive reader that verifies one database for both Base platforms and reports stale or unavailable evidence (#528, #559).
- Added a standalone OSV reader for reviewing advisory evidence about verified public libraries at installed versions (#528, #559).
- Added a standalone reader for reviewed GitHub advisories about identified library packages (#528, #559).
- Added a standalone CVEProject reader for reviewing candidate product and version evidence (#528, #559).
- Added a standalone Debian Security Tracker reader that selects investigation leads by source package and Debian release (#528, #559).
- Added a standalone CISA Known Exploited Vulnerabilities catalog reader for patch investigation (#528, #559).
- Base validation now records installed TeX Live revisions and engine binaries for each platform and reports incomplete inventories (#528, #559).
- Newly generated standalone HTTPS configurations use versioned Nginx rate and connection limit zones to avoid collisions with older configurations.
- Added internal loopback checks for standalone Nginx health, Gateway routing, separate diagnostic and client rate limits, custom TLS and LAN access rules. Setup and updates do not invoke them yet.
- The separate LAN bridge check reports public HTTPS as unverified when it cannot rule out certificate enrollment. Current bridge installations provide only passive evidence.
- Added internal transaction and recovery logic with a separate durable journal for managed standalone HTTPS reloads. Updates and startup do not invoke it yet.
- Added internal checks for TLS settings, serving Nginx processes and the dedicated service's reload command. Automatic activation remains disabled.
- Added internal checks of fresh local connections to the serving Nginx worker for current and rollback routes.
- Internal standalone HTTPS reload and rollback checks now wait for a replacement worker and retain the rollback generation across interruptions.
- Internal reload checks verify the standalone 1.13 template on the serving worker's existing wrong-Host denial. Automatic reload remains disabled.
- Internal rollback checks now require a witnessed Nginx worker handoff and fresh routes for recognized historical configurations. Unverified recovery retains the journal.
- Added an internal adapter for managed standalone HTTPS reloads and recovery under the host mutation lock. Startup and application updates remain unchanged.
- Added isolated command checks for stopped and online HTTPS recovery and unprivileged Nginx candidates. Live runtime permissions are unchanged.
- Added an isolated HTTPS runtime adapter that checks the mutation lock and rebuilds command options.
- The isolated apply operation can now check a private Nginx candidate and stop its own children on cancellation. Startup and update dispatch remain unchanged.
- Administrators can use `server config ingress-policy` to review and approve management of an older standalone HTTPS configuration or turn automatic updates off and on. These commands leave the running Nginx configuration unchanged.
- The browser and terminal setup wizards now show verified HTTPS management status and let administrators opt out, re-enable updates or approve an exact historical match once.

## 1.12.2 - 2026-12-30

- Remote MCP, the public gateway and Local MCP now include each tool’s title in `annotations.title`. In `tools/list`, top-level parameters state their types directly, without a schema reference. Unions list their alternatives. Descriptions explain what each tool does and the effects of each operation. The project deletion tool now states that the draft, change descriptions and PDF review notes are permanently deleted. Server instructions ask AI apps to confirm with the user before changes that can discard draft edits or remove saved revisions or outputs. Accepted inputs and validation messages are unchanged.

- リモート MCP、公開ゲートウェイ、ローカル MCP の `tools/list` で、各ツールのタイトルを `annotations.title` にも記載し、最上位の入力項目にはスキーマ参照を使わずに型を直接示すようにしました。複数の形式を受け付ける項目では、選択肢を列挙します。各ツールの説明には、機能と操作の影響を明記しました。プロジェクトの削除では、下書き、変更の説明、PDF 確認のメモが完全に削除されることも示します。下書きの編集内容、保存した改訂、成果物が消える可能性のある変更の前に利用者へ確認するよう、サーバー全体の案内に記載しました。受け付ける入力と検証時のメッセージは変わりません。

## 1.12.2-rc.1 - 2026-12-30

- Remote MCP, the public gateway and Local MCP now include each tool’s title in `annotations.title`. In `tools/list`, top-level parameters state their types directly, without a schema reference. Unions list their alternatives. Descriptions explain what each tool does and the effects of each operation. The project deletion tool now states that the draft, change descriptions and PDF review notes are permanently deleted. Server instructions ask AI apps to confirm with the user before changes that can discard draft edits or remove saved revisions or outputs. Accepted inputs and validation messages are unchanged.

- リモート MCP、公開ゲートウェイ、ローカル MCP の `tools/list` で、各ツールのタイトルを `annotations.title` にも記載し、最上位の入力項目にはスキーマ参照を使わずに型を直接示すようにしました。複数の形式を受け付ける項目では、選択肢を列挙します。各ツールの説明には、機能と操作の影響を明記しました。プロジェクトの削除では、下書き、変更の説明、PDF 確認のメモが完全に削除されることも示します。下書きの編集内容、保存した改訂、成果物が消える可能性のある変更の前に利用者へ確認するよう、サーバー全体の案内に記載しました。受け付ける入力と検証時のメッセージは変わりません。

## 1.12.1 - 2026-12-30

- Operators can now set `REMOTE_MCP_FILE_ORIGINS` (direct or HTTPS) or `GATEWAY_FILE_ORIGINS` (outbound agent) to `*` alone for attachments from changing public HTTPS hosts on port 443. Exact lists and defaults remain available. Mixing `*` with other entries prevents startup.
- The public MCP gateway hides native upload tools by default. Set `GATEWAY_NATIVE_UPLOADS` to `test` for selected profiles or `on` for everyone with render permission. Downloads and host-URL imports are unchanged by this setting. Gateway errors now explain attachment support, SVG retry requirements and retention conflicts.
- The public MCP gateway now defaults to 256 simultaneous calls (`GATEWAY_MAX_OPERATIONS`) and 32 per profile (`GATEWAY_MAX_OPERATIONS_PER_PROFILE`). Existing limits still apply. Calls can wait up to 10 seconds by default (`GATEWAY_QUEUE_WAIT_MS`). Cancellation has separate capacity.
- `GATEWAY_LARGE_BUDGET_BYTES` and `GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE` control the shared and per-profile budgets for large replies and transfer buffers. The gateway counts paused HTTPS reads and pauses agent reads at the limits. `GATEWAY_REPLY_DELIVERY_MS` limits delivery time for replies holding capacity, including small and cached replies. The default is 60 seconds from readiness.
- The public MCP gateway accepts `none` or `private_key_jwt` when the client explicitly offers both. A pinned key still requires a signature. Refresh tokens keep the method used for the code exchange. Gateway logs now give a short reason for refused token requests and HTTP errors on `/mcp`.
- The public plugin declares the full MCP URL as its OAuth resource. The listings include updated review cases, English policy links and clearer connection instructions.
- MCP now flags changes to a project’s name, document conditions, adopted revision or revision protection as destructive. Preview requests are marked as writes because they can queue work.
- Cancelling a staged MCP import before publication stops Source creation from individual files or the PDF inspection request. You can retry with the same uploaded files until they expire.
- The AI connections, self-hosting and MCP guides in all 18 languages now group connection steps, operator settings and file transfer troubleshooting by task.

- 添付ファイルの配布元が変わる場合、直接接続と HTTPS 接続では `REMOTE_MCP_FILE_ORIGINS`、外向きエージェントでは `GATEWAY_FILE_ORIGINS` に `*` だけを指定すると、公開 HTTPS サイト（ポート 443）から取り込めます。従来の配布元リストと既定値も引き続き使えます。`*` と他の項目を混在させると起動できません。
- 公開 MCP ゲートウェイでは、直接アップロード用のツールを既定で非表示にしました。`GATEWAY_NATIVE_UPLOADS` を `test` にすると指定したプロファイルに、`on` にすると全員に表示します。いずれもレンダリング権限が必要です。この設定はダウンロードとホスト URL からの取り込みには影響しません。添付の受付設定、SVG の再試行条件、保存設定の競合についてエラー時の案内を改善しました。
- 公開 MCP ゲートウェイの同時実行数は、既定で全体が 256 件（`GATEWAY_MAX_OPERATIONS`）、プロファイルごとに 32 件（`GATEWAY_MAX_OPERATIONS_PER_PROFILE`）です。設定済みの上限は引き続き有効です。空きが出るまで既定で最大 10 秒待ちます（`GATEWAY_QUEUE_WAIT_MS`）。キャンセルには専用の実行枠があります。
- 大きな応答と転送用バッファの容量は、全体を `GATEWAY_LARGE_BUDGET_BYTES`、プロファイルごとの上限を `GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE` で設定できます。読み取りを一時停止した HTTPS 応答も容量に含め、上限に達するとエージェントからの読み取りを一時停止します。実行枠や待機枠、メモリを確保したままの応答は、小さな応答やキャッシュ済みの結果も含め、送信準備が整ってから `GATEWAY_REPLY_DELIVERY_MS`（既定で 60 秒）以内に送信が終わらないと接続を閉じます。
- 公開 MCP ゲートウェイは、クライアントが署名あり（`private_key_jwt`）と署名なし（`none`）の両方に対応すると明示している場合、どちらの方法でも接続できるようになりました。鍵の URL を指定したクライアントには引き続き署名が必要です。トークンの更新には認可コードの交換時と同じ認証方法を使います。トークン要求の拒否や `/mcp` の HTTP エラーの理由もログに記録します。
- 公開プラグインの OAuth 設定に MCP の完全な URL を指定しました。掲載情報では審査用のテストケースと英語のポリシーへのリンクを更新し、接続手順を明確にしました。
- プロジェクト名、文書の条件、採用する改訂、改訂の保護設定を変更する MCP ツールに、既存の設定を書き換えることを示す注釈を付けました。プレビューの要求は生成処理がキューに入る場合があるため、書き込みを伴う操作として示すようにしました。
- MCP でアップロード済みのファイルの取り込みを確定前にキャンセルすると、個別ファイルからの Source の作成や PDF の検査依頼も止まります。有効期限内なら、同じファイルで再試行できます。
- AI 接続、セルフホスティング、MCP のガイドを全 18 言語で整理し、接続手順、管理者向けの設定、ファイル転送で困ったときの対処法を目的別にまとめました。

## 1.12.1-rc.1 - 2026-12-29

- Operators can now set `REMOTE_MCP_FILE_ORIGINS` (direct or HTTPS) or `GATEWAY_FILE_ORIGINS` (outbound agent) to `*` alone for attachments from changing public HTTPS hosts on port 443. Exact lists and defaults remain available. Mixing `*` with other entries prevents startup.
- The public MCP gateway hides native upload tools by default. Set `GATEWAY_NATIVE_UPLOADS` to `test` for selected profiles or `on` for everyone with render permission. Downloads and host-URL imports are unchanged by this setting. Gateway errors now explain attachment support, SVG retry requirements and retention conflicts.
- The public MCP gateway now defaults to 256 simultaneous calls (`GATEWAY_MAX_OPERATIONS`) and 32 per profile (`GATEWAY_MAX_OPERATIONS_PER_PROFILE`). Existing limits still apply. Calls can wait up to 10 seconds by default (`GATEWAY_QUEUE_WAIT_MS`). Cancellation has separate capacity.
- `GATEWAY_LARGE_BUDGET_BYTES` and `GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE` control the shared and per-profile budgets for large replies and transfer buffers. The gateway counts paused HTTPS reads and pauses agent reads at the limits. `GATEWAY_REPLY_DELIVERY_MS` limits delivery time for replies holding capacity, including small and cached replies. The default is 60 seconds from readiness.
- The public MCP gateway accepts `none` or `private_key_jwt` when the client explicitly offers both. A pinned key still requires a signature. Refresh tokens keep the method used for the code exchange. Gateway logs now give a short reason for refused token requests and HTTP errors on `/mcp`.
- The public plugin declares the full MCP URL as its OAuth resource. The listings include updated review cases, English policy links and clearer connection instructions.
- MCP now flags changes to a project’s name, document conditions, adopted revision or revision protection as destructive. Preview requests are marked as writes because they can queue work.
- Cancelling a staged MCP import before publication stops Source creation from individual files or the PDF inspection request. You can retry with the same uploaded files until they expire.
- The AI connections, self-hosting and MCP guides in all 18 languages now group connection steps, operator settings and file transfer troubleshooting by task.

- 添付ファイルの配布元が変わる場合、直接接続と HTTPS 接続では `REMOTE_MCP_FILE_ORIGINS`、外向きエージェントでは `GATEWAY_FILE_ORIGINS` に `*` だけを指定すると、公開 HTTPS サイト（ポート 443）から取り込めます。従来の配布元リストと既定値も引き続き使えます。`*` と他の項目を混在させると起動できません。
- 公開 MCP ゲートウェイでは、直接アップロード用のツールを既定で非表示にしました。`GATEWAY_NATIVE_UPLOADS` を `test` にすると指定したプロファイルに、`on` にすると全員に表示します。いずれもレンダリング権限が必要です。この設定はダウンロードとホスト URL からの取り込みには影響しません。添付の受付設定、SVG の再試行条件、保存設定の競合についてエラー時の案内を改善しました。
- 公開 MCP ゲートウェイの同時実行数は、既定で全体が 256 件（`GATEWAY_MAX_OPERATIONS`）、プロファイルごとに 32 件（`GATEWAY_MAX_OPERATIONS_PER_PROFILE`）です。設定済みの上限は引き続き有効です。空きが出るまで既定で最大 10 秒待ちます（`GATEWAY_QUEUE_WAIT_MS`）。キャンセルには専用の実行枠があります。
- 大きな応答と転送用バッファの容量は、全体を `GATEWAY_LARGE_BUDGET_BYTES`、プロファイルごとの上限を `GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE` で設定できます。読み取りを一時停止した HTTPS 応答も容量に含め、上限に達するとエージェントからの読み取りを一時停止します。実行枠や待機枠、メモリを確保したままの応答は、小さな応答やキャッシュ済みの結果も含め、送信準備が整ってから `GATEWAY_REPLY_DELIVERY_MS`（既定で 60 秒）以内に送信が終わらないと接続を閉じます。
- 公開 MCP ゲートウェイは、クライアントが署名あり（`private_key_jwt`）と署名なし（`none`）の両方に対応すると明示している場合、どちらの方法でも接続できるようになりました。鍵の URL を指定したクライアントには引き続き署名が必要です。トークンの更新には認可コードの交換時と同じ認証方法を使います。トークン要求の拒否や `/mcp` の HTTP エラーの理由もログに記録します。
- 公開プラグインの OAuth 設定に MCP の完全な URL を指定しました。掲載情報では審査用のテストケースと英語のポリシーへのリンクを更新し、接続手順を明確にしました。
- プロジェクト名、文書の条件、採用する改訂、改訂の保護設定を変更する MCP ツールに、既存の設定を書き換えることを示す注釈を付けました。プレビューの要求は生成処理がキューに入る場合があるため、書き込みを伴う操作として示すようにしました。
- MCP でアップロード済みのファイルの取り込みを確定前にキャンセルすると、個別ファイルからの Source の作成や PDF の検査依頼も止まります。有効期限内なら、同じファイルで再試行できます。
- AI 接続、セルフホスティング、MCP のガイドを全 18 言語で整理し、接続手順、管理者向けの設定、ファイル転送で困ったときの対処法を目的別にまとめました。

## 1.12.0 - 2026-12-29

- MCP guidance clarifies when to ask which document to use, how to download a PDF for external publication and how to find projects by name. Unknown argument errors suggest accepted fields without echoing input.
- Update node-forge to 1.5.0.
- The project deletion dialog now separates immediate, irreversible changes from file expiry. Connection screens use the site icon, and the approval header keeps the account visible on narrow screens.
- Sign-in separates password and external login when both are available. The gateway shows both connection methods together. Renderer shows the signed-in account alongside the connection request and describes permissions in plain language.
- MCP reports invalid arguments in both text and structured errors, explains confirmed preview delays and distinguishes accepted cancellation requests from completed cancellations. MCP, the web app and the CLI warn users to save revision source ZIPs before deleting a project.
- Servers can save disk space by turning off `IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES` (on by default). If the original image is gone, new previews use the current image and may look different. Saved PDFs and existing previews stay unchanged.
- The security guides, admin key screen and admin CLI explain how rendering keys grant access to input files and results independently of administrative download permission.
- The admin usage and limits dialog keeps headings and units readable, stacks actions in a narrower column and switches to compact rows when space is limited.
- Server setup and Administration now explain that users without permission start new projects with timed results and keep existing holds. The permission label also identifies storage without expiry in the admin CLI.
- With `--format text`, `server config` commands now show storage permissions and the default output mode for new projects in the setup language. English option names and numeric JSON values stay the same.
- Administrators can now download individual Source files whose nested paths exceed 512 characters.
- HTTPS relay setup now checks the metadata URL in the Bearer challenge even when the server offers several sign-in methods.
- Admin CLI `system config set`, `reset` and `preview` again return numeric JSON by default for long-term storage and the output mode for new projects. The menu and `--format text` still show names.
- Admin deadline reviews now let you skip a page or apply only the changes counted on it. If a plan changes or expires, review the same page again with your reason preserved before confirming.
- Admin downloads that require a reason now stream input files, Source ZIPs and Job bundles directly to a chosen file in supported browsers. Other browsers show the 32 MiB limit before asking for a reason and stop early when the listed sizes already exceed it. For larger files, use a supported browser or the separately authorized admin CLI (#525).
- Admin retention reviews show which data will change and whether the change applies to one user or everyone. Per-user limits show usage only for storage and concurrent conversions.
- Server setup now identifies Webhook and SMTP tests as queued, rejected or unconfirmed. The browser shows the result beside the channel controls and announces it at the top of the page.
- The Admin OpenAPI schema for `PATCH /system/config` now enforces the same integer ranges as the server for all five PNG preview limits.
- The downloaded Admin OpenAPI document now includes the retention schema, so all references resolve without a separate Gateway file.
- Repeating a queued or running PNG request now reports it as pending even if an administrator has lowered the size limits. The worker still checks current limits before conversion and publication.
- Adding missing files in the web app or CLI now produces the same Source ZIP as packing the same paths and contents together, so matching Sources can be reused. Additions to a supplied ZIP preserve its original entries and order (#390).
- Admin pages now show a localized error when server data is missing or malformed. On Backups, Refresh reloads status and retention without starting a backup, verification or cleanup. Readable panels stay available. The System page offers Refresh if status or signing key data cannot be read (#385).
- Owners can check the name, ID and current download permission before confirming a change. **Allow downloads** appears only for eligible administrators and admin keys. The withdrawal dialog explains which downloads the selected user or key will lose and puts permission rules in an expandable section. **Withdraw download permission** leaves the key’s status unchanged and remains available for existing grants after key expiry, key revocation or service account deactivation.
- Cleanup reviews now show when you can apply each page, which files will change and why others stay unchanged. Result pages separate expiry dates from retention reasons. Settings group history and audit retention and keep PNG values with their units. When zoom leaves less room beside the sidebar, settings switch to compact rows so edit buttons stay in view.
- Audit rows and details now identify which setting changed when a single update changes both long-term storage and the default for new projects.
- The hosted MCP gateway now replaces user IDs in cleanup previews and results with references scoped to the connected app and Renderer profile.
- Owners can grant administrators and admin keys separate access to other users’ input files, Source ZIPs and Job ZIPs that include the Source. Access starts disabled. Each such download records a reason and outcome (#525).
- Owners must review access again if it changes before confirmation, even when another owner grants and then revokes it (#525).
- Only owners can issue or rotate keys for an owner’s service account, including render keys (#525).
- Accessibility checks now cover the font list and upload form. They also flag web app pages missing from the test suite.
- Worker builds now use Wrangler 4.177.0. Wrangler and Miniflare both use Undici 8.13.1, so the local security patch is no longer needed.
- Source details now list your conversions, newest first. Open a result or save its PDF, SVG files or combined ZIP, with separate expiry dates for inputs and results. If a project revision is gone, its combined ZIP is hidden and available files can still be saved separately.
- Administrators can review and shorten existing one-off result and Source deadlines. Project owners can review and remove unprotected trials in any mode. Each page needs confirmation, and the audit log records reclaimed file bytes.
- Project owners can skip a page without deleting anything. After each deletion, the web app shows how many results were deleted from that page and whether there’s another page to review.
- Staged Source imports can be retried across upgrades and rollbacks.
- Setup and administration use named choices for long-term storage and the default for new projects. Both command lines accept the same words and still accept numeric values.
- Administrators can change Source history and audit retention at the next cleanup and edit per-user retention and long-term storage permissions.
- Source searches, result details and cleanup reviews explain deadlines. Source and result details also show holds, shared use and active downloads. Older records with missing policy information show an unknown origin.
- Document, admin and server commands show help, errors and recovery instructions in 18 languages. Narrow terminals keep emoji sequences together when wrapping lines. With `--format text`, `server config` and `server auth` now use the terminal language even when run through the privileged launcher. JSON output is unchanged.
- If neither GitHub CLI can be used for an update, the error now explains when a directory needs root ownership or stricter write permissions.
- Administration → Backups, the admin CLI and the terminal menu show upcoming backup, verification and system cleanup times and indicate when work is waiting.
- Check the public HTTPS address and turn the gateway relay on or off in server setup or with `server ai https`. The relay and the outgoing agent share one installation key. Before confirmation, web setup lists the address, whether it will create or keep the key, and which services will restart. If Remote MCP has stopped or failed, you can turn the relay off for its next start without restarting the service.
- If first agent enrollment on 1.11.0-rc.3 stopped after saving the installation ID, retrying `server ai --connect` now keeps that ID and completes key creation.
- Set storage and active Job limits for one account in Administration → Users or with `admin system config set --user`. Owners can raise limits. Users can see their limits and usage in Storage and `projects storage`. Lowering a limit keeps existing files and Jobs.
- Administrators can lower PNG limits for all clients. The web app and administration show estimated dimensions separately from a single warning. If a new PNG would exceed a known size limit, Save is disabled and the maximum setting is shown when available. You can still try saving when the page dimensions are missing.
- Host owners can send selected notifications by signed HTTPS webhook and SMTP. Mail supports TLS from the start and STARTTLS. Delivery is off by default. On compact hosts, Administration can sleep between hourly checks when the queue is empty. Administration shows queue counts, delivery failures and recent font availability errors.
- Bash now completes `n624-latex server notifications` and its subcommands, channels and flags.
- Webhooks now work when a destination has both public IPv4 and IPv6 addresses. Each delivery attempt sends one signed POST after verifying the certificate, hostname and connected IP, even if the first address was unreachable.
- Server setup identifies the saved Webhook or SMTP destination by a random ID before a test. If the saved destination or events change while you review that channel, reopen setup before saving, disabling or testing it. Apply edits to that channel first. Browser and terminal confirmations show event choices, any new SMTP connection and port, and which queued messages will be removed.
- Owners now see a delivery failure if the server dropped a selected notification while it could not read delivery settings.
- Cleanup keeps saved Sources and render outputs if an error occurs after commit. Runtime recovery finishes interrupted first-install rollbacks and stops on conflicting saved image IDs.
- Recovered Jobs return to the back of the queue. The reported waiting time starts when the Job rejoins the queue.
- Source details now refresh older conversions and keep valid ZIP links available even when more than 100 new conversions arrive between updates.

## 1.12.0-rc.2 - 2026-12-29

- MCP guidance clarifies when to ask which document to use, how to download a PDF for external publication and how to find projects by name. Unknown argument errors suggest accepted fields without echoing input.
- In compact mode, changing whether to keep older images for previews now leaves the web interface and APIs available after they go idle.
- Update node-forge to 1.5.0.

## 1.12.0-rc.1 - 2026-12-28

- The project deletion dialog now separates immediate, irreversible changes from file expiry. Connection screens use the site icon, and the approval header keeps the account visible on narrow screens.
- Sign-in separates password and external login when both are available. The gateway shows both connection methods together. Renderer shows the signed-in account alongside the connection request and describes permissions in plain language.
- MCP reports invalid arguments in both text and structured errors, explains confirmed preview delays and distinguishes accepted cancellation requests from completed cancellations. MCP, the web app and the CLI warn users to save revision source ZIPs before deleting a project.
- Servers can save disk space by turning off `IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES` (on by default). If the original image is gone, new previews use the current image and may look different. Saved PDFs and existing previews stay unchanged.
- The security guides, admin key screen and admin CLI explain how rendering keys grant access to input files and results independently of administrative download permission.
- The admin usage and limits dialog keeps headings and units readable, stacks actions in a narrower column and switches to compact rows when space is limited.
- Server setup and Administration now explain that users without permission start new projects with timed results and keep existing holds. The permission label also identifies storage without expiry in the admin CLI.
- With `--format text`, `server config` commands now show storage permissions and the default output mode for new projects in the setup language. English option names and numeric JSON values stay the same.
- Administrators can now download individual Source files whose nested paths exceed 512 characters.
- HTTPS relay setup now checks the metadata URL in the Bearer challenge even when the server offers several sign-in methods.
- Admin CLI `system config set`, `reset` and `preview` again return numeric JSON by default for long-term storage and the output mode for new projects. The menu and `--format text` still show names.
- Admin deadline reviews now let you skip a page or apply only the changes counted on it. If a plan changes or expires, review the same page again with your reason preserved before confirming.
- Admin downloads that require a reason now stream input files, Source ZIPs and Job bundles directly to a chosen file in supported browsers. Other browsers show the 32 MiB limit before asking for a reason and stop early when the listed sizes already exceed it. For larger files, use a supported browser or the separately authorized admin CLI (#525).
- Admin retention reviews show which data will change and whether the change applies to one user or everyone. Per-user limits show usage only for storage and concurrent conversions.
- Server setup now identifies Webhook and SMTP tests as queued, rejected or unconfirmed. The browser shows the result beside the channel controls and announces it at the top of the page.
- The Admin OpenAPI schema for `PATCH /system/config` now enforces the same integer ranges as the server for all five PNG preview limits.
- The downloaded Admin OpenAPI document now includes the retention schema, so all references resolve without a separate Gateway file.
- Repeating a queued or running PNG request now reports it as pending even if an administrator has lowered the size limits. The worker still checks current limits before conversion and publication.
- Adding missing files in the web app or CLI now produces the same Source ZIP as packing the same paths and contents together, so matching Sources can be reused. Additions to a supplied ZIP preserve its original entries and order (#390).
- Admin pages now show a localized error when server data is missing or malformed. On Backups, Refresh reloads status and retention without starting a backup, verification or cleanup. Readable panels stay available. The System page offers Refresh if status or signing key data cannot be read (#385).
- Owners can check the name, ID and current download permission before confirming a change. **Allow downloads** appears only for eligible administrators and admin keys. The withdrawal dialog explains which downloads the selected user or key will lose and puts permission rules in an expandable section. **Withdraw download permission** leaves the key’s status unchanged and remains available for existing grants after key expiry, key revocation or service account deactivation.
- Cleanup reviews now show when you can apply each page, which files will change and why others stay unchanged. Result pages separate expiry dates from retention reasons. Settings group history and audit retention and keep PNG values with their units. When zoom leaves less room beside the sidebar, settings switch to compact rows so edit buttons stay in view.
- Audit rows and details now identify which setting changed when a single update changes both long-term storage and the default for new projects.
- The hosted MCP gateway now replaces user IDs in cleanup previews and results with references scoped to the connected app and Renderer profile.
- Owners can grant administrators and admin keys separate access to other users’ input files, Source ZIPs and Job ZIPs that include the Source. Access starts disabled. Each such download records a reason and outcome (#525).
- Owners must review access again if it changes before confirmation, even when another owner grants and then revokes it (#525).
- Only owners can issue or rotate keys for an owner’s service account, including render keys (#525).
- Accessibility checks now cover the font list and upload form. They also flag web app pages missing from the test suite.
- Worker builds now use Wrangler 4.177.0. Wrangler and Miniflare both use Undici 8.13.1, so the local security patch is no longer needed.
- Source details now list your conversions, newest first. Open a result or save its PDF, SVG files or combined ZIP, with separate expiry dates for inputs and results. If a project revision is gone, its combined ZIP is hidden and available files can still be saved separately.
- Administrators can review and shorten existing one-off result and Source deadlines. Project owners can review and remove unprotected trials in any mode. Each page needs confirmation, and the audit log records reclaimed file bytes.
- Project owners can skip a page without deleting anything. After each deletion, the web app shows how many results were deleted from that page and whether there’s another page to review.
- Staged Source imports can be retried across upgrades and rollbacks.
- Setup and administration use named choices for long-term storage and the default for new projects. Both command lines accept the same words and still accept numeric values.
- Administrators can change Source history and audit retention at the next cleanup and edit per-user retention and long-term storage permissions.
- Source searches, result details and cleanup reviews explain deadlines. Source and result details also show holds, shared use and active downloads. Older records with missing policy information show an unknown origin.
- Document, admin and server commands show help, errors and recovery instructions in 18 languages. Narrow terminals keep emoji sequences together when wrapping lines. With `--format text`, `server config` and `server auth` now use the terminal language even when run through the privileged launcher. JSON output is unchanged.
- If neither GitHub CLI can be used for an update, the error now explains when a directory needs root ownership or stricter write permissions.
- Administration → Backups, the admin CLI and the terminal menu show upcoming backup, verification and system cleanup times and indicate when work is waiting.
- Check the public HTTPS address and turn the gateway relay on or off in server setup or with `server ai https`. The relay and the outgoing agent share one installation key. Before confirmation, web setup lists the address, whether it will create or keep the key, and which services will restart. If Remote MCP has stopped or failed, you can turn the relay off for its next start without restarting the service.
- If first agent enrollment on 1.11.0-rc.3 stopped after saving the installation ID, retrying `server ai --connect` now keeps that ID and completes key creation.
- Set storage and active Job limits for one account in Administration → Users or with `admin system config set --user`. Owners can raise limits. Users can see their limits and usage in Storage and `projects storage`. Lowering a limit keeps existing files and Jobs.
- Administrators can lower PNG limits for all clients. The web app and administration show estimated dimensions separately from a single warning. If a new PNG would exceed a known size limit, Save is disabled and the maximum setting is shown when available. You can still try saving when the page dimensions are missing.
- Host owners can send selected notifications by signed HTTPS webhook and SMTP. Mail supports TLS from the start and STARTTLS. Delivery is off by default. On compact hosts, Administration can sleep between hourly checks when the queue is empty. Administration shows queue counts, delivery failures and recent font availability errors.
- Bash now completes `n624-latex server notifications` and its subcommands, channels and flags.
- Webhooks now work when a destination has both public IPv4 and IPv6 addresses. Each delivery attempt sends one signed POST after verifying the certificate, hostname and connected IP, even if the first address was unreachable.
- Server setup identifies the saved Webhook or SMTP destination by a random ID before a test. If the saved destination or events change while you review that channel, reopen setup before saving, disabling or testing it. Apply edits to that channel first. Browser and terminal confirmations show event choices, any new SMTP connection and port, and which queued messages will be removed.
- Owners now see a delivery failure if the server dropped a selected notification while it could not read delivery settings.
- Cleanup keeps saved Sources and render outputs if an error occurs after commit. Runtime recovery finishes interrupted first-install rollbacks and stops on conflicting saved image IDs.
- Recovered Jobs return to the back of the queue. The reported waiting time starts when the Job rejoins the queue.
- Source details now refresh older conversions and keep valid ZIP links available even when more than 100 new conversions arrive between updates.

## 1.11.0 - 2026-12-28

- New public MCP references are specific to an app on a Renderer profile. The gateway uses the OAuth client ID in place of the individual authorization proposed in #434 so you can continue a conversation after reconnecting the same app. Current permissions still apply.
- Choose whether a connection may cancel jobs or delete saved work and change how long results are kept. Each permission has a short label and an explanation. The shorter MCP tool list shows only permitted tools.
- Check exact package and class names, see the correct extension and LaTeX command, and get spelling suggestions. Document checks can use the server’s default engine. On older TeX images, search results are marked as unverified.
- Ask for a short status or diagnostics summary, or wait up to ten seconds for a job. Errors identify invalid fields and explain in your language how to retry.
- The public MCP gateway now shows how to check a job or resume an upload in your selected language.
- Render failures show the first document error with its command and location when known. Warnings that a later TeX pass solved are counted separately, and results say whether another attempt may help.
- Status replies include the time they were read. Diagnostics focus on the first failure. Package checks flag features that need shell escape or other programs.
- Browse large drafts in pages. Find your Sources by filename, project or date, and open one by Source or job ID.
- Download the original ZIP and results together with a list of files, checksums and omissions. Upload again if a stored ZIP is missing.
- Compare the fonts of two PDFs and see which document has which. Request larger page overviews for review.
- PDF checks work on Ubuntu 26.04 and explain failures. Reports distinguish a failed check from one that could not run.
- If you use the optional AppArmor profile for rootful development, reload the updated profile and rebuild the Runtime together for PDF checks, previews and SyncTeX lookups.
- Resumed jobs keep their first start time after the PDF is ready. A brief container or quota lookup failure no longer discards a finished SVG.
- The public MCP gateway can sign you in when an app's metadata is reachable only over IPv4 or only over IPv6.
- Font commands and API requests now work after an update that keeps older Standalone reverse proxy rules.
- The web app uses your local day for Source searches and shows UTC offsets when the clocks change. The API, CLI and MCP accept an exact UTC time range. File name searches tell you how many Sources lacked recorded names and how to find them.
- ZIP downloads of a saved project's result contain the exact revision that was used. For drafts, the file list explains how to get the input.
- Dialogs ask before discarding changes and close at once when nothing changed.
- The web app warns when releasing saved results could make them expire immediately. Before deletion, it lists one-off results and project results separately.
- Administration limits how many reverse proxy routes it checks at once and gives each request its own timeout.
- Worker logs identify why a renderer container could not start. Private startup details stay out of job results. For older jobs, status replies show the exit code in place of raw worker output.
- The public MCP gateway in `open` mode accepts apps that are not listed in the client file, such as Codex, when it runs with the supplied service unit.
- Font collections are registered with the `.ttc` extension, the only one that LuaLaTeX and XeLaTeX open. Rename an `.otc` file to `.ttc` before uploading it.
- Hono 5.0.5 and ws 8.23.4 fix requests that could keep a server busy.
- Connection codes include a direct address for older servers. Setup keeps unrelated storage details out of reviews, and font warnings name the affected fonts and compatible engines.
- API key dialogs identify the service account and time zone. The audit log, setup screens and guides use the same wording for key rotation.
- Setup shows only relevant storage warnings before installation and confirms signing key changes. Conversion results, editor search and setup controls have clearer labels and spacing.
- Server setup puts your choices first, folds unchanged defaults and translates output storage warnings. Signing key confirmations identify both keys and the services that restart.
- Web pages explain connection failures, distinguish revision counts on phones and keep conversion results beside the document name. The guides use the same revision terms as the web app.
- Signed-in users can open AI connections from the account menu when the server offers connection codes. Declined access requests show when to apply again.
- Web and administration pages name values on phones, explain conversion failures and show which services need attention. Failed updates open their logs even when no steps were reported. The editor separates conflict actions, and the audit log shows setting changes and reasons.
- Server settings show ranges and changed values beside the inputs. Recovery points show their size and status, and private connections now show where to enter the code.
- The public guides distinguish direct and gateway connections and stack table entries on narrow screens.
- Refreshing the rendering environment keeps the Search button in place while you press it.
- Show or hide passwords and setup secrets as you type. In Administration → Users, you can also generate and copy a password when creating a user or changing a password.
- The public MCP gateway accepts your usual Renderer address, explains private connection codes and shows the server, account and permissions for each connection.
- Administration → Backups shows whether the latest backup passed verification, when cleanup runs, which backups it will delete and why others are kept.
- Web, setup and consent pages now use neutral light and dark themes with underlined links and blue for the main action, progress and keyboard focus.
- Administration now has copyable CLI and HTTP examples and a searchable API guide showing the permissions and owner requirements for each operation.
- The administration audit log and terminal now show who acted, what changed and how it ended, with linked request and result times and shared outcome filters.
- System status shows Docker as on standby while the Worker sleeps, and met start conditions keep their check mark when the measurement is older.
- Web pages align related values in columns and show counts beside headings, with room for values to wrap on phones.
- Short buttons and states in administration tables, such as **Edit** on the Settings page, no longer break into single characters.
- Rotate ticket signing keys in server setup or with `server ticket-keys`, keep existing tickets valid and remove retired keys safely.
- The busy symbol turns while work is running and stays still when the device asks for reduced motion or the page has lost its connection.
- The detailed log of an update has room around its button and output, and an unavailable recovery target says that you cannot return to it.
- The steps of software and TeX updates show their state, time and download size in aligned columns.
- TeX language collections that cover several languages, such as Czech and Slovak, have translated names in administration.
- Press outside a dialog to close it. Edited forms, requests in progress and newly issued keys stay open. The close button in administration dialogs has a larger symbol and press area.
- Storage shows the largest conversion results first by default. You can switch to newest or oldest first without losing your selection.
- The rendering environment page explains that external commands are disabled for security and packages such as `minted` cannot run.
- People signing in through Cloudflare Access or an opted-in OIDC provider can request access. Administrators can share the site address and approve requests. Owners can find an existing account by name or email and confirm its permissions before linking.
- The input file list in administration names one main file and the number of others, so documents with many TeX files no longer squeeze the other columns.
- Buttons and menu items no longer end with “…”. Actions that ask for confirmation still open their dialog first. The arrow of an open **Other** menu in administration points up.
- Dates in the web pages show the time zone with its name and offset, such as `JST (GMT+9)`.
- The Storage page no longer numbers its sections, and size headings line up with the sizes below them.
- Full TeX Live installations now store a smaller document requirements inventory. Recovery also records TeX font metrics and font definitions.
- `n624-latex server --help` opens the setup help. Before setup, `server restore` explains in the terminal language that the server must be configured first.
- Font uploads interrupted by an emergency stop release their storage quota on the next cleanup without waiting for the reservation to expire.
- Restore preview uses less memory on large databases. Backups cancel Jobs with missing inputs in the snapshot and keep Draft previews with their frozen inputs.
- The Gateway rejects uploads that span an emergency stop, even if service resumes before the first access check returns.
- Revision saves check inherited fonts against the selected engine. Fonts with format 1 name tables are accepted. Each API process can export two font packs at a time.
- The web app hides disallowed output holds and still lets owners release existing ones. Worker alerts stay open during output failures.
- Local MCP reports runtime font search, registered fonts and dependency checks separately. If a project creation reply is lost and the automatic retry is rejected, the CLI shows the original retry key in text and JSON.
- App history offers retry after automatic cleanup of one-off outputs while the original Source, history and render access remain available. Protected-output errors include the localized guide link.
- Guided restore now verifies and replaces registered fonts with the database and preserves the originals for recovery. Backups without font files leave existing fonts in place.
- Draft downloads enforce the UTF-8 byte limit. Storage lists mark separately kept results as protected. Project owners can preview a duration in hours or inherit it for new conversions or one eligible result in the web app.
- Emergency stop also closes the Admin batch conversion page and its setup requests. Administration, notifications, backups and updates remain available.
- Read-only render keys can still renew Job tickets for status and downloads. Cancellation and deletion with renewed tickets also require `render:create`. Internal rendering routes reject Admin keys.
- App history keeps protected outputs available past their original deadline and filters expired Jobs before pagination. Bulk deletion reports separate output holds in the selected language.
- Update preflight checks the preview and retention schema. Backups drop Draft cache reservations. Cleanup skips missing files when calculating restored storage usage.
- Open **Notifications** in the administration menu to review current and past update, TeX security, backup, storage, Worker and Updater problems, follow links to the affected services, and mark entries as seen for everyone. The menu counts unseen open entries. The Admin API, the admin terminal menu and `n624-latex admin notifications list` also show notifications. The terminal menu supports details and shared seen marks. Notifications stay on the server. Only owners see backup notices.
- Returning to the editor during a draft check now triggers a follow-up check for edits from another tab. Unsaved text and the selection stay in place.
- The editor labels PDF and PNG pages in all 18 languages, releases unused previews and requests the current page as PNG if PDF display fails. Browser timings separate draft saves from preview submission. After a TeX environment change, eligible users can generate PDF and SVG together in a new conversion while keeping the previous PDF (#358).
- Corrected interface text across all 18 languages, including revision actions, storage and backup counts, setup guidance and attachment recovery in Remote MCP.
- TeX environment details now show Debian pins, operation history, signed advisory severity and fix candidates. The publisher protects Daily assignments after cleanup, checks scan freshness again on retries and reports findings and failures in one repository issue (#528).
- Local recovery checks the database version without upgrading it and blocks changes during update recovery. The terminal shows the Owner email, external subject and ticket revocation reason before confirmation. Completing terminal setup refreshes the managed launcher and clears the preparation journal.
- Fixed a server setup issue that could leave the wizard hidden in Firefox and WebKit when opening the one-use link.
- `sudo n624-latex server setup --cui` shows prerequisites and disk space before first setup and offers optional agent registration afterward. On installed hosts, check readiness and update recovery, manage the agent and run local account and key recovery. The admin menu shows TeX history with reasons and results.
- On the server, preview and restore a verified scheduled backup with `server restore` or the existing setup terminal menu. Review the data loss and confirm the exact preview. Updates, configuration changes, agent changes and maintenance stay blocked through service restart. After an interruption run `sudo n624-latex server restore recover`. A successful restore leaves the server in lockdown.
- Installed hosts can opt into [separate Runtime builds](docs/runtime-builder.md) with `operator.managerBuilder`. TeX status reports the configured builder and the builder of the active Runtime. The worker remains the default (#553).
- Check local TeX references before conversion with the menu or `--check-files`. Use `--add-file` to include a missing file in the upload copy. The web app can also upload a folder or ZIP without creating a Project or Job.
- The installation menu previews integration changes and removal before confirmation.
- Account history in the API, CLI and MCP keeps expired Jobs until their history expires. After automatic cleanup, both `status` and `detailAccess` are `expired`. Explicitly deleted Jobs stay hidden.
- Draft saves accept the same font IDs in any order on retry. Uploaded font filenames can use all 128 bytes including the extension.
- Public MCP downloads wait for their own availability check before requesting another chunk on a busy agent connection.
- Manage additional fonts in the web app from the account menu or rendering environment. Choose versions when converting files or saving an editor revision. Check the pinned versions in Job details and revision history (#526).
- Check required fonts with `fonts check` or `search_fonts`. Review versions before selecting IDs. Administrators can import and export unsigned offline packs and run `fonts diagnose` before cleaning expired uploads (#531).
- Upgrades keep the original unused Source setting row so installed preflight checks succeed. The host default applies unless an operator saved an override (#527).
- Retry a one-off Job after automatic output cleanup while its Source and Job history remain available. Explicit deletion stays final (#527).
- Administrators can limit retention by user and block new long-term holds. Project owners can preview a duration for future Jobs or a single existing result, then confirm the exact change through the API, CLI or MCP. Retention details include Project and account totals for long-term outputs (#527).
- Scheduled backups and restore checks reject inconsistent links between retained outputs and their Project, revision, Job or Source (#527).
- Source downloads now report lease loss even while the client has paused reading. Uploads wait for authorization before reading the request body.
- The public MCP gateway returns connection-bound references for registered fonts. Use them in `fontIds` on the same connection.
- Check eligible engines and face metadata with `fonts show`, the API or `search_fonts` with `collection=registered` and `fontId`. Refresh public MCP font IDs after upgrading. Use `--engine` on render and project save. New selections require LuaLaTeX for variable fonts and reject colour fonts. Uploads check for damaged files and changed permissions. Workers verify the mounted bytes before compiling (#526).
- Manage private and shared fonts with `n624-latex fonts` or the API. Repeat `--font <id>` on render and project save to pin versions. Draft previews and successor revisions keep their base fonts. MCP can list and select fonts. Separate Regular, Bold and Italic files can share a family. Uploads share Source intake limits and time out after 90 seconds (#526).
- Conversion details now show production records, a full JSON download and separate PDF metadata, text and page comparisons within a Project. Open a changed page in either result. Owners can review output deadlines, preview retention changes and confirm them from the web app (#375).
- The guides and CLI help cover Project retention, PDF comparison, upload and preview limits, and recovery during upgrades. When protected outputs block deletion, the web app links to the relevant instructions. Final version confirmations account for separate holds.
- Draft previews keep only the newest waiting request after Worker recovery and release unpublished cache reservations on cancellation or restart. Choose a TeX engine with `--engine` on `render` and `projects save`. Web Job details now report Runtime changes on reruns. CLI connection prompts are available in all 18 languages. The manual image benchmark compares cold and warm Draft previews on all five engines (#358).
- MCP tool lists are smaller. Shared tools list all output fields and leave detailed checks on nested values to the server. Arguments, permissions and results stay the same.
- The Jobs menu shows production details and compares two owned PDFs. Use `jobs manifest` for paged details or `jobs compare` with each Job ID followed by its PDF hash. App and MCP reads include paged resources, stage measurements, missing samples, and recorded execution conditions. A matching Runtime digest alone cannot establish reproducibility (#375).
- Protected downloads now report a lost lease even when the reader is paused. A client disconnect during setup also cancels the download.
- The web app, terminal menu and `jobs list` filter account history by displayed status before paging, including one-off renders and outputs past their deadline. `GET /api/v1/job-tickets/list` requires `render:read:own`. Jobs from another connection are labeled and keep their access restrictions. MCP accepts `account: true` on `get_project_revision_jobs`.
- Project creation accepts an optional `Idempotency-Key` in the API, `--idempotency-key` in the CLI and `idempotencyKey` in MCP. Retry with the same name and key within 24 hours to recover the original ID. The CLI generates a key and reuses it after a dropped connection.
- Project owners can keep the latest successful render, all successful renders, or selected Jobs through the web app, HTTP, CLI and MCP. Changes require a preview. Existing deadlines and final versions stay in place. Backups include retained PDF and SVG outputs (#527).
- `latest` follows Job admission order even when renders finish out of order. Before deleting a Project, owners can use `release-all` to review the Job count, bytes and immediate expirations, then release all separate holds. The selected final version stays protected.
- Emergency stop (`lockdown`) now blocks new requests, views and downloads across the web app, API, CLI and MCP. Transfers stop. Running renders, previews, PDF inspections and document probes return to the queue without using a retry, even after a brief stop. A failed availability check alone no longer interrupts transfers or shows a stop notice. Administrators can still sign in, review the audit log and lift the stop.
- Run `n624-latex` or `latex-render` in a terminal to open the document menu. Both also accept `menu`. Choose Projects, revisions, Jobs and Sources from paged lists. Recent choices reset when you switch connections. Review current versions and cleanup plans before changes, then check render status, download results or view errors. Redirected and JSON commands stay noninteractive.
- Both CLI names now support `draft`, `requirements` and `renderer`. Download shared Draft text to a new file, submit versioned edits, preview or save a revision, edit document conditions and check runtime requirements, packages and fonts.
- Choose a later build of the same TeX Live date, such as `2026-12-03-r2`, when Debian packages needed an update. It works in the Admin date field, the admin CLI and the Admin API. The TeX environment page shows which build is active. The CLI also accepts `monthly:YYYY-MM` (#528).
- `n624-latex admin tex history` lists recent TeX environment operations with their reason and result. The TeX state also shows the Debian snapshot (#528).
- Published TeX images are checked for known Debian vulnerabilities before publication and every day while they are retained. The reports include findings without a fix (#528).
- Changing to Weekly or Monthly keeps the active TeX image when the period image has the same TeX Live date but older Debian packages (#528).
- The web app, the CLI and Local MCP check file names before they send a folder. Names that differ only in letter case or Unicode form, and names that the server does not accept, are reported with the file instead of after the upload (#390).
- The web app stays more responsive while it prepares a large folder (#390).
- The authoring guide has a new `troubleshooting` topic with before and after examples for gaps around formulas, blank areas, headings, lost references, figure labels, circuit diagrams and font settings. The `diagnostics` topic covers MCP connections as well as the CLI, and separates source errors from environment problems and pending previews (#363).
- Render diagnostics keep every line of a multi-line LaTeX warning, and the input line that LaTeX adds at its end (#363).
- The Japanese tagged PDF example no longer has extra spaces around inline formulas. If you installed `authoring-profiles.json`, run the `tagged-ja` check again. Until then the profile is shown as not checked (#363).

## 1.11.0-rc.5 - 2026-12-28

- Corrects the release update tests. The server and clients are unchanged from 1.11.0-rc.4.

## 1.11.0-rc.4 - 2026-12-28

- Package and class checks work again with older TeX images whose font list contains names that span lines. 1.11.0-rc.3 reported their packages as not checked.

## 1.11.0-rc.3 - 2026-12-27

- New public MCP references are specific to an app on a Renderer profile. The gateway uses the OAuth client ID in place of the individual authorization proposed in #434 so you can continue a conversation after reconnecting the same app. Current permissions still apply.
- Choose whether a connection may cancel jobs or delete saved work and change how long results are kept. Each permission has a short label and an explanation. The shorter MCP tool list shows only permitted tools.
- Check exact package and class names, see the correct extension and LaTeX command, and get spelling suggestions. Document checks can use the server’s default engine. On older TeX images, search results are marked as unverified.
- Ask for a short status or diagnostics summary, or wait up to ten seconds for a job. Errors identify invalid fields and explain in your language how to retry.
- The public MCP gateway now shows how to check a job or resume an upload in your selected language.
- Render failures show the first document error with its command and location when known. Warnings that a later TeX pass solved are counted separately, and results say whether another attempt may help.
- Status replies include the time they were read. Diagnostics focus on the first failure. Package checks flag features that need shell escape or other programs.
- Browse large drafts in pages. Find your Sources by filename, project or date, and open one by Source or job ID.
- Download the original ZIP and results together with a list of files, checksums and omissions. Upload again if a stored ZIP is missing.
- Compare the fonts of two PDFs and see which document has which. Request larger page overviews for review.
- PDF checks work on Ubuntu 26.04 and explain failures. Reports distinguish a failed check from one that could not run.
- If you use the optional AppArmor profile for rootful development, reload the updated profile and rebuild the Runtime together for PDF checks, previews and SyncTeX lookups.
- Resumed jobs keep their first start time after the PDF is ready. A brief container or quota lookup failure no longer discards a finished SVG.
- The public MCP gateway can sign you in when an app's metadata is reachable only over IPv4 or only over IPv6.
- Font commands and API requests now work after an update that keeps older Standalone reverse proxy rules.
- The web app uses your local day for Source searches and shows UTC offsets when the clocks change. The API, CLI and MCP accept an exact UTC time range. File name searches tell you how many Sources lacked recorded names and how to find them.
- ZIP downloads of a saved project's result contain the exact revision that was used. For drafts, the file list explains how to get the input.
- Dialogs ask before discarding changes and close at once when nothing changed.
- The web app warns when releasing saved results could make them expire immediately. Before deletion, it lists one-off results and project results separately.
- Administration limits how many reverse proxy routes it checks at once and gives each request its own timeout.
- Worker logs identify why a renderer container could not start. Private startup details stay out of job results. For older jobs, status replies show the exit code in place of raw worker output.

## 1.11.0-rc.2 - 2026-12-27

- The rendering check at the end of a server update can delete its own test job again, so updates to this version finish.
- The public MCP gateway in `open` mode accepts apps that are not listed in the client file, such as Codex, when it runs with the supplied service unit.

## 1.11.0-rc.1 - 2026-12-27

- Font collections are registered with the `.ttc` extension, the only one that LuaLaTeX and XeLaTeX open. Rename an `.otc` file to `.ttc` before uploading it.
- Hono 5.0.5 and ws 8.23.4 fix requests that could keep a server busy.
- Connection codes include a direct address for older servers. Setup keeps unrelated storage details out of reviews, and font warnings name the affected fonts and compatible engines.
- API key dialogs identify the service account and time zone. The audit log, setup screens and guides use the same wording for key rotation.
- Setup shows only relevant storage warnings before installation and confirms signing key changes. Conversion results, editor search and setup controls have clearer labels and spacing.
- Server setup puts your choices first, folds unchanged defaults and translates output storage warnings. Signing key confirmations identify both keys and the services that restart.
- Web pages explain connection failures, distinguish revision counts on phones and keep conversion results beside the document name. The guides use the same revision terms as the web app.
- Signed-in users can open AI connections from the account menu when the server offers connection codes. Declined access requests show when to apply again.
- Web and administration pages name values on phones, explain conversion failures and show which services need attention. Failed updates open their logs even when no steps were reported. The editor separates conflict actions, and the audit log shows setting changes and reasons.
- Server settings show ranges and changed values beside the inputs. Recovery points show their size and status, and private connections now show where to enter the code.
- The public guides distinguish direct and gateway connections and stack table entries on narrow screens.
- Refreshing the rendering environment keeps the Search button in place while you press it.
- Show or hide passwords and setup secrets as you type. In Administration → Users, you can also generate and copy a password when creating a user or changing a password.
- The public MCP gateway accepts your usual Renderer address, explains private connection codes and shows the server, account and permissions for each connection.
- Administration → Backups shows whether the latest backup passed verification, when cleanup runs, which backups it will delete and why others are kept.
- Web, setup and consent pages now use neutral light and dark themes with underlined links and blue for the main action, progress and keyboard focus.
- Administration now has copyable CLI and HTTP examples and a searchable API guide showing the permissions and owner requirements for each operation.
- The administration audit log and terminal now show who acted, what changed and how it ended, with linked request and result times and shared outcome filters.
- System status shows Docker as on standby while the Worker sleeps, and met start conditions keep their check mark when the measurement is older.
- Web pages align related values in columns and show counts beside headings, with room for values to wrap on phones.
- Short buttons and states in administration tables, such as **Edit** on the Settings page, no longer break into single characters.
- Rotate ticket signing keys in server setup or with `server ticket-keys`, keep existing tickets valid and remove retired keys safely.
- The busy symbol turns while work is running and stays still when the device asks for reduced motion or the page has lost its connection.
- The detailed log of an update has room around its button and output, and an unavailable recovery target says that you cannot return to it.
- The steps of software and TeX updates show their state, time and download size in aligned columns.
- TeX language collections that cover several languages, such as Czech and Slovak, have translated names in administration.
- Press outside a dialog to close it. Edited forms, requests in progress and newly issued keys stay open. The close button in administration dialogs has a larger symbol and press area.
- Storage shows the largest conversion results first by default. You can switch to newest or oldest first without losing your selection.
- The rendering environment page explains that external commands are disabled for security and packages such as `minted` cannot run.
- People signing in through Cloudflare Access or an opted-in OIDC provider can request access. Administrators can share the site address and approve requests. Owners can find an existing account by name or email and confirm its permissions before linking.
- The input file list in administration names one main file and the number of others, so documents with many TeX files no longer squeeze the other columns.
- Buttons and menu items no longer end with “…”. Actions that ask for confirmation still open their dialog first. The arrow of an open **Other** menu in administration points up.
- Dates in the web pages show the time zone with its name and offset, such as `JST (GMT+9)`.
- The Storage page no longer numbers its sections, and size headings line up with the sizes below them.
- Full TeX Live installations now store a smaller document requirements inventory. Recovery also records TeX font metrics and font definitions.
- `n624-latex server --help` opens the setup help. Before setup, `server restore` explains in the terminal language that the server must be configured first.
- Font uploads interrupted by an emergency stop release their storage quota on the next cleanup without waiting for the reservation to expire.
- Restore preview uses less memory on large databases. Backups cancel Jobs with missing inputs in the snapshot and keep Draft previews with their frozen inputs.
- The Gateway rejects uploads that span an emergency stop, even if service resumes before the first access check returns.
- Revision saves check inherited fonts against the selected engine. Fonts with format 1 name tables are accepted. Each API process can export two font packs at a time.
- The web app hides disallowed output holds and still lets owners release existing ones. Worker alerts stay open during output failures.
- Local MCP reports runtime font search, registered fonts and dependency checks separately. If a project creation reply is lost and the automatic retry is rejected, the CLI shows the original retry key in text and JSON.
- App history offers retry after automatic cleanup of one-off outputs while the original Source, history and render access remain available. Protected-output errors include the localized guide link.
- Guided restore now verifies and replaces registered fonts with the database and preserves the originals for recovery. Backups without font files leave existing fonts in place.
- Draft downloads enforce the UTF-8 byte limit. Storage lists mark separately kept results as protected. Project owners can preview a duration in hours or inherit it for new conversions or one eligible result in the web app.
- Emergency stop also closes the Admin batch conversion page and its setup requests. Administration, notifications, backups and updates remain available.
- Read-only render keys can still renew Job tickets for status and downloads. Cancellation and deletion with renewed tickets also require `render:create`. Internal rendering routes reject Admin keys.
- App history keeps protected outputs available past their original deadline and filters expired Jobs before pagination. Bulk deletion reports separate output holds in the selected language.
- Update preflight checks the preview and retention schema. Backups drop Draft cache reservations. Cleanup skips missing files when calculating restored storage usage.
- Open **Notifications** in the administration menu to review current and past update, TeX security, backup, storage, Worker and Updater problems, follow links to the affected services, and mark entries as seen for everyone. The menu counts unseen open entries. The Admin API, the admin terminal menu and `n624-latex admin notifications list` also show notifications. The terminal menu supports details and shared seen marks. Notifications stay on the server. Only owners see backup notices.
- Returning to the editor during a draft check now triggers a follow-up check for edits from another tab. Unsaved text and the selection stay in place.
- The editor labels PDF and PNG pages in all 18 languages, releases unused previews and requests the current page as PNG if PDF display fails. Browser timings separate draft saves from preview submission. After a TeX environment change, eligible users can generate PDF and SVG together in a new conversion while keeping the previous PDF (#358).
- Corrected interface text across all 18 languages, including revision actions, storage and backup counts, setup guidance and attachment recovery in Remote MCP.
- TeX environment details now show Debian pins, operation history, signed advisory severity and fix candidates. The publisher protects Daily assignments after cleanup, checks scan freshness again on retries and reports findings and failures in one repository issue (#528).
- Local recovery checks the database version without upgrading it and blocks changes during update recovery. The terminal shows the Owner email, external subject and ticket revocation reason before confirmation. Completing terminal setup refreshes the managed launcher and clears the preparation journal.
- Fixed a server setup issue that could leave the wizard hidden in Firefox and WebKit when opening the one-use link.
- `sudo n624-latex server setup --cui` shows prerequisites and disk space before first setup and offers optional agent registration afterward. On installed hosts, check readiness and update recovery, manage the agent and run local account and key recovery. The admin menu shows TeX history with reasons and results.
- On the server, preview and restore a verified scheduled backup with `server restore` or the existing setup terminal menu. Review the data loss and confirm the exact preview. Updates, configuration changes, agent changes and maintenance stay blocked through service restart. After an interruption run `sudo n624-latex server restore recover`. A successful restore leaves the server in lockdown.
- Installed hosts can opt into [separate Runtime builds](docs/runtime-builder.md) with `operator.managerBuilder`. TeX status reports the configured builder and the builder of the active Runtime. The worker remains the default (#553).
- Check local TeX references before conversion with the menu or `--check-files`. Use `--add-file` to include a missing file in the upload copy. The web app can also upload a folder or ZIP without creating a Project or Job.
- The installation menu previews integration changes and removal before confirmation.
- Account history in the API, CLI and MCP keeps expired Jobs until their history expires. After automatic cleanup, both `status` and `detailAccess` are `expired`. Explicitly deleted Jobs stay hidden.
- Draft saves accept the same font IDs in any order on retry. Uploaded font filenames can use all 128 bytes including the extension.
- Public MCP downloads wait for their own availability check before requesting another chunk on a busy agent connection.
- Manage additional fonts in the web app from the account menu or rendering environment. Choose versions when converting files or saving an editor revision. Check the pinned versions in Job details and revision history (#526).
- Check required fonts with `fonts check` or `search_fonts`. Review versions before selecting IDs. Administrators can import and export unsigned offline packs and run `fonts diagnose` before cleaning expired uploads (#531).
- Upgrades keep the original unused Source setting row so installed preflight checks succeed. The host default applies unless an operator saved an override (#527).
- Retry a one-off Job after automatic output cleanup while its Source and Job history remain available. Explicit deletion stays final (#527).
- Administrators can limit retention by user and block new long-term holds. Project owners can preview a duration for future Jobs or a single existing result, then confirm the exact change through the API, CLI or MCP. Retention details include Project and account totals for long-term outputs (#527).
- Scheduled backups and restore checks reject inconsistent links between retained outputs and their Project, revision, Job or Source (#527).
- Source downloads now report lease loss even while the client has paused reading. Uploads wait for authorization before reading the request body.
- The public MCP gateway returns connection-bound references for registered fonts. Use them in `fontIds` on the same connection.
- Check eligible engines and face metadata with `fonts show`, the API or `search_fonts` with `collection=registered` and `fontId`. Refresh public MCP font IDs after upgrading. Use `--engine` on render and project save. New selections require LuaLaTeX for variable fonts and reject colour fonts. Uploads check for damaged files and changed permissions. Workers verify the mounted bytes before compiling (#526).
- Manage private and shared fonts with `n624-latex fonts` or the API. Repeat `--font <id>` on render and project save to pin versions. Draft previews and successor revisions keep their base fonts. MCP can list and select fonts. Separate Regular, Bold and Italic files can share a family. Uploads share Source intake limits and time out after 90 seconds (#526).
- Conversion details now show production records, a full JSON download and separate PDF metadata, text and page comparisons within a Project. Open a changed page in either result. Owners can review output deadlines, preview retention changes and confirm them from the web app (#375).
- The guides and CLI help cover Project retention, PDF comparison, upload and preview limits, and recovery during upgrades. When protected outputs block deletion, the web app links to the relevant instructions. Final version confirmations account for separate holds.
- Draft previews keep only the newest waiting request after Worker recovery and release unpublished cache reservations on cancellation or restart. Choose a TeX engine with `--engine` on `render` and `projects save`. Web Job details now report Runtime changes on reruns. CLI connection prompts are available in all 18 languages. The manual image benchmark compares cold and warm Draft previews on all five engines (#358).
- MCP tool lists are smaller. Shared tools list all output fields and leave detailed checks on nested values to the server. Arguments, permissions and results stay the same.
- The Jobs menu shows production details and compares two owned PDFs. Use `jobs manifest` for paged details or `jobs compare` with each Job ID followed by its PDF hash. App and MCP reads include paged resources, stage measurements, missing samples, and recorded execution conditions. A matching Runtime digest alone cannot establish reproducibility (#375).
- Protected downloads now report a lost lease even when the reader is paused. A client disconnect during setup also cancels the download.
- The web app, terminal menu and `jobs list` filter account history by displayed status before paging, including one-off renders and outputs past their deadline. `GET /api/v1/job-tickets/list` requires `render:read:own`. Jobs from another connection are labeled and keep their access restrictions. MCP accepts `account: true` on `get_project_revision_jobs`.
- Project creation accepts an optional `Idempotency-Key` in the API, `--idempotency-key` in the CLI and `idempotencyKey` in MCP. Retry with the same name and key within 24 hours to recover the original ID. The CLI generates a key and reuses it after a dropped connection.
- Project owners can keep the latest successful render, all successful renders, or selected Jobs through the web app, HTTP, CLI and MCP. Changes require a preview. Existing deadlines and final versions stay in place. Backups include retained PDF and SVG outputs (#527).
- `latest` follows Job admission order even when renders finish out of order. Before deleting a Project, owners can use `release-all` to review the Job count, bytes and immediate expirations, then release all separate holds. The selected final version stays protected.
- Emergency stop (`lockdown`) now blocks new requests, views and downloads across the web app, API, CLI and MCP. Transfers stop. Running renders, previews, PDF inspections and document probes return to the queue without using a retry, even after a brief stop. A failed availability check alone no longer interrupts transfers or shows a stop notice. Administrators can still sign in, review the audit log and lift the stop.
- Run `n624-latex` or `latex-render` in a terminal to open the document menu. Both also accept `menu`. Choose Projects, revisions, Jobs and Sources from paged lists. Recent choices reset when you switch connections. Review current versions and cleanup plans before changes, then check render status, download results or view errors. Redirected and JSON commands stay noninteractive.
- Both CLI names now support `draft`, `requirements` and `renderer`. Download shared Draft text to a new file, submit versioned edits, preview or save a revision, edit document conditions and check runtime requirements, packages and fonts.
- Choose a later build of the same TeX Live date, such as `2026-12-03-r2`, when Debian packages needed an update. It works in the Admin date field, the admin CLI and the Admin API. The TeX environment page shows which build is active. The CLI also accepts `monthly:YYYY-MM` (#528).
- `n624-latex admin tex history` lists recent TeX environment operations with their reason and result. The TeX state also shows the Debian snapshot (#528).
- Published TeX images are checked for known Debian vulnerabilities before publication and every day while they are retained. The reports include findings without a fix (#528).
- Changing to Weekly or Monthly keeps the active TeX image when the period image has the same TeX Live date but older Debian packages (#528).
- The web app, the CLI and Local MCP check file names before they send a folder. Names that differ only in letter case or Unicode form, and names that the server does not accept, are reported with the file instead of after the upload (#390).
- The web app stays more responsive while it prepares a large folder (#390).
- The authoring guide has a new `troubleshooting` topic with before and after examples for gaps around formulas, blank areas, headings, lost references, figure labels, circuit diagrams and font settings. The `diagnostics` topic covers MCP connections as well as the CLI, and separates source errors from environment problems and pending previews (#363).
- Render diagnostics keep every line of a multi-line LaTeX warning, and the input line that LaTeX adds at its end (#363).
- The Japanese tagged PDF example no longer has extra spaces around inline formulas. If you installed `authoring-profiles.json`, run the `tagged-ja` check again. Until then the profile is shown as not checked (#363).

## 1.10.1 - 2026-12-27

**Before updating a server**

- On v1.8.0–v1.10.0, create and verify a backup, then apply `1.10.1` under Administration → Updates.
- On v1.7.x or earlier, update to v1.8.2 first with the [update guide](https://latex-render.n624.jp/en/docs/updates/).

- ChatGPT can finish connecting through the public MCP gateway. The document probe no longer publishes a font name pattern that ChatGPT cannot read, which made it refuse the whole tool list.
- Claude and other clients that read only the text of a tool result now receive the full result through the public MCP gateway instead of a reference to the structured data.

## 1.10.1-rc.1 - 2026-12-27

**Before updating a server**

- On v1.8.0–v1.10.0, create and verify a backup, then apply `1.10.1-rc.1` under Administration → Updates.
- On v1.7.x or earlier, update to v1.8.2 first with the [update guide](https://latex-render.n624.jp/en/docs/updates/).

- ChatGPT can finish connecting through the public MCP gateway. The document probe no longer publishes a font name pattern that ChatGPT cannot read, which made it refuse the whole tool list.
- Claude and other clients that read only the text of a tool result now receive the full result through the public MCP gateway instead of a reference to the structured data.

## 1.10.0 - 2026-12-26

**Before updating a server**

- On v1.8.0–v1.9.0, create and verify a backup, then apply `1.10.0` under Administration → Updates.
- On v1.7.x or earlier, update to v1.8.2 first with the [update guide](https://latex-render.n624.jp/en/docs/updates/).
- Downloads of one-off Sources through the hosted gateway need an updated gateway, Renderer and agent.

**Changes**

- Closing a dialog no longer takes focus away if you have already moved on to another field, such as the editor.
- The editor can repair a mismatched CSRF cookie after a rejected save. Background checks leave the browser session unchanged, including during batch ticket renewal.
- Job ZIP downloads stop if an output changes during transfer. The CLI saves a revision ZIP in one step after checking for cancellation. Late requests for a recently closed Source transfer no longer reopen it.
- The file check follows commands in `alltt`, recognizes files written by `VerbatimOut` and uses less memory for large examples.
- Client setup translates connection notices when you change languages. Server setup checks certificates at IP addresses without sending the address as a TLS server name.
- The editor retries a save after another tab renews the same account's session. The upload form identifies unsupported file paths before sending the files.
- Chosen-size PNG downloads keep trying for up to 100 seconds when the preview queue is busy. They respect the server's requested wait.
- Web and terminal setup warn when an audit entry could not be saved, including after a failed change. Applied settings stay in effect.
- Conversion batches count Jobs with unknown status toward the three-Job limit. Send again resumes accepted Jobs, skips finished documents and starts waiting documents as slots open. Project creation accepts an optional `Idempotency-Key` in the API and `--idempotency-key` in the CLI for retries within 24 hours.
- Hidden folders are listed as omitted even at the top level. Closing the PNG dialog cancels the save. The editor reports completed builds while you copy diagnostics. Storage points to the revision list when a deletion can no longer be confirmed.
- After a successful retry or a refusal, choosing Convert again sends a new request even if you used Back. Project pages keep older revisions up to date as you load more. Administration refreshes user names on jobs after five minutes.
- History offers retries for expired results only while the original input, Job and render permissions still allow them.
- Administration can retry an interrupted batch request with the same key and resume monitoring after access returns. Canceling every document stops the shared upload. Canceled documents have a separate count.
- Administration reuses the uploaded Source when retrying a reference request. After a lost software or TeX update reply, the page shows the latest operation and keeps the request unconfirmed. Actions return when the server is idle.
- Administration rechecks open confirmations after sign-in, waits longer for backup reads and opens retention plans for review. Job lists show user names as they arrive.
- Server setup shows the saved settings after installation or recovery and lets you retry loading the certificate authority’s terms.
- Changing the language in server setup updates the review, tools, messages and backup plan without clearing inputs. Setup also shows the key retirement action for stopped and failed agents.
- Returning to a conversion after its files expire or it is deleted now shows its status. History marks records deleted elsewhere even when more pages are available. It keeps older records in date order when they move onto the first page.
- Replacing a relay key in server setup now starts the agent and enables it at boot, including after a stop or key retirement.
- Sign-in explains session expiry after a previous sign-in in the same tab. Pages with unfinished work resume only for the same user and role (#616).
- Conversion, editor and administration pages clear the loading message when the initial session check fails. Short links in navigation, sign-in and System have larger touch targets. Zoomed job lists use the available width and Backups keeps a single summary after pruning. Arrow keys wrap between the two conversion modes for multiple TeX files (#616).
- Administration keeps up to 100 new rows until you show them, then offers a refresh if more arrive. Readers resume when you return with Back or Forward. Jobs waiting for host resources keep their longer polling interval. Updates, Settings, System and TeX retry temporary failures on opening (#616).
- Administration resumes batch monitoring after sign-in and keeps checking other jobs if a ticket renewal times out. Rows that leave a list lose their actions. Open key rows show account renames, and failing services expand in place. Management dialogs block stale submissions. The TeX form follows saved changes and protects unsaved edits (#616).
- The full-width project editor keeps save status visible, offers conflict review and local copies, and opens links to specific source lines. Use the menu beside Compile to save a revision (#616).
- The public site compares installation options, groups guides by task and shows live service status. Sign-in shows the methods enabled by the server and explains when a session has expired (#616).
- Projects now show one row per document and group revision actions in a menu. Open Storage from your account to review large results, protect revisions and preview what a cleanup would remove. Changes to the selection block deletion (#616).
- Follow software, TeX and backup operations without reloading. Owners can refresh software candidates from Administration. This can start an installation if automatic updates are enabled. Check for updates only checks the version (#616).
- Administration now keeps job and input file lists up to date while you work. Select jobs for bulk deletion or prepare a batch, issue a missing key in another tab and return without losing your files. If key issuance is uncertain, the dialog blocks a repeat and explains how to check the result (#616).
- Conversion history updates automatically and keeps expired conversions until their records expire. Deleting a conversion removes it from history. Results show previews, warnings and the original TeX errors. Follow a file and line link to edit a saved revision (#616).
- Server setup now guides first installation in five steps. Run `sudo n624-latex server setup --web` after installation to check live status, edit one group of settings, manage relay keys or review update recovery points. The wizard warns before it closes. Client setup and both connection approval flows have been updated (#616).
- App and Admin JSON reads support private conditional refreshes. Background reads with `X-Background-Refresh: 1` leave the browser session idle deadline unchanged (#616).
- Public, sign-in, app and administration pages share a new header, phone navigation and theme controls. Open Administration → Settings for configuration and Administration → Backups for owner-only backup operations. System still shows service health and maintenance.
- The web app checks for missing files in your browser before upload. Add a file at the referenced path or continue converting with the current selection.
- Concurrent uploads and Source edits wait for each other more reliably. An upload that stops making progress ends with `UPLOAD_TIMEOUT` after at most about a minute and can be retried, while slow uploads continue for up to five minutes (#588).
- The document requirement check tells you when normal use of an installed package needs a program that the Renderer does not run. After a render, it can compare the required fonts with the font names in the finished PDF (#370).
- The search in the guides reacts faster while you type. Screen readers announce only the number of pages found (#608).
- The web app converts a document made of several files. Select or drop TeX files together with images, bibliographies and styles, or a whole folder. The page lists what is sent and asks for the main document when there is no `main.tex`. Several TeX files on their own can still be converted separately (#603).
- A Project's final version can be viewed, set, replaced and cleared on the web project page and through MCP. Replacing or clearing it asks for confirmation first, because the earlier files return to their original expiry. Remote and public MCP connections need `mcp:delete` to change it (#527).
- TeX syntax colors in the editor are readable in the dark theme too. Long logs and JSON details in the administration and the comparison of conflicting edits can be scrolled with the keyboard (#612).
- The HTTP API lists your one-off Sources and shows the state, expiry and file list of each one (#525).
- In the CLI, `source list`, `source get` and `source download` show and save your one-off Sources, `projects source` saves the ZIP of a saved revision, and `jobs download --include-source` saves the original Source and the outputs together, or nothing if one of them fails (#525).
- In the web app, download a one-off Source and its results as one ZIP from the result page, and the Source ZIP of a saved revision from the project page (#525).
- One HTTP API request returns the outputs of a finished Job as a ZIP, with its original one-off Source on request: `GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`. The render API key that owns the Job is enough (#525).
- Save a PDF page as a PNG in the size you need: set the density, long edge, width or height in the web pages, the CLI, the HTTP API or the MCP tools. Pages stay at 150 DPI unless you choose a size, and the PDF is not recompiled (#544).
- Apps connected through the hosted gateway can download your one-off Sources too, as the original ZIP or a single file. This needs an updated gateway, Renderer and agent (#525).
- In the admin CLI, `auth logout` deletes the key stored on this computer and `--format text` prints readable tables. API keys can be issued with an expiry, the Jobs of a Source can be paged, PNG previews can be downloaded in a chosen size, and a retry can be sent again safely with `--idempotency-key` (#381).
- `n624-latex server config` and `server auth` describe the options of each command with `--help` and print readable tables with `--format text`. `server config status` also shows service states, missing credentials, Owner readiness and overridden settings (#381).
- The audit log records server settings that are changed or recovered with Setup Web, the terminal wizard or `server config apply`. Add a reason with `--reason` (#381).
- In the CLI, `projects storage` shows what uses your storage, `projects protect` keeps a saved revision, and `projects plan-cleanup` and `projects cleanup` remove only the saved revisions that you select and confirm (#374).
- A cleanup plan states how much storage stays because other revisions, Drafts or Jobs use the same Source. The cleanup result also names a Source download that is still running (#374).

## 1.10.0-rc.1 - 2026-12-26

- Closing a dialog no longer takes focus away if you have already moved on to another field, such as the editor.
- The editor can repair a mismatched CSRF cookie after a rejected save. Background checks leave the browser session unchanged, including during batch ticket renewal.
- Job ZIP downloads stop if an output changes during transfer. The CLI saves a revision ZIP in one step after checking for cancellation. Late requests for a recently closed Source transfer no longer reopen it.
- The file check follows commands in `alltt`, recognizes files written by `VerbatimOut` and uses less memory for large examples.
- Client setup translates connection notices when you change languages. Server setup checks certificates at IP addresses without sending the address as a TLS server name.
- The editor retries a save after another tab renews the same account's session. The upload form identifies unsupported file paths before sending the files.
- Chosen-size PNG downloads keep trying for up to 100 seconds when the preview queue is busy. They respect the server's requested wait.
- Web and terminal setup warn when an audit entry could not be saved, including after a failed change. Applied settings stay in effect.
- Conversion batches count Jobs with unknown status toward the three-Job limit. Send again resumes accepted Jobs, skips finished documents and starts waiting documents as slots open. Project creation accepts an optional `Idempotency-Key` in the API and `--idempotency-key` in the CLI for retries within 24 hours.
- Hidden folders are listed as omitted even at the top level. Closing the PNG dialog cancels the save. The editor reports completed builds while you copy diagnostics. Storage points to the revision list when a deletion can no longer be confirmed.
- After a successful retry or a refusal, choosing Convert again sends a new request even if you used Back. Project pages keep older revisions up to date as you load more. Administration refreshes user names on jobs after five minutes.
- History offers retries for expired results only while the original input, Job and render permissions still allow them.
- Administration can retry an interrupted batch request with the same key and resume monitoring after access returns. Canceling every document stops the shared upload. Canceled documents have a separate count.
- Administration reuses the uploaded Source when retrying a reference request. After a lost software or TeX update reply, the page shows the latest operation and keeps the request unconfirmed. Actions return when the server is idle.
- Administration rechecks open confirmations after sign-in, waits longer for backup reads and opens retention plans for review. Job lists show user names as they arrive.
- Server setup shows the saved settings after installation or recovery and lets you retry loading the certificate authority’s terms.
- Changing the language in server setup updates the review, tools, messages and backup plan without clearing inputs. Setup also shows the key retirement action for stopped and failed agents.
- Returning to a conversion after its files expire or it is deleted now shows its status. History marks records deleted elsewhere even when more pages are available. It keeps older records in date order when they move onto the first page.
- Replacing a relay key in server setup now starts the agent and enables it at boot, including after a stop or key retirement.
- Sign-in explains session expiry after a previous sign-in in the same tab. Pages with unfinished work resume only for the same user and role (#616).
- Conversion, editor and administration pages clear the loading message when the initial session check fails. Short links in navigation, sign-in and System have larger touch targets. Zoomed job lists use the available width and Backups keeps a single summary after pruning. Arrow keys wrap between the two conversion modes for multiple TeX files (#616).
- Administration keeps up to 100 new rows until you show them, then offers a refresh if more arrive. Readers resume when you return with Back or Forward. Jobs waiting for host resources keep their longer polling interval. Updates, Settings, System and TeX retry temporary failures on opening (#616).
- Administration resumes batch monitoring after sign-in and keeps checking other jobs if a ticket renewal times out. Rows that leave a list lose their actions. Open key rows show account renames, and failing services expand in place. Management dialogs block stale submissions. The TeX form follows saved changes and protects unsaved edits (#616).
- The full-width project editor keeps save status visible, offers conflict review and local copies, and opens links to specific source lines. Use the menu beside Compile to save a revision (#616).
- The public site compares installation options, groups guides by task and shows live service status. Sign-in shows the methods enabled by the server and explains when a session has expired (#616).
- Projects now show one row per document and group revision actions in a menu. Open Storage from your account to review large results, protect revisions and preview what a cleanup would remove. Changes to the selection block deletion (#616).
- Follow software, TeX and backup operations without reloading. Owners can refresh software candidates from Administration. This can start an installation if automatic updates are enabled. Check for updates only checks the version (#616).
- Administration now keeps job and input file lists up to date while you work. Select jobs for bulk deletion or prepare a batch, issue a missing key in another tab and return without losing your files. If key issuance is uncertain, the dialog blocks a repeat and explains how to check the result (#616).
- Conversion history updates automatically and keeps expired conversions until their records expire. Deleting a conversion removes it from history. Results show previews, warnings and the original TeX errors. Follow a file and line link to edit a saved revision (#616).
- Server setup now guides first installation in five steps. Run `sudo n624-latex server setup --web` after installation to check live status, edit one group of settings, manage relay keys or review update recovery points. The wizard warns before it closes. Client setup and both connection approval flows have been updated (#616).
- App and Admin JSON reads support private conditional refreshes. Background reads with `X-Background-Refresh: 1` leave the browser session idle deadline unchanged (#616).
- Public, sign-in, app and administration pages share a new header, phone navigation and theme controls. Open Administration → Settings for configuration and Administration → Backups for owner-only backup operations. System still shows service health and maintenance.
- The web app checks for missing files in your browser before upload. Add a file at the referenced path or continue converting with the current selection.
- Concurrent uploads and Source edits wait for each other more reliably. An upload that stops making progress ends with `UPLOAD_TIMEOUT` after at most about a minute and can be retried, while slow uploads continue for up to five minutes (#588).
- The document requirement check tells you when normal use of an installed package needs a program that the Renderer does not run. After a render, it can compare the required fonts with the font names in the finished PDF (#370).
- The search in the guides reacts faster while you type. Screen readers announce only the number of pages found (#608).
- The web app converts a document made of several files. Select or drop TeX files together with images, bibliographies and styles, or a whole folder. The page lists what is sent and asks for the main document when there is no `main.tex`. Several TeX files on their own can still be converted separately (#603).
- A Project's final version can be viewed, set, replaced and cleared on the web project page and through MCP. Replacing or clearing it asks for confirmation first, because the earlier files return to their original expiry. Remote and public MCP connections need `mcp:delete` to change it (#527).
- TeX syntax colors in the editor are readable in the dark theme too. Long logs and JSON details in the administration and the comparison of conflicting edits can be scrolled with the keyboard (#612).
- The HTTP API lists your one-off Sources and shows the state, expiry and file list of each one (#525).
- In the CLI, `source list`, `source get` and `source download` show and save your one-off Sources, `projects source` saves the ZIP of a saved revision, and `jobs download --include-source` saves the original Source and the outputs together, or nothing if one of them fails (#525).
- In the web app, download a one-off Source and its results as one ZIP from the result page, and the Source ZIP of a saved revision from the project page (#525).
- One HTTP API request returns the outputs of a finished Job as a ZIP, with its original one-off Source on request: `GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`. The render API key that owns the Job is enough (#525).
- Save a PDF page as a PNG in the size you need: set the density, long edge, width or height in the web pages, the CLI, the HTTP API or the MCP tools. Pages stay at 150 DPI unless you choose a size, and the PDF is not recompiled (#544).
- Apps connected through the hosted gateway can download your one-off Sources too, as the original ZIP or a single file. This needs an updated gateway, Renderer and agent (#525).
- In the admin CLI, `auth logout` deletes the key stored on this computer and `--format text` prints readable tables. API keys can be issued with an expiry, the Jobs of a Source can be paged, PNG previews can be downloaded in a chosen size, and a retry can be sent again safely with `--idempotency-key` (#381).
- `n624-latex server config` and `server auth` describe the options of each command with `--help` and print readable tables with `--format text`. `server config status` also shows service states, missing credentials, Owner readiness and overridden settings (#381).
- The audit log records server settings that are changed or recovered with Setup Web, the terminal wizard or `server config apply`. Add a reason with `--reason` (#381).
- In the CLI, `projects storage` shows what uses your storage, `projects protect` keeps a saved revision, and `projects plan-cleanup` and `projects cleanup` remove only the saved revisions that you select and confirm (#374).
- A cleanup plan states how much storage stays because other revisions, Drafts or Jobs use the same Source. The cleanup result also names a Source download that is still running (#374).

## 1.9.0 - 2026-12-26

**Before updating a server**

- On v1.8.0–v1.8.2, create and verify a backup, then apply `1.9.0` under Administration → Updates.
- On v1.7.x or earlier, update to v1.8.2 first with the [update guide](https://latex-render.n624.jp/en/docs/updates/).
- If you tried v1.9.0-rc.1, the server kept its previous version. Check that it works, then [release the protected recovery point](docs/update-recovery.md) before applying `1.9.0`.
- **Upgraded from v1.7 using v1.8.x?** Check **Administration → Updates → Update policy** once. Earlier preflight versions left updates on notify only. Your current choice is unchanged. New preflights restore automatic updates after both the application and Updater succeed unless you save a policy or roll back manually.

**Changes**

- Server setup commands no longer remove the database's empty write-ahead log while a service has it open. Changes saved afterwards could be lost if that service was killed or the server lost power.
- New TeX images include the Debian 12 security and stability updates published up to 2026-12-24.
- The official website now provides the public plugin and gateway privacy policy and terms of service in Japanese and English.
- The hosted gateway now accepts more MCP apps, including Claude’s public OAuth client, when open registration for client metadata is enabled. Check the app and return destination before approving access. Switch between HTTPS and the outbound agent without changing accounts. ChatGPT attachments can now travel through the agent too.
- Follow the new AI connections guide and updated MCP instructions in all 18 languages. Operators can use `n624-latex server ai` or its earlier name `server chatgpt`.
- Start Local MCP with `n624-latex mcp`. Existing client installations can add the new launcher after an update.
- The `latex-render` command accepts the same commands as `n624-latex`, including `latex-render main.tex`, `admin` and `mcp`.
- An interrupted client update can be repeated. Running setup again finishes it and refreshes the unmodified Skills.
- Use the request ID shown on API errors to help your operator trace a failed request.
- Changing your display name or language keeps you signed in and leaves running jobs valid.
- Sign-in picks up updated OpenID Connect settings and signing keys without a restart. HTTP services, the gateway and the agent now have individual memory and task limits.
- Serve the guides and interface text faster when several languages are in use at the same time (#604).
- The guides show the date of their last change. A translation which is behind the original says so and links to the current version (#600, #610).
- All guides are up to date in all 18 languages, including storage modes, memory limits, connection management and whole-job retries (#600).
- Search engines find the guides in the reader's language through descriptions, language links, `robots.txt` and `sitemap.xml`. Sign-in, app and administration pages ask not to be listed (#611).
- The hosted gateway keeps separate limits for the AI clients an operator lists and for all other clients, so sign-in for listed clients does not depend on how busy other clients are. The limit of unfinished requests per caller address now also covers sign-in renewal and connection changes.
- The hosted gateway renews an HTTPS connection before a write when its sign-in is about to expire, so the write no longer ends with an unknown outcome.
- The hosted gateway shows the accepted Job or the received upload bytes in its text reply too, so a lost reply can be recovered in apps that do not show structured results.
- Render diagnostics include BibTeX, pBibTeX and upBibTeX errors, name the bibliography file and line where the tool reports them, and cover the PDF conversion step of XeLaTeX and pLaTeX documents.
- Local MCP and the CLI state why a preview failed and whether a retry can help. Local MCP also states how long to wait where this is known.
- The hosted gateway shows render diagnostics, log ranges and how to continue them in its text reply too.
- The Admin and Gateway OpenAPI documents now state the required API key scope, and the owner role where it applies, for every operation.
- If a page in an open editor needs PDF display data that a server update has removed, the editor switches to PNG instead of showing the page without some of its text. Unsaved edits stay open.
- Set the memory and disk I/O pressure limits that postpone new renders, or turn either check off, in Admin Web, the admin CLI or server setup. The defaults stay at 10% and 50%.
- See every reason why renders are waiting, with the measured values and their age, on the System page. Setup and the System page warn about memory, swap and storage settings that the host cannot satisfy.
- New renders also wait when storage or the container memory limit has too little room. If pressure readings keep failing, work waits up to 30 seconds and then starts without that check.
- The waiting message of a Job no longer contains the host's memory values. Administrators find them on the System page.
- Attached PDFs, file cleanup and TeX runtime recovery now wait until files are saved or removed on disk before recording the result.
- The web pages, the CLI and Local MCP check a Job less often while it waits for server resources or the page is hidden. Showing the page again or canceling the Job checks its status immediately (#539).
- The Updates and TeX environment pages show each step of an update or rollback with its duration and the elapsed time. After a failure they name the step, the current version and what to do next. The first update from an older updater still shows the status and log only (#687).
- The System page and `n624-latex admin system status --json` show the services, the Worker, Docker, the intake of new Jobs and the start of renders separately. A normal standby, a wait for host resources, a fault and an unknown state are no longer mixed up. Existing health routes answer as before (#540).
- Administrators of the host can turn on Prometheus metrics on the local status socket. They are off by default and not available on public routes (#540).
- Scheduled backups, TeX updates, image cleanup and extra file cleanup wait for a limited time while the host is under load, and avoid starting together. The System page shows the reason and the end of the wait. Security updates, recovery and work that you start manually do not wait (#542).
- If a backup blocks an update, the error now names a waiting scheduled backup and how to start it at once.
- Updates start a public MCP agent again that had failed or was restarting, and keep an agent that you stopped by hand stopped (#614).
- Optionally stop accepting new Jobs when the server has been too short of resources to start any Job for a set time. Accepted Jobs keep waiting. The limit is off by default and separate from maintenance modes (#541).
- On a host with slow storage, a delayed check of the output limits no longer stops a render and starts it again. A changed limit still stops the render at once.
- The operations matrix explains the three web screens and how to open them, uses the same column names in every table, and lists the configuration file key and the order of precedence for each setting.

## 1.9.0-rc.3 - 2026-12-26

Includes all changes of 1.9.0-rc.2.

- Server setup commands no longer remove the database's empty write-ahead log while a service has it open. Changes saved afterwards could be lost if that service was killed or the server lost power.

## 1.9.0-rc.2 - 2026-12-26

Includes all changes of 1.9.0-rc.1.

- Servers on v1.8.1 and v1.8.2 can update again. Version 1.9.0-rc.1 stopped with `Installed bootstrap v1 differs` and kept the previous version running. If you tried it, check that the server works, then [release the protected recovery point](docs/update-recovery.md) before applying a later version.

## 1.9.0-rc.1 - 2026-12-26

- **Upgraded from v1.7 using v1.8.x?** Check **Administration → Updates → Update policy** once. Earlier preflight versions left updates on notify only. Your current choice is unchanged. New preflights restore automatic updates after both the application and Updater succeed unless you save a policy or roll back manually.

- New TeX images include the Debian 12 security and stability updates published up to 2026-12-24.
- The official website now provides the public plugin and gateway privacy policy and terms of service in Japanese and English.
- The hosted gateway now accepts more MCP apps, including Claude’s public OAuth client, when open registration for client metadata is enabled. Check the app and return destination before approving access. Switch between HTTPS and the outbound agent without changing accounts. ChatGPT attachments can now travel through the agent too.
- Follow the new AI connections guide and updated MCP instructions in all 18 languages. Operators can use `n624-latex server ai` or its earlier name `server chatgpt`.
- Start Local MCP with `n624-latex mcp`. Existing client installations can add the new launcher after an update.
- The `latex-render` command accepts the same commands as `n624-latex`, including `latex-render main.tex`, `admin` and `mcp`.
- An interrupted client update can be repeated. Running setup again finishes it and refreshes the unmodified Skills.
- Use the request ID shown on API errors to help your operator trace a failed request.
- Changing your display name or language keeps you signed in and leaves running jobs valid.
- Sign-in picks up updated OpenID Connect settings and signing keys without a restart. HTTP services, the gateway and the agent now have individual memory and task limits.
- Serve the guides and interface text faster when several languages are in use at the same time (#604).
- The guides show the date of their last change. A translation which is behind the original says so and links to the current version (#600, #610).
- All guides are up to date in all 18 languages, including storage modes, memory limits, connection management and whole-job retries (#600).
- Search engines find the guides in the reader's language through descriptions, language links, `robots.txt` and `sitemap.xml`. Sign-in, app and administration pages ask not to be listed (#611).
- The hosted gateway keeps separate limits for the AI clients an operator lists and for all other clients, so sign-in for listed clients does not depend on how busy other clients are. The limit of unfinished requests per caller address now also covers sign-in renewal and connection changes.
- The hosted gateway renews an HTTPS connection before a write when its sign-in is about to expire, so the write no longer ends with an unknown outcome.
- The hosted gateway shows the accepted Job or the received upload bytes in its text reply too, so a lost reply can be recovered in apps that do not show structured results.
- Render diagnostics include BibTeX, pBibTeX and upBibTeX errors, name the bibliography file and line where the tool reports them, and cover the PDF conversion step of XeLaTeX and pLaTeX documents.
- Local MCP and the CLI state why a preview failed and whether a retry can help. Local MCP also states how long to wait where this is known.
- The hosted gateway shows render diagnostics, log ranges and how to continue them in its text reply too.
- The Admin and Gateway OpenAPI documents now state the required API key scope, and the owner role where it applies, for every operation.
- If a page in an open editor needs PDF display data that a server update has removed, the editor switches to PNG instead of showing the page without some of its text. Unsaved edits stay open.
- Set the memory and disk I/O pressure limits that postpone new renders, or turn either check off, in Admin Web, the admin CLI or server setup. The defaults stay at 10% and 50%.
- See every reason why renders are waiting, with the measured values and their age, on the System page. Setup and the System page warn about memory, swap and storage settings that the host cannot satisfy.
- New renders also wait when storage or the container memory limit has too little room. If pressure readings keep failing, work waits up to 30 seconds and then starts without that check.
- The waiting message of a Job no longer contains the host's memory values. Administrators find them on the System page.
- Attached PDFs, file cleanup and TeX runtime recovery now wait until files are saved or removed on disk before recording the result.
- The web pages, the CLI and Local MCP check a Job less often while it waits for server resources or the page is hidden. Showing the page again or canceling the Job checks its status immediately (#539).
- The Updates and TeX environment pages show each step of an update or rollback with its duration and the elapsed time. After a failure they name the step, the current version and what to do next. The first update from an older updater still shows the status and log only (#687).
- The System page and `n624-latex admin system status --json` show the services, the Worker, Docker, the intake of new Jobs and the start of renders separately. A normal standby, a wait for host resources, a fault and an unknown state are no longer mixed up. Existing health routes answer as before (#540).
- Administrators of the host can turn on Prometheus metrics on the local status socket. They are off by default and not available on public routes (#540).
- Scheduled backups, TeX updates, image cleanup and extra file cleanup wait for a limited time while the host is under load, and avoid starting together. The System page shows the reason and the end of the wait. Security updates, recovery and work that you start manually do not wait (#542).
- If a backup blocks an update, the error now names a waiting scheduled backup and how to start it at once.
- Updates start a public MCP agent again that had failed or was restarting, and keep an agent that you stopped by hand stopped (#614).
- Optionally stop accepting new Jobs when the server has been too short of resources to start any Job for a set time. Accepted Jobs keep waiting. The limit is off by default and separate from maintenance modes (#541).
- On a host with slow storage, a delayed check of the output limits no longer stops a render and starts it again. A changed limit still stops the render at once.
- The operations matrix explains the three web screens and how to open them, uses the same column names in every table, and lists the configuration file key and the order of precedence for each setting.

## 1.8.2 - 2026-12-25

**Before updating a server**

- On v1.8.0 or v1.8.1, create and verify a backup, then apply `1.8.2` under Administration → Updates.
- On v1.7.4–v1.7.8, install the matching `n624-latex` package from the signed APT repository, run `sudo /usr/bin/n624-latex server update-preflight`, then `sudo /usr/bin/n624-latex server updater-bootstrap upgrade 1.8.2`. Once the Updater is active, apply `1.8.2` to the application. For older versions, follow the [update guide](https://latex-render.n624.jp/en/docs/updates/#update-preflight).
- After the update, an existing setup-managed proxy keeps its configuration until you apply the ingress settings again.

**Changes**

- The backup status and retention limits in Admin Web and the `n624-latex admin backup` commands work on servers with a slow disk. Application files that have not changed since the last periodic check are no longer read again for each request, and the time limits allow for the first request after a restart.
- The rest of the System page can be used while the backup status loads.
- Reloading the page while the backup status loads no longer starts another check on the server.
- Backup requests from the admin page wait for their turn when several arrive at once, so a slow server no longer refuses them.
- A backup status request that fails or is interrupted no longer leaves a failed systemd unit behind. The journal keeps the reason.
- The Caddy example has a separate `@backups` route that allows 240 seconds for a response. If you manage Caddy yourself, add this route before `@admin`. Other Admin API routes keep their 60-second limit.
- The audit log shows translated names for all actor and target types, such as admin keys, projects and application updates.
- TeX image publication continues in 2027 for as long as the archive provides TeX Live 2026. The release is read from the archive instead of being derived from the date, and a snapshot of another release is refused. Servers on earlier versions cannot list TeX language packages or build a TeX environment from a 2027 snapshot, so update them before January 1, 2027 (UTC).

## 1.8.2-rc.1 - 2026-12-25

**Changes**

- The backup status and retention limits in Admin Web and the `n624-latex admin backup` commands work on servers with a slow disk. Application files that have not changed since the last periodic check are no longer read again for each request, and the time limits allow for the first request after a restart.
- The rest of the System page can be used while the backup status loads.
- Reloading the page while the backup status loads no longer starts another check on the server.
- Backup requests from the admin page wait for their turn when several arrive at once, so a slow server no longer refuses them.
- A backup status request that fails or is interrupted no longer leaves a failed systemd unit behind. The journal keeps the reason.
- The Caddy example has a separate `@backups` route that allows 240 seconds for a response. If you manage Caddy yourself, add this route before `@admin`. Other Admin API routes keep their 60-second limit.
- The audit log shows translated names for all actor and target types, such as admin keys, projects and application updates.
- TeX image publication continues in 2027 for as long as the archive provides TeX Live 2026. The release is read from the archive instead of being derived from the date, and a snapshot of another release is refused. Servers on earlier versions cannot list TeX language packages or build a TeX environment from a 2027 snapshot, so update them before January 1, 2027 (UTC).

## 1.8.1 - 2026-12-25

**Before updating a server**

- On v1.8.0, create and verify a backup, then apply `1.8.1` under Administration → Updates.
- On v1.7.4–v1.7.8, install the matching `n624-latex` package from the signed APT repository, run `sudo /usr/bin/n624-latex server update-preflight`, then `sudo /usr/bin/n624-latex server updater-bootstrap upgrade 1.8.1`. Once the Updater is active, apply `1.8.1` to the application. For older versions, follow the [update guide](https://latex-render.n624.jp/en/docs/updates/#update-preflight).
- After the update, an existing setup-managed proxy keeps its configuration until you apply the ingress settings again.

**Changes**

- The TeX image manager starts faster on servers in compact mode. Startup steps that only apply to classic mode no longer read the application files.
- Periodic checks no longer verify the contents of every application file each minute on servers in compact mode. Files that have not changed since the previous check are skipped until the server restarts. Programs are still checked whenever they are loaded.
- The scheduled TeX image check waits up to five minutes for the TeX image manager to start, instead of failing after 30 seconds.
- Changing settings, including a switch between classic and compact mode, no longer fails when a scheduled image or update check starts at the same moment. The two timers pause during the change and resume afterwards, also after a failure.
- The first setup records the TeX runtime's package and font lists before services start in classic mode too. If this fails, the error names the reason.
- Restoring the TeX runtime waits up to 30 seconds for another operation to finish. If the package and font lists are missing, an explicit restore reports an error instead of success.
- Settings changes report the services that did not resume even when a later cleanup step also fails.
- Downloads of the TeX runtime image and of the build tool pnpm continue after a short network failure, up to three attempts.
- Make the CI and release tests independent of scheduled maintenance, slow package mirrors and short network failures.
- Web pages load faster. Static files are cached and carry versioned addresses, and the setup-managed Nginx and the example proxy configurations compress them. After an update, an existing proxy keeps its configuration until you apply the ingress settings again (#602).
- The render page loads the 50 most recently updated projects first and more on demand (#607).
- The CLI and the local MCP server check the output location before they upload a source or submit a render (#623, #646).
- `auth logout` reports a credential file left by an old version, and `--remove-legacy` deletes it. The browser setup offers the same (#645).
- The state of a direct deployment can be checked on the host after its launcher has exited. An interrupted deployment restores the services that were running before (#697).
- TeX base images can be identified on hosts with a Docker Engine older than version 25 (#558).
- LAN HTTPS: the built-in DNS server answers more resolvers correctly. It returns the question with its original letter case, and reports names that only have subordinate names as existing without data.
- Client setup on Linux and macOS recognizes the Claude MCP registration it created, so setup no longer reports a different command and uninstall removes the registration.
- The sign-out button on the administration render page works.
- Downloading all successful PDFs together works for more than 100 documents.
- A render canceled during preparation keeps its canceled state.
- Downloading a result in the browser continues for as long as data arrives. It stops after 15 seconds without data.
- `download_source` in the local MCP server works on Linux when a parent directory can be entered but not listed.
- PDF quality reports no longer fail for documents with long text or many links. The report keeps the first part of each long observation and marks it as truncated.
- The managed ext4 output volume is now large enough for high output size and file count limits, and existing volumes grow accordingly. If the host lacks the free space, the reported reason names the required amount.
- LAN HTTPS: rotating the ACME account key works again after another certificate issuer was added.
- `server update-preflight` waits for a running render to finish instead of stopping after 45 seconds. If a service cannot be stopped, the services that were running start again and only updates and maintenance stay paused until you rerun it.
- `server update-preflight` retries for up to 30 seconds when host jobs are still queued or the Updater has just started, instead of stopping at once.
- The daily automatic update retries for up to an hour when another host operation is running, instead of waiting until the next day.
- Upgrading the Updater no longer rolls back when another service reopens the Updater's socket during the switch.
- The Worker's periodic queue check no longer reports a failure when it runs while the Worker is starting.
- The interactive first setup shows why restoring the TeX runtime's package and font lists failed, as the noninteractive mode already does.

## 1.8.1-rc.2 - 2026-12-25

- The TeX image manager starts faster on servers in compact mode. Startup steps that only apply to classic mode no longer read the application files.
- Periodic checks no longer verify the contents of every application file each minute on servers in compact mode. Files that have not changed since the previous check are skipped until the server restarts. Programs are still checked whenever they are loaded.
- The scheduled TeX image check waits up to five minutes for the TeX image manager to start, instead of failing after 30 seconds.

## 1.8.1-rc.1 - 2026-12-24

- Changing settings, including a switch between classic and compact mode, no longer fails when a scheduled image or update check starts at the same moment. The two timers pause during the change and resume afterwards, also after a failure.
- The first setup records the TeX runtime's package and font lists before services start in classic mode too. If this fails, the error names the reason.
- Restoring the TeX runtime waits up to 30 seconds for another operation to finish. If the package and font lists are missing, an explicit restore reports an error instead of success.
- Settings changes report the services that did not resume even when a later cleanup step also fails.
- Downloads of the TeX runtime image and of the build tool pnpm continue after a short network failure, up to three attempts.
- Make the CI and release tests independent of scheduled maintenance, slow package mirrors and short network failures.
- Web pages load faster. Static files are cached and carry versioned addresses, and the setup-managed Nginx and the example proxy configurations compress them. After an update, an existing proxy keeps its configuration until you apply the ingress settings again (#602).
- The render page loads the 50 most recently updated projects first and more on demand (#607).
- The CLI and the local MCP server check the output location before they upload a source or submit a render (#623, #646).
- `auth logout` reports a credential file left by an old version, and `--remove-legacy` deletes it. The browser setup offers the same (#645).
- The state of a direct deployment can be checked on the host after its launcher has exited. An interrupted deployment restores the services that were running before (#697).
- TeX base images can be identified on hosts with a Docker Engine older than version 25 (#558).
- LAN HTTPS: the built-in DNS server answers more resolvers correctly. It returns the question with its original letter case, and reports names that only have subordinate names as existing without data.
- Client setup on Linux and macOS recognizes the Claude MCP registration it created, so setup no longer reports a different command and uninstall removes the registration.
- The sign-out button on the administration render page works.
- Downloading all successful PDFs together works for more than 100 documents.
- A render canceled during preparation keeps its canceled state.
- Downloading a result in the browser continues for as long as data arrives. It stops after 15 seconds without data.
- `download_source` in the local MCP server works on Linux when a parent directory can be entered but not listed.
- PDF quality reports no longer fail for documents with long text or many links. The report keeps the first part of each long observation and marks it as truncated.
- The managed ext4 output volume is now large enough for high output size and file count limits, and existing volumes grow accordingly. If the host lacks the free space, the reported reason names the required amount.
- LAN HTTPS: rotating the ACME account key works again after another certificate issuer was added.
- `server update-preflight` waits for a running render to finish instead of stopping after 45 seconds. If a service cannot be stopped, the services that were running start again and only updates and maintenance stay paused until you rerun it.
- `server update-preflight` retries for up to 30 seconds when host jobs are still queued or the Updater has just started, instead of stopping at once.
- The daily automatic update retries for up to an hour when another host operation is running, instead of waiting until the next day.
- Upgrading the Updater no longer rolls back when another service reopens the Updater's socket during the switch.
- The Worker's periodic queue check no longer reports a failure when it runs while the Worker is starting.
- The interactive first setup shows why restoring the TeX runtime's package and font lists failed, as the noninteractive mode already does.

## 1.8.0 - 2026-12-24

**Before updating a server**

- For v1.7.4–v1.7.8, install the matching `n624-latex` package from the signed APT repository, run `sudo /usr/bin/n624-latex server update-preflight`, then `sudo /usr/bin/n624-latex server updater-bootstrap upgrade 1.8.0`. Once the Updater is active, apply `1.8.0` to the application. Servers on these versions do not apply this release automatically (#582).
- Returning to an earlier release requires the verified pre-upgrade database and complete storage with the matching application release. The update creates this recovery point (#582).
- Server archives after v1.7.8 use `latex-renderer-server-X-managed.tar.gz`. For older starting points, follow the [update guide](https://latex-render.n624.jp/en/docs/updates/#update-preflight).

**Setup, updates and recovery**

- Harden privileged setup, update, and recovery. Check host tool ownership and permissions and add a required preflight for upgrades from v1.7.4. Use verified Node.js and Corepack installations, keep tools in use during updates and recovery, and try the next supported GitHub CLI if the first is unavailable (#582).
- Update preflight registers independently installed Node.js and Corepack automatically when they match the official archives pinned by the package. If verification fails, a new preflight stops before interrupting services (#582).
- Update preflight no longer stops because an earlier periodic update check, TeX image check or check for stale TeX image operations failed (#582).
- An update in Cloudflare mode no longer fails because the newly deployed website is not yet available everywhere. The installer and download checks retry for up to two minutes. Lasting failures still fail the update (#582).
- An update or manual rollback refused before it changes anything is reported as a preparation failure. It no longer blocks a later preflight (#582).
- Resume interrupted host lock setup, check the lock again after acquisition and wait for earlier operations to finish before switching locks (#581, #590). Allow the transition from the old root Update Manager to be retried after host policy installation (#587).
- Verify installed upgrades and rollback on Debian and Ubuntu. Make amd64 and arm64 packages available from the signed APT repository before a maintainer marks the server release Latest (#582).
- Use the saved TeX languages for the first runtime of a deployment that does not go through server setup.
- Resume TeX image checks after recovery when no signed advisory catalog has been published (#582).

**Fixes**

- Keep backups, retention checks, audit exports and host runtime updates working after the last database connection closes in compact mode. The first upgrade from an older release is covered too, and a failed backup no longer starts a rollback (#582).
- `n624-latex server` commands resolve relative file paths against your current directory and report the matching error code and exit status when the first setup fails (#582).
- Downloading a Job again keeps local files whose results have expired on the server. If every result of a successful Job has expired, the CLI exits with code 1 and changes nothing (#582).
- Prevent internal Web and Remote MCP accounts from reserving service account names such as `Web` (#634, #701).
- Document recovery to v1.7.3–v1.7.8 (#582).

## 1.8.0-rc.4 - 2026-12-23

- An update in Cloudflare mode no longer fails because the newly deployed website is not yet available everywhere. The installer and download checks now retry for up to two minutes. Lasting failures still fail the update (#582).
- Update preflight no longer stops because the periodic check for stale TeX image operations failed, for example while its service was restarting (#582).
- Run the update tests of the release workflow without depending on the shared GitHub API allowance, and report environment failures separately from product failures.

## 1.8.0-rc.3 - 2026-12-23

- Update preflight now registers independently installed Node.js and Corepack automatically when they match the official archives pinned by the package. If verification fails, a new preflight stops before interrupting services and links to the [registration instructions](https://latex-render.n624.jp/en/docs/updates/#update-preflight). Rerun preflight to resume an earlier attempt (#582).
- Keep backups, retention checks, audit exports and host runtime updates working after the last database connection closes in compact mode. The first upgrade from an older release is covered too, and a failed backup no longer starts a rollback (#582).
- Update preflight no longer stops because an earlier periodic update check or TeX image check failed (#582).
- An update or manual rollback refused before it changes anything is reported as a preparation failure. It no longer blocks a later preflight (#582).
- `n624-latex server` commands resolve relative file paths against your current directory and report the matching error code and exit status when the first setup fails (#582).
- Downloading a Job again keeps local files whose results have expired on the server. If every result of a successful Job has expired, the CLI exits with code 1 and changes nothing (#582).
- Resume TeX image checks after recovery when no signed advisory catalog has been published (#582).
- Document recovery to v1.7.3–v1.7.8 and correct the server archive names in the self-hosting guides (#582).

## 1.8.0-rc.2 - 2026-12-23

- Continue the update preflight when the installed Updater still remembers a finished activation. Every retry used to stop with the same message. The message now includes the HTTP status (#582).
- Bring the update tests of the release workflow up to date with the new Updater. They stopped 1.8.0-rc.1, which was tagged but not published.

## 1.8.0-rc.1 - 2026-12-23

- Harden privileged setup, update, and recovery. Check host tool ownership and permissions and add a required preflight for upgrades from v1.7.4. Use verified Node.js and Corepack installations, keep tools in use during updates and recovery, and try the next supported GitHub CLI if the first is unavailable (#582).
- For v1.7.4–v1.7.8, install the matching `n624-latex` package from the signed APT repository, run `sudo /usr/bin/n624-latex server update-preflight`, then `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`. Once the Updater is active, apply the same `VERSION` to the application. Returning to an earlier release requires the verified pre-upgrade database and complete storage with the matching application release.
- Server archives after v1.7.8 use `latex-renderer-server-X-managed.tar.gz`. For older starting points, including the one-time v1.2.x migration and preparation before `bootstrap-v1`, follow the [update guide](https://latex-render.n624.jp/en/docs/updates/#update-preflight).
- Verify installed upgrades and rollback on Debian and Ubuntu. Make amd64 and arm64 packages available from the signed APT repository before a maintainer marks the server release Latest (#582).
- Resume interrupted host lock setup, check the lock again after acquisition and wait for earlier operations to finish before switching locks (#581, #590). Allow the transition from the old root Update Manager to be retried after host policy installation (#587).
- Prevent internal Web and Remote MCP accounts from reserving service account names such as `Web` (#634, #701).
- Use the saved TeX languages for the first runtime of a deployment that does not go through server setup.

## 1.7.8 - 2026-12-16

- Show the status page check time in UTC with its time zone label, and in the reader's own time zone, also labelled, once the page script runs. It was shown in Japan time without a label.
- Fix a compact-mode settings change that could fail to resume update management: an administration request during the change could start update management outside its socket, so reopening the socket was refused. Compact consumers now depend on the update manager's socket, as they already did for the image manager.
- Name each consumer that HTTP settings reconciliation could not resume, with the failed step, a short reason, the unit states and systemd's message, and log `http_service.reconcile_resume_failed` for each one. These diagnostics share one 15-second budget.
- Hold the shared engine lease in the compact CI acceptance while the sandbox probe and the leftover container check talk to Docker, so the engine idle timer cannot stop Docker under them, and report both failures when restoring the settings also fails.
- Show a successful preview in the project editor when the preview request was interrupted after its Job had already succeeded.
- Seal every Renderer ID and pagination cursor that the public MCP gateway relays, including Project revision and Job cursors, retried Job IDs, revision and Draft Project references, quality-report cursors and review and change IDs. An opened reference must match the entity of the field it is used in. References issued earlier remain valid.
- Find SyncTeX locations for every recorded spelling of the input path, within a time budget that fits the PDF inspection limit; a failed spelling no longer stops the others, and an oversized result is truncated rather than failed.
- Prompt for options inherited from a parent command in the admin CLI menu, and pass list options once per value.
- Return `422 INVALID_ZIP_ENTRY` for ZIP entries with corrupt compressed data and `422 ZIP_SIZE_MISMATCH` when an entry's size differs from its declared size. Server-side failures stay `500`.
- Reject a NUL character in user, Project, revision, file, service account and API key names with `400`. Migration 049 removes NUL characters from names already stored; a service account name that would then duplicate another name of the same owner is left unchanged and can be renamed through the admin API.
- Treat an empty `LATEX_RENDER_API_KEY` as unset, so the saved connection profile is used.
- Report a missing upload `Content-Length` as `411 LENGTH_REQUIRED`, an invalid one as `400 INVALID_CONTENT_LENGTH` and a length that does not match the body as `400 CONTENT_LENGTH_MISMATCH`.
- Truncate PDF inspection text on a character boundary.
- Record the number of inputs and outputs left out of `dependencies.json` when its lists are truncated.
- Report connection failures in the CLI and the local MCP as `RENDERER_CONNECTION_FAILED` with the cause, in the display language. They were reported as `INTERNAL_ERROR`.
- Retry render status checks after Cloudflare `520`-`524` responses, `503 MAINTENANCE` and `429` responses, honouring `Retry-After` up to 30 seconds. Retry the first status check after a Job is accepted for up to 20 seconds before reporting `RENDER_STATUS_UNAVAILABLE` with the details needed to resubmit safely. A lost reply to an SVG retry request is reported as `RENDER_ADMISSION_UNCERTAIN` with its idempotency key.
- Keep the legacy update E2E within GitHub's unauthenticated rate limit: before the historical Updater applies v1.3.4, wait for the runner's REST budget to reset when it is below the threshold one apply needs, and retry that apply once only when its release lookup was refused and `/rate_limit` confirms the budget is below the threshold, within a 65-minute bound. A briefly held host mutation lock now repeats only the apply request, for up to 60 seconds.

## 1.7.8-rc.2 - 2026-12-16

- Keep the legacy update E2E within GitHub's unauthenticated rate limit: before the historical Updater applies v1.3.4, wait for the runner's REST budget to reset when it is below the threshold one apply needs, and retry that apply once only when its release lookup was refused and `/rate_limit` confirms the budget is below the threshold, within a 65-minute bound. A briefly held host mutation lock now repeats only the apply request, for up to 60 seconds.

## 1.7.8-rc.1 - 2026-12-15

- Show the status page check time in UTC with its time zone label, and in the reader's own time zone, also labelled, once the page script runs. It was shown in Japan time without a label.
- Fix a compact-mode settings change that could fail to resume update management: an administration request during the change could start update management outside its socket, so reopening the socket was refused. Compact consumers now depend on the update manager's socket, as they already did for the image manager.
- Name each consumer that HTTP settings reconciliation could not resume, with the failed step, a short reason, the unit states and systemd's message, and log `http_service.reconcile_resume_failed` for each one. These diagnostics share one 15-second budget.
- Hold the shared engine lease in the compact CI acceptance while the sandbox probe and the leftover container check talk to Docker, so the engine idle timer cannot stop Docker under them, and report both failures when restoring the settings also fails.
- Show a successful preview in the project editor when the preview request was interrupted after its Job had already succeeded.
- Seal every Renderer ID and pagination cursor that the public MCP gateway relays, including Project revision and Job cursors, retried Job IDs, revision and Draft Project references, quality-report cursors and review and change IDs. An opened reference must match the entity of the field it is used in. References issued earlier remain valid.
- Find SyncTeX locations for every recorded spelling of the input path, within a time budget that fits the PDF inspection limit; a failed spelling no longer stops the others, and an oversized result is truncated rather than failed.
- Prompt for options inherited from a parent command in the admin CLI menu, and pass list options once per value.
- Return `422 INVALID_ZIP_ENTRY` for ZIP entries with corrupt compressed data and `422 ZIP_SIZE_MISMATCH` when an entry's size differs from its declared size. Server-side failures stay `500`.
- Reject a NUL character in user, Project, revision, file, service account and API key names with `400`. Migration 049 removes NUL characters from names already stored; a service account name that would then duplicate another name of the same owner is left unchanged and can be renamed through the admin API.
- Treat an empty `LATEX_RENDER_API_KEY` as unset, so the saved connection profile is used.
- Report a missing upload `Content-Length` as `411 LENGTH_REQUIRED`, an invalid one as `400 INVALID_CONTENT_LENGTH` and a length that does not match the body as `400 CONTENT_LENGTH_MISMATCH`.
- Truncate PDF inspection text on a character boundary.
- Record the number of inputs and outputs left out of `dependencies.json` when its lists are truncated.
- Report connection failures in the CLI and the local MCP as `RENDERER_CONNECTION_FAILED` with the cause, in the display language. They were reported as `INTERNAL_ERROR`.
- Retry render status checks after Cloudflare `520`-`524` responses, `503 MAINTENANCE` and `429` responses, honouring `Retry-After` up to 30 seconds. Retry the first status check after a Job is accepted for up to 20 seconds before reporting `RENDER_STATUS_UNAVAILABLE` with the details needed to resubmit safely. A lost reply to an SVG retry request is reported as `RENDER_ADMISSION_UNCERTAIN` with its idempotency key.

## 1.7.7 - 2026-12-15

- Show the self-disable warning when administrators disable their own account, and count every active key of a service account before removing it.
- Give the admin refresh and job cancel buttons their own labels, and localize every remaining message on the admin render page, including loading failures and HTTP errors.
- Keep the source filter when refining the admin job list.
- Show service-account owners outside the first user page. Cursors of the admin user, service-account, API key, Source and Job lists are bound to their list; a cursor issued before this release is rejected once with `INVALID_CURSOR`, so restart that list from its first page.
- Show linked identities and API keys in the admin user and service-account details, with field labels in every language.
- Let administrators choose which external identity to unlink.
- `GET /admin/api/v1/api-keys` accepts an optional `serviceAccountId` filter, also available as `api-keys list --service-account-id` in the admin CLI.
- Keep 6-8 digit numbers in audit reasons when they follow a ticket, issue, incident, invoice, reference, extension or date label (or `request`, `order` and `case` with a number marker). Other 6-8 digit numbers are still redacted, and the audit record notes when a reason was redacted.
- Let Apply be retried in the draft conflict dialog after a failure, and reload the comparison in place after a version conflict.
- Reject client and MCP operation deadlines above 2,147,483,647 ms before the operation starts with `INVALID_CLIENT_OPERATION_TIMEOUT`.
- Store the host resource wait status as a language-neutral record and show it in the display language in the Web app, admin pages and CLI. Statuses stored by earlier versions are still shown. Older clients show the English text.
- Add the `max_service_account_active_jobs` runtime setting (default 5) for the pending job limit of each service account.
- Show byte-valued runtime settings such as the Draft preview limit in MiB.

## 1.7.7-rc.1 - 2026-12-15

- Show the self-disable warning when administrators disable their own account, and count every active key of a service account before removing it.
- Give the admin refresh and job cancel buttons their own labels, and localize every remaining message on the admin render page, including loading failures and HTTP errors.
- Keep the source filter when refining the admin job list.
- Show service-account owners outside the first user page. Cursors of the admin user, service-account, API key, Source and Job lists are bound to their list; a cursor issued before this release is rejected once with `INVALID_CURSOR`, so restart that list from its first page.
- Show linked identities and API keys in the admin user and service-account details, with field labels in every language.
- Let administrators choose which external identity to unlink.
- `GET /admin/api/v1/api-keys` accepts an optional `serviceAccountId` filter, also available as `api-keys list --service-account-id` in the admin CLI.
- Keep 6-8 digit numbers in audit reasons when they follow a ticket, issue, incident, invoice, reference, extension or date label (or `request`, `order` and `case` with a number marker). Other 6-8 digit numbers are still redacted, and the audit record notes when a reason was redacted.
- Let Apply be retried in the draft conflict dialog after a failure, and reload the comparison in place after a version conflict.
- Reject client and MCP operation deadlines above 2,147,483,647 ms before the operation starts with `INVALID_CLIENT_OPERATION_TIMEOUT`.
- Store the host resource wait status as a language-neutral record and show it in the display language in the Web app, admin pages and CLI. Statuses stored by earlier versions are still shown. Older clients show the English text.
- Add the `max_service_account_active_jobs` runtime setting (default 5) for the pending job limit of each service account.
- Show byte-valued runtime settings such as the Draft preview limit in MiB.

## 1.7.6 - 2026-12-14

- Report OIDC provider outages (unreachable provider, timeouts, `5xx`, `408`, `429` and unreadable answers during discovery, token exchange or signing-key retrieval) as `503 OIDC_PROVIDER_UNAVAILABLE`, and provider misconfiguration as `500 OIDC_PROVIDER_MISCONFIGURED`, instead of a generic error or a login rejection. Each provider failure is logged with a fixed stage and category.
- Refuse OIDC display names that start with a quote or contain a backslash or `#`, because `renderer.env` readers interpret them differently. Quotes inside a name remain valid. An installed name that is now refused keeps working for sign-in; setup asks for it to be changed before applying other settings, and both can be applied in the same review.
- Size the tmpfs output inode limit for the Source directories mirrored into the output. On fixed-limit output storage, refuse a Source whose directories leave no room for the files every PDF stage creates with `SOURCE_DIRECTORY_LIMIT`, before rendering starts.
- Keep TeX Live mirror reservations made while a mirror synchronization is collecting snapshots, instead of failing the collection.
- Stop the compact-mode watchdog from failing every run after retention removed the record of the Image Manager's last operation.
- End commands captured by host scripts together with the child processes they started when a timeout, output limit or cancellation applies, so a remaining child can no longer hold the capture open.
- Retry render status checks after a dropped connection or a recognised gateway error, within the existing retry budget.
- Record a completion time and clear the host-resource wait message when a Job is canceled before it runs, and keep one completion time for its output stages.
- Update production dependencies, including Hono 5. The MCP server SDK now ships `@opentelemetry/api`, which stays inactive because instrumentation is not enabled.
- Rewrite the contributor guide and add a feature proposal issue form.
- Status pages share one status check at a time and bound how long it can take. Admin status endpoints read service state without blocking.
- The web app and the remote MCP consent page restrict `base-uri` and `form-action` in their Content-Security-Policy. A remote MCP client whose `https` redirect URI forwards the browser on to an `http` address can no longer complete consent in Chromium-based browsers; register the final redirect URI instead.
- An API key can issue or rotate admin keys only with admin scopes it holds itself. Render keys are unchanged.
- Disconnecting an HTTPS public MCP gateway connection during a token refresh still revokes its downstream access, using the renewed credentials.
- Fix security issues GHSA-v784-7h95-5xr8, GHSA-f59x-fqf4-x3vj, GHSA-mgqr-f62h-75q9 and GHSA-5v93-rwxj-9jrc.

## 1.7.6-rc.1 - 2026-12-14

- Report OIDC provider outages (unreachable provider, timeouts, `5xx`, `408`, `429` and unreadable answers during discovery, token exchange or signing-key retrieval) as `503 OIDC_PROVIDER_UNAVAILABLE`, and provider misconfiguration as `500 OIDC_PROVIDER_MISCONFIGURED`, instead of a generic error or a login rejection. Each provider failure is logged with a fixed stage and category.
- Refuse OIDC display names that start with a quote or contain a backslash or `#`, because `renderer.env` readers interpret them differently. Quotes inside a name remain valid. An installed name that is now refused keeps working for sign-in; setup asks for it to be changed before applying other settings, and both can be applied in the same review.
- Size the tmpfs output inode limit for the Source directories mirrored into the output. On fixed-limit output storage, refuse a Source whose directories leave no room for the files every PDF stage creates with `SOURCE_DIRECTORY_LIMIT`, before rendering starts.
- Keep TeX Live mirror reservations made while a mirror synchronization is collecting snapshots, instead of failing the collection.
- Stop the compact-mode watchdog from failing every run after retention removed the record of the Image Manager's last operation.
- End commands captured by host scripts together with the child processes they started when a timeout, output limit or cancellation applies, so a remaining child can no longer hold the capture open.
- Retry render status checks after a dropped connection or a recognised gateway error, within the existing retry budget.
- Record a completion time and clear the host-resource wait message when a Job is canceled before it runs, and keep one completion time for its output stages.
- Update production dependencies, including Hono 5. The MCP server SDK now ships `@opentelemetry/api`, which stays inactive because instrumentation is not enabled.
- Rewrite the contributor guide and add a feature proposal issue form.

## 1.7.5 - 2026-12-13

- On Gateway routes still sent to the Renderer by retained v1.7.2 Standalone proxies, the Renderer returns `408` if reading the JSON body from the proxy takes more than five seconds. With Nginx request buffering enabled, the Renderer deadline starts after Nginx has buffered the body and forwarded the request headers.
- Limit the Homebrew package to Apple Silicon Macs. Intel Macs can use the downloadable client installer.
- Include recorded Job input metadata and retained Draft reply usage in storage reports and quota errors.
- Stop printing `empty-import-meta` warnings while host updates build the client and MCP Bundle. The client builds now embed the authoring guide and setup script without `import.meta`, and fail if it reappears.
- Recover publication stages left by an interrupted release copy. A copy that stopped before a link's destination existed no longer blocks retries, other releases or periodic cleanup.
- Keep the running release when an application update is refused before it changes the host. The Updater records a failed operation instead of rolling back, and a later attempt can complete the update.
- Show TeX errors that have no file and line prefix, such as `! Undefined control sequence.` raised outside a file, in structured errors.
- Count only directories the build creates toward the output directory limit. Directories that mirror the Source tree no longer cause `OUTPUT_DIRECTORY_LIMIT`.
- Keep the classified failure of a render that stopped without writing its compile log, and publish its error message as the diagnostic.
- When the server rejects the initial Owner or credential input before applying, the setup page states that no settings were applied, keeps the inputs editable and asks for a new review.
- Require `/usr/local` and `/usr/local/bin` on the host to be owned by root and not writable by group or others, as on a default Ubuntu or Debian installation.
- Fix security issues GHSA-xpq3-jpjx-8qpc, GHSA-g632-qgcg-jx8w and GHSA-gfmh-j2fw-6x5v.

## 1.7.5-rc.1 - 2026-12-13

- On Gateway routes still sent to the Renderer by retained v1.7.2 Standalone proxies, the Renderer returns `408` if reading the JSON body from the proxy takes more than five seconds. With Nginx request buffering enabled, the Renderer deadline starts after Nginx has buffered the body and forwarded the request headers.
- Limit the Homebrew package to Apple Silicon Macs. Intel Macs can use the downloadable client installer.
- Include recorded Job input metadata and retained Draft reply usage in storage reports and quota errors.
- Stop printing `empty-import-meta` warnings while host updates build the client and MCP Bundle. The client builds now embed the authoring guide and setup script without `import.meta`, and fail if it reappears.
- Recover publication stages left by an interrupted release copy. A copy that stopped before a link's destination existed no longer blocks retries, other releases or periodic cleanup.
- Keep the running release when an application update is refused before it changes the host. The Updater records a failed operation instead of rolling back, and a later attempt can complete the update.
- Show TeX errors that have no file and line prefix, such as `! Undefined control sequence.` raised outside a file, in structured errors.
- Count only directories the build creates toward the output directory limit. Directories that mirror the Source tree no longer cause `OUTPUT_DIRECTORY_LIMIT`.
- Keep the classified failure of a render that stopped without writing its compile log, and publish its error message as the diagnostic.
- When the server rejects the initial Owner or credential input before applying, the setup page states that no settings were applied, keeps the inputs editable and asks for a new review.

## 1.7.4 - 2026-12-11

- Fix new installations, which stopped before deployment because the direct deployment opened a mutation lock path that no longer existed on a fresh host. Direct deployments keep their locks out of non-root build steps and leave no split lock layout behind when they fail on a host that has not been migrated.
- Require v1.7.3 before updating. Hosts on v1.7.2 or earlier update to v1.7.3 first and wait for its Updater activation, so every later build carries a verified build receipt.
- Fix security issue GHSA-893r-5v3v-4jc4.

## 1.7.4-rc.1 - 2026-12-10

- Fix new installations, which stopped before deployment because the direct deployment opened a mutation lock path that no longer existed on a fresh host. Direct deployments keep their locks out of non-root build steps and leave no split lock layout behind when they fail on a host that has not been migrated.
- Require v1.7.3 before updating. Hosts on v1.7.2 or earlier update to v1.7.3 first and wait for its Updater activation, so every later build carries a verified build receipt.

## 1.7.3 - 2026-12-10

- Mark a finished Job from an exact saved Project revision as final through the CLI or HTTP API. Its published PDF and SVG outputs stay available without expiry while selected. Clearing or replacing the selection restores the previous Job’s original deadline.
- Configure separate retention for one-off Sources, one-off render outputs, and Project render outputs. Review the impact of changes in Admin Web or the Admin CLI before applying them.
- Download an eligible one-off Source as its original ZIP or as individual files from the Web Source page, the HTTP API, Local MCP, or a direct Remote MCP connection.
- Check the status of a host-URL MCP attachment import with its original idempotency key while the receipt is retained. Recover the Source if it is still available.
- Choose how a Public MCP connection delivers rendered files. The editor handles narrow-screen preview switching and improves PNG fallback when an update removes PDF viewer assets.
- Select fixed Weekly or Monthly renderer images under **Admin → TeX Environment → Version**.
- Update the public guides in all 18 languages and pin new manual self-hosted installations to the verified Stable release.
- Application updates preserve Standalone reverse proxy rules. The Renderer forwards moved environment, PDF comparison, and one-off Source download requests from retained v1.7.2 proxies, with a per-client limit of 120 requests per minute and a burst of 20.
- Admin Web, CLI, and API status warn when the reverse proxy still uses Renderer forwarding. Re-run the server setup ingress step for setup-managed configurations, or merge the documented Gateway routes into an operator-owned proxy.
- Receive project-signed security advisories for TeX images. New installations default to Weekly image updates with security updates enabled; existing installations keep their settings. When an affected image cannot be replaced, rendering continues on the working Runtime with a persistent warning and automatic retries. Returning to v1.7.2 is a recovery from the pre-upgrade point and pauses advisory protection; see the update recovery guide.
- Enforce a storage limit for each render's output. Choose the output storage mode in server setup.
- Count recorded input hashes and Draft PDF source positions toward the account storage quota, within fixed size limits.
- Limit retained Draft replies to 3 MiB each, 32 MiB per user, and 128 MiB per server. Expired replies are reclaimed automatically.
- Queue ZIP uploads while extraction capacity is busy. Busy requests return `503` with `Retry-After`.
- Coordinate application, TeX environment, and setup changes through a host lock in a root-owned directory.
- Build future releases from the verified archive in an isolated builder. Releases from v1.7.4 require the v1.7.3 transition release first.
- Fix security issues GHSA-j8c5-33vg-2c4q, GHSA-x5hq-37h4-qp4q, GHSA-q93g-375h-3rrj, GHSA-prwm-2w45-82qv, GHSA-24fr-4hvc-7pqq, and GHSA-69x4-jm5h-4jx5.

## 1.7.3-rc.6 - 2026-12-09

- Set up and check the database with the `sqlite3` command on Debian 12. A cleanup index used a function that SQLite 3.40 cannot evaluate, so the database integrity check during owner setup failed.
- Re-check the signed advisory publication right before replacing the TeX environment while no advisory has been published yet. A recent "not published" result is no longer reused for days, and a publication that cannot be read no longer counts as unpublished.

## 1.7.3-rc.5 - 2026-12-09

- Update hosts with systemd 259 or later, such as Ubuntu 26.04. The isolated release build previously stopped before deployment because systemd mounted its workspace `noexec`. Hosts updating from 1.7.3-rc.3 or rc.4 need a temporary systemd drop-in for this update; see the release notes. The next update removes that drop-in automatically, because updates run the previously installed Updater's host preparation.

## 1.7.3-rc.4 - 2026-12-09

- Update hosts where `/usr/local/bin/gh` is a symlink to a root-owned GitHub CLI. The update previously stopped before deployment with "GitHub CLI path is not a sealed root-owned file".

## 1.7.3-rc.3 - 2026-12-08

- Forward environment checks and PDF comparison requests from retained v1.7.2 reverse proxies on Node 24.15. These POST requests previously failed with `502`.
- Apply server settings and authentication changes on hosts that use the setup-managed HTTPS ingress. These changes previously failed before any service was stopped.

## 1.7.3-rc.2 - 2026-12-08

- Keep rendering available after updating a host that uses the managed output volume. The renderer now honors the volume's access lists when it clears its output workspace.
- Rebuild the TeX environment after an update while no signed security advisory has been published yet. Previously an updated host could keep an outdated TeX environment, and bibliographies processed with Biber failed.
- Keep Docker asleep in compact mode with idle sleep when the Worker wakes only for scheduled maintenance.
- Read the setup database reliably while services write to it during setup and updates.
- Show the network error code in CLI messages for unexpected connection failures, for example `fetch failed (ECONNREFUSED)`.

## 1.7.3-rc.1 - 2026-12-07

- Mark a final Project version, set separate retention for one-off Sources and render outputs, and download one-off Sources from the Web, the HTTP API, and MCP.
- Select fixed Weekly or Monthly TeX images. New installations receive project-signed security advisories for TeX images and update affected images automatically.
- Keep older Standalone reverse proxy rules working after the update. Admin status shows a warning until the ingress setup step is re-run.
- Limit the storage used by render outputs, Draft replies, and recorded input metadata, and queue ZIP uploads while extraction capacity is busy.
- Install the next Updater slot as part of the normal application update. The new Updater builds future releases from the verified archive and preserves configured MCPB signing. v1.7.4 and later require this release first.
- Update the public guides in all 18 languages.

## 1.7.2 - 2026-11-27

- Edit LaTeX projects in the browser with automatic compilation, shared drafts, revision history, and an editor available in 18 languages.
- Choose LuaLaTeX, pdfLaTeX, XeLaTeX, pLaTeX, or upLaTeX where supported by the server. Use the Web editor or `n624-latex` to select the engine for each document.
- Review PDF quality, inspect a region of a preview, and retry SVG generation while retaining the PDF already produced.
- Manage several Renderer connections with `n624-latex connection`. Save each server URL with its API key, choose a default, and confirm the server when importing a key from an older client.
- Use the authoring guide, saved revision files, shared drafts, and PDF inspection through MCP. New Local MCP operations require the corresponding API key permissions.
- Connect a self-hosted installation through the optional public MCP gateway over HTTPS or an outbound agent.
- Improve server update verification and recovery. Apply compatible Node.js and Corepack updates from APT to the managed server runtime, with automatic rollback if its health check fails.

## 1.7.2-rc.7 - 2026-11-27

- Use the configured server URL throughout the post-update render check, including API key registration.

## 1.7.2-rc.6 - 2026-11-27

- Recover unsaved edits after a connection loss or a draft conflict. Fall back to PNG previews when an already-open editor can no longer load its PDF viewer.
- Preserve accepted jobs during routine API key rotation. Keep permissions tied to the replacement key.
- Read saved revisions, edit shared drafts, and inspect PDFs from Local MCP with explicitly granted permissions.
- Check a server's ZIP limits before uploading and keep the Job ID available if a local wait is interrupted.
- Manage multiple Renderer connections from a terminal menu or command line. Each saved API key is tied to its server.
- Apply Node.js and Corepack updates from the installed APT package to the managed server runtime, with a health check and rollback.
- Add a site favicon and improve admin, backup, and update recovery.

## 1.7.2-rc.5 - 2026-11-26

- Add an optional MCP gateway for connecting ChatGPT to self-hosted LaTeX Renderer installations through HTTPS or an outbound agent.
- Manage connection approvals, scope, key rotation, and encrypted gateway backups independently of the rendering server.
- Deliver PDF, preview images, and revision ZIPs through short-lived links tied to a connection.

## 1.7.1 - 2026-11-23

- Make installation, the first PDF, and server operation easier to follow in the public guides.
- Verify the published guides and exact Stable ZIP and MCPB assets when updating the public site.
- Prepare Windows and macOS package-manager distribution with native installation and upgrade checks.

## 1.7.0 - 2026-11-23

- Run `n624-latex main.tex` to render a TeX project and save the verified PDF locally. Existing CLI and MCP commands remain available.
- Add signed APT packaging for Debian and Ubuntu on amd64 and arm64.
- Set up and recover a self-hosted server from the CLI. Owners can create and verify backups from the management UI.
- Update the public guides for installation, first render, migration, and server operation.

## 1.7.0-rc.4 - 2026-11-23

- Preserve links to the manual server download instructions when the documented release changes.

## 1.7.0-rc.3 - 2026-11-23

- Build the client bundle from a clean checkout and normalize APT bootstrap permissions.
- Preserve access to the managed Node.js runtime when first-time setup starts or resumes with a restrictive umask.

## 1.7.0-rc.2 - 2026-11-23

- Add the shared `n624-latex` command and direct TeX-to-PDF rendering while keeping existing client launchers compatible.
- Add signed Debian and Ubuntu APT packaging with a private Node.js runtime.
- Add server setup and recovery entry points and owner-controlled backup creation and verification.
- Organize the public guides around the new command and retain the verified Stable installation procedures.

## 1.6.9 - 2026-11-21

- Promote v1.6.9-rc.2 with the same executable source and dependency versions.
- Package and sign local MCP bundles with the existing ZIP tooling and OpenSSL, removing the MCPB build dependency on Zod 3.
- Preserve manifest defaults, bundle format, and signature and checksum verification.

## 1.6.9-rc.2 - 2026-11-21

- Build local MCP bundles with the existing ZIP tooling and OpenSSL, removing the Zod 3 dependency from MCPB packaging.
- Verify the signed bundle's manifest, entry point, and release metadata while preserving the existing install format and configuration.

## 1.6.8 - 2026-11-17

- Promote validated 1.6.8-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Include the Hono, jose, Commander, Marked and development-tool updates and the node-forge 1.4.3 signing fixes.
- Track the remaining MCPB/Zod 3 development-tooling advisory in #334.

## 1.6.8-rc.1 - 2026-11-17

- Update Hono, its Node server adapter, jose, Commander and Marked with upstream fixes.
- Update Prettier, typescript-eslint and Vite.
- Upgrade the node-forge signing dependency to 1.4.3 and reject identity-key Ed25519 signature forgeries through the actual MCPB dependency.
- Track the remaining Zod 3 development-tooling advisory in #334 pending upstream MCPB support. Production dependency auditing is clean.

## 1.6.7 - 2026-11-10

- Promote validated 1.6.7-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Reduce update-time installation and workspace-build memory peaks, reuse verified public client distributions and avoid duplicate recovery-GC hashing.
- Verify signed updates and recovery across five host configurations, prepared-client signature preservation and post-update rendering.

## 1.6.7-rc.1 - 2026-11-10

- Bound update-time dependency installation and serialize production workspace builds to reduce memory peaks without changing application memory limits.
- Verify and reuse prepared client distributions for public Web deployment instead of rebuilding and re-signing them.
- Reuse verified recovery-point listings within each locked GC invocation while retaining full verification on subsequent operations.
- Preserve frozen dependency installs, signed release provenance, post-deployment validation and interrupted-update recovery.

## 1.6.6 - 2026-11-10

- Promote validated 1.6.6-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Reduce publication I/O with four-file durability batches, runtime dependency selection and removal of the redundant controller assembly copy.
- Preserve private helper ownership during both artifact transfers and verify frozen runtime rehydration, signed updates and recovery across five host configurations.

## 1.6.6-rc.1 - 2026-11-10

- Bound release file durability work to batches of four while preserving directory barriers, integrity receipts and atomic publication.
- Keep production dependency closures and client verification tools in immutable releases; restore build tooling only in operation-local writable copies.
- Validate controller build outputs directly and leave trusted assembly to the privileged helper, avoiding a redundant dependency-tree copy.
- Exercise reduced runtime dependencies and frozen-lockfile rehydration in signed update/recovery validation.

## 1.6.5 - 2026-11-10

- Promote validated 1.6.5-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Include Biber sandbox startup, Gateway cutover/retry, legacy Buildx metadata and early Web file-selection fixes (#322–#324).
- Verify signed updates and recovery across five historical hosts, with Biber PDF/bibliography, PNG, SVG and data-preservation checks on the release candidate.

## 1.6.5-rc.1 - 2026-11-09

- Pre-extract packed Biber and its native libraries into the immutable Runtime, with a per-container temporary lock, so biblatex works with noexec temporary storage (#322).
- Quiesce the Standalone Gateway before backend listeners during runtime-mode changes, and restore the prior listener mode if preparation fails (#323).
- Use worker-owned Buildx metadata for engine history checks and independent-build validation, preserving compatibility with root-owned legacy client metadata.
- Inspect files selected while the Web session initializes, so they can be rendered without reselection (#324).
- Exercise Biber through the rootless public Job pipeline and authenticated Projects requests during Classic-to-Compact reconciliation.
- Clarify shell execution boundaries in CI fixtures and resolve the corresponding CodeQL alerts (#321).

## 1.6.4 - 2026-11-09

- Promote validated 1.6.4-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Include Hono, jose and marked fixes, development-tool updates and checksum-pinned setup-go and CodeQL updates.
- Preserve bundled editor security regressions across Vite module-header layouts.

## 1.6.4-rc.1 - 2026-11-09

- Update Hono, the Node server adapter, jose and marked with upstream fixes.
- Update ESLint, Playwright, Vite and Vitest, retaining the installed editor-module regression checks across bundled module-header layouts.
- Update checksum-pinned setup-go and CodeQL Actions while retaining disabled dependency caches.

## 1.6.3 - 2026-11-06

- Promote validated 1.6.3-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Fix MCPB metadata permissions, Standalone Gateway failure recovery, initial setup timer ordering and sandboxed boot recovery (#310–#313).
- Include the corrected Caddy example and legacy/current Caddy validation (#314).
- Verify signed updates and recovery across five historical hosts, with production PDF/PNG/SVG and data-preservation checks on the release candidate.

## 1.6.3-rc.1 - 2026-11-06

- Verify published MCPB archives as the deployment user using a private, byte-identical metadata handoff (#310).
- Restore the Standalone Gateway through HTTP activation after a failed update so recovery acknowledgement can restore its listener (#311).
- Defer maintenance timer activation until initial setup commits and permit managed unit regeneration inside the boot recovery sandbox (#312, #313).
- Fix the Caddy configuration example and validate it with legacy and current Caddy binaries (#314).
- Add real-systemd regressions for initial owner-ready recovery, ingress rollback and compact-mode failure acknowledgement.

## 1.6.2 - 2026-11-06

- Promote validated 1.6.2-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Preserve application update completion across independent Updater activation timeouts, interruptions and invalid-state cleanup (#307).
- Include authenticated lightweight completion checks, bounded transient-read retries and real-systemd regression coverage across five historical host configurations.

## 1.6.2-rc.1 - 2026-11-06

- Preserve the running update controller when a pre-cutover state request times out or activation cleanup runs before operation completion (#307).
- Add an authenticated lightweight activation-state endpoint, bounded retry of transient listener failures and compatibility with historical controller state APIs.
- Protect transport restoration with the shared mutation lock and completion barrier; retain strict state validation, independent rollback and frozen bootstrap compatibility.
- Exercise delayed state responses, interrupted activation and invalid-state cleanup with real systemd in signed update/recovery CI.

## 1.6.1 - 2026-11-05

- Promote validated 1.6.1-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Fix prepared-host setup and LAN HTTPS preflight, preserve ACME orders with extension fields, and verify immutable publication reuse across rebuilt signatures (#296–#304).
- Include real-systemd fresh setup and repeated-deployment release validation, and update Stable installation guidance.

## 1.6.1-rc.1 - 2026-11-05

- Fix fresh prepared-host setup: install LAN HTTPS and renewal units, skip bare template state queries, declare passive-status recovery ordering and handle the absent legacy Web service (#296, #298–#300).
- Allow conversion to automatic LAN HTTPS without requiring its new backend listener to be running; wake the dedicated compact Docker engine only for the scoped configuration inspection (#301, #303).
- Normalize bounded ACME extension fields before saving strict order journals, preserving identity checks and order reuse across interrupted issuance (#297).
- Verify client and MCPB downloads against the immutable release actually published when rebuilt signatures differ, while retaining checksum and CMS verification (#304).
- Cover fresh setup with real systemd/rootless Docker and repeated same-source publication in release validation. Update LAN HTTPS setup documentation (#302).

## 1.6.0 - 2026-11-04

- Promote validated 1.6.0-rc.2 to Stable with matching executable behavior, dependencies and configuration defaults.
- Add Web and terminal LAN HTTPS setup with deterministic IP-derived URLs, locally held TLS keys, persisted ACME certificates and optional authenticated Keyless operation.
- Support shared and self-hosted authorities, open or invitation-based registration, automatic renewal, bounded state, replay protection and certificate recovery. Document DNS delegation and certificate self-hosting.
- Include signed native amd64/arm64 TLS helpers and isolated authority deployment, update and recovery handling.
- Use Node.js 26 LTS in development and CI while retaining Node.js 24 LTS compatibility and a validated migration path from earlier Stable installations.
- Preserve Worker availability during Image Manager and Node runtime restarts, with dependency-aware service ordering and update/recovery validation on five historical host configurations.

## 1.5.10 - 2026-11-04

- Promote validated 1.5.10-rc.1 to Stable with matching executable behavior, dependencies and configuration defaults.
- Prepare empty disposable update runners with measured disk reclamation before frozen-baseline provisioning; retain all update and recovery checks.
- Include the compact-mode listener handoff and passive health fixes, with published compact-origin and native ARM64 update coverage.

## 1.5.10-rc.1 - 2026-11-04

- Prepare empty GitHub-hosted update runners for frozen-baseline and target Runtime builds by reclaiming only allowlisted unused SDKs and remeasuring actual free space before provisioning.
- Reject application hosts, persistent runners, unsafe SDK paths and insufficient remaining capacity before installing services. Keep production defaults, release signatures and all update/recovery tests unchanged.
- Keep installation guidance on the latest published Stable while the next candidate is validated.

## 1.5.9 (unpublished) - 2026-11-04

- Stable publication was withheld because update-test runners exhausted their disks during frozen-baseline provisioning. The pushed tag is retained without replacement; v1.5.10-rc.1 adds disposable-runner capacity preparation.
- Correct compact-mode Updater and Image Manager listener handoff during updates and settings changes; retain passive health responses.
- Validate updates from the published compact-mode baseline alongside historical AMD64 and native ARM64 installations.

## 1.5.9-rc.1 - 2026-11-04

- Preserve the active independent Updater listener during compact self-update preparation. Let the verified independent cutover restart the controller after operation persistence (#288).
- Keep the live inherited controller reachable when an older published helper has already stopped socket supervision; defer its supervised listener restart to the verified independent cutover.
- Quiesce the Updater listener explicitly after operation commit, avoiding a systemd conflict that cancels activation when final cleanup resumes supervision.
- Preserve compatible Image Manager listeners during settings preparation so compact MCP/Internal API dependencies can restart without reopening a live Manager's socket.
- Retain the supported passive-health listener during settings preparation and check its response immediately after cutover.
- Download the unchanged Trivy version from its official Release asset with a pinned checksum and bounded retries, avoiding the mutable installer's additional download host.
- Add signed update coverage originating from a published compact-capable installation with its actual live controller, alongside the existing historical and native ARM64 baselines.
- Bound retries for the specific transient mutation-lock conflict in disposable CI reconciliation; retain immediate failures for every other error.

## 1.5.8 - 2026-11-04

- Promote validated 1.5.8-rc.4 to Stable. Executable behavior, dependencies and configuration defaults match the candidate; update version metadata and installation guidance.
- Add opt-in HTTP and Worker socket activation, durable post-commit wake notifications and queue reconciliation, plus compact management-service and dedicated Docker lifecycles. Preserve ordinary startup, verified updates and recovery.
- Reuse public-static serving and add bounded passive health checks. Keep authenticated content behind its APIs and protect active rendering, builds, leases and cleanup.
- Correct short-idle image cleanup and owned validation-job SVG retries, with native AMD64/ARM64 update and recovery coverage. See [compact runtime operations](docs/compact-runtime.md) for configuration and rollback.

## 1.5.8-rc.4 - 2026-11-03

- Complete Worker activation and the opt-in compact runtime, including independent Updater transport compatibility and conservative on-demand engine shutdown.
- Add isolated Docker/Podman sandbox probes and real 900-second, one-hour-per-mode comparisons. Docker remains the supported production backend; Podman is experimental.

## 1.5.8-rc.3 - 2026-11-03

- Install HTTP activation sockets from the verified application release even when the running Updater uses older host preparation tools. Add signed update validation using the actual installed 1.5.7 Updater.

## 1.5.8-rc.2 - 2026-11-02

- Add an explicit, mutation-locked HTTP settings reload for environment-only changes. Reconcile all five listeners, service boot links and the active standalone gateway without restarting Worker or the managers.
- Correct reload instructions and exercise both disabled and enabled modes through the actual privileged command in signed update validation. Unchanged authentication/runtime wizard reviews continue to avoid an unnecessary outage.

## 1.5.8-rc.1 - 2026-11-02

- Add loopback systemd socket activation and configurable idle exit for Web, Remote MCP and the three HTTP APIs. Preserve in-flight uploads/streams and OAuth retry/rate-limit state.
- Reconcile listener and service lifecycle across setup, configuration, updates, image operations and legacy recovery. Report healthy sleep separately from startup and failures, with passive status checks.
- Add native AMD64/ARM64 systemd regression coverage and operator documentation. Worker processing remains continuously available.

## 1.5.7 - 2026-11-02

- 検証済みの1.5.7-rc.2をStableへ昇格する。実行コード・依存関係・設定の既定値は候補版と同じとし、バージョン表記と導入ガイドの対象版を更新する。
- Debian snapshot取得の時間制限と代替エンドポイント、固定イメージとAPT日付の整合、および依存関係の更新を含む。詳細は以下の候補版の項を参照。

## 1.5.7-rc.2 - 2026-11-02

- Update transitive node-forge to 1.4.2 and minimatch to 11.0.3, replacing the local RSA parser patch with the upstream fix. Keep RSA rejection, MCPB signing and lint file-selection regressions.

## 1.5.7-rc.1 - 2026-11-02

- Retry transient Debian snapshot downloads through a second official endpoint with the same pinned timestamp, signed indexes and package checks. Bound each acquisition separately; keep dpkg installation local and non-retryable.
- Add bounded HTTP/HTTPS transport diagnostics for native amd64 and arm64 CI runners without logging response bodies or IPs.
- Update the pinned Debian base image and its APT snapshot together, plus jose, Hono, marked, MCP SDK, ignore, Node types and typescript-eslint from the grouped dependency updates (#274–#276).

## 1.5.6 - 2026-10-31

- 検証済みの1.5.6-rc.1をStableへ昇格する。実行コード・依存関係・設定の既定値は
  候補版と同じとし、バージョン表記と導入ガイドの対象版を更新する。
- 初回Runtime一覧の権限、Image Managerの資格情報を使う起動、更新再試行、
  不正JSONとジョブ全体タイムアウトの扱いを修正する。詳細は以下の候補版の項を参照。

## 1.5.6-rc.1 - 2026-10-30

- Fix initial Runtime inventory creation and retry under `RestrictSUIDSGID` when the shared parent directory has setgid enabled (#267).
- Return HTTP 400 for malformed Web and admin JSON requests after authentication and CSRF checks, while preserving genuine server errors (#268).
- Preserve an overall Job timeout when a stopped container has not published its compile log; retain existing diagnostics and strict successful-output validation (#269).
- Start Image Manager with `Type=exec` so credential initialization finishes before post-start readiness checks (#270).
- Isolate GitHub CLI probe and verification state outside immutable release trees, including setup probes with no inherited HOME; preserve same-version retry identity checks (#271).
- Add disposable-host systemd credential/restricted-inventory regressions and real-Docker outer-timeout coverage on both native renderer architectures.

## 1.5.5 - 2026-10-28

- 検証済みの1.5.5-rc.3をStableへ昇格する。実行コード・依存関係・設定の既定値は
  候補版と同じとし、バージョン表記と導入ガイドの対象版を更新する。
- Updater切替前の完了記録の確認、復旧成功後のcontroller起動、
  更新・復旧CIのHTTPS初期化順序と切替待機の検査を含む。詳細は以下の候補版の項を参照。

## 1.5.5-rc.3 - 2026-10-28

- 切替後の復旧に失敗してjournalが残った場合、復旧が成功するまでcontrollerを起動しない。
  RC2は公開前の確認でこの境界の補強が必要になったため未公開。

## 1.5.5-rc.2 - 未公開

- Updaterの切替をアプリ更新の完了記録の保存後に行い、helper終了直後の競合で
  成功済みの配備が中断扱いになる問題を修正する。失敗履歴と既存の復旧手順は維持する。
- 更新・復旧CIで、完了記録を遅らせる制御された試験を実際の切替serviceに追加する。
  待機中に旧controllerとslotが維持され、記録の完了後に候補版へ切り替わることを検査する。

## 1.5.5-rc.1 - 2026-10-28

- 更新・復旧CIで、旧版の取得と署名・checksum検証を検証用HTTPSの起動前に完了させる。
  取得失敗時はHTTPSを有効化せず停止し、資格情報を含まない容量制限付きのDNS/TLS診断を残す。

## 1.5.4 - 2026-10-28

- 検証済みの1.5.4-rc.1をStableへ昇格する。実行コード・依存関係・設定の既定値は
  候補版と同じとし、バージョン表記と導入ガイドの対象版を更新する。
- Windowsの保存済み資格情報を維持し、PowerShell 7から起動したCLIのDPAPI処理と
  `doctor`の復号診断を改善する。詳細は以下の候補版の項を参照。

## 1.5.4-rc.1 - 2026-10-28

- WindowsのDPAPI処理で、PowerShell 7から継承したモジュール探索パスを子プロセス内で分離し、
  Windows PowerShell自身の標準モジュールを読み込む。既存の暗号化資格情報をそのまま利用し、
  ファイル不在・アクセス失敗・復号失敗・PowerShell初期化失敗を区別する。
- `doctor`でWindowsの保存済み資格情報を秘密情報を出力せず復号検査し、
  ファイルの存在だけで正常と表示しない。

## 1.5.3 - 2026-10-26

- 検証済みの1.5.3-rc.4をStableへ昇格する。実行コード・依存関係・設定の既定値は
  候補版と同じとし、バージョン表記と導入ガイドの対象版を更新する。
- 初回Runtime一覧の生成、サービスアカウント名の重複検査、CLIエラー出力、
  メモリ開始条件・RAM上限・追加swap上限の独立設定と依存関係の更新を含む。
  詳細は以下の1.5.3候補版の項を参照。

## 1.5.3-rc.4 - 2026-10-26

- 描画開始に必要な空きRAM、実行RAM上限、追加swap上限を独立した管理設定にする。
  CUI/WebはMiBで入力し、過去の小さい実測を次回の小さい実行上限へ変換しない。
  実行中は設定した上限まで必要に応じてメモリを使用し、開始条件を超えた理由だけで
  中断・再試行しない。既定のRAM1GiB・swap無効は維持する。

## 1.5.3-rc.3 - 2026-10-26

- 初期owner作成の監査テストで、ランダムIDやactor IDに含まれる数字を
  秘密情報の漏えいと誤判定しないよう、監査項目と値を厳密に検査する。
- 以下の依存更新を引き継ぐ。RC2は公開前のテストで失敗したため未公開。

## 1.5.3-rc.2 - 未公開

- jose・ignoreと、ESLint・typescript-eslint・Vite・Wrangler・CodeQLを更新する。
  Vite 8の配布構成に回帰試験を合わせ、更新したworkerdの型定義を再生成する。
- 開発用MiniflareのUndiciを7.30.1へ固定し、Wrangler同梱のUndiciにも
  上流の修正を適用する。過剰なContent-Encodingと接続切断の組み合わせで
  Node.jsが異常終了する問題を防ぎ、正常な圧縮応答・CF情報取得の回帰試験を追加する。

## 1.5.3-rc.1 - 2026-10-26

- 初回導入の起動前処理で、選択済みimmutable Runtimeのパッケージ・フォント一覧を生成する。
  選択imageとの一致・所有者・modeを導入完了前に検査し、失敗時は復旧対象を保持する。
- 同一ユーザーのサービスアカウント名重複を409として返し、既存データと監査記録を維持する。
- CLI例外JSONの操作名に、Projectパスやオプション値を含めない。
- 初回導入の入口と公開ガイドを検証済みStableへ統一し、版固定と機能説明の追従検査を追加する。

## 1.5.2 - 2026-10-23

- 検証済みの1.5.2-rc.3をStableへ昇格する。候補版から実行コード・依存関係・
  設定の既定値は変更せず、バージョン表記のみを変更する。
- Workerの停止確認、管理Webの入力・一括操作・チケット更新、参考文献検索と独自BST、
  Source制限、クライアント導入、バックアップ・CIミラー検証の修正を含む。
  詳細は以下の1.5.2候補版の項を参照。

## 1.5.2-rc.3 - 2026-10-22

- PDFレンダリングの異常終了では、Rendererの停止・不在確認より前にJobのleaseを解除しない。
  停止未確認時は復旧対象と作業領域を保持し、次Jobの開始を止める。
- 管理Webのファイル解析を選択ごとに分離し、古い解析結果の上書きと実行中の再確認を防ぐ。
  予約応答待ちの中止をサーバーへ伝え、未完了Jobを完了表示しない。
- 管理Webの一括再実行をAPIの返却IDに合わせ、応答喪失時の操作キーを再利用する。
  チケット更新を監視・中止・成果物取得で共通化し、接続エラー後も既存Jobの監視を再開できる。
- PDF/SVGでプロジェクト内の参考文献と書式を検索できるようにし、独自BibTeX書式 `.bst` を
  共通のSource検査で許可する。inline Sourceにも設定されたファイル・展開・ZIP容量制限を適用する。
- Unixの相対インストール先を絶対化し、変更済みMCP登録を部分文字列の一致で削除しない。
  セットアップのパスワード確認不一致は送信前に表示し、不要な復旧や秘密情報の再入力を避ける。
- Local MCPのJob情報に総ページ数 `previewPageCount` を追加し、生成済みPNG件数と区別する。
- APIキーで作成したJobのチケット更新・作成応答の再取得・SVG再試行を元のキーへ統一する。
  同じService Accountの別キーには使用不能なチケットを返さず、状態変更前に拒否する。

## 1.5.2-rc.2 - 2026-10-22

- Workerの停止確認で、停止要求の応答直後にcontainerが残っている場合は、
  正確な対象だけを削除して有界に再確認する。削除待ち・停止不能・daemon不通を
  未確認のまま成功扱いにせず、失敗時は限定した状態情報を記録する。
- 以下のRC1の8件の修正を引き継ぐ。RC1は更新・復旧検証中の停止確認で失敗したため未公開。

## 1.5.2-rc.1 - 未公開

- SVGのメモリ上限エラー時にも不足した実測プロファイルを無効化し、完成済みPDFは保持する。
- read-only・lockdown中のSource予約・アップロード・改訂を各入口と公開直前で拒否する。
  reject-new-jobs中はSource準備と既存のメタデータ操作を引き続き許可する。
- 暗号化バックアップを保存先の非公開一時領域で完成させてから、既存ファイルを上書きせず公開する。
  暗号化失敗時の残骸を回収し、転送だけの失敗時は完成済みローカルバックアップを保持する。
- CI用TeXミラーの同一snapshot再同期でもpayload・checksum・内部別名を再検証する。
  正常な再検証時刻と公開時刻を分け、内容不変の正常更新を長期停止と誤判定しない。
- Service Accountの再有効化にもユーザーごとの有効件数上限を適用する。
- 管理Webの共有Source準備失敗・バッチ完了後に、ファイル・フォルダー・実行先の操作を復帰する。

## 1.5.1 - 2026-10-22

- 検証済みの1.5.1-rc.1をStableへ昇格する。実行コード・依存関係・設定の
  既定値は候補版と同じとし、バージョン表記のみを変更する。
- 1.5.0候補版で実装したWeb・認証・段階別成果物・資源制御・更新復旧・
  ネイティブARM64の改善と、1.5.1-rc.1のVite修正を含む。
  各変更の詳細は以下の候補版と未公開1.5.0の項を参照。

## 1.5.1-rc.1 - 2026-10-22

- 開発・テスト用Viteを7.3.7へ固定し、Windowsのエディター起動時の
  環境変数展開・パス検査回避と、WSLのエディター引数解釈の問題を修正する。
  実際のシェルを起動せず、同梱コードを通す回帰検証を追加する。
- 1.5.0は未公開とし、1.5.0-rc.12までの変更を本候補版へ引き継ぐ。
  1.5.0タグは変更せず、Stable昇格は1.5.1の候補版検証後に行う。

## 1.5.0 - 未公開

- 以下の変更は1.5.0-rc.12までで実装し、1.5.1候補版へ引き継いだ。
- Web・セットアップ画面を白・黒・グレーの配色へ統一し、スマートフォン・
  タブレット向けの表示、タッチ操作、文書ナビゲーションを改善する。
- Remote MCPのOAuth継続・トークン更新・再接続時の権限案内を改善し、
  production-smoke用の内部診断情報を通常の一覧・検索・件数から分離する。
- PDFとSVGの生成状態を分け、完成済みPDFを保持したままSVGを再試行できるようにする。
  PNGプレビューは初回と必要時に分けて生成し、Source・成果物の重複I/Oを減らす。
- 資源待ちのJobを待機時間だけで失敗にせず、同一入力の有界な実測記録から
  コンテナ上限と開始条件を調整する。同時実行制限と圧迫時の開始抑止は維持する。
- リリース公開・独立Updater・中断復旧・保持整理を改善し、実ENOSPCと
  プロセス強制終了を含む署名付き更新・復旧検証を追加する。
- ネイティブARM64でアプリ・レンダラー・更新復旧をCI検証し、日付付きBaseの
  amd64/arm64公開を両アーキテクチャの検証成功後に限定する。
- node-forgeの署名検証へ固定パッチを適用し、sprintf-jsを依存集合から除去する。
  node-forgeの元バージョンに対する監査警告は残る場合がある。詳細はRC12の項を参照。

## 1.5.0-rc.12 - 2026-10-21

- MCPB署名ツールのnode-forgeへ固定パッチを適用し、RSA署名検証で
  DigestAlgorithm内の余分な要素や不正なNULLパラメーターを拒否する。
  正常署名・異常署名の回帰検証を追加する。上流修正版は未公開のため、
  バージョンだけで判定するDependabotの警告が残る可能性がある。
- ドキュメント依存のargparseを更新してsprintf-jsを依存集合から取り除く。
  js-yamlのCLIを現行APIへ対応させ、YAMLの安全な解析・マージ上限と
  既存CLIオプションを維持する。

## 1.5.0-rc.11 - 2026-10-20

- 資源不足で開始を待っているJobを、待機時間の経過だけで失敗にしない。
  待機理由・利用可能メモリ・開始条件をWeb・CLI・API・MCPへ伝える。
- 所有者・入力・Runtime・出力設定に固定した、有界のメモリ実績をWorker側で観測する。
  実測済みの軽い処理はコンテナ上限と開始条件を連動させ、開始可能な後続Jobを選択する。
  未観測・破損・期限切れの実績は保守的な既定値へ戻し、同時1件と圧迫時の開始抑止を維持する。
- Luaの一時オブジェクト回収について、隔離CIで標準動作と調整候補の比較を追加する。
  初回測定で一貫した改善を確認できなかったため、通常動作は標準GCを維持する。
  署名・Runtime identity・成果物検証は維持し、ピークメモリの減少だけを成功条件にしない。

## 1.5.0-rc.10 - 2026-10-19

- 独立Updaterへ整理処理に必要な依存ファイルを同梱し、アプリの更新後に整理工程が
  MODULE_NOT_FOUNDで停止する問題を修正する。封印済みUpdaterのファイルだけを展開し、
  保持PDFのRuntime保護CLIを実行する回帰検証を追加する。
- RC8／RC9の独立Updaterからは、修正版Updaterの先行更新が必要。
  中断した更新の復旧記録は、データ・設定・サービス状態を確認するまで解除しない。

## 1.5.0-rc.9 - 2026-10-19

- 初期Webセットアップで空のDBを残して中断した場合、同じ画面から最新の処理記録を
  読み直して復旧・再試行する。記録の欠損・不一致・破損は引き続き安全側で拒否する。

## 1.5.0-rc.8 - 2026-10-19

- Web全画面の情報配置・文言・操作間隔を整理し、詳細・警告・既存機能を維持する。
- PDFプレビューを初回1ページと必要時生成に分け、Workerの永続キュー、容量予約、
  認可済み取得、停止確認付き復旧を追加する。PDFの保存期限は延長しない。
- 検証済みSource入力を全ファイル再検証の上でread-only再利用する。全体64MiB・
  ユーザー32MiB・6時間を初期値とし、参照中保護・タイマー回収・通常ZIP処理への復帰を設ける。
- 成果物の重複読み込みを削減し、署名・形式・SHA-256検証は維持する。
- CLI認証設定、HTTPS設定保持、サービス復旧、旧Runtimeの保持、番号付きDB移行、
  リソース上限の基準値とページをまたぐ所有者選択を修正する。
- Dependabotのproduction／development／GitHub Actionsの依存更新を取り込む。
- CI用ミラーの初回公開が中断した場合、完成済みファイルを再検証して最新版情報を復旧する。
  既存の正常な最新版は維持し、破損したファイルは公開しない。
- 手動作成した同名アカウントによる初回Remote MCP利用の失敗と、セットアップ中断時に
  所有権・権限の確定前の空ファイルが残ると復旧できない問題を修正する。

## 1.5.0-rc.7 - 2026-10-19

- CI用ミラーの公開済み最新版から日付を選び、canonical archiveのDB・installer識別情報を
  照合して同じsnapshot IDを予約する。通信失敗による別日付への暗黙の切替を防ぐ。
- スキーマ21でPDFとSVGの確定・状態・診断を分離。検証済みPDFはSVG処理中も取得でき、
  SVG失敗時は同じPDFを保持してSVGだけ再試行できる。既存Job状態は維持し、個別状態を追加する。
- Remote MCPのトークン更新で、短時間の再送を有効な更新結果へ合流させる。
  記録は30秒・128認可に制限し、失効・権限変更・猶予外の再利用検知を維持する。
  ツールの必要権限と、再接続後も変わらないアカウント識別情報を明示する。
- Runtimeビルド時に標準フォントの解析済みキャッシュを生成し、ジョブ開始時の再解析を減らす。
  使い捨てCIでキャッシュ有無の比較と、新規コンテナでの日本語PDF・PNG・SVG生成を検証する。
- Workerはホストのメモリ不足・強いI/O待ちの間、新しいレンダリングを待機させる。
  待機期限、工程別の資源計測、メモリ不足と時間切れの区別を追加する。
- 認証更新・Workerの追加診断を合計8MiB・7日以内に制限し、秘密情報を記録しない。

## 1.5.0-rc.6 - 2026-10-18

- CLI・クライアントのJob終了待ちで、一時的なHTTP 502・503・504による状態取得失敗を最大5回再試行する。
  待機は指数バックオフで制限し、全体のタイムアウトは延長しない。
  Job作成・アップロード・トークン更新・成果物検証や、認証・権限エラーの再試行は含まない。
  状態取得の失敗をサーバー上のJob停止と混同しないよう、CLIの説明を追加する。

## 1.5.0-rc.5 - 2026-10-18

- Remote MCPの長いOAuth要求を、10分で失効するブラウザー紐付け済みの短いログイン継続IDで保持。
  スキーマ20で一時記録を追加し、期限切れ整理、件数上限、並行タブと一度だけの復元に対応する。
- Bearer schemeの大文字・小文字と標準の空白処理に対応し、トークン自体は変更しない。
  HTTPS originを起動時に正規化し、末尾スラッシュによるOAuth endpointの不一致を防ぐ。
- MCPの認証後応答に、秘密情報を含めないJSON-RPC成否・protocol・ツール件数・応答サイズの診断を追加。
  SDKが返す全ツールのスキーマと対応protocolの試験を追加する。実ChatGPTでの接続・更新成功の認定は含まない。

- Webの明暗テーマ、ログイン、クライアントとサーバーのセットアップ画面を、青みのない白・黒・グレーの配色に統一。
  状態ラベルを維持し、状態マーカーの形と通知・削除操作の枠線でも区別できるようにする。

## 1.5.0-rc.4 - 2026-10-18

- リリースのコピーを、内容照合・権限設定・永続化後の原子的な公開へ変更。
  中断時の作業記録を使って同じ不変リリースへ安全に再試行し、完成済みの内容が
  異なる版や、所有者・パス・記録が不明な残骸は上書きしない。
  署名検証と復旧レビューは維持し、途中コピーを完成版の保持数から除外する。
- 更新の実変更区間を独立root Helperのロックで保護し、Controller停止・ログ保存失敗・
  パイプ切断後も実行中の子処理が保護を継承するよう変更。旧Helperには新しい要求を拒否させ、
  凍結Bootstrapは変更しない。
- 正常版3世代に加えて直前の正常版・復旧点の参照先を保持。失敗候補のmtimeを保持順位に使わず、
  削除は永続記録とtrashへの移動を経由して再開する。コピー残骸はロックで停止を確認し、直近2件・24時間までとする。
- Workerの通常停止は現在のレンダリングを待ち、期限到達時はプロセス群を終了する。
  Docker操作を時間・出力量で制限し、コンテナ停止を確認できない場合はleaseと作業領域を残して復旧を待つ。
- Remote MCPの名前なしOAuth登録を受理し、中断した接続登録の保持を30日間の非活動期間へ変更。
  登録上限、プロキシの送信元検証、429の再試行案内、秘密情報を含まない段階別診断と読み取り専用疎通検査を追加する。
- 実ホストCIの補助処理を固定スクリプトへ分離し、パスや引数からJavaScriptを生成しない構造へ変更。
  ロック継承、通常停止・強制停止後の回収、実ENOSPCからの再試行を署名付き候補の検証へ含める。
- この候補の公開には、同一コミットの署名付き更新・復旧CIと正式配布物の検証が必要。
  実ChatGPT Web接続、外部OIDC、Cloudflare Access・WAFを通した全経路の動作認定は含まない。

## 1.5.0-rc.3 - 2026-10-15

- Preserve bounded, structured diagnostics for deployment client installation,
  doctor and removal checks before temporary-file cleanup. Keep the original
  child exit status, distinguish invalid JSON, output limits and timeouts, and
  never log raw error messages, stderr, URLs, credentials or command arguments.
- Add allowlisted installer phase and nested network/filesystem error hints.
  Keep signature/checksum, client health, rendering and independent Updater
  checks mandatory; terminate the smoke process group on interruption or limit
  failure and retain ordinary cleanup/recovery behavior.
- Verify actual packaged client installation, doctor, removal and HTTP failure
  diagnostics over isolated loopback HTTP in native amd64/ARM64 application CI
  and both signed candidate validation workflows, without external credentials.
- Require signed candidate validation before publication. Diagnostic coverage
  does not establish the cause of a previous intermittent installation failure
  or certify untested external hosting and authentication configurations.

## 1.5.0-rc.2 - 2026-10-15

- Defer initial database creation to signed deployment drivers that prepare
  shared SQLite permissions themselves, so their read-only preflight does not
  mistake a newly created empty file for an existing installation. Retain
  exclusive permission preparation for older signed drivers, and reject
  pre-existing databases, orphaned sidecars and inconsistent driver contracts.
- Wait for both application deployment and independent Updater activation in
  the Admin CLI. Report legacy, historical or incomplete outcomes as unconfirmed
  with the original operation ID instead of returning a premature success.
  Preserve bounded reconnects and never repeat the update request.
- Run the shipped App, Admin, login and setup browser regressions in WebKit
  with touch enabled as well as Chromium. Add rotation/reflow-zoom and long-input
  checks, and verify actual HTTP upload bytes rather than intercepted Blob data.
- Validate renderer changes on native amd64 and ARM64 runners by default,
  including the same English/Japanese PDF/PNG/SVG and Source pipeline tests.
  Manual runs can select one architecture or both. Validation does not publish
  images. New daily Base dates are immutable two-platform OCI indexes, published
  only after both native validations, with `latest` gated on both anonymous
  native pulls. Keep old amd64-only dates unchanged and protect index children
  during registry retention; never publish validation Runtimes or image caches.
- Add native ARM64 signed real-host update/recovery acceptance from the immutable
  ARM-capable RC1 baseline alongside both historical amd64 baselines. Preserve
  the frozen bootstrap, attestations, data/rendering checks and recovery tests.
- Extend internal-diagnostic visibility regression coverage across cursor pages,
  search and counts while retaining ordinary clients with similar names.

## 1.5.0-rc.1 - 2026-10-15

- Classify production smoke credentials and exclusive Sources as internal
  diagnostics. Hide their clients, API keys, jobs, input and audit entries from
  ordinary Web/Admin/CLI/API/MCP views, search and pagination; reject direct-ID
  management access. Preserve local audit export, worker cleanup and actual
  storage/admission accounting. Migration 19 recognizes legacy local creation
  records without hiding ordinary clients that happen to use a similar name.
- Refresh the Web color system and responsive CSS for phones and tablets:
  horizontally scrollable navigation, card tables, bounded dialogs, readable
  forms, touch targets, keyboard focus and dark mode. Align prepared-host setup
  styling with the application. Expand Chromium viewport coverage to 320–1440px.
- Add native Ubuntu ARM64 application regression and client packaging CI, and
  an ARM64 mode for non-publishing renderer validation. Generate native TeX Live
  profiles and a common binary PATH; pin the matching ARM64 cloudflared checksum.
  Real ARM TeX validation requires an ARM64-enabled, capacity-checked mirror
  snapshot. Daily publication remains amd64: this candidate does not overwrite
  existing immutable image tags or claim completed multi-platform acceptance.
- This candidate requires signed release/update validation before publication.
  Desktop/mobile hardware acceptance, ARM signed host updates and multi-platform
  Base publication are not certified by local amd64 or browser viewport tests.
- Keep architecture-neutral binary lookup outside TeX Live's package inventory
  so language installation retains strict file checks. Accept runner-provided
  stable OpenSSL 3.6 patch updates from 3.6.4 for Windows MCPB tests, while
  rejecting older versions, prereleases and untested version series.

## 1.4.0 - 2026-10-14

- Promote immutable candidate `v1.4.0-rc.10` without executable changes other
  than the exact release version. Include the prepared-host CUI/Web setup,
  settings and HTTPS lifecycle, independent Updater and recovery improvements
  and dependency updates documented below.
- Public RC10 passed the exercised Ubuntu 26.04.1 Standalone/local HTTPS/OIDC
  acceptance scope with no local product patch: six CUI/Web authentication
  cases, existing-settings Gateway checks, login, Japanese PDF/PNG, reboot,
  interruption, real ENOSPC, signed Web updates, independent Updater recovery
  and database/storage writeback. The RC8 and RC9 failures did not recur.
- This is not certification of untested configurations. External OIDC,
  Cloudflare/Access, ACME, Ubuntu 24.04 fresh-host acceptance, production
  migration/load and the remaining fault/device matrix were not exercised in
  that acceptance run. Publishing does not apply the release to production.

## 1.4.0-rc.10 - 2026-10-13

- Include the Standalone Gateway in existing-settings consumer selection and
  rollback, and verify its local health before reporting success. Account for
  systemd stopping the Gateway when its required Internal API stops; leave
  unrelated Standalone services untouched on Cloudflare installations.
- Derive recovery consumers from the durable before profile, require matching
  loaded recovery ordering, and retain the journal when Gateway restoration
  fails. Add dependency-propagation, readiness and recovery regressions.
- Exercise the installed settings CLI against real systemd in signed update
  validation, check Gateway activation/health after changing and restoring a
  queue limit, then run the existing post-update rendering smoke.
- Include the merged production/development dependency and pinned Actions
  updates, refreshed Worker runtime types and Marked rendering regressions.
- Public RC9 failed disposable-host Stable acceptance with a new Gateway P1.
  Its four RC8 regressions did not recur in that run; local patched-host results
  and ordinary CI do not certify this new signed candidate or permit Stable.

## 1.4.0-rc.9 - 2026-10-11

- Validate managed HTTPS through a bounded non-root transient systemd unit with
  the ingress service's bind-only capability and filesystem sandbox. Require
  `systemd-run` during prepared-host prerequisite checks; do not lower host
  privileged-port restrictions or validate Nginx as root.
- Protect recorded current/previous Runtime and Base image identities during
  cleanup, including legacy prepared runtimes without the historical fixed tag.
  Reject malformed protected image state instead of falling back to tag lookup.
- Recover an ENOSPC-created empty initial SQLite file only for its matching
  pending setup transaction, exact owner/group and safe modes, and no SQLite
  sidecars. Do not delete databases or recreate an existing owner to retry.
- Require service startup and health verification before foreground committed
  recovery reports success; retain the journal on startup/health/finalization
  failures. Preserve the non-recursive boot recovery handoff.
- Public RC8 failed disposable-host Stable acceptance. Integrate the four fixes
  and regression tests in one candidate; local patched-host results and ordinary
  CI do not certify a formal signed RC9 or permit Stable promotion.

## 1.4.0-rc.8 - 2026-10-11

- Preserve exact OIDC issuer identities in initial-owner setup and explicit
  owner provisioning. Repair prepared-host database/backup permissions and
  install the complete verified Updater and recovery entry points.
- Restore the shared mutation lock after reboot without replacing held inodes,
  run standalone HTTPS under its service identity with only bind capability,
  and wait for listeners before checking socket exposure.
- Prepare release-pinned pnpm in the non-root deployment build tree, require
  unzip before mutations, and handle both current and legacy Web services in
  deployment/recovery. RC7 failed disposable-host Stable acceptance; these
  source fixes still require a new signed candidate and formal acceptance.
- Candidate preparation only. Require exact-head CI, signed update/recovery
  validation and immutable release verification before publication or deployment.
  RC7's failed Stable acceptance is not cleared by ordinary CI; the new formal
  candidate must be tested on a disposable prepared host before Stable.

## 1.4.0-rc.7 - 2026-10-09

- Bound prepared-host owner/backup-key subprocesses through a private process
  group, enforce deadlines and output limits even on late successful exits,
  and keep setup recovery state intact on failure.
- Restrict weekly cloudflared updates to the signed official Stable source,
  isolate all APT operations and reject prereleases, downgrades or changes to
  other packages. Bound retries and preserve the tunnel on failed acquisition.
- Update the scoped Miniflare/Sharp and PostCSS/source-map-js dependencies to
  published security fixes. Exercise real native PNG/AVIF/SVG decoding, bounded
  indexed source maps and independent MCPB signature rejection.
- Make sealed Updater and artifact test fixtures independent of the ambient
  umask without relaxing production file-permission checks. Map ordinary setup
  coverage to the remaining disposable-host, real-IdP and desktop acceptance.
- Candidate preparation only. Require exact-head CI, signed update/recovery
  validation and immutable release verification before publication or deployment.
  Preparing this version does not switch the application or Stable channel.

## 1.4.0-rc.6 - 2026-10-08

- Resolve Node CLI main-module identity through real paths so verified release
  commands still execute through the installed `current` symlink. Include the
  shared main-module guard in the independent Updater's verified envelope.
- Reconnect to the existing accepted update operation across Admin API restarts
  with bounded waits, without resending the apply request. Keep exact combined
  application/Updater completion checks.
- Check untracked source fixtures as well as committed files for stale active
  release versions, and exercise alias entry points in signed update validation.

## 1.4.0-rc.5 - 2026-10-06

- Connect prepared-host initial setup, existing settings and managed custom
  HTTPS changes through equivalent CUI/Web review, secret input and recovery.
  Keep OS/account/Docker/firewall/Cloudflare/disk provisioning outside the wizard.
- Coordinate atomic configuration/TLS publication, real owner bootstrap,
  immutable prepared image checks, fixed services and maintenance timers.
  Recover forward after owner commit; never delete/restore DB or rotate secrets
  to undo a failed start. Existing managed HTTPS failures restore old settings.
- Support native Password/OIDC coexistence with method-aware sessions and
  explicit owner policy. Preserve issuer/subject authority, signature checks,
  session retirement and source-only deployment validation.
- Isolate standalone Nginx from co-hosted TeX HTTPS, add explicit trusted-LAN
  bootstrap guards, and improve actual mobile login/Admin/setup layouts.
- Include merged Dependabot production/development updates. Add SQLite,
  interruption, ENOSPC, key encoding and actual Chromium regressions.
- Make TeX mirror unit fixtures independent of small tmpfs free space while
  retaining real hardlink accounting and explicit pre-download capacity tests.
  Keep production capacity thresholds and snapshot protection unchanged.
- Fix dated CI reservations of checksum-identical snapshots shared across
  verified archive dates, without changing immutable manifests or extending
  lease expiry. Retain exact date/hash checks and reject unverified dates.
- Require compiled owner setup outputs only for verified source Releases that
  contain the corresponding feature, preserving real historical update baselines
  and fail-closed checks for new Releases. Test TLS verification without globally
  disabling certificate validation in the test process.
- Candidate preparation only. Signed update/recovery CI and real prepared-host
  acceptance remain release gates; this does not switch production or Stable.
- Extend Source pipeline acceptance to configured limits below/above direct
  MCP safety caps and root/nested non-default entrypoints, including real TeX
  recorder checks in the existing temporary validation Runtime.
- Add real client/HTTP/SQLite/Worker Source pipeline regressions and reuse the
  temporary validation TeX Runtime for these checks before Base publication.
  Ordinary tests retain a small deterministic renderer boundary and clearly
  distinguish that result from real TeX container verification.

## 1.4.0-rc.4 - 2026-10-01

- Fix privileged Updater release copies retaining their non-root source owner.
  Exclusively create a fresh copy in a canonical root-private directory and seal
  only that copy to root:root/0600 before immutable digest and provenance checks.
  Keep the controller input, frozen bootstrap and extraction policy unchanged.
- Exercise the real cross-owner bundle preparation function in signed update
  validation, in addition to the restricted non-root nested-archive regression.
  Cover existing targets, symlinks, shared inodes and failed ownership sealing.
- Document the RC3 application-update limitation and the signed Updater-first
  migration path. Do not rewrite published RC3 assets or patch installed slots.
- Candidate preparation only. Require final signed artifacts and designated-host
  validation before Stable; preparing this version does not switch production.

## 1.4.0-rc.3 - 2026-10-01

- Keep the Updater's RestrictSUIDSGID sandbox while extracting verified release
  archives with the system libarchive-tools bsdtar. Preserve the frozen bootstrap,
  mandatory provenance and archive limits, and private staging destinations.
- Verify GHCR version deletion against the active registry inventory instead of
  counting HTTP 404 as success. Log per-version status, stop on failed retention,
  and verify weekly aliases and untagged manifest references before cleanup.
- End legacy public Runtime retention and add a source-validated maintenance-only
  daily workflow path without building or publishing images. Current hosts retain
  local Runtime builds and the existing Base-only publication policy.
- Add a nested-archive regression under the actual non-root systemd sandbox to
  signed update/recovery CI. For affected old controllers, document the existing
  signed bootstrap upgrade of the independent Updater before normal app update.
- Candidate preparation only. Require final signed artifacts and designated-host
  validation before Stable; preparing this version does not switch production.

## 1.4.0-rc.2 - 2026-09-30

- Reject application updates in non-normal maintenance mode before requesting
  an Updater operation, and recheck the persisted mode before stopping services
  or creating a recovery point. Keep the mandatory production render smoke.
- Defer scheduled image refresh when an existing mutation, image operation, or
  Image Manager quiesce prevents starting it; retry on the next timer tick.
  Unexpected failures and failures of accepted operations still fail normally.
- Correct the deployment and recovery documentation to require normal
  maintenance mode for application updates. Preserve backup, signed-artifact
  verification, and recovery review requirements.
- Use the Windows runner's existing, version-checked OpenSSL for MCPB CI
  instead of downloading a pinned installer whose upstream URL disappeared.
  Require the signing commands and keep the real CMS signature verification.
- Candidate preparation only. Require signed-artifact update/recovery E2E and
  designated-host validation before Stable. This version bump does not update
  the production VPS.

## 1.4.0-rc.1 - 2026-09-29

- Stop inventing PDF coordinates for SVG objects that share a source line or
  lack an unambiguous SyncTeX placement. SVG manifest schema v2 marks their
  placement as unknown and omits PDF page/x/y; historical v1 results remain
  readable. Clients that overlay SVGs on PDF pages must check placement status.
- Keep existing client artifacts intact while an active Job completes, exclude
  only the selected project-local output subtree from the next Source archive,
  and reject unsupported Project files before upload.
- Validate revised and directly created Remote MCP Sources with the shared ZIP
  rules and configured limits; make advertised SVG resources readable through
  the owned MCP resource handler.
- Restore legacy endpoint fallback in managed Unix and Windows launchers and
  make Jobs, Projects, and revision pagination retryable after transient errors.
- Include the September dependency updates and regenerated Cloudflare Worker
  runtime types. Keep the Base-only image publication policy and canonical
  archive fallback unchanged.
- Candidate preparation only. Require signed-artifact update/recovery E2E and
  explicit validation-host acceptance before Stable. This version bump does
  not update the production VPS.

## 1.3.9 - 2026-09-26

- Promote the published immutable `v1.3.9-rc.2` candidate with no functional
  source changes. Its signed update/recovery E2E passed, and the designated VPS
  completed both application and independent Updater deployment successfully.
- Include the RC series' multi-file TeX compatibility fixes, renderer diagnostics
  and stage-specific timeout classification. Keep the Base-only image policy,
  provenance checks, Updater boundary, and canonical archive fallback unchanged.
- Stable preparation only. Require candidate source equivalence and the signed
  stable release workflow before publication. This version bump does not update
  the production VPS.

## 1.3.9-rc.2 - 2026-09-25

- Use each Job's actual TeX entrypoint for recorder dependencies and fallback
  diagnostics; preserve `.sty`, `.cls`, and uppercase `.TEX` file-line errors,
  enforce diagnostic caps, and retain Overfull/Underfull line numbers.
- Distinguish LaTeX compile, PDF preview, SVG, and whole-Job timeouts in Job
  status/error metadata without changing the existing rendering limits.
- Candidate preparation only. Require signed-artifact update/recovery E2E and
  designated-host validation before Stable. This release does not update the
  production VPS.

## 1.3.9-rc.1 - 2026-09-25

- Fix real multi-file TeX projects: create auxiliary output directories for
  `\\include`, preserve accepted Unicode ZIP filename spelling while rejecting
  canonical collisions, and keep renderer logs separate from `compile.tex`.
- Run SVG capture with multiple LaTeX passes so PDF and SVG resolve the same
  references. Add a real-TeX English/Japanese Runtime CI fixture covering
  include paths, decomposed Unicode input, logs, and reference-dependent SVG.
- Publish the finished renderer log from the output tree so it inherits the
  rootless bind mount's ACL and remains readable by the host Worker.
- Refresh the pinned Debian base image, GitHub Actions, and development tooling
  with the TypeScript 7 compatibility adjustments. Keep the Base-only image
  publication policy, signed artifacts, Updater boundary, and canonical archive
  fallback unchanged.
- Candidate preparation only. Require signed-artifact update/recovery E2E and
  designated-host validation before Stable. This release does not update the
  production VPS.

## 1.3.8 - 2026-09-24

- Promote the published immutable `v1.3.8-rc.5` candidate with no functional
  changes. Its signed update/recovery E2E passed, and the designated VPS completed
  both application and independent Updater deployment successfully.
- Include the RC series' owner-scoped saved Projects, durable Source retention,
  transactional artifact publication, Web batch reliability, and strict update
  safety checks. Keep existing provenance validation, frozen Updater bootstrap,
  Base-only image publication and canonical archive fallback.
- Stable artifacts must identify RC5 as the validated candidate and pass source
  equivalence and signed-artifact release checks before publication. This
  preparation does not deploy Stable to the host.

## 1.3.8-rc.5 - 2026-09-24

- Fix saved Admin CLI credential initialization and keep the `--yes` confirmation
  flag out of the strict maintenance API request body.
- Make root recovery GC create the shared mutation lock with the group and umask
  required by the non-root Update Manager, without relaxing recovery-point data.
- Require normal maintenance mode before application deployment and recheck
  before host preparation: the mandatory production render smoke submits a job.
  Keep the full smoke, signed-artifact checks and recovery review gate intact.
- Candidate preparation only. Require signed-artifact update/recovery E2E and
  designated-host validation with a successful combined application/Updater
  outcome before Stable. This version bump does not update production.

## 1.3.8-rc.4 - 2026-09-23

- Share owner-scoped saved Projects and immutable revisions across Web, public API,
  CLI, Local MCP and Remote MCP. Bind Project render Jobs to the selected revision
  and support atomic Remote MCP file edits; keep temporary Source-only rendering.
- Add public Gateway routes, OpenAPI/client documentation and cross-client
  regressions. Preserve existing authorization boundaries, the Base-only image
  policy, frozen Updater bootstrap and published artifacts.
- Candidate preparation only: require signed-artifact update/recovery E2E and
  designated-host validation before Stable. This version bump does not update
  production.

## 1.3.8-rc.3 - 2026-09-19

- Fence App file inspections by selection generation, clear stale tasks immediately,
  and snapshot Project/output choices before asynchronous submission.
- Queue Web batches with at most three tracked Jobs, bounded retries only for explicit
  capacity rejections, and one shared Source upload per ZIP. Stop unstarted work if
  Job tracking is lost. Add real Chromium regressions, including mobile widths,
  without an Actions cache or changes to Source/auth/Project policy.
- Package the merged Web fixes as a new candidate. Preserve existing published
  artifacts, frozen Updater bootstrap, schema and Base-only image publication.
  Require signed-artifact update/recovery E2E before release and designated-host
  validation before Stable; candidate preparation does not update production.

## 1.3.8-rc.2 - 2026-09-19

- Stage and verify complete CLI/Local MCP artifact sets against advertised sizes and SHA-256 before switching existing output paths. Preserve user files and the previous set on failure, reject concurrent writers, and recover interrupted publication on the next download. Exclude bounded transaction data from source archives.
- Renew active artifact download protection for direct, ZIP and Remote MCP reads; stop transfers when protection is lost. Share terminal-state and retention-deadline policy across metadata, downloads and cleanup, including non-default retention periods.
- Fix Windows output permission checks, observe PDF/browser launcher exit results, align custom install/bin/PATH launchers, and accept dot-heavy filenames without permitting parent traversal. Add process-crash, integrity, lifetime and cross-platform regressions. No schema, Updater/bootstrap or image-publication policy change.

## 1.3.8-rc.1 - 2026-09-16

- Unify Source reuse and retention across lookup, deduplication, queued Jobs, Web/Internal API, MCP and cleanup. Ready inputs retained by the same owner's Jobs or undeleted Projects remain reusable after their orphan deadline; deleting or expired inputs cannot be revived. Preserve conservative deletion protection and immutable ZIP contents.
- Give completed-Source request replay a fixed 24-hour lifetime independent of the orphan deadline. Atomically replace expired request keys without waiting for cleanup, refuse active-key overwrites and recheck deduplicated inputs within the write transaction. Preserve ten-minute upload reservations, owner boundaries and existing quotas.
- Complete MCP deduplicated uploads against retained ready Sources and issue usable bounded Source references without extending Source lifetime. Keep incomplete-upload expiry, checksum/ZIP validation and upload leases unchanged; add boundary, lifecycle, replay, cleanup and race regressions.
- Candidate preparation only: require signed-artifact update/recovery E2E and designated-host validation before Stable. No schema migration, Updater/bootstrap changes, new cache or production deployment is included.

## 1.3.7 - 2026-09-16

- Promote the published immutable `v1.3.7-rc.2` candidate with no functional changes. RC2 passed both signed-artifact update/recovery E2E baselines and designated VPS validation: independent Updater upgrade followed by application deployment, Japanese/English PDF/PNG rendering, public boundary checks, user preservation and combined application/Updater completion.
- Include RC1's legacy Project Source backup support, integrity/foreign-key restore verification and durable audit export sequences with the approved one-time legacy replay. Include RC2's bounded GitHub metadata retries, explicit application/SQLite recovery versions and strict recovery configuration validation.
- Independently decrypt-verified the RC2 host's full recovery point, all five file hashes and application schema 18 / SQLite user_version 0; the scheduled backup restored four Sources and four Project revisions. Preserve existing recovery points, frozen bootstrap-v1, mandatory provenance checks and Base-only image publication.
- Stable artifacts must identify RC2 as the validated candidate and pass source-equivalence and final signed-artifact E2E checks before publication. Application-only rollback remains disabled; no new schema migration, toolchain or retention change is introduced by this promotion. This preparation does not deploy Stable to a host.

## 1.3.7-rc.2 - 2026-09-15

- Retry transient public GitHub release/tag/attestation JSON failures in the independent Updater and application controller, with three attempts, per-attempt/total time bounds, isolated bounded responses and server-respecting backoff. Do not retry deployments, artifact downloads, TLS certificate failures or provenance/identity/checksum failures; preserve frozen bootstrap-v1.
- Record the application migration number separately from SQLite user_version in new encrypted full-recovery manifests and summaries. Preserve the historical schema alias and old recovery archives without rewriting them; validate private snapshot/decrypted DB copies read-write to detect CHECK violations while retaining read-only access to the live source.
- Reject non-object recovery settings and unknown own keys, including inherited-name keys, without changing capacity or retention defaults. Extend deterministic HTTP/SQLite/age fixtures and signed-artifact E2E database-version checks.
- Candidate preparation only: require fresh signed-artifact update/recovery E2E and designated-host validation before Stable. RC1 production, existing release assets, Base-only publication and Actions cache policy remain unchanged.

## 1.3.7-rc.1 - 2026-09-15

- Include migration-3 legacy Project Source inputs in scheduled encrypted backups; verify foreign keys as well as SQLite integrity on backup and format-1/2 restore copies. Share strict, bounded archive validation and descriptor-pinned Source reads without changing the live DB or the separate Updater full-recovery boundary.
- Prevent equal-time or backdated audit INSERTs from being omitted by export and then pruned. Migration 018 introduces durable sequences, database/row identities, serialized exports and format-3 checkpoints; replay retained legacy audit rows once, allowing duplicates to prevent omissions. Preserve unexported rows and bound obsolete ledger cleanup.
- Fail closed on corrupt or restored/forked checkpoint state; document explicit recovery, Linux prerequisites and existing-backup transition limitations. Keep application-only rollback disabled and frozen Updater bootstrap files unchanged.
- Candidate preparation only: require signed-artifact update/recovery E2E and separate designated-host validation before Stable. Existing Stable artifacts, production data, Base-only publication and CI cache policy remain unchanged.

## 1.3.6 - 2026-09-15

- Promote the published immutable `v1.3.6-rc.1` candidate with no functional changes. RC1 passed both signed-artifact update/recovery E2E baselines and designated VPS validation: independent Updater upgrade followed by application deployment, English/Japanese PDF/PNG rendering, public Worker boundary checks and combined application/Updater completion.
- Include persistent manager tmpfiles migration, verified Updater activation status, and bounded, encrypted, decrypt-verified full database/storage recovery points from RC1. Preserve existing backups, frozen bootstrap-v1, mandatory provenance checks and Base-only image publication.
- For the first transition from an older helper, upgrade the independent Updater first or retain the documented manual full backup. Application-only rollback remains disabled; failed-deployment recovery requires explicit operator review.
- Stable artifacts must name RC1 as the validated candidate and pass source-equivalence and final signed-artifact E2E checks before publication. This preparation does not deploy Stable to a host.

## 1.3.6-rc.1 - 2026-09-15

- Reconcile persistent manager tmpfiles policy on every application upgrade, preventing old OS ownership rules from breaking the non-root Updater after deployment. Leave active staging and operation records to the controller's bounded cleanup.
- Expose verified running Updater identity and separate application/Updater operation outcomes. Do not report pending, failed, corrupt, mismatched or legacy-unconfirmed activation as combined update success.
- Add independently managed full DB/storage recovery points to new Updater helpers: quiesce writers through deployment, encrypt and decrypt-verify, retain at most two normal generations for seven days, enforce a 4 GiB working budget and 3 GiB filesystem reserve, and preserve failed-deployment points until explicit review. Existing backups and live data are not restored or deleted automatically.
- Extend local fixtures and both disposable-host update E2E baselines for persistent-host migrations and full recovery contents. Preserve all eight frozen bootstrap files and release checksum/provenance/renderer validation gates. First transition from an old helper still requires the documented manual full backup or upgrading the independent Updater first.

## 1.3.5 - 2026-09-13

- Promote the published immutable `v1.3.5-rc.4` candidate with no functional changes. RC4 passed legacy and installed-RC1 signed-artifact update/recovery E2E and the designated VPS update, including English/Japanese PDF/PNG rendering, public Worker boundary checks and independent Updater activation.
- Include the dependency refresh and patched sharp/libheif, generation-fenced artifact publication, ZIP error handling, bounded Updater logs and VPS mirror retry diagnostics from the candidates below. Preserve installed bootstrap-v1 byte-for-byte.
- Migration 017 remains forward-only: retain a full database/storage backup and upgrade readers and workers together; application-only rollback remains disabled.
- Stable artifacts must name RC4 as the validated candidate and pass source-equivalence and final signed-artifact E2E checks before publication. This preparation does not deploy Stable to a host.

## 1.3.5-rc.4 - 2026-09-12

- Refresh pnpm dependencies across all workspaces within their declared version ranges, including Hono, its Node server adapter, Zod, jose and development tooling. Preserve exact toolchain pins and existing security overrides.
- Override Miniflare's transitive sharp dependency to 0.35.4 for GHSA-rgj7-g3m4-5g8c. Add lockfile and actual native-library regression checks, PNG/AVIF round trips and malformed-image rejection; keep application rendering and frozen bootstrap-v1 unchanged.
- Adapt unused test arguments and render-identity scope destructuring to the updated lint rules without disabling checks or changing authorization behavior.
- Supersede the RC3-only Stable promotion preparation: this changed dependency set requires fresh signed-artifact update/recovery E2E and designated-host validation before Stable. Retain migration 017 backup and forward-only update requirements.

## 1.3.5-rc.3 - 2026-09-12

- Restore byte-for-byte compatibility with the installed bootstrap-v1 from RC1. Move CI-only authenticated release fetching outside the frozen bootstrap; keep immutable release, checksum and provenance verification unchanged.
- Require both legacy and installed-RC1 update/recovery E2E jobs before release upload. Pin all eight frozen bootstrap files in local regression tests and retain the installer's refusal to overwrite changed bootstrap files.
- Supersede RC2 for hosts with an installed bootstrap. Preserve migration 017 and its full database/storage backup requirement; application-only rollback remains disabled.

## 1.3.5-rc.2 - 2026-09-11

- Prevent stale workers from replacing newer artifacts by publishing normal and failure output into generation-specific directories and selecting them in the fenced final database transaction (migration 017). Preserve legacy artifact reads, public URLs and cleanup of both storage layouts.
- Handle ZIP source-file and construction errors without an unhandled ZipFile error; terminate the response and release download leases exactly once.
- Improve deployment failure checkpoints and bound Updater operation logs by age and total size, with periodic cleanup.
- Add bounded upstream retries and connection diagnostics to the VPS TeX Live mirror, and isolate CI lease responses across SSH retries. Preserve snapshot identity, VPS-only configured CI downloads and existing signature/checksum verification.
- Forward-only candidate: upgrade readers and workers together after maintenance/drain and backup. Keep application-only rollback disabled. Signed-artifact upgrade/recovery E2E and separate designated-host validation are required before Stable promotion; this preparation does not deploy the candidate.

## 1.3.5-rc.1 - 2026-09-09

- Update Hono from locked version 4.13.0 to 4.13.5 across all seven consuming applications, including its Node server peer resolutions. No other dependency version or application behavior is intentionally changed.
- Include upstream fixes for fragment-aware query parsing, static site generation path containment and bounded dot-notation body parsing. Keep existing authentication, routing and request validation enabled.
- Candidate only: require signed-artifact update/recovery E2E and separate designated-host validation before Stable promotion. Stable 1.3.4 and its published assets remain unchanged.

## 1.3.4 - 2026-09-09

- Promote the published immutable `v1.3.4-rc.10` candidate with no functional changes. RC10 passed signed-artifact upgrade/recovery E2E and the designated VPS update from RC5, including English/Japanese PDF/PNG rendering, public Worker boundary checks and independent Updater activation.
- Add independently updatable, verified Updater slots with bounded retention and journaled activation/recovery. Preserve application data, immutable-release provenance, encrypted backup requirements and the existing authenticated update path.
- Add tagless pre-release update validation and release-only signed-artifact E2E gates. Fix shared SQLite file permissions and isolate rootless Docker account configuration.
- Include the opt-in CI TeX Live snapshot mirror, bounded verified download prefetch and canonical archive fallback; retain Base-only image publication and avoid Actions build caches.
- Stable artifacts must name RC10 as the validated candidate and pass source-equivalence and final signed-artifact E2E checks before publication. This preparation does not deploy Stable to a host.

## 1.3.4-rc.10 - 2026-09-09

- Prepare SQLite database and sidecar files with explicit shared-group write permissions before migration; preserve existing contents and refuse unsafe links or initial overwrite. Keep the unchanged signed RC.5 baseline compatible through exclusive database creation.
- Add a manual tagless update-validation workflow with separately pinned branch provenance, one-day artifacts and no build cache or production credentials. Run the same update/recovery E2E without creating a Release or consuming an RC tag.
- Disposable-host validation passed for commit `de5494988ae8dd3c7a162844309a43321e700279`: distinct service-user database access, RC.5 upgrade, owner/storage preservation, English/Japanese PDF/PNG rendering, failed Updater startup and interrupted activation recovery.
- Candidate only: RC.9 failed baseline database migration before publication. Preserve its tag. Branch validation does not replace the final tagged release E2E or separate post-publication validation on the designated host.

## 1.3.4-rc.9 - 2026-09-09

- Isolate rootless Docker setup from caller and PAM-injected XDG/Docker settings. Set worker-owned configuration paths after the user transition and verify the responding daemon is rootless before continuing.
- Prepare the disposable CI host's per-user environment and Docker service before deploying the unchanged signed RC.5 baseline. Production does not rewrite machine-wide environment defaults.
- Candidate only: RC.8 passed build and attestation but failed during baseline rootless Docker setup, before candidate deployment. Preserve its tag; require release-only update/recovery E2E and separate post-publication host validation before stable promotion.

## 1.3.4-rc.8 - 2026-09-09

- Use a validated standalone CI hostname consistently across TLS, proxy headers and application origins without bypassing production profile validation.
- Verify standalone client and MCPB downloads against client-dist metadata; generate static distribution assets as the build user for the frozen RC.5 baseline without modifying signed source or rebuilding signed clients.
- Prevent delayed automatic Updater activation from racing release E2E fixtures. Require actual broken-controller startup evidence, the expected health failure and complete state recovery; lock contention cannot count as a successful recovery test.
- Candidate only: RC.7 failed release E2E before publication. Preserve its tag and require release-only E2E plus separate post-publication validation on the designated host before stable promotion.

## 1.3.4-rc.7 - 2026-09-09

- Fix release E2E provisioning by registering Docker's signed Ubuntu APT repository before installing rootless extras. Production APT configuration is unchanged.
- Preserve the invoking non-root deployment user on first installation instead of assuming an ubuntu account.
- Avoid reacquiring the application deployment lock for clean Updater recovery; interrupted activation still requires exclusive recovery and verified state.
- Release the shared mutation lock when its owner terminates, including SIGKILL, by tying the lock helper to an owner-held pipe.
- Candidate only: RC.6 stopped during CI host provisioning and was not published. Keep its tag unchanged; require the release-only upgrade E2E and separate post-publication host validation before stable promotion.

## 1.3.4-rc.6 - 2026-09-09

- Update gray-matter's js-yaml dependency to 3.15.2 to enforce the empty-merge CPU budget (GHSA-2883-xcg3-v3hh), without weakening dependency audits.
- Decouple the Updater from the application release directory using checksum-addressed, root-owned slots. Retain the previous controller, journal activation, restore controller state after failed startup, and recover interrupted cutovers at boot without rolling back application databases.
- Add an independent published-release bootstrap for future Updater changes. Keep the bootstrap protocol separate from application/database schemas, preserve mandatory immutable-release and Sigstore checks, and pin attestations to both tag and source commit.
- Gate RC and stable Draft uploads on a disposable standalone/password/TLS host upgrade E2E, using the same verified deployment pipeline and exact signed artifacts. Exercise English/Japanese PDF/PNG rendering, persistent owner/storage data, failed Updater startup and interrupted activation recovery. No production credentials or Actions build cache are used.
- Candidate only: release E2E and the post-publication production update remain distinct validation requirements. Do not promote before both have succeeded.

## 1.3.4-rc.5 - 2026-09-09

- Fix RC.3 Update Manager compatibility: retain its frozen five-file release metadata fingerprint and add a versioned six-file Runtime identity. Both new updater verification paths check the extended identity; whole-archive checksum and provenance verification remain mandatory for old and new updaters.
- Keep the language installation helper in Runtime identity, without modifying the installed updater or weakening validation. RC.4 failed before activation on the validation host; do not retry or replace its immutable assets.
- Candidate only: retain RC.4 changes and require a successful real-host update before Stable promotion.

## 1.3.4-rc.4 - 2026-09-09

- Candidate only: retain RC.3 fixes and validate an explicit update on the designated host before Stable promotion. This release does not deploy or reconfigure a host automatically.
- Add opt-in CI-only immutable TeX Live snapshots with authenticated leases, hardlink reuse, bounded retention and capacity-aware garbage collection. Preserve canonical archive fallback and Base-only image publication.
- Enable persistent LWP HTTPS downloads and four verified prefetch workers with a twenty-archive, 256MiB lookahead budget. Refill during extraction without parallel package installation or Actions build caches.
- Complete the mirror package selection, fail incomplete Base installations, and verify English/Japanese Runtime dependencies and files with one bounded recovery attempt. Preserve standalone fonts and documentation-disabled man links without downloading documentation payloads.

## 1.3.4-rc.3 - 2026-09-07

- Candidate only: preserve RC.2 cleanup fixes and validate this combined audit/OAuth update on the designated host before any Stable promotion.

- Fix OAuth consent form submissions sending `Origin: null` because of `no-referrer`. Use `same-origin` only on the consent document, retaining strict Origin/CSRF checks and preventing cross-origin referrer leakage without AI-vendor allowlists.

- Keep ready Sources reusable while an active owned Project references them, including after Job cleanup; release retention protection when the last Project is deleted. Record PDF/SVG choices per Job without adding revisions, and allow explicit output selection when rerendering from the Web.

- Fix upload claim/heartbeat cleanup and Remote MCP temporary-archive handling on filesystem and verification failures; preserve archives owned by another writer.
- Support retained zero-padded preview names across clients and result views, link Remote MCP results to the user-facing page, and correctly paginate Project selection and revisions.
- Preserve exact OIDC issuer identifiers and apply the specification's default only when token endpoint authentication metadata is omitted. Keep password session creation consistent with credential changes and support the documented scrypt cost boundary.
- Apply POSIX directory mode checks only on POSIX clients, preserve the final active Owner while allowing disabled-Owner demotion, and account for output published immediately before cancellation.

## 1.3.4-rc.2 - 2026-09-07

- Isolate the non-root Image Manager Docker client's Buildx metadata from root-run build scripts. Prevent root-owned Buildx files from blocking managed-image/build-cache cleanup; preserve current and rollback images and existing retention settings.
- Candidate release only; validate an actual host update before Stable promotion.

## 1.3.4-rc.1 - 2026-09-07

- Return decoded maintenance/worker modes from the Admin system status API, with the same defaults used by runtime enforcement. Fix the dashboard incorrectly showing attention required for an unset running worker or rendering setting records as objects, without changing production settings.

## 1.3.3 - 2026-09-06

- Promote the immutable v1.3.3-rc.6 candidate after a successful complete Update Manager upgrade and production checks on the validation host. Executable changes are limited to the exact version replacement.
- Publish only language-neutral TeX Live Base images; derive selected-language Runtimes locally and reuse the exact local cache. Daily Base publication is gated by English/Japanese rendering tests without publishing that test Runtime.
- Add configurable managed-image/build-cache retention and strict explicit RC installation with a same-source Stable promotion gate.
- Fix non-root deployment dependency preparation, Cloudflare authentication context, storage ACL inheritance, published MCPB verification, and bodyless client job-ticket renewal. Validate production rendering, deletion, client distribution and public boundaries before declaring an update successful.

## 1.3.3-rc.6 - 2026-09-06

- Validate the publicly rebuilt MCPB against its matching published metadata, instead of the older sealed assembly metadata, while retaining SHA-256 and detached-signature checks.
- Send job-ticket renewal requests without a JSON body, matching the strict Gateway contract so CLI job lookup, cancellation, deletion, and downloads can renew their operation tickets.
- Report production smoke job-deletion failures explicitly and verify the deletion result before declaring deployment successful.

## 1.3.3-rc.5 - 2026-09-06

- Run Cloudflare OAuth credential lookup and route synchronization from the prepared non-root build context, including its pinned pnpm store. Preflight both public Worker and Tunnel route plans before stopping services, while accepting valid plans that need changes and rejecting authentication/API failures.

## 1.3.3-rc.4 - 2026-09-06

- Prepare relocated deployment dependencies noninteractively with the release-pinned pnpm and a build-local store before stopping services. Preserve the frozen lockfile, propagate the same store into nested builds, and reject dependency drift instead of implicitly reinstalling during deployment.
- Fix production smoke credential creation against the current database schema and pass the service account's actual recovery group to every smoke administration command, including credential revocation.
- Install the production smoke input with explicit service-account ownership so it remains readable under a restrictive root umask, and fail the smoke check if credential revocation fails.
- Apply renderer storage default ACLs to existing directories as well as the root, so future jobs on upgraded hosts inherit access for the mapped rootless container identity.
- Exclude deployment-only package caches from installed releases and clean temporary smoke credentials when preflight checks fail.

## 1.3.3-rc.1 - 2026-09-02

- Add configurable daily managed-image cleanup with protected active/rollback images and an unused build-cache retention target. See the public self-hosting guide for settings.

- Treat root-owned pnpm workspace symlinks as sealed only when every link remains inside the immutable assembly, while continuing to reject non-root owners, writable regular entries, filesystem-boundary crossings, broken/escaping links, and special files.
- Add strict `X.Y.Z-rc.N` support for explicit, audited installation of immutable GitHub prereleases. Latest checks and automatic updates remain stable-only, and a stable release compares newer than every RC with the same core version.
- Require the server release workflow to publish and validate an immutable RC on the production validation host before a stable tag can be built. Stable promotion refuses executable changes beyond the exact RC-to-stable version replacement.
- Record the validated candidate tag in stable server metadata and document the candidate verification, service/smoke-test checklist, and same-source promotion gate.
- Publish only the language-neutral TeX Live Base to GHCR. Daily publication now derives an English/Japanese Runtime solely as a CI validation artifact and requires PDF, PNG, standard renderer, and SVG smoke tests before publishing the Base.
- Reuse exact derived Runtimes only from the server's local cache and otherwise build them locally from the verified Base, selected language collections, and current renderer code; remove the obsolete public-Runtime fallback from Web, CLI, API, and operations documentation.

## 1.3.2 - 2026-09-01

- Create an operation-private Corepack `pnpm` shim for both the one-time v1.2.x transition and normal application updates, so nested workspace builds keep the release-pinned package manager without relying on a user or global pnpm installation.
- Allow the transition helper to use a sufficiently recent, sealed, root-owned GitHub CLI from the fixed `/usr/local/bin/gh` or `/usr/bin/gh` allowlist, covering legacy hosts before the v1.3 host installer provisions `/usr/local/bin/gh`.
- Keep failed pre-cutover builds fail-safe: the active v1.2.x release, services, and mutation state remain unchanged, and the operation-private build tree is removed.

## 1.3.1 - 2026-09-01

- Add a one-time, fail-closed transition from the legacy v1.2.x root Update Manager to the v1.3 privilege-separated controller and short-lived helper. The transition re-downloads and re-verifies the immutable target as root, builds in a separate non-root tree, copies only allowlisted outputs into a sealed assembly, holds the shared mutation lock during cutover, and verifies the new service identity.
- Fetch public GitHub attestation bundles anonymously and pass them to offline `gh attestation verify --bundle` checks in both the controller and root helper, so verified application updates do not require a host GitHub login or token.
- Replace the legacy manual-update documentation that built and root-executed one writable tree with the dedicated transition command and add regression coverage for the upgrade boundary.

## 1.3.0 - 2026-09-01

- Separate application updates into a non-root controller and a short-lived, fixed-command root helper. Release installation now re-verifies immutable GitHub metadata, SHA-256 digests, Sigstore provenance, archive limits, sealed source files, and an allowlisted build-output assembly before privileged deployment.
- Add forward-only Migrations 008 through 016 for Worker lease generations, cleanup state, admission reservations, upload claims, OAuth authorization security versions, pagination indexes, Project revision outputs, Source upload concurrency, and durable API-key kinds. Restoring a pre-upgrade database backup is required to run a `1.2.x` release again.
- Include persistent Project revision Sources in backup and restore validation, make audit-export checkpoints atomic, isolate per-item cleanup failures, and preserve completed render status when later storage cleanup fails.
- Fence stale Workers and concurrent uploads with database compare-and-swap leases, use attempt-specific render staging, reject unsafe or oversized output trees, bound logs and artifact memory, and configure private rootless-container storage ACLs without world-writable directories.
- Replace fixed-window Job, Source, Project, user, service-account, and API-key scans with indexed cursor pagination and aggregate queries, while making idempotency, retention, quota, retry, and deletion lifecycle transitions atomic.
- Restrict local clients to approved roots and same-origin credentials, reject symlinked state/output targets and likely credential files by default, and stream large uploads, ZIP downloads, and setup assets within explicit limits.
- Harden browser and Remote MCP authentication with per-flow CSRF/OIDC cookies, bounded login and session state, security-version checks, atomic authorization-code and refresh rotation, replay rejection, and audited privileged mutation reasons.
- Improve responsive Web/Admin navigation, active-job polling, accessible preview controls, destructive-operation explanations, TeX cold-build warnings, and public self-hosting/update documentation.
- Add Dependabot, gitleaks, CodeQL, dependency review/audit, pinned tool and base-image inputs, container/configuration scans, CycloneDX SBOMs, and keyless release provenance verification.

## 1.2.2 - 2026-08-30

- Publish the browser-login controller with the public Worker assets so Cloudflare Access, OIDC, and password mode selection runs instead of exposing the inactive password form.
- Keep inactive login methods hidden before JavaScript loads, and verify the login controller in both the local Worker preview and final production boundary smoke test. This patch adds no database migration.

## 1.2.1 - 2026-08-30

- Treat an unauthenticated OAuth consent response as the expected browser-authentication boundary during final production verification, while retaining an authenticated cross-origin consent regression test.
- Allow deployments that already passed service smoke tests and public route publication to finish instead of reporting a false late failure; this patch does not add a database migration.

## 1.2.0 - 2026-08-30

- Add explicit Cloudflare and standalone deployment profiles with a shared admission gateway core and loopback-only Hono gateway for TLS reverse proxies.
- Add Cloudflare Access, strict OIDC Authorization Code + PKCE, and scrypt password browser authentication on one role/session model.
- Replace email-based identity linkage with explicit provider, exact issuer, and subject identities; make email optional and add owner-controlled identity/password lifecycle operations.
- Add an audited, local-only owner authentication provisioning command so an existing instance can change `AUTH_MODE` without email linking or administrator lockout.
- Store only browser session and CSRF hashes, enforce exact-origin per-session CSRF, preserve the original absolute/identity expiry during CSRF-cookie repair, revoke stale mode/issuer/security-version sessions, bound login state, and keep CLI Admin API keys independent.
- Add forward-only Migration 007, mode-aware owner bootstrap and systemd deployment, hardened nginx/Caddy/Apache examples, public self-hosting guidance, and provider-neutral Web/Remote MCP consent.
- Fail before service quiescing when profile values or secret-file permissions are unsafe, consume legacy Access subjects exactly once, bound JWT/JWKS inputs, and update the supported pnpm toolchain dependencies.

## 1.1.6 - 2026-08-29

- Preserve the shared privileged-manager runtime directory across service restarts so the Update Manager and Image Manager sockets remain reachable.
- Avoid nested mutation-lock acquisition during application updates, restore quiesced services after failures, and stage readable rollback copies without weakening immutable installed releases.
- Report safe, actionable Update Manager transport failures and document the temporary Admin API reconnect window during Web updates.

## 1.1.5 - 2026-08-29

- Publish the supported sudo recovery path for legacy Update Managers that fail before verified release code can take over, without granting Web or API processes elevated privileges.
- Prepare a fresh immutable release bundle with its manifest-pinned pnpm and frozen lockfile instead of retrying failed legacy staging or weakening protected host paths.

## 1.1.4 - 2026-08-28

- Run deployment-user update and build commands from the verified private stage instead of inheriting a protected service working directory.
- Provision the manifest-pinned pnpm through Corepack instead of `pnpm self-update`, then verify the activated version before installing the release.

## 1.1.3 - 2026-08-28

- Stage verified application bundles in a deployment-user-reachable private directory without granting that user access to protected application state.

## 1.1.2 - 2026-08-28

- Release the actual `flock` lock holder after application or TeX mutations, preventing completed operations from leaving all later updates blocked.

## 1.1.1 - 2026-08-28

- Keep the shared application state parent root-owned so `systemd-tmpfiles` can safely manage root-owned Image and Update Manager directories.
- Build `client-dist` before copying an immutable production release, preventing Unified Admin Web from starting without its manifest.
- Wait for the Update Manager Unix socket after service activation and again before remote deployment verification.

## 1.1.0 - 2026-08-28

- Publish an updater-compatible server source bundle together with the client ZIP, signed MCPB, and checksums from one protected release workflow.
- Enable the Remote MCP systemd service during production deployment so it returns after a host reboot.
- Clear inherited setgid bits on image-manager temporary build trees without weakening the systemd sandbox.
- Use the deployment user's pinned pnpm instead of an older system-wide Corepack shim.
- Accept an active remotely managed Cloudflare Tunnel when no host-local ingress file exists.
- Reconcile the saved TeX image selector and languages through Image Manager during production deployment, using GHCR before any verified dated fallback build.
- Keep rootless Docker CLI state in the Image Manager's writable sandbox directory.
- Preserve the immutable GHCR digest reference while deriving a Runtime with Docker's containerd image store.
- Wait for the Image Manager HTTP endpoint before deployment reconciliation begins.
- Publish daily TeX Base packages transparently from a GitHub-hosted workflow in the public repository.
- Load derived Runtime images into container-backed Buildx image stores and verify Image Manager HTTP readiness without reading its credential from `ExecStartPost`.
- Read the production Gateway Worker configuration from a root-only host file instead of the Git worktree.
- Load Cloudflare deployment identifiers from a validated root-only host environment file before changing production state.

## 1.0.0 - 2026-08-26

Initial public release.

- Web, CLI, HTTP API, local MCP, and OAuth-based Remote MCP interfaces
- PDF rendering and optional per-object SVG extraction for math and TikZ
- Networkless rootless-Docker TeX sandbox with resource limits, seccomp, and validated artifact export
- API-key hashing, short-lived scoped tickets, Cloudflare Access verification, quotas, audit events, backup, and incident operations
- Pinned TeX Live 2026 and Debian inputs with managed language Runtime support
- GitHub-hosted CI and generic Cloudflare Tunnel, Worker, VPC Service, and systemd deployment examples

The supported self-hosted profile in v1.0 uses Cloudflare Tunnel, Access, Workers, and a Linux host. Production credentials and infrastructure-specific configuration are intentionally maintained outside this repository.
