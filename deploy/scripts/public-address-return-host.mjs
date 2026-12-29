import { lookup } from "node:dns/promises";
import { lstatSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { URL } from "node:url";
import { hostnameEvidenceEndpoint } from "../../packages/auth/dist/oidc-recovery-ipc.js";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { hostnameEvidenceReader } from "./public-address-return-evidence.mjs";
import { baselineWorker } from "./public-address-return-observer.mjs";

function requireHost(valid) {
  if (!valid) throw new Error("Unavailable hostname operation");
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
        await routes(before, challenge.origin, signal);
      }
      if (operation === "collect") {
        requireHost(
          !previous || (committed && previous !== challenge.challengeSha256),
        );
        previous = challenge.challengeSha256;
        const { passwordEnabled, oidcEnabled } = authentication.authentication;
        reader = hostnameEvidenceReader(identity, check, io.endpoint, () => {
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
        });
      }
      return reader(challenge, signal, operation, probe);
    },
  });
}
