import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { OidcClient } from "@latex-renderer/auth";
import { importServerSetupReview } from "../packages/server-setup-core/src/index.mjs";
import {
  rehearsalPair,
  requireHostnameAdmission,
} from "../deploy/scripts/public-address-return-host.mjs";
import { serverSetupEnvironmentFile } from "../deploy/scripts/server-setup-initial-host.mjs";
import { installationStore } from "../deploy/scripts/server-install-files.mjs";
import * as locks from "../deploy/scripts/mutation-lock.mjs";
import { provider } from "../deploy/ci/test-hosts/hostname-provider.mjs";
import {
  candidateRoutes,
  checkMembers,
  helperAccess,
  onlineAccess,
} from "../deploy/ci/test-hosts/ingress-access.mjs";
import {
  afterOnlineBoot,
  checkFixtureLedger,
  rehearsalJournal,
  withFixtureLock,
} from "../deploy/ci/test-hosts/ingress-fixture.mjs";
import {
  hostnamePair,
  dualEnvironment,
} from "../deploy/ci/test-hosts/hostname-fixture.mjs";
import { hostnameCandidate } from "../deploy/scripts/public-address-return.mjs";
import { prepareCiCertificate } from "../deploy/ci/standalone-https.mjs";
import { validateIngressReloadJournal } from "../deploy/scripts/ingress-reload.mjs";
import { standaloneEnvironment } from "../deploy/ci/standalone-fixture.mjs";

it("gives the hostname terminal only a managed private bridge and two covered names", () => {
  const original = standaloneEnvironment(readFileSync(".env.example", "utf8"));
  const bridge = "172.17.0.2 172.17.0.1";
  const { environment, pair } = hostnamePair(original, bridge);
  expect(pair.nginx).toContain("listen 172.17.0.2:8443 ssl");
  expect(pair.nginx).toContain("server_name before.renderer.test;");
  const destination = "https://after.renderer.test:8443";
  const validation = {
    validationOnly: true,
    repository: "n624-dev/latex-renderer",
  };
  for (const input of [environment, dualEnvironment(environment)]) {
    const { deployment } = importServerSetupReview(input);
    expect(rehearsalPair(validation, deployment, destination, bridge)).toBe(
      true,
    );
    expect(
      rehearsalPair(
        validation,
        hostnameCandidate(input, destination).deployment,
        "https://before.renderer.test:8443",
        bridge,
      ),
    ).toBe(true);
    for (const wrong of [
      {},
      { ...validation, validationOnly: "true" },
      { ...validation, validationOnly: false },
      { ...validation, repository: "other" },
    ])
      expect(rehearsalPair(wrong, deployment, destination, bridge)).toBe(false);
    expect(
      rehearsalPair(validation, deployment, destination + "0", bridge),
    ).toBe(false);
    expect(
      rehearsalPair(validation, deployment, destination, bridge + "0"),
    ).toBe(false);
  }
  const dual = dualEnvironment(environment);
  for (const other of [
    dual.replace("issuer.renderer.test", "external.invalid"),
    dual.replace("AUTH_PASSWORD_ENABLED=true", "AUTH_PASSWORD_ENABLED=false"),
  ])
    expect(
      rehearsalPair(
        validation,
        importServerSetupReview(other).deployment,
        destination,
        bridge,
      ),
    ).toBe(false);
  expect(
    hostnameCandidate(environment, destination).deployment.ingress,
  ).toEqual({
    format: 1,
    mode: "standalone",
    accessScope: "lan",
    tlsProvider: "custom",
    publicOrigin: destination,
    listenAddress: "172.17.0.2",
    allowedNetworks: ["172.17.0.2/32", "172.17.0.1/32"],
  });
  for (const bad of [
    "127.0.0.1 172.17.0.1",
    "172.17.0.2 172.17.0.2",
    bridge + " extra",
    "172.17.0.2 8.8.8.8",
  ])
    expect(() => hostnamePair(original, bad)).toThrow();
  for (const invalid of [
    environment,
    original.replace("ADMIN_API_ENABLED=true", "ADMIN_API_ENABLED=false"),
  ])
    expect(() => hostnamePair(invalid, bridge)).toThrow();
  const calls: string[][] = [];
  for (const aliases of [undefined, ["after.renderer.test"]])
    prepareCiCertificate(
      (_command, args) => calls.push(args),
      "before.renderer.test",
      "test-key",
      "test-cert",
      aliases,
    );
  expect(calls[0]).toContain("subjectAltName=DNS:before.renderer.test");
  expect(calls[1]).toContain(
    "subjectAltName=DNS:before.renderer.test,DNS:after.renderer.test",
  );
});

it("adds the issuer to the installed password round trip and preserves both methods on return", () => {
  const { environment } = hostnamePair(
    standaloneEnvironment(readFileSync(".env.example", "utf8")),
    "172.17.0.2 172.17.0.1",
  );
  const before = "https://before.renderer.test:8443";
  const after = "https://after.renderer.test:8443";
  const change = (contents: string, origin: string) =>
    serverSetupEnvironmentFile(
      "ingress",
      contents,
      hostnameCandidate(contents, origin),
      1001,
    );
  const restored = change(change(environment, after), before);
  const dual = dualEnvironment(restored);
  const changed = change(dual, after);
  for (const contents of [dual, changed, change(changed, before)]) {
    const { deployment } = importServerSetupReview(contents);
    expect(deployment.authentication.authentication).toMatchObject({
      backend: "native",
      passwordEnabled: true,
      oidcEnabled: true,
      oidc: {
        issuer: "https://issuer.renderer.test:9443",
        clientId: "hostname-review",
        allowedAlgorithms: ["ES256"],
      },
    });
    expect(deployment.ingress?.publicOrigin).toBe(
      contents === changed ? after : before,
    );
  }
});

it("refuses an ordinary checkout before any hostname write, even for the reserved pair", async () => {
  const { environment } = hostnamePair(
    standaloneEnvironment(readFileSync(".env.example", "utf8")),
    "172.17.0.2 172.17.0.1",
  );
  const store = installationStore(901);
  const read = vi.spyOn(store, "read");
  const write = vi
    .spyOn(store, "write")
    .mockRejectedValue(new Error("Unexpected write"));
  const dual = dualEnvironment(environment);
  for (const input of [
    environment,
    dual,
    dual.replace("AUTH_PASSWORD_ENABLED=true", "AUTH_PASSWORD_ENABLED=false"),
  ]) {
    read.mockResolvedValue(input);
    const rehearsal = vi.fn();
    for (const command of [
      {
        operation: "publish",
        publicOrigin: "https://after.renderer.test:8443",
      },
      { operation: "consume" },
    ] as const)
      await expect(
        requireHostnameAdmission(store, process.cwd(), command, rehearsal),
      ).rejects.toMatchObject({ code: "HOSTNAME_METHODS_UNPROVEN" });
    expect(rehearsal).not.toHaveBeenCalled();
  }
  expect(write).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledTimes(6);
});

it("binds one-use issuer tickets and signed ID tokens to the real OIDC client flow", async () => {
  const secret = "disposable-client-credential";
  const issuer = "https://issuer.renderer.test:9443";
  const fixture = provider(secret);
  const fetchImpl: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === issuer + "/.well-known/openid-configuration")
      return Promise.resolve(Response.json(fixture.metadata));
    if (url === issuer + "/keys")
      return Promise.resolve(Response.json({ keys: fixture.keys }));
    if (url !== issuer + "/token" || !(init?.body instanceof URLSearchParams))
      throw new Error("Unexpected request");
    const authorization = new Headers(init.headers).get("authorization");
    const result = fixture.exchange(init.body, authorization);
    expect(() => fixture.exchange(init.body, authorization)).toThrow();
    return Promise.resolve(Response.json(result));
  };
  for (const [index, ticket] of fixture.tickets.entries()) {
    const publicOrigin =
      index === 3
        ? "https://before.renderer.test:8443"
        : "https://after.renderer.test:8443";
    const client = new OidcClient({
      issuer,
      clientId: "hostname-review",
      clientSecret: secret,
      publicOrigin,
      fetchImpl,
      algorithms: ["ES256"],
    });
    const { authorizationUrl, state } = await client.begin();
    const request = new URL(authorizationUrl);
    const fields = request.searchParams;
    const wrong = new URLSearchParams(fields);
    wrong.set("redirect_uri", publicOrigin + "/wrong");
    expect(() => fixture.authorize(wrong, "Bearer " + ticket)).toThrow();
    expect(() => fixture.authorize(fields, "Bearer invalid")).toThrow();
    const redirect = new URL(fixture.authorize(fields, "Bearer " + ticket));
    expect(redirect.origin + redirect.pathname).toBe(
      publicOrigin + "/auth/oidc/callback",
    );
    expect(redirect.searchParams.get("state")).toBe(state);
    const login = await client.callback({
      state,
      stateCookie: state,
      code: redirect.searchParams.get("code") ?? "",
    });
    expect(login.identity.subject).toBe(index === 0 ? "other" : "primary");
    expect(() => fixture.authorize(fields, "Bearer " + ticket)).toThrow();
  }
  expect(fixture.complete()).toBe(true);
});

it("seeds a recognized historical pair without including fixture secrets", () => {
  const original = standaloneEnvironment(readFileSync(".env.example", "utf8"));
  const { journal, environment } = rehearsalJournal(
    original,
    901,
    "fixture-certificate",
    "fixture-key",
  );
  expect(validateIngressReloadJournal(journal)).toEqual(journal);
  expect(journal.phase).toBe("committed");
  expect(journal.before.nginx).not.toBe(journal.after.nginx);
  expect(journal.after.nginx).toContain("127.0.0.1:8443");
  expect(environment).toContain(
    "PUBLIC_ORIGIN=https://latex-renderer-ci.test:8443",
  );
  expect(JSON.stringify(journal)).not.toMatch(
    /fixture-certificate|fixture-key|BEGIN |DATABASE_PATH/,
  );
  expect(() =>
    rehearsalJournal(environment, 901, "certificate", "key"),
  ).toThrow();
});

it("requires exact two-way service membership and readable cross-user procfs", () => {
  const group = "/system.slice/latex-renderer-ingress.service";
  const files = new Map([
    ["/sys/fs/cgroup" + group + "/cgroup.procs", "42\n41\n"],
    ["/proc/41/cgroup", "0::" + group + "\n"],
    ["/proc/42/cgroup", "0::" + group + "\n"],
  ]);
  const directory = {
    dev: 1n,
    ino: 2n,
    uid: 0n,
    mode: 0o755n,
    isDirectory: () => true,
  };
  const inspect = () => {
    checkMembers(
      {
        lstatSync: () => directory,
        readFileSync: (path: string) => {
          if (!files.has(path)) throw new Error("unreadable");
          return files.get(path);
        },
      },
      41,
      42,
    );
  };
  expect(inspect).not.toThrow();
  directory.mode = 0o775n;
  expect(inspect).toThrow();
  directory.mode = 0o755n;
  for (const [path, contents] of [...files]) {
    files.delete(path);
    expect(inspect).toThrow();
    files.set(path, contents + "43\n");
    expect(inspect).toThrow();
    files.set(path, contents);
  }
  files.set("/proc/42/cgroup", "0::/other.service\n");
  expect(inspect).toThrow();
});

it("resumes all maintenance before recording the applied release and checking its ledger", () => {
  const source = readFileSync("deploy/ci/test-hosts/transition.mjs", "utf8");
  const applied = source.slice(
    source.indexOf('await stage("candidate-smoke")'),
    source.indexOf('await stage("ingress-fixture")'),
  );
  expect(applied).toMatch(
    /\n {2}maintenance\.resume\(\);\s*if \(configRecovery\) await stage\("config-applied"\);\s*await evidence\(target, "applied"[\s\S]*await maintenance\.pause\(\);/,
  );
  expect(applied).not.toContain("maintenance.resume([timer])");
});

it("checks both ranked releases against the private postflight ledger", async () => {
  const root = "/opt/latex-renderer/releases/";
  const current = { id: "v7.8.9-rc.4-abcdef123456", verifiedAt: 2 };
  const prior = { id: "v1.7.4-9cffd2e562f5", verifiedAt: 1 };
  const ledger = {
    format: 1,
    previous: prior.id,
    successful: [current, prior],
    deleting: [],
  };
  const read = vi.fn().mockResolvedValue(JSON.stringify(ledger));
  const link = vi.fn().mockResolvedValue(root + current.id);
  const stage = vi.fn().mockResolvedValue(undefined);
  const check = () =>
    checkFixtureLedger({ read }, root + prior.id, stage, link);
  await check();
  expect(read).toHaveBeenCalledWith({
    path: "/opt/latex-renderer/update-staging/release-retention.json",
    mode: 0o600,
    gid: 0,
    maximum: 65536,
  });
  expect(link).toHaveBeenCalledWith("/opt/latex-renderer/current");
  for (const [detail, bytes] of [
    ["read", null],
    ["format", "{"],
    [
      "deleting",
      JSON.stringify({
        ...ledger,
        deleting: [{ id: "old", trash: ".trash-old-" + "a".repeat(36) }],
      }),
    ],
    ["previous", JSON.stringify({ ...ledger, previous: current.id })],
    ["rank", JSON.stringify({ ...ledger, successful: [current] })],
  ] as const) {
    read.mockResolvedValueOnce(bytes);
    await expect(check()).rejects.toThrow();
    expect(stage).toHaveBeenLastCalledWith("ingress-ledger-" + detail);
  }
  link.mockRejectedValueOnce(new Error("missing"));
  await expect(check()).rejects.toThrow();
  expect(stage).toHaveBeenLastCalledWith("ingress-ledger-link");
  link.mockResolvedValueOnce(root + prior.id);
  await expect(check()).rejects.toThrow();
  expect(stage).toHaveBeenLastCalledWith("ingress-ledger-current");
});

it("waits only for fixture lock acquisition and never replays a failed mutation", async () => {
  const busy = Object.assign(new Error("busy"), { code: "MUTATION_LOCK_BUSY" });
  const stage = vi.fn().mockResolvedValue(undefined);
  const release = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const lock = { fd: 42, release };
  const acquire = vi
    .spyOn(locks, "acquireMutationLock")
    .mockResolvedValue(lock);
  const action = vi.fn().mockRejectedValue(busy);
  try {
    acquire.mockRejectedValueOnce(busy);
    await expect(withFixtureLock(stage, action)).rejects.toBe(busy);
    expect(acquire.mock.calls).toEqual([[{ waitSeconds: 5 }]]);
    expect(stage.mock.calls).toEqual([["ingress-lock"]]);
    expect(action).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    stage.mockClear();
    acquire.mockClear();
    await expect(withFixtureLock(stage, action)).rejects.toBe(busy);
    expect(acquire.mock.calls).toEqual([[{ waitSeconds: 5 }]]);
    expect(stage.mock.calls).toEqual([["ingress-lock"], ["ingress-preflight"]]);
    expect(action.mock.calls).toEqual([[lock]]);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    acquire.mockRestore();
  }
});

it("keeps fixture execution out of source checkouts and release dispatch", async () => {
  await expect(helperAccess()).rejects.toThrow();
  await expect(candidateRoutes()).rejects.toThrow();
  await expect(afterOnlineBoot()).rejects.toThrow(
    /^Restricted online rehearsal failed at ingress-fixture$/,
  );
  const denied = onlineAccess();
  await expect(denied).rejects.toThrow(/^Restricted ingress access failed$/);
  await expect(denied).rejects.toMatchObject({ stage: "guest" });
  const workflow = (name: string) =>
    readFileSync(".github/workflows/" + name + ".yml", "utf8");
  expect(workflow("server-release")).not.toContain("ingress_rehearsal");
  for (const name of ["server-update-validation", "installed-transition"])
    expect(workflow(name).match(/^ {6}ingress_\w+:$/gm)).toEqual([
      "      ingress_rehearsal:",
    ]);
  expect(workflow("installed-transition")).toContain(
    "INGRESS_REHEARSAL: ${{ inputs.ingress_rehearsal }}",
  );
  const installed = workflow("installed-transition");
  expect(installed).toContain(
    "fromJSON(inputs.ingress_rehearsal && '[false,true]' || '[false]')",
  );
  expect(installed).toContain(
    "HOSTNAME_ACCEPTANCE: ${{ matrix.hostname || false }}",
  );
  expect(installed).toContain("matrix.hostname && '-hostname' || ''");
  for (const hostname of ["true", "false"])
    expect(
      installed.split(`"baseline":"latest","hostname":${hostname}`),
    ).toHaveLength(3);
  expect(installed).not.toMatch(/: write|continue-on-error/);
  expect(workflow("installed-transition")).toMatch(
    /ingress_rehearsal:\s+type: boolean\s+default: false/,
  );
  expect(workflow("server-update-validation")).toContain(
    "inputs.ingress_rehearsal && inputs.baseline == 'transition'",
  );
});

it("requires expiry on branch rehearsal and keeps ordinary restore when false", () => {
  const driver = (
    workflow: string,
    rehearsal = "true",
    refuse = false,
    image = "ubuntu",
    online = "pass",
  ) =>
    spawnSync(
      "bash",
      [
        "-euc",
        `
      name=fixture mode=compact label=$4 CI_ARCHITECTURE=amd64 RUNNER_TEMP=unused
      TRANSITION_BASELINE=earliest HOSTNAME_ACCEPTANCE=false online=$5
      RELEASE_TAG=v1 SOURCE_COMMIT=fake fixture_dir=. INGRESS_REHEARSAL=$2
      GITHUB_WORKFLOW_REF=$1 GITHUB_REF=refs/heads/branch
      wait_for_boot() { echo boot; }
      guest() { if [[ $1 == dpkg ]]; then echo amd64; fi; }
      restart_host() { echo restart; }
      copy_evidence() { :; }
      jq() { echo "$*"; }
      run_docker() {
        if [[ $* == *TRANSITION_PHASE=* ]]; then
          [[ $* == *"INGRESS_REHEARSAL=$INGRESS_REHEARSAL"* ]] || return 2
        fi
        if [[ $* == *afterOnlineBoot* ]]; then
          [[ $stage == ingress-online && $1 == 360s && $* == *"HOSTNAME_ACCEPTANCE=false"* ]] || return 2
          echo online
          [[ $online != fail ]] || return 75
        elif [[ $* == *--workdir* ]]; then
          echo "$stage"
          if [[ $stage == apply && $online == exhausted ]]; then SECONDS=$((SECONDS + limit)); fi
        elif [[ $* == *"ingress_evidence.py expired" ]]; then echo expired; return "$failure"
        fi
      }
      failure=$3
      source deploy/ci/test-hosts/transition-container.sh
    `,
        "fixture",
        workflow,
        rehearsal,
        refuse ? "1" : "0",
        image,
        online,
      ],
      { encoding: "utf8", timeout: 5000 },
    );
  const branch =
    "repo/.github/workflows/server-update-validation.yml@refs/heads/branch";
  const success = driver(branch);
  expect(success.status, success.stderr).toBe(0);
  expect(success.stdout.split("\n").slice(0, 6)).toEqual([
    "provision",
    "pause",
    "restart",
    "apply",
    "restart",
    "expired",
  ]);
  expect(success.stdout).toContain("ingress-evidence.jq");
  expect(success.stdout).not.toContain("recovered");
  const first = driver(branch, "true", false, "debian");
  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toContain("apply\nrestart\nonline\nrestart\nexpired\n");
  expect(first.stdout).toContain("ingress-evidence.jq");
  expect(first.stdout).not.toMatch(/recovered|font-guest/);
  for (const fault of ["fail", "exhausted"]) {
    const failed = driver(branch, "true", false, "debian", fault);
    expect(failed.status).toBe(fault === "fail" ? 75 : 1);
    expect(failed.stdout).not.toMatch(/expired|evidence.jq/);
  }
  const expiryFailure = driver(branch, "true", true, "debian");
  expect(expiryFailure.status).toBe(1);
  expect(expiryFailure.stdout).not.toContain("evidence.jq");
  for (const workflow of [branch, "release"]) {
    const ordinary = driver(workflow, "false");
    expect(ordinary.status, ordinary.stderr).toBe(0);
    expect(ordinary.stdout).toContain("recovered\n");
    expect(ordinary.stdout).toContain("transition-evidence.jq");
    expect(ordinary.stdout).not.toMatch(/expired|ingress-evidence/);
  }
  for (const result of [
    driver("release"),
    driver(branch, "true", true),
    driver(branch, "invalid"),
  ]) {
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("evidence.jq");
  }
});

it.skipIf(!process.env.CI || process.platform !== "linux")(
  "checks the disposable host evidence contracts without starting a guest",
  () => {
    for (const pattern of [
      "test_ingress_evidence.py",
      "test_https_recovery_watch.py",
      "test_transition.py",
      "test_hostname_acceptance.py",
    ]) {
      const result = spawnSync(
        "python3",
        [
          "-I",
          "-B",
          "-S",
          "-m",
          "unittest",
          "discover",
          "-s",
          "deploy/ci/test-hosts",
          "-p",
          pattern,
        ],
        {
          encoding: "utf8",
          timeout: 10000,
          env: { ...process.env, TMPDIR: process.env.RUNNER_TEMP ?? tmpdir() },
        },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toMatch(/Ran [1-9]\d* tests? in /);
    }
  },
);
