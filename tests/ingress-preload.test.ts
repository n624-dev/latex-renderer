import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { lanConfiguration } from "../deploy/scripts/ingress-lan-configuration.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../deploy/scripts/updater-slots.mjs";
import {
  generateManagedIngressFiles,
  matchingIngressRecord,
} from "../packages/server-setup-core/src/ingress-management.mjs";
import { validateServerIngressReview } from "../packages/server-setup-core/src/ingress-review.mjs";
import { packagedServer } from "./fixtures/apt-server.js";
import { pendingReturn } from "./fixtures/installation-return.js";
import { client, custom, lan, online } from "./fixtures/online-ingress.js";
import { stageUpdaterSource } from "./fixtures/packaged-updater.js";
import { ingressTlsFixture } from "./fixtures/server-ingress.js";

// A committed LAN transaction still needs online health verification. Stopped
// recovery can prove both installed files without any network or TLS secrets.
function installation(tls?: ReturnType<typeof ingressTlsFixture>) {
  const { files, properties } = online(tls ? custom : lan);
  const ingress = validateServerIngressReview(tls ? custom : lan);
  const hash = createHash("sha256");
  if (tls) hash.update(tls.certificate).update("\0").update(tls.key);
  else {
    const config = JSON.stringify(lanConfiguration(ingress)) + "\n";
    files.set(client, config);
    hash.update(config);
  }
  const nginx = readFileSync(
    new URL(
      `./fixtures/ingress-v1.11.0-rc.2-${tls ? "custom" : "automatic"}.conf`,
      import.meta.url,
    ),
    "utf8",
  );
  const journal = {
    format: 1,
    kind: "ingress-reload",
    phase: "committed",
    rendererGid: 901,
    tlsSha256: hash.digest("hex"),
    previousGeneration: "a".repeat(64),
    ingress,
    before: { nginx, ingressManagement: matchingIngressRecord(ingress, nginx) },
    after: generateManagedIngressFiles(ingress),
  };
  return JSON.stringify({
    custom,
    files: Object.fromEntries(files),
    journal,
    properties: {
      ...properties,
      ActiveState: "inactive",
      SubState: "dead",
      MainPID: 0,
      ControlPID: 0,
    },
  });
}

it.skipIf(process.platform !== "linux")(
  "isolates each admitted ingress operation in the generated snapshot preload",
  async () => {
    const tls = ingressTlsFixture();
    try {
      const server = await packagedServer(tls.root);
      const source = join(tls.root, "source");
      const updater = join(tls.root, "updater");
      await stageUpdaterSource(source);
      const slots = new UpdaterSlots(updater);
      for (const identity of [
        { version: "1.12.99-rc.1", commit: "b".repeat(40) },
        { version: "1.13.0", commit: "a".repeat(40) },
      ]) {
        const envelope = await updaterEnvelope(source, identity);
        await slots.nominate(await slots.stage(source, envelope));
      }
      execFileSync(
        "/usr/bin/python3",
        ["-I", "-B", "-S", "tests/ingress-preload-fixtures.py"],
        {
          stdio: ["ignore", "inherit", "inherit"],
          timeout: 90_000,
          env: {
            ...process.env,
            FIXTURE_NODE: process.execPath,
            FIXTURE_APT_SERVER: server,
            FIXTURE_UPDATER: updater,
            FIXTURE_SETUP_JOURNAL: JSON.stringify(await pendingReturn()),
            FIXTURE_INSTALLATION: installation(),
            FIXTURE_CUSTOM_INSTALLATION: installation(tls),
            FIXTURE_TLS_DIRECTORY: tls.root,
          },
        },
      );
    } finally {
      tls.cleanup();
    }
  },
  100_000,
);
