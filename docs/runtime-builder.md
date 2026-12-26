# Image Manager Runtime builds

The default remains the worker's rootless Docker service. To isolate builds on an existing Linux host, first finish the normal application and Updater upgrade. Prepare a new locked account with its own home, primary group and subordinate UID and GID ranges. Never reuse an account or directory that the worker could have modified. Use the same Docker Engine, storage mode and Buildx versions on both sides.

```sh
sudo useradd --create-home --user-group --home-dir /var/lib/latex-render-builder --shell /usr/sbin/nologin latex-render-builder
sudo chmod 0700 /var/lib/latex-render-builder
sudo sh /opt/latex-renderer/current/deploy/scripts/configure-rootless-docker.sh --builder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

Use the approval ID from preview. The existing host menu and local web wizard offer the same advanced Runtime setting. In a settings file use `{"operator":{"managerBuilder":true}}`. Setup stores `RENDERER_MANAGER_BUILDER=true` in `renderer.env`. Use setup to check prerequisites before saving. Editing the file directly bypasses setup checks and recovery. The manager reads it under the host mutation lock and checks the builder again before building.

Check `sudo n624-latex server config get operator.managerBuilder` and `sudo n624-latex server config get activeRuntimeBuilder`. The TeX state API and `n624-latex admin tex status --json` expose `runtimeBuilder` and `activeRuntimeBuilder`. Switching keeps the current image, inventory and rollback selection. Old evidence retains its origin. While enabled, only manager builds qualify for signed-fix status. Apply the desired TeX environment to build it now.

## Boundary and transfer

- Root runs the Image Manager. Its private Docker client and Buildx files live in temporary 0700 directories under `/var/lib/latex-renderer-image-manager/operations`. Only the dedicated builder service and root should have access to the builder. Use file-based subordinate IDs, a 0700 home, a 0700 `/run/user/UID`, the owner's Unix socket there and the default private `~/.local/share/docker` store. Keep the builder out of shared groups. Never expose a TCP listener or mount either Docker socket in a container. The separate user service stays enabled even in compact mode.
- The manager resolves published Base digests and native platform metadata through GHCR, checks aliases and pulls independently. A missing published Base, including a locally rebuilt date, stops the build. Allow outbound HTTPS for registry, layer downloads and the selected TeX archive. Configure the builder's own network access. Worker Docker proxy settings are excluded. The existing signed advisory checks still apply.
- The manager builds without cache and checks the Base ID, layer prefix, immutable BuildKit result, renderer fingerprint, language labels and installed collections in its own store. It streams that ID from Docker save to Docker load running as the worker. It checks the returned ID, labels and ordered layers and hashes the exported config with the existing bounded archive reader. Smoke tests and inventory run on the worker. Activation rechecks the image, cold restore repeats export verification and worker admission checks the committed identity before jobs.
- The protected build record establishes what the manager built. A hostile worker can deny service, replay correct bytes while running something else, or falsify rendering. The host kernel, root, builder account and daemon, release and registry verification, advisory signing chain and TeX sources remain trusted.

## Capacity and recovery

Reserve at least 32 GiB free for the builder and 16 GiB for worker import, 48 GiB on a shared filesystem. These are admission floors. Allow more for large language sets, retained images, compressed layers and filesystem quotas. The transfer uses a pipe. Normal cleanup applies managed image retention and the cache target to both stores while enabled. Current, previous and pinned preview IDs stay protected.

A failed build or import leaves the previous selection intact. Retry after correcting the cause. Interrupted builds may leave unused layers for cleanup. The existing activation journal restores the previous environment or completes a committed activation. For interrupted settings changes use `server config status` and `server config recover`. If the worker store was lost, restore the recorded ID from the trusted builder by streaming Docker save to the worker's Docker load, then repeat cold restore. Never edit proof fields or substitute a tag.

To revert, preview and apply `operator.managerBuilder=false` before downgrading. This requires no builder access. The active image stays on the worker and the previous trust model resumes. Older releases ignore the extra proof fields. The dedicated store remains available for recovery. After disabling and confirming the worker image, the owner can stop the dedicated user service and retire its storage separately.
