import { lookup } from "node:dns/promises";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { URL } from "node:url";
import { hostnameEvidenceEndpoint } from "../../packages/auth/dist/oidc-recovery-ipc.js";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { hostnameEvidenceReader } from "./public-address-return-evidence.mjs";
import { baselineWorker } from "./public-address-return-observer.mjs";
import { publicAddressReturnStore } from "./public-address-return-store.mjs";
import { readSetupMachineId } from "./server-install-files.mjs";

function requireHost(valid) {
  if (!valid) throw new Error("Unavailable hostname operation");
}

// Admit each exact combination only after reviewing its hosted results.
// In particular, dual sign-in cannot authorize either single-method policy.
const provenMethods = new Set();

export function hostnameMethodsProven(auth) {
  const methods = [
    ...(auth.passwordEnabled ? ["password"] : []),
    ...(auth.oidcEnabled ? ["oidc"] : []),
  ];
  return auth.backend === "native" && provenMethods.has(methods.join(","));
}

// The branch archive already has a distinct, sealed manifest. Neither a
// terminal option nor an environment variable can turn a release into one.
// The existing reader checks verify the entire publication again before
// approval. Limit even a validation build to the disposable pair.
export function rehearsalPair(manifest, deployment, target, bridge) {
  const {
    ingress,
    authentication: { authentication: auth },
  } = deployment;
  const before = "https://before.renderer.test:8443",
    after = "https://after.renderer.test:8443";
  return (
    Object.hasOwn(manifest, "validationOnly") &&
    manifest.validationOnly === true &&
    manifest.repository === "n624-dev/latex-renderer" &&
    auth.backend === "native" &&
    auth.passwordEnabled === true &&
    (auth.oidcEnabled === false ||
      (auth.oidcEnabled === true &&
        auth.oidc?.issuer === "https://issuer.renderer.test:9443" &&
        auth.oidc.clientId === "hostname-review")) &&
    ingress?.mode === "standalone" &&
    ingress.tlsProvider === "custom" &&
    ingress.accessScope === "lan" &&
    ingress.allowedNetworks.length === 2 &&
    bridge === ingress.allowedNetworks.map((n) => n.slice(0, -3)).join(" ") &&
    ingress.allowedNetworks.every((n) => n.endsWith("/32")) &&
    ingress.allowedNetworks[0] === ingress.listenAddress + "/32" &&
    ((ingress.publicOrigin === before && target === after) ||
      (ingress.publicOrigin === after && target === before))
  );
}

export async function requireHostnameAdmission(
  store,
  release,
  command,
  rehearsal,
) {
  const environment = await store.read(store.slot("environment"));
  const { deployment } = importServerSetupReview(environment);
  if (hostnameMethodsProven(deployment.authentication.authentication)) return;
  try {
    const path = release + "/.latex-renderer-release.json";
    const info = lstatSync(path);
    requireHost(
      info.isFile() &&
        info.uid === 0 &&
        !(info.mode & 0o022) &&
        info.size <= 65536,
    );
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    requireHost(
      manifest.validationOnly === true && lstatSync("/.dockerenv").isFile(),
    );
    const marker = await store.read({
      path: "/run/hostname-acceptance.json",
      gid: 0,
      mode: 0o600,
      maximum: 1024,
    });
    const { runId, bootId, bridge } = JSON.parse(marker);
    const host = JSON.parse(
      await store.read({
        path: "/etc/latex-renderer-ci-host.json",
        gid: 0,
        mode: 0o600,
        maximum: 1024,
      }),
    );
    requireHost(
      /^[1-9]\d*$/.test(runId) &&
        runId === host.runId &&
        bootId === host.bootId &&
        bootId ===
          readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(),
    );
    const target =
      command.operation === "publish"
        ? command.publicOrigin
        : JSON.parse(
            await publicAddressReturnStore(store).read(
              await readSetupMachineId(),
              environment,
            ),
          ).previousOrigin;
    if (rehearsalPair(manifest, deployment, target, bridge)) {
      rehearsal?.();
      return;
    }
  } catch {
    // A missing or unverifiable validation installation grants nothing.
  }
  throw Object.assign(new Error("Unproven hostname sign-in methods"), {
    code: "HOSTNAME_METHODS_UNPROVEN",
  });
}

export function hostnameOrigin(origin) {
  const url = new URL(origin);
  requireHost(
    url.protocol === "https:" &&
      url.port !== "0" &&
      url.origin === origin &&
      !isIP(url.hostname) &&
      url.hostname.length <= 253 &&
      url.hostname
        .split(".")
        .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
  );
  return url;
}

// Only direct hosts. Never follow a DNS answer to probe a different server.
export async function hostnameAddresses(
  ingress,
  destination,
  resolve = lookup,
  interfaces = networkInterfaces,
) {
  const current = hostnameOrigin(ingress.publicOrigin);
  const target = hostnameOrigin(destination);
  requireHost(
    current.port === target.port &&
      current.hostname !== target.hostname &&
      ingress.mode === "standalone" &&
      ingress.tlsProvider === "custom",
  );
  const listener = ingress.listenAddress;
  const wildcard = ["0.0.0.0", "::"].includes(listener);
  const local = Object.values(interfaces())
    .flat()
    .filter(
      (entry) =>
        entry &&
        isIP(entry.address) === isIP(listener) &&
        (wildcard ? !entry.internal : entry.address === listener),
    );
  const answers = await Promise.all(
    [current, target].map(async ({ hostname }) => {
      const rows = await resolve(hostname, { all: true });
      requireHost(
        rows.length &&
          rows.every(({ address }) =>
            local.some((entry) => entry.address === address),
          ),
      );
      return rows.map(({ address }) => address).sort();
    }),
  );
  return JSON.stringify(answers);
}

function checkChannel(gid) {
  const endpoint = hostnameEvidenceEndpoint(gid);
  endpoint.parent();
  if (lstatSync(endpoint.directory, { throwIfNoEntry: false })) {
    endpoint.folder();
    requireHost(!lstatSync(endpoint.path, { throwIfNoEntry: false }));
  }
}

const system = {
  addresses: hostnameAddresses,
  baselineWorker,
  checkChannel,
  current: () => realpathSync("/opt/latex-renderer/current"),
};

// One provider per exclusive lock. Only a committed retry can replace a
// spent reader, and it must collect again under a different challenge.
export function hostnameOperation(store, identity, terminal, io = system) {
  let host, baseline, addresses, reader, previous, selection;
  const check = async () => {
    terminal.check();
    requireHost(io.current() === identity.release);
    await host.assertReturnLock(store);
  };
  async function routes(ingress, origin, signal) {
    const latest = await io.addresses(ingress, origin);
    signal.throwIfAborted();
    addresses ??= latest;
    requireHost(latest === addresses);
  }
  return Object.freeze({
    bind(value) {
      requireHost(!host && value.returnDestination?.attest === this.attest);
      host = value;
    },
    async available({ origin, generation }, signal) {
      await check();
      selection ??= { origin, generation };
      requireHost(
        selection.origin === origin &&
          selection.generation === generation &&
          !previous,
      );
      io.checkChannel(identity.gid);
      const environment = await store.read(store.slot("environment"));
      const current = importServerSetupReview(environment);
      const auth = current.deployment.authentication.authentication;
      requireHost(
        auth.backend === "native" && (auth.passwordEnabled || auth.oidcEnabled),
      );
      await routes(current.deployment.ingress, origin, signal);
      const files = await store.snapshot(current);
      requireHost(
        files.environment === environment && files.lanConfig === null,
      );
      const worker = await io.baselineWorker(store, identity, files, signal);
      baseline ??= worker;
      requireHost(worker === baseline);
      await check();
      signal.throwIfAborted();
      return true;
    },
    async attest(challenge, backend, operation, probe) {
      host.activationStage?.("attest");
      const signal = globalThis.AbortSignal.any([terminal.signal, backend]);
      await check();
      const journal = await store.journal();
      requireHost(
        journal?.publicAddressReturn && journal.id === challenge.generation,
      );
      const { authentication, ingress } = importServerSetupReview(
        journal.after.environment,
      ).deployment;
      requireHost(
        challenge.origin === ingress.publicOrigin &&
          challenge.accessScope === ingress.accessScope,
      );
      const committed = journal.phase === "committed";
      if (!committed) {
        requireHost(
          selection?.origin === challenge.origin &&
            selection.generation === challenge.generation,
        );
        const before = importServerSetupReview(journal.before.environment)
          .deployment.ingress;
        host.activationStage?.("addresses");
        await routes(before, challenge.origin, signal);
      }
      if (operation === "collect") {
        requireHost(
          !previous || (committed && previous !== challenge.challengeSha256),
        );
        previous = challenge.challengeSha256;
        const { passwordEnabled, oidcEnabled } = authentication.authentication;
        host.activationStage?.("reader");
        reader = hostnameEvidenceReader(
          identity,
          check,
          io.endpoint,
          () => {
            host.activationStage?.("ready");
            signal.throwIfAborted();
            terminal.ready({
              committed,
              origin: challenge.origin,
              generation: challenge.generation,
              expiresAt: challenge.expiresAt,
              accessScope: challenge.accessScope,
              methods: [
                ...(passwordEnabled ? ["password"] : []),
                ...(oidcEnabled ? ["oidc"] : []),
              ],
            });
            host.activationStage?.(null);
          },
          host.activationStage,
        );
      }
      return reader(challenge, signal, operation, probe);
    },
  });
}
