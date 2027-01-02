# Prepared-host server setup and settings

CUI and Web share review, confirmation, privileged apply and recovery. Use a
**verified managed release**, not development source executed as root. OS
packages, service users/groups, Node, subordinate IDs and rootless Docker must
already be prepared. No wizard runs apt/useradd, reconfigures Docker or changes
firewalls or Cloudflare. The output preparation service can manage a dedicated
volume or project directory. Host-wide filesystem and quota configuration stays
under operator control.

## Worker subordinate UID and GID policy

`deploy/scripts/install-host.sh` and `deploy/scripts/prepare-host.sh` use the
same allocator for `latex-render-worker`. For a noninteractive installation,
run `install-host.sh` before configuring rootless Docker and invoking
`deploy/scripts/bootstrap-published-host.mjs`. The prepared-host CUI and Web
wizards also expect the mappings to be in place before setup. See the
[manual self-hosting guide](public/en/self-hosting.md).

The allocator requires the file-backed `subid` provider. An absent `subid`
entry or `subid: files` in `/etc/nsswitch.conf` is supported. Allocation uses
`/etc/subuid` and `/etc/subgid` and looks for one contiguous block of 65,536
IDs in each file. The inclusive search bounds come from `SUB_UID_MIN` and
`SUB_UID_MAX`, and separately from `SUB_GID_MIN` and `SUB_GID_MAX`, in
`/etc/login.defs`. The defaults for missing bounds are 100,000 and 600,100,000.

Both host scripts take `/run/lock/latex-renderer-worker-subid.lock` around
allocation, so concurrent runs of these scripts check the files in turn. A
rerun keeps valid existing Worker assignments, including entries keyed by the
Worker's numeric UID, and adds only missing assignments. Coordinate changes
from other host account tools with the host administrator.

For an unsupported provider, use a file-backed host approved for this
deployment. For malformed entries, overlaps, undersized Worker mappings or
exhausted ranges, review both subordinate ID files and the allocation bounds
with the host administrator before retrying. If the host has no free block,
provide sufficient capacity within its approved bounds. If an existing Worker
mapping needs to change, plan the rootless Docker and storage ownership
migration before changing it.

## Select scope and one frontend

Managed HTTP services can wait without a Node process and restart on access.
The wizards and [non-interactive commands](#non-interactive-server-settings)
expose HTTP, Worker, and Manager idle policy alongside the Runtime and
authentication settings.
See [HTTP idle settings and lifecycle](http-service-idle.md).

Run from a trusted root terminal. Replace `--web` with `--cui` to finish entirely
in the terminal; no frontend handoff is required.

```sh
# Existing authentication/runtime limits; image/ingress identity stays fixed.
node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
# First application install on prepared infrastructure.
node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --initial
# Custom HTTPS change on an existing managed standalone installation.
node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --ingress
```

In existing installations the terminal menu shows the release’s
fixed font update policy. Setup cannot authenticate an Admin account. For
personal status, follow the [Admin instructions](../ADMIN_GUIDE.md#font-update-status)
outside setup. Selecting an Owner for sign-in preparation has no effect on
this display.

Existing scope requires a configured database and healthy services. Choose
Native Password, OIDC, Password and OIDC, or Access on a Cloudflare deployment.
The wizard shows the applicable provider fields and checks whether an active
Owner can sign in under the target policy. When preparation is required, select the existing Owner and enter the target credential.
If the list is unavailable, enter the Owner's user ID. Applying
runs Owner preparation first as a separate operation, then applies the settings.
Preparation can remain committed if the switch fails. Use the Updater for
code and image updates.
Standalone existing-settings apply and rollback include the Gateway that depends
on the Internal API; success requires Gateway service activation and `3105`
health, not only working authentication endpoints. Cloudflare leaves unrelated
Standalone services untouched.

In Authentication, Setup Web, the terminal wizard and `server config` use
`authentication.accessRequestsEnabled` for Cloudflare Access
(`CLOUDFLARE_ACCESS_REQUESTS_ENABLED`, default true) and
`authentication.oidc.requestsEnabled` for OIDC
(`OIDC_REQUESTS_ENABLED`, default false). Both accept true or false.
Enable OIDC requests only if administrators can review requests from anyone
the provider authenticates. Disabling requests blocks submission and approval.
Existing requests may still be declined and expire normally.

Initial scope refuses existing configuration or an unattributable DB. It stages
application-only directories, fixed units/helper policy, seccomp, tmpfiles and
independent Updater from the verified release. Missing files are installed;
different existing files fail, not overwrite. Preparation precedes review but
creates no owner, environment or keys and starts no consumers. Only the
no-journal recovery dependency starts. Cancellation leaves these small application
files for retry, not a running or initialized server.

Prepared accounts: `latex-renderer`, `latex-renderer-web`, `latex-render-worker`,
`latex-renderer-backup`, `latex-renderer-update` and group `latex-renderer`.
Tooling includes Node at `/usr/local/bin/node`, age, Nginx, Docker, ACL tools,
runuser/flock, systemd, sudo/visudo and normal Updater verification/build tools.
For first installation the worker's rootless Docker must be prepared/running,
and the chosen immutable renderer image must already exist. On an existing
Compact host, Ingress apply checks the image under a dedicated worker engine
lease and releases it after inspection. Choose an existing
non-root deployment user with a non-root primary group for later Updater builds.
The Docker worker must belong to the application service group. Missing
prerequisites fail; the wizard never changes group membership to repair them.

Ingress scope requires an existing dedicated managed Standalone HTTPS service. Owner/auth/image/keys and unknown environment settings are preserved.
Legacy global Nginx migration is not supported. Managed standalone/custom TLS
can be changed to automatic LAN HTTPS, including the local ACME and optional
Keyless choices described in the [LAN HTTPS guide](akebi-lan-https.md).
Existing Cloudflare connector/Access settings are not rewritten by ingress
scope; Cloudflare remains a separate deployment choice.

## Review and secrets

In Web, open the applicable category and expand Advanced settings for additional
fields. Each setting shows its current, default and effective values, where the
effective value comes from, and applicable units and limits. In CUI, pick a
category, select the items you want to edit, then return to the menu to review.
Both wizards show the changes and affected services before applying. The review
also identifies incompatible sign-in sessions and the session impact of any
Owner preparation. For scripts, use `server config preview` and `server config
apply` with `--set` or `--file`.

Allow conversion results to be kept without expiry with `--set operator.allowProjectArtifactPinning=allow`
or `deny`. Set the default for new projects with `--set operator.projectOutputMode=final`.
Other choices are `timed`, `individual`, `latest` and `all`. English text output uses these words.
Other languages show the setup labels for these values. Use the English words
shown in the schema for `--set` in every language.
JSON and the environment retain the numeric values. `ALLOW_PROJECT_ARTIFACT_PINNING`
uses 1 for allow and 0 for deny. `PROJECT_OUTPUT_MODE` uses 1 for timed, 2 for final,
3 for individual, 4 for latest and 5 for all.
If either the effective server setting or the user limit denies permission, new
projects start in `timed` mode regardless of the default. Existing holds remain.

If an Admin database override differs from the host value, Setup displays both
values and the effective result. Use the System configuration in Admin Web or
`n624-latex admin system config reset KEY --reason "Use host value" --yes` to
remove the override. Use the Admin controls to manage an existing backup
retention policy or change orphan Source retention. See
[Confirming first-install backup retention](#confirming-first-install-backup-retention)
to set the initial backup retention policy during setup.

Application limits use bytes and seconds and apply at the application level. Fixed DB/storage paths are
`/var/lib/latex-renderer/renderer.sqlite3` and `/var/lib/latex-renderer/storage`.
Worker timeout is at most 840 seconds within the existing drain budget.

Memory fields use MiB in CUI/Web and bytes in the automation CLI.

### Output storage mode

**Capacity and time limits → Output storage mode** is available in initial,
existing, and ingress setup. The setting is `runtime.outputMode` in the CLI and
`RENDERER_OUTPUT_MODE` in `renderer.env`. The default is `auto`. An existing
`disk` value is interpreted as `auto`. `server config schema` lists the accepted
values. See the [mode requirements and protection levels](public/en/self-hosting.md#output-storage).

| Value | Effective output protection |
| --- | --- |
| `auto` | Tries `ext4-volume`, then `project-quota`, and accepts the first with verified byte and inode enforcement. Uses `monitoring` if neither qualifies. |
| `ext4-volume`, `project-quota` | **Full** after the Worker verifies both project hard limits and mount access. |
| `zfs-quota`, `btrfs-quota`, `external-storage` | **Partial** if at least one shared limit verifies for the configured allowance. Otherwise **Monitoring only** if the workspace is usable. Select these modes explicitly. |
| `tmpfs` | **Full** after mount verification. Choose explicitly. The UI labels it **tmpfs (not recommended)**. |
| `monitoring` | **Monitoring only**. The Worker checks live output and validates the results it accepts. |

The inode budget covers both files and directories. The Worker still checks the
exact `MAX_OUTPUT_BYTES`, `MAX_OUTPUT_FILE_COUNT`, and
`MAX_OUTPUT_DIRECTORY_COUNT` limits. User storage quotas and host free-space
admission use separate settings. When an inspection, document probe, or preview
needs a smaller allocation than the prepared disk pool, Docker mounts a private
tmpfs sized to that stage and the Worker includes it in the container memory
budget.

The setup review and Admin Web **System → Status** report **Configured output
mode**, **Effective output mode**, **Output filesystem**, **Output byte limit**,
**Output file count limit**, **Output protection**, and **Last output check**.
Read **Output fallback or failure reason** when it appears. Review can report a
pending check for a candidate that still needs preparation. Apply and then check
the running Worker to confirm the result. For an ext4 or XFS project, soft limits
and unreadable quota information cannot confirm enforcement. The Worker stops
an active container that loses verified enforcement and keeps its Job for
retry. Automatic mode can resume claims after verifying monitoring and checks
the disk backend again with backoff. Explicit modes suspend claims while their
backend is unavailable.

**Enforced** in the byte row and **Shared inode limit for files and directories**
in the file count row identify verified limits. A **Shared storage limit** can
appear alongside **Filesystem limit unverified** when the reported ceiling is too high
to enforce the configured output allowance or is applied asynchronously.

- **Monitoring.** Admin Web and setup warn that the output byte limit is not
  enforced on the host and point to loop devices or project quotas. The CLI
  status warning also describes live monitoring and how to retry preparation.
- **Operator-prepared storage.** The status can warn about asynchronous ZFS
  project accounting, an unverified limit, or a shared allocation larger than
  the configured output allowance.
- **tmpfs.** Setup review and CLI help show the memory warning. Admin Web shows
  it when tmpfs is configured. Setup preflight also reports the host memory
  limit and the required amounts if the TeX working set or admission threshold
  plus the tmpfs allowance exceeds that limit.

Use `n624-latex admin system status --json` and read `rendering.output`, or run
`sudo n624-latex server config status` on the host and read `output`. The JSON
reports `configuredMode`, `effectiveMode`, `filesystem`, `protection`,
`lastVerification`, and `fallbackReason`. Use `byteLimitEffective` and
`fileCountLimitEffective` to check each limit. `enforced` is `true` for **Full**
and `null` when automatic selection is pending. Shared ceilings and scopes
appear in `storageByteLimit`, `storageObjectLimit`, `byteLimitScope`, and
`fileCountLimitScope` when known. `sudo n624-latex server setup --plan` prints
the status and warnings for inspection.

In Web or CUI, change **Output storage mode**, review, and apply. For automation,
preview the change and repeat it with the approval ID from the preview.

```sh
sudo n624-latex server config preview --set runtime.outputMode=auto
sudo n624-latex server config apply --approval "$approval" --set runtime.outputMode=auto
sudo n624-latex server config status
```

Use `--reset runtime.outputMode` in the preview and approved apply to restore
the default. When changing only host storage prerequisites, see the
[output storage troubleshooting steps](public/en/troubleshooting.md#output-storage)
for re-running preparation. Keep the Worker on its dedicated rootless Docker
engine. ZFS, Btrfs and external storage require the operator to prepare the
dedicated mount or directory before apply, including when the server runs in LXC.
See the [prepared storage prerequisites](runtime-resource-and-oauth-recovery.md#既存のストレージを出力用に使う)
for filesystem-specific setup.
The minimum available RAM is a start condition; it does not reserve RAM or limit
a running render. RAM is allocated on demand up to the separately configured
ceiling (for example 1024MiB or 2048MiB). Additional swap is another bounded
allowance; zero keeps the existing no-swap default. RAM 1024MiB plus swap 1024MiB
allows at most 2048MiB in total, using existing host swap only. Historical small
observations never shrink either the reviewed admission setting or RAM ceiling.

Initial owner credentials, deployment user, enabled OIDC client secret and
custom TLS are separate transient inputs. Web accepts PEM contents; CUI reads
bounded regular PEM files without following symlinks. In an existing custom TLS
installation, leave both PEM fields empty to reuse the installed certificate
and key if they match the proposed origin. Password confirmation and
the actual runtime hashing/password policy apply. TLS checks hostname, validity
and matching certificate/key. Never put secrets in a settings patch, argv, URLs or logs.

Automatic LAN HTTPS uses a non-secret provider/address/domain review and explicit
CA terms acceptance for local ACME. It generates the installation's keys locally;
do not supply a shared certificate/private key. Web and CUI support the same
provider and fallback settings. Optional invitation codes are separate secret
inputs bound to the selected authority. Configure CA and EAB credentials in the
protected configuration of the self-hosted authority. Custom TLS uses the separately
provided certificate/key, and Cloudflare does not require LAN CA enrollment.

Password + OIDC bootstraps with Password; register OIDC identity explicitly
afterwards. OIDC-only/Access use exact issuer + subject, never email auto-linking.
Cloudflare needs an existing working connector/HTTPS origin; no API token is
requested. Preview is read-only. Explicit confirmation applies the exact reviewed
candidate; editing invalidates approval.

Web validates password confirmation before sending an apply request. A mismatch
leaves the reviewed confirmation and input fields available for correction;
credentials are cleared only after a request is submitted. A lost apply response
is different: the controls remain locked and recovery must establish whether
the submitted operation completed before another change is sent.

Initial peppers/ticket keys are random 32-byte keys; management bearer tokens
are printable 64-digit hex. Valid existing keys are preserved, never rotated to
repair restore failures. Backup age identity/recipient must match. Owner
creation uses the actual atomic SQLite bootstrap, not a parallel implementation.

## HTTPS configuration updates

On an installed standalone server, open **Update setup-managed HTTPS configuration**
from the loopback Web overview or the terminal settings menu. The wizard checks
the dedicated Nginx service and file before showing the available actions.
An exact historical match without a record requires one administrator confirmation.
You can also opt out without adopting the file. Leave independently managed
files unconfirmed.

Review the file, template version and action. Confirm in the dialog or type
`APPLY` in the terminal. Each change uses a separate
[ingress policy review](standalone-ingress.md#control-automatic-https-configuration-updates).
The host rechecks the approval under the mutation lock. A changed configuration
requires another review. The decision changes only the management record and
audit log. It leaves Nginx running with its current configuration.

## Ticket signing keys

On an installed host, open **Ticket signing keys** in Setup Web or the terminal wizard. The equivalent commands start with `sudo n624-latex server ticket-keys`.

| Command | Effect |
| --- | --- |
| `status` | Show the active ID, verification IDs, removal times and current revocations. |
| `rotate --reason TEXT` | Preview a fresh key ID, affected units and approval ID. |
| `remove KID --reason TEXT` | Preview removal of a retired or revoked key. |

Repeat the preview command with `--approval ID` to apply it. Output defaults to JSON. Use `--format text` for a table. The reason is audited. Do not include credentials. After interruption run `sudo n624-latex server config recover`.

The managed `TICKET_SIGNING_KEY_DIR` is `/etc/latex-renderer/ticket-keys`. Each file contains 32 bytes and belongs to `root:latex-renderer` with mode `0440`. The host sets `TICKET_SIGNING_KID` (initially `v1`) after checking the new signature on the renderer. Hosts using `TICKET_SIGNING_KEY_FILE` or custom directories must retain their own key management.

## Non-interactive server settings

Run on the managed host with sudo. The commands use the same review and local
transactions as the setup wizards. `server setup --plan` checks fresh-host
requirements. `server recovery status` is for application update recovery.

| Command after `sudo n624-latex server`                 | Result                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `config schema`                                        | Setting names, types, units, ranges, defaults, applicable scopes and available LAN addresses                       |
| `config list [--scope SCOPE]`                          | Current settings and their sources                                                                                 |
| `config get NAME [--scope SCOPE]`                      | One setting by dotted name or EnvironmentFile name                                                                 |
| `config ingress-policy status` | Checks whether setup can manage the dedicated HTTPS configuration |
| `config ingress-policy preview ACTION` | Reviews `adopt`, `disable` or `enable` and returns the approval ID |
| `config ingress-policy apply ACTION --approval ID` | Applies the reviewed policy to the same installation |
| `config preview [--scope SCOPE] [CHANGES]`             | Local validation, diff, impact, warnings and an approval ID                                                        |
| `config apply --approval ID [--scope SCOPE] [CHANGES] [--reason TEXT]` | Applies the approved candidate, or reports `unchanged`                                                             |
| `config status`                                        | Pending setup work, service states, credential and Owner readiness, warnings, and the installed output mode       |
| `config recover`                                       | Recovers the pending setup transaction. An initial transaction waiting on credentials requires the original inputs |
| `auth prepare-owner [OPTIONS]`                         | Previews separate Owner preparation. Repeat with `--approval ID` to confirm it                                     |
| `auth oidc status` | Reports current confirmation, previous secret presence and retention time only |
| `auth return` | Starts a single private terminal review of a previous policy or retained OIDC secret |

Add `--help` to a command for its options, required values and an example. Add
`--format text` to any command, or to its help, for tables and `key: value`
lines. The text layout is for reading and can change between releases. Use the
default JSON output in scripts.

The default scope is `existing` when a host environment is installed and
`initial` otherwise. Use `--scope ingress` for existing managed Standalone HTTPS.
Ingress preserves deployed authentication and the renderer image, and accepts
Runtime and idle changes in the same transaction. Cloudflare and Standalone
deployment modes are fixed after installation.

Repeat `--set NAME=VALUE` for partial edits. Use lowercase `true` or `false`,
base-10 integers, and comma-separated values for arrays. Automation may pass a
nested JSON object of the same names with `--file PATCH.json`. JSON values
retain their types. Use `--reset NAME` or JSON `null` to select a setting's
advertised default. A setting can appear once per request. Omitted fields keep
their current choices. This change sets an HTTP timeout and a host queue limit.

```sh
sudo n624-latex server config preview \
  --set idle.httpTimeoutSeconds=600 --set runtime.maxQueueLength=70
sudo n624-latex server config apply --approval "$approval" \
  --set idle.httpTimeoutSeconds=600 --set runtime.maxQueueLength=70
```

Copy the ID into `approval` only after reviewing the preview. Preview reads
local state without writing files, connecting to OIDC providers, waking
services or starting Docker. Apply verifies the approval against the reviewed
host and candidate, runs live checks, and uses the shared mutation lock and
recovery journal. Typed settings that already match return `unchanged` without
restarts.

Pass `--reason TEXT` to `config apply` to state why an `existing` or `ingress`
change was made. It is not part of the approval and must not contain secrets.
See [Audit records](#audit-records).

An unchanged result certifies settings equivalence. For queue and user-storage limits, `default` is built in, `host` is
the host fallback, `hostConfigured` shows whether the host sets it explicitly,
`override` is the Admin DB value or null, and `effective` gives the DB override
priority. Preview reports `HOST_VALUE_SHADOWED` when a host change is overridden.

For initial or existing setup, choose a backup schedule in the Runtime section of
Setup Web or CUI, or pass `--set backupSchedule=weekly` to `config preview` and the
approved `config apply`. The presets use server time. `daily` runs at 02:15 by
default, `every-12-hours` runs at 02:15 and 14:15, and `weekly` runs on Sunday at 02:15.

For initial, existing, or Ingress setup, use the advanced **Capacity and time
limits** fields or set `backupPreflight.temporaryReserveBytes` and
`backupPreflight.destinationReserveBytes` in `config preview` and the approved
`config apply`. Each value is a whole number of bytes from `0` to
`9007199254740991`. The default is `0` for each, so the estimated backup size
still determines the minimum. `--reset` restores that default. The backup
service reads the settings from the host profile each time it starts. A change
limited to the reserves in `existing` scope needs no service restart.

### Confirming first-install backup retention

After initial setup applies, Web and CUI let you create the first encrypted
backup, check its status, and review retention. The completed archive size and
free space at the destination determine the suggested age, generations, and
byte budget. You can change all three. Review the deletion list and explicitly
confirm before cleanup starts. You can finish setup and confirm later.

After non-interactive installation, run these on the server:

```sh
sudo n624-latex server config backup-retention --create
sudo n624-latex server config backup-retention
sudo n624-latex server config backup-retention --max-age-days 7 --max-generations 7 --max-total-bytes 10737418240
```

Use the reported `candidates` to pick host-appropriate limits in place of the
example. Review `proposedPlan`. Run the same command with
`--confirm PREVIEW_TOKEN`, using the returned `previewToken`. If the deletion
list changes, preview again. After `status: "confirmed"`, check
`prune.status` for the first cleanup result. Use Admin Web or
`n624-latex admin backup retention` to change an existing policy.

### Initial installation and Ingress

For initial custom HTTPS, provide the origin, deployment account, first Owner
and PEM files. The local loopback binding and Native Password are the initial
defaults. Prepare the host prerequisites before applying. `rendererImage=managed`
selects the signed release's standard Runtime preparation. To use an existing
prepared Runtime, pass its local immutable `sha256:…` image ID. A fresh APT
install may select an eligible pre-release with `--release-candidate vX.Y.Z-rc.N`.

```sh
# Bash. Create the private key for approval once per reviewed change.
umask 077
openssl rand -hex 32 > approval-key
setup_args=(
  --scope initial --deployment-user deploy
  --set publicOrigin=https://renderer.example.test
  --owner-name 'Server Owner' --owner-login owner
  --owner-password-file owner-password
  --tls-cert-file cert.pem --tls-key-file key.pem
  --approval-key-file approval-key
)
sudo n624-latex server config preview "${setup_args[@]}"
sudo n624-latex server config apply --approval "$approval" "${setup_args[@]}"
```

Use existing private regular input files owned by root or the invoking account,
with no group or other access. Pass an Owner's exact issuer subject with
`--owner-subject-file` for Access or OIDC-only bootstrap. Supply
`--oidc-client-secret-file` when enabling OIDC on the first installation.
Automation can put the same private inputs in `--secrets-file PATH` or
pipe a private JSON document into `--secrets-stdin`. The recognized keys are
`approvalKey`, `owner` (with `displayName`, `email`, `loginName`, `password`
or `subject` where applicable), `deploymentUser`, `oidcClientSecret`,
`tls` (with PEM strings in `certificate` and `privateKey`), and
`lanInvitation`. The same private inputs and approval key are required for
preview and apply. The key for initial setup is 32 random bytes in lowercase
hex. Every approval is bound to the host's machine ID. A configured host
uses its protected management token for approvals unless a private approval
key is supplied.

Use `--set deploymentMode=cloudflare` on first installation to select an
external HTTPS origin. For Access pass `authentication.backend=cloudflare-access`,
`authentication.issuer` and both audiences from `config schema`. Preview lists
the external DNS/HTTPS, Tunnel connector and Access application steps.

For Standalone, choose `ingress.accessScope=local|lan|internet` with the
appropriate `ingress.listenAddress`. LAN requires explicit private CIDRs in
`ingress.allowedNetworks`. For Akebi use `ingress.tlsProvider=automatic` and
`ingress.accessScope=lan`; the origin is derived from the selected address,
domain and port. The schema lists provider, authority, terms and fallback fields.
Use `--lan-invitation-file` if the authority requires an invitation. For
Ingress on a custom TLS host, omit PEM flags to reuse installed material if it
matches the proposed origin. To renew or replace it, pass both PEM files and
review the same change with `--scope ingress`.

### Existing Owner preparation

Prepare an active Owner before reviewing a switch to an unprovisioned method.
Pass the target authentication settings to `auth prepare-owner` so the issuer
comes from the reviewed policy. These commands enable OIDC on a Native host.

```sh
# Bash. Owner ID and IdP details identify the already selected account.
oidc_args=(
  --set authentication.oidcEnabled=true
  --set authentication.oidc.issuer=https://id.example.test/tenant
  --set authentication.oidc.clientId=renderer
)
owner_args=(
  --owner-id "$owner_id" --method oidc
  --owner-subject-file owner-subject
  --oidc-client-secret-file oidc-client-secret
)
sudo n624-latex server auth prepare-owner "${oidc_args[@]}" "${owner_args[@]}"
sudo n624-latex server auth prepare-owner --approval "$owner_approval" "${oidc_args[@]}" "${owner_args[@]}"
sudo n624-latex server config preview "${oidc_args[@]}"
sudo n624-latex server config apply --approval "$approval" "${oidc_args[@]}"
```

Password provisioning uses `--method password --owner-login LOGIN` and a
private password channel. Access provisioning uses an exact subject. To
update an OIDC secret with an existing explicit link, use `--method oidc
--secret-only` with the same Owner ID and a private client secret. Secret
recovery restores the previous slot. Setup provisions the Owner through verified
release source running as `latex-renderer`. It confirms the exact credential and
session revocations in the database. Recovery preserves those committed changes.
Authentication cutover checks Owner access against the target policy again after
the credential-writing services stop. An active OIDC
configuration must be disabled before staging a secret for another issuer or
client ID. The staged secret is bound to that pair. When enabling OIDC from a
disabled legacy configuration with an unbound secret, stage it for the target
pair first. Confirm sign-in and a representative render after cutover.

### Local OIDC confirmation and discard

Run `sudo n624-latex server auth oidc status` to read `currentConfirmed`,
`present` and `since` (UTC or null). The following operations require a terminal
for standard input and standard error. Only the result goes to standard output.

- Start `sudo n624-latex server auth oidc confirm --owner-id ID` **before** a fresh
  OIDC login by that existing owner. Within five minutes, verify the login,
  press Enter and type `CONFIRM`. A retry for the same confirmed generation
  returns `confirmed` without another login.
- Use `sudo n624-latex server auth oidc discard` to remove only the retained
  copy. Check the date and type `DISCARD`. The result is `discarded` or
  `unchanged` if there was no copy. Revoke leaked secrets at the provider
  immediately. Local discard cannot revoke them.

Use Ctrl+C to cancel. These operations accept no secret, cookie or approval
argument. See [OIDC recovery and retention](authentication-cutover.md#failure-interruption-and-restart).

For a return, follow the [private terminal procedure](authentication-cutover.md#return-to-a-previous-sign-in-method)
before running `sudo n624-latex server auth return`. Verify terminal privacy
and edge logging first. The command accepts only `--format json|text` or help.
Both formats require interactive approval. A completed return reports
`status: "returned"`. After an interruption, inspect `server config status`
before any retry.

### JSON results and exit codes

With the default `--format json`, each invocation writes one JSON object to
stdout. All results have `format: 1`
and `ok`. A preview has `status: "previewed"`, `scope`, `approval`,
`validation`, `diff`, and `impact`. Configuration previews also include
`warnings` and `credentialChanges`. A successful apply has
`status: "applied"` or `"unchanged"`. Status returns journal summaries.
Recovery returns `status: "recovered"` or `"unchanged"` and the
transaction result. Failure returns `ok: false` and `error.code` and
`error.message`. Branch on the exit code and stable `error.code`.

| Exit | Class                        | Error codes                                                                                                             |
| ---: | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
|    0 | Success                      | Apply, unchanged, status, or completed recovery                                                                         |
|    2 | Invalid input or approval    | `INVALID_INPUT`, `STALE_APPROVAL`, `OIDC_TERMINAL_REQUIRED`, `OIDC_CANCELLED`, `RETURN_TERMINAL_REQUIRED`, `RETURN_CANCELLED`, `UNSUPPORTED_DEPLOYMENT_MIGRATION`, `OWNER_ALREADY_PREPARED`, `ACTIVE_OIDC_PROVIDER`, `RETENTION_ALREADY_CONFIGURED`, `RETENTION_CONFIRMATION_REQUIRED` |
|    3 | Authorization or permissions | `PERMISSION_DENIED`, `OWNER_NOT_READY`, `AUTH_CREDENTIALS_NOT_READY`, `OIDC_SECRET_REQUIRED`, `OIDC_SECRET_PATH_MIGRATION_REQUIRED` |
|    4 | Operation failed             | `OPERATION_FAILED`, `MUTATION_LOCK_BUSY`, `HOST_INVENTORY_UNAVAILABLE`, `OWNER_PREPARATION_COMMITTED`, `OWNER_PREPARATION_INDETERMINATE` |
|    5 | Recovery required            | `RECOVERY_REQUIRED`                                                                                                     |

`config status` adds `diagnostics` when the installed release supports it:

| Field | Meaning |
| --- | --- |
| `services` | One `state` per service: `running`, `idle` (starts on demand), `starting`, `unavailable`, or `unknown` |
| `ownerReady` | Whether an active Owner can sign in with an enabled method |
| `credentials` | Whether each required credential file exists. Paths and values are left out |
| `warnings` | The same codes as in a preview, including `HOST_VALUE_SHADOWED` |
| `cloudflareExternalSteps` | Steps to complete in the Cloudflare account |

A value is `null` when it could not be read. The query starts no service.

After an interrupted apply, inspect `config status` before retrying. Pending
journal files may contain private data. Share only the error code and status.

### Audit records

Setup records changes to an installed host in the audit log of Admin Web and
`n624-latex admin audit list`. This applies to `existing` and `ingress` changes
from Web, CUI and the CLI.

| Action | Recorded |
| --- | --- |
| `server.settings.applied` | Result, scope, reason, UID that ran sudo, setting names with the values before and after, and names of replaced credential files. A failure has an error code |
| `server.settings.recovered` | Scope, UID that ran sudo, and whether the change was applied or the previous settings were restored |

The actor is `local` / `server-setup`. Unchanged settings and rejected reviews
write no record. First-time setup records the Owner as `user.created` and Owner
preparation as `user.auth_provisioned`. Recovery at boot writes no record.

`config apply` and `config recover` return `audit: "recorded"` or `"failed"`. The
Web and terminal wizards warn when a change or recovery could not be logged,
including when the change itself failed. Check the operation result before
retrying. A failed audit write never undoes a completed change. With `--reason`,
`"unavailable"` means that the installed release cannot record it yet.

## Dedicated HTTPS and application activation

Standalone uses `latex-renderer-ingress.service` and
`/etc/latex-renderer/ingress-nginx.conf`, independent of co-hosted
`nginx.service`. TLS has fixed private slots under `/etc/latex-renderer/secrets`.
Access logging is off; HTTP stays on loopback behind verified HTTPS.
Socket inspection rejects occupied fresh ports, unavailable backends and any
unexpected non-loopback listener on internal application ports. Custom
certificate renewal is operator-managed and applied through a new review.
See [standalone ingress](standalone-ingress.md).

Initial apply configures only the new application's fixed storage ACL, publishes
settings, starts fixed services/maintenance timers and verifies internal/public
health. Persistent unit enabling follows durable health-verified commit;
interrupted enabling resumes from the committed journal, never owner reset.
The TeX mirror, its 15GiB limit, GHCR retention, shared Nginx and Cloudflare
Tunnel are untouched.

## Temporary Web bootstrap

Default is an ephemeral **127.0.0.1-only HTTP** port. Prefer same-host browsing
or SSH forwarding. It is not application HTTP/HTTPS fallback; never publish it
in Nginx, Cloudflare or a permanent service.

Private LAN requires an explicit exceptional operator choice:

```sh
node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --initial \
  --lan 192.168.1.10 --allow-network 192.168.1.0/24 --acknowledge-plaintext-lan
```

Passwords/private keys then travel over plaintext HTTP. Use SSH forwarding on
untrusted networks. The private IPv4 must be assigned locally, canonical private
CIDRs limit actual socket peers, and no wildcard/public address or forwarded
header grants access. This option opens no firewall ports.

The printed one-use fragment token expires in five minutes. The browser removes
it and uses memory-only session/CSRF tokens, not localStorage/sessionStorage.
Exact socket/Host/Origin checks, bounded JSON, fixed actions, eight failed
bootstrap attempts, CSP and no-store responses apply. Session expiry is 30
minutes, idle timeout ten minutes. Apply suspends idle timeout, not absolute
expiry. Existing and Ingress setup stop the listener on success. Initial setup
keeps the listener available for retention review within the same time limits.
Finish setup, expiry, or a termination signal closes the listener. Browser
disconnection never cancels a durable host apply; check state after a lost
response.

## Recovery

All mutations share the host lock and fixed file/unit slots. Frontend errors are
fixed codes, not secret/provider stderr. Existing settings recovery is described
in [authentication cutover](authentication-cutover.md#runtime-settings-on-an-existing-host).
Restoring config never rolls back DB/session retirement.

Initial/ingress recovery has one bounded 0600 journal in the root-only 0700
`/etc/latex-renderer/installation-transaction` directory. It contains reviewed
file snapshots including TLS/OIDC secrets, **not the owner password**. Never
upload it. Atomic publication uses fsync. Unexpected links/permissions, corrupt
state and unrelated file/owner edits stop recovery rather than being repaired.
Success removes the journal; interrupted operations retain it for recovery, not
an unbounded diagnostic history.

Use Recover in the same Web frontend or `RECOVER` in CUI. Relaunch the original
scope after process termination. Boot recovery precedes all consumers.

- Before owner commit: restore prior file slots, preserve keys/attributable
  migrated DB, retain journal, request the same settings and credentials.
  Boot refuses to start consumers until credentials return.
- After owner commit: recover **forward**, never recreate/reset owner or
  delete/restore DB. DB marker + audit identify owner commit even if the process
  died before updating its journal. Boot publishes files but retains the journal
  until explicit foreground recovery proves health.
- Existing Ingress failure: restore the validated prior file set. If that set
  fails validation, setup validates the repair before stopping Ingress and
  recovery completes the repair. In both cases recovery verifies public HTTPS
  and active services before clearing the journal.
- Committed cleanup/enabling interruption: keep the new files, retry finalization;
  never restore already-committed old settings.

Missing referenced keys, corrupt/unattributable DB or mismatched owner/file state
require operator investigation. No automatic DB deletion, credential rotation,
owner reset, TLS bypass or unbounded retries exist.

## Acceptance

Fixtures and Chromium checks do not certify real fresh-host OS/systemd/Docker,
physical Windows/macOS GUI or provider-specific sign-in. Follow
[prepared-host acceptance](server-setup-acceptance.md) on a disposable host before
using initial install in production. Check owner login, representative render,
restart and interrupted recovery. Never test fresh setup on a production DB.

## Effective environment settings

Open **Effective environment settings** in the temporary Web wizard or CUI
menu, or run `sudo n624-latex server config list` and read the JSON
`inventory` array. Each row includes the environment key, file, source,
default, effective value, and edit scopes for Web, CUI and CLI. For a single
row, use `server config get KEY`. Qualify duplicate keys by file, for example
`server config get backup.env:DATABASE_PATH`. The Source I/O settings from
`renderer-io.env.example` live in `renderer.env`. Updater settings can be
overridden by the latter file for systemd consumers. The inventory resolves the
managed on-disk configuration and SQLite overrides at read time. It redacts
credential values and references and identifies profiles that could not be
read safely. On older server releases without inventory support, list and get
return `HOST_INVENTORY_UNAVAILABLE`. Custom service drop-ins and externally supplied deployment
environments require inspection on the host.

Web, CUI and non-interactive first installation enable Weekly TeX image
following and authorize security automatic updates. In the inventory, the
rows `normalAutoUpdateMode` and `securityAutoUpdateEnabled` show the
fresh-install defaults and the effective values for the host. Upgrades
preserve existing settings, including unset values. Security activation
awaits trusted fix evidence. See the [server image update policy](renderer-image-ci.md#server-image-update-policy).

Source tree cache, Draft work cache, Draft supersede, artifact and history
retention, audit cleanup, relay clock tolerance and Admin API writes have typed
controls under advanced Runtime settings. For example:

```sh
sudo n624-latex server config preview \
  --set operator.sourceTreeMaxBytes=134217728 \
  --set operator.renderArtifactRetentionHours=168 \
  --set operator.projectArtifactRetentionHours=720 \
  --set operator.sourceRetentionHours=336
sudo n624-latex server config preview --reset operator.draftPreviewRetentionHours
```

`operator.memoryPsiLimitPercent` and `operator.ioPsiLimitPercent` postpone new
renders while host pressure reaches the limit. Enter a percentage above 0 and up
to 100, or `off`. The defaults are 10 and 50. The review warns about high limits,
`off`, and memory, swap or storage settings that the host cannot satisfy. It does
not change these settings. See [start conditions](runtime-resource-and-oauth-recovery.md#ホストの資源が不足した場合).

On an existing host, [prepare the separate Runtime builder](runtime-builder.md)
before setting `operator.managerBuilder=true`. The default is false. Check the
active image with `sudo n624-latex server config get activeRuntimeBuilder`.

`operator.metricsEnabled` provides Prometheus metrics to administrators of the
host. The default is `false`. See [operating states and metrics](health-and-metrics.md#metrics).

`operator.resourceShortageLimitMinutes` rejects new Jobs after no Job could start
for that many minutes in a row because the host is short of resources. Enter 5 to
1440, or 0 to turn it off. The default is 0. See
[the automatic limit](runtime-resource-and-oauth-recovery.md#長い資源不足で新規受付を制限する).

The default retention periods are 168 hours for one-off artifacts and Sources
and 720 hours for Project revision artifacts. Each setting applies to newly
registered Jobs. An explicitly configured `ARTIFACT_RETENTION_HOURS` supplies
the inherited value until you set the corresponding new key. Reset a new key to
restore inheritance. Set the initial lifetime of new unused Sources with
`operator.sourceOrphanRetentionMinutes` (`SOURCE_ORPHAN_RETENTION_MINUTES`,
5–1440 minutes, default 60). The admin override takes precedence. Resetting
it restores the host setting. Existing deadlines stay unchanged.

An unset Draft preview lifetime inherits the legacy artifact limit, which
defaults to 24 hours. Clear the Draft
lifetime field in Web or enter `default` in CUI to restore inheritance.
Review warns if a smaller retention window or Draft cleanup threshold can
remove existing data. Cleanup-only changes in existing setup take effect on
the next timer run. Worker and HTTP policy changes use the reviewed service
restart. File and deployment identities, independent Updater activation,
credentials and host integration hooks have dedicated boundaries listed in the
inventory.
