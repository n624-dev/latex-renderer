import { assertImageManagerCommands } from "../deploy/ci/credential-startup-regression.mjs";
import { ownerUpdates } from "../deploy/ci/current-stable.mjs";
import { stageLegacyUnitPolicy } from "../deploy/scripts/host-mutation-policy.mjs";
import { managedCandidate } from "./fixtures/managed-version.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import {
  chown,
  copyFile,
  lstat,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import {
  copyAsCaller,
  fixtureGuardSource,
  installedController,
  pinnedReleaseFixture,
  requireAppliedOperation,
  runUpdatePreflight,
  stageCandidateArchive,
  verifyControllerIdentity,
  verifySelectedUpdater,
} from "../deploy/ci/installed-update-apply.mjs";
import {
  fixtureFetch,
  validationVerifierArgs,
} from "../deploy/ci/update-fixture-transport.mjs";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, chown: vi.fn(actual.chown) };
});

const roots: string[] = [];
const release = {
  version: managedCandidate,
  tag: `v${managedCandidate}`,
  commit: "a".repeat(40),
};
async function temporaryDirectory() {
  const root = await mkdtemp(join(tmpdir(), "ci-apply-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

it("passes system CA trust and the pinned transport to the historical helper", async () => {
  const source = await readFile(
    new URL("../deploy/ci/installed-update-apply.mjs", import.meta.url),
    "utf8",
  );
  expect(source).toContain('[controller, "run-.service"].map(');
  expect(source).toMatch(
    /Environment=NODE_OPTIONS=--import=\$\{preload\}[^\n]*\n\s*\(historicalHop \? "Environment=NODE_USE_SYSTEM_CA=1\\n" : ""\)/,
  );
  const driver = await readFile(
    new URL("../deploy/ci/update-e2e.mjs", import.meta.url),
    "utf8",
  );
  expect(driver).toMatch(
    /historicalHop:\s*legacyController\s*\|\|\s*source === intermediate\?\.source\s*\|\|\s*source === policyHop\?\.source,/,
  );
});

it.each(["failed", "succeeded"])(
  "requires the installed controller's persisted apply to finish as %s",
  async (result) => {
    const root = await temporaryDirectory();
    const socketPath = relative(process.cwd(), join(root, "controller.sock"));
    const tokenPath = join(root, "token");
    const token = "secret".repeat(8);
    const id = "updop_source_floor";
    const journal = join(root, `${id}.json`);
    const error = `${release.tag} requires at least v1.7.3`;
    const operation = { id, type: "apply", requestedVersion: release.version };
    const finished = {
      ...operation,
      status: result,
      finishedAt: new Date().toISOString(),
      error: result === "failed" ? error : null,
    };
    await writeFile(tokenPath, token);
    const requests: unknown[] = [];
    let commitChecks = 0;
    const controller = createServer((req, res) => {
      req.setEncoding("utf8");
      let body = "";
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.once("end", () => {
        requests.push([req.method, req.url, req.headers.authorization, body]);
        if (req.method === "POST" && req.url === "/v1/apply") {
          writeFileSync(
            journal,
            JSON.stringify({ ...operation, status: "running" }),
          );
          res.writeHead(202).end(JSON.stringify({ id, status: "running" }));
          return;
        }
        if (req.method === "GET" && req.url === "/v1/state") {
          res.end(
            JSON.stringify({
              activeOperationId: commitChecks++ === 0 ? id : null,
              lastError: null,
            }),
          );
          return;
        }
        res.writeHead(404).end("{}");
      });
    });
    await once(controller.listen(socketPath), "listening");
    try {
      const call = await installedController({ socketPath, tokenPath });
      const wait = vi.fn(async () =>
        writeFile(journal, JSON.stringify(finished)),
      );
      const applied = requireAppliedOperation({
        call,
        release,
        operationsRoot: root,
        wait,
        receiptTransitionFrom: "1.7.3",
      });
      if (result === "failed") {
        await expect(applied).rejects.toThrow(error);
        await expect(applied).rejects.toThrow(
          /second hop requires the v1\.7\.3 transition Updater.*minimumApplicationVersion/,
        );
        expect(commitChecks).toBe(0);
      } else {
        await expect(applied).resolves.toMatchObject({
          operation: finished,
          state: { activeOperationId: null, lastError: null },
        });
        expect(commitChecks).toBe(2);
      }
      expect(requests[0]).toEqual([
        "POST",
        "/v1/apply",
        `Bearer ${token}`,
        JSON.stringify({ version: release.version }),
      ]);
      expect(wait).toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) =>
        controller.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

it("uses Stable's guarded Updater for the second hop without another bootstrap", async () => {
  const inOrder = async (file: string, steps: string[]) => {
    const source = await readFile(`deploy/ci/${file}.mjs`, "utf8");
    let previous = -1;
    for (const step of steps) {
      const index = source.indexOf(step, previous + 1);
      expect(index, step).toBeGreaterThan(previous);
      previous = index;
    }
  };
  await inOrder("update-e2e", [
    "if (seed) {",
    "await applyWithInstalledController(",
    "from: { ...seed, tag: seedTag }",
    "tag: baselineTag",
    "if (!currentStable) await activateUpdater()",
    "if (currentStable) {",
    "return updateFromCurrentStable(",
  ]);
  await inOrder("installed-update-apply", [
    "const expectedUpdater = firstManaged ? release : from",
    "const legacyVerifier = !managedRelease(expectedUpdater.version)",
    "await withReleaseFixture(",
    "await requireAppliedOperation(",
    "adminApply,",
  ]);
  await inOrder("current-stable", [
    "await verifyManagedHost(slots, baseline)",
    "await applyWithInstalledController(",
    "from: baseline",
    "release: target",
    "adminApply: admin.apply",
    "latex-renderer-updater-activate.service",
    "await verifyManagedHost(slots, target)",
    "assert.deepEqual(after.policy, before.policy)",
    "await verifyUpdateRecoveryPoint(",
    "standaloneSmokeArgs",
    '"--failed"',
  ]);
});

it("requests the exact candidate through the Stable owner's admin API and waits for its durable Apply", async () => {
  const root = await temporaryDirectory();
  const passwordFile = join(root, "password");
  await writeFile(passwordFile, "fixture-password");
  const session = {
    authenticated: true,
    authMode: "password",
    csrfToken: "token",
    user: { id: "owner", role: "owner" },
  };
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    "__Host-latex_renderer_session=owner; Secure; HttpOnly; SameSite=Lax; Path=/",
  );
  headers.append(
    "Set-Cookie",
    "__Host-latex_renderer_csrf=token; Secure; Path=/",
  );
  const operation = {
    id: "updop_admin",
    type: "apply",
    requestedVersion: release.version,
    status: "succeeded",
    finishedAt: new Date(0).toISOString(),
    error: null,
  };
  const policy = { channel: "stable", mode: "automatic" };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(session, { headers }))
    .mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json(policy))
    .mockResolvedValueOnce(Response.json({ id: operation.id }, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({ id: operation.id }, { status: 200 }),
    );
  const admin = await ownerUpdates(
    {
      passwordFile,
      fixture: {
        owner: session.user,
        credential: { login_name: "release-e2e" },
      },
    },
    request,
  );
  await admin.setPolicy(policy);
  await writeFile(
    join(root, operation.id + ".json"),
    JSON.stringify(operation),
  );
  const call = vi.fn(() =>
    Promise.resolve({ lastError: null, activeOperationId: null }),
  );
  const result = await requireAppliedOperation({
    call,
    release,
    operationsRoot: root,
    adminApply: admin.apply,
  });
  expect(result.operation).toEqual(operation);
  expect(call.mock.calls).toEqual([["/v1/state"]]);
  const origin = "https://latex-renderer-ci.test";
  for (const [index, action, payload] of [
    [3, "policy", policy],
    [4, "apply", { version: release.version }],
  ] as const)
    expect(request).toHaveBeenNthCalledWith(
      index,
      `${origin}/admin/api/v1/updates/${action}`,
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: {
          Origin: origin,
          Cookie:
            "__Host-latex_renderer_session=owner; __Host-latex_renderer_csrf=token",
          "X-CSRF-Token": "token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...payload,
          reason: "Validate update from current Stable",
        }),
      }),
    );
  await expect(admin.apply(release.version)).rejects.toThrow(/HTTP 200/);
});

it("assigns the caller's ownership to the staged archive and attestation copies", async () => {
  const root = await temporaryDirectory();
  const input = join(root, "input");
  const proof = join(root, "proof");
  const bundle = join(root, "candidate-attestation.jsonl");
  await writeFile(input, "archive");
  await writeFile(proof, "{}");
  const uid = process.getuid?.(),
    gid = process.getgid?.();
  vi.mocked(chown).mockClear();
  const archive = await stageCandidateArchive(root, input, release.tag);
  await copyAsCaller(proof, bundle);
  expect(vi.mocked(chown).mock.calls).toEqual([
    [archive, uid, gid],
    [bundle, uid, gid],
  ]);
  for (const path of [archive, bundle])
    expect(await lstat(path)).toMatchObject({ uid, gid });
  expect(await readFile(bundle, "utf8")).toBe("{}");
});

it("serves only the pinned release metadata, artifact bytes, and Sigstore bundles", async () => {
  const root = await temporaryDirectory();
  const artifact = join(root, "artifact.tar.gz");
  const attestationBundle = join(root, "attestation.jsonl");
  const bytes = Buffer.from([0, 1, 13, 128, 255]);
  const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const bundle = {
    mediaType: "application/vnd.dev.sigstore.bundle+json;version=0.3",
    verificationMaterial: {},
  };
  await writeFile(artifact, bytes);
  await writeFile(attestationBundle, JSON.stringify(bundle));
  const staged = await stageCandidateArchive(root, artifact, release.tag);
  expect(staged).toBe(
    join(root, `latex-renderer-server-${release.version}-managed.tar.gz`),
  );
  expect(await readFile(staged)).toEqual(bytes);
  const pin = { ...release, artifact: staged, digest, attestationBundle };
  const fixture = await pinnedReleaseFixture(pin);
  expect(fixture.name).toBe(
    `latex-renderer-server-${release.version}-managed.tar.gz`,
  );
  const upstream = vi.fn(() =>
    Promise.resolve(new Response(null, { status: 404 })),
  );
  const fetch = fixtureFetch(fixture, staged, upstream);
  const repo = "https://api.github.com/repos/n624-dev/latex-renderer";
  expect(
    await (await fetch(`${repo}/releases/tags/${release.tag}`)).json(),
  ).toMatchObject({
    tag_name: release.tag,
    immutable: true,
    draft: false,
    prerelease: true,
    assets: [
      { digest, size: bytes.length, browser_download_url: fixture.assetUrl },
    ],
  });
  expect(
    await (await fetch(`${repo}/git/ref/tags/${release.tag}`)).json(),
  ).toEqual({
    object: { type: "commit", sha: release.commit },
  });
  expect(
    await (
      await fetch(`${repo}/attestations/${encodeURIComponent(digest)}`)
    ).json(),
  ).toEqual({
    attestations: [{ bundle }],
  });
  expect(
    Buffer.from(await (await fetch(fixture.assetUrl)).arrayBuffer()),
  ).toEqual(bytes);
  expect(upstream).not.toHaveBeenCalled();
  expect((await fetch(`${repo}/releases/tags/v9.0.0`)).status).toBe(404);
  await expect(
    pinnedReleaseFixture({ ...pin, digest: `sha256:${"0".repeat(64)}` }),
  ).rejects.toThrow("differs from CI pin");

  const validation = await pinnedReleaseFixture({
    ...pin,
    sourceRef: "refs/heads/update-test",
  });
  const stage = `/var/lib/latex-renderer/update-manager/staging/${release.tag}-123456`;
  const args = [...fixture.releaseArgs];
  args[2] = `${stage}/${fixture.name}`;
  args[4] = `${stage}/release-attestations.jsonl`;
  expect(validationVerifierArgs("/proc/self/fd/3", args, fixture)).toBe(args);
  const bootstrap =
    "/opt/latex-renderer/updater/stage-99c91b5d-d7fd-493a-81c5-9471496d4530";
  const bootstrapArgs = [...args];
  bootstrapArgs[2] = bootstrap + "/" + fixture.name;
  bootstrapArgs[4] = bootstrap + "/attestation.jsonl";
  expect(
    validationVerifierArgs("/proc/self/fd/3", bootstrapArgs, validation),
  ).toContain("refs/heads/update-test");
  const adapted = validationVerifierArgs("/proc/self/fd/3", args, validation);
  expect(validationVerifierArgs("/proc/self/fd/4", args, validation)).toEqual(
    adapted,
  );
  for (const other of ["/proc/self/fd/5", "/usr/local/bin/gh", "/usr/bin/gh"])
    expect(validationVerifierArgs(other, args, validation)).toBe(args);
  const predecessor = { ...validation, legacyVerifier: true };
  expect(
    validationVerifierArgs("/usr/local/bin/gh", args, predecessor),
  ).toEqual(adapted);
  expect(validationVerifierArgs("/proc/self/fd/3", args, predecessor)).toBe(
    args,
  );
  expect(adapted).toContain("refs/heads/update-test");
  expect(adapted).toContain(
    "n624-dev/latex-renderer/.github/workflows/server-update-validation.yml",
  );
  expect(adapted).toContain("--deny-self-hosted-runners");
  expect(adapted).toContain(release.commit);
  const otherCommit = args.map((value) =>
    value === release.commit ? "0".repeat(40) : value,
  );
  expect(
    validationVerifierArgs("/proc/self/fd/3", otherCommit, validation),
  ).toBe(otherCommit);
});

it("rejects the previous Updater even when the expected application is installed", () => {
  const slot = "b".repeat(64);
  const state = {
    installed: {
      version: release.version,
      releaseId: `${release.tag}-${release.commit.slice(0, 12)}`,
    },
    updater: {
      status: "ready",
      selectedSlotId: slot,
      running: {
        slotId: slot,
        version: release.version,
        commit: release.commit,
      },
    },
  };
  expect(() => verifyControllerIdentity(state, release, slot)).not.toThrow();
  state.updater.running.version = "1.7.3";
  expect(() => verifyControllerIdentity(state, release, slot)).toThrow();
});

it("checks the signed v1.3.4 slot and uses its installed controller for the next hop", async () => {
  const historical = {
    version: "1.3.4",
    tag: "v1.3.4",
    commit: "a".repeat(40),
  };
  const current = "d".repeat(64);
  const updater = { envelope: { ...historical } };
  const slots = {
    state: () => Promise.resolve({ current, pending: null }),
    verify: vi.fn(() => Promise.resolve(updater)),
  };
  await expect(verifySelectedUpdater(slots, historical)).resolves.toMatchObject(
    { updater },
  );
  expect(slots.verify).toHaveBeenCalledWith(current);
  updater.envelope.version = "1.3.3";
  await expect(verifySelectedUpdater(slots, historical)).rejects.toThrow();
  updater.envelope.version = historical.version;
  updater.envelope.commit = "b".repeat(40);
  await expect(verifySelectedUpdater(slots, historical)).rejects.toThrow();

  const driver = await readFile("deploy/ci/update-e2e.mjs", "utf8");
  expect(driver).toMatch(
    /await verifySelectedUpdater\(slots, historical\)[\s\S]*previousRelease = historical/,
  );
  expect(driver).toMatch(
    /const applyInstalled = \(\) =>\s*applyWithInstalledController\([\s\S]*else if \(legacy\) \{\s*await applyInstalled\(\)/,
  );
});

it.skipIf(process.platform !== "linux")(
  "serves the pinned fixture in the clean guard environment for each installed entry",
  async () => {
    const root = await temporaryDirectory();
    const preload = join(root, "transport.mjs");
    await copyFile("deploy/ci/update-fixture-transport.mjs", preload);
    const artifact = join(root, "artifact.tar.gz");
    const attestationBundle = join(root, "proof");
    await writeFile(artifact, "verified fixture");
    await writeFile(attestationBundle, "{}");
    const fixture = await pinnedReleaseFixture({
      ...release,
      artifact,
      attestationBundle,
      sourceRef: "refs/heads/test",
    });
    await writeFile(join(root, "release.json"), JSON.stringify(fixture));
    const guard = fixtureGuardSource(
      resolve("deploy/scripts/privileged-runtime.py"),
      preload,
    );
    const probe = guard.replace(
      "guard.cli(sys.argv[1:])",
      `
import subprocess
path = guard.__file__
st = guard.os.stat(path)
guard.module_manifest = lambda _: [[path, guard.hashlib.sha256(open(path,"rb").read()).hexdigest(), str(st.st_dev), str(st.st_ino)]]
env = guard.service_environment()
assert 'NODE_OPTIONS' not in env
with guard.snapshot_option([], environment=env) as options:
    subprocess.run([sys.argv[1], *options, "--input-type=module", "-e", *sys.argv[2:]], env=env, check=True)
`,
    );
    const slot = "/usr/local/libexec/latex-renderer-updater-slot-entry.mjs";
    for (const args of [
      [slot, "controller"],
      [slot, "helper"],
      [
        "/usr/lib/n624-latex/server/deploy/scripts/upgrade-updater.mjs",
        "upgrade",
        release.version,
      ],
    ]) {
      const result = execFileSync(
        "/usr/bin/python3",
        [
          "-I",
          "-B",
          "-S",
          "-c",
          probe,
          process.execPath,
          `console.log(await (await fetch(${JSON.stringify(fixture.assetUrl)})).text())`,
          ...args,
        ],
        {
          encoding: "utf8",
          env: { ...process.env, NODE_OPTIONS: "--invalid" },
        },
      );
      expect(result.trim()).toEqual("verified fixture");
    }
  },
);

it.each(["started", "available"])(
  "requires the automatic policy to start the Latest release (%s)",
  async (status) => {
    const root = await temporaryDirectory();
    const operation = {
      id: "updop_auto",
      type: "automatic-apply",
      requestedVersion: release.version,
      status: "succeeded",
      error: null,
      finishedAt: new Date(0).toISOString(),
    };
    await writeFile(join(root, "updop_auto.json"), JSON.stringify(operation));
    const paths: string[] = [];
    const call = (path: string) => {
      paths.push(path);
      return Promise.resolve(
        path === "/v1/refresh"
          ? { status, release, operation }
          : { lastError: null, activeOperationId: null },
      );
    };
    const applied = requireAppliedOperation({
      call,
      release,
      operationsRoot: root,
      automatic: true,
    });
    if (status === "started") {
      expect((await applied).operation).toEqual(operation);
      expect(paths).toEqual(["/v1/policy", "/v1/refresh", "/v1/state"]);
    } else await expect(applied).rejects.toThrow();
  },
);

it("captures preflight stderr and never retries a controller timeout into success", async () => {
  const stderr =
    "Update preflight unavailable. Host operation in progress. Retry sudo /usr/bin/n624-latex server update-preflight.";
  const busy = Object.assign(new Error("busy"), { status: 75, stderr });
  const wait = vi.fn(() => Promise.resolve());
  const run = vi.fn().mockImplementationOnce(() => {
    throw busy;
  });
  await runUpdatePreflight(run, wait);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[0]).toEqual(run.mock.calls[1]);
  expect(run.mock.calls[0]).toEqual([
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      "-S",
      "/usr/lib/n624-latex/server/deploy/scripts/privileged-runtime.py",
      "update-preflight",
    ],
    { encoding: "utf8", stdio: ["ignore", "inherit", "pipe"] },
  ]);
  expect(wait).toHaveBeenCalledWith(5000);
  const timeout = Object.assign(new Error("timeout"), {
    status: 75,
    stderr: stderr.replace(
      "Host operation in progress.",
      "Controller state request timed out.",
    ),
  });
  run
    .mockClear()
    .mockImplementationOnce(() => {
      throw timeout;
    })
    .mockReturnValue("success");
  await expect(runUpdatePreflight(run, wait)).rejects.toBe(timeout);
  expect(run).toHaveBeenCalledOnce();
  for (const status of [1, 64, 77, null, 75]) {
    const failure = Object.assign(new Error("preflight"), { status, stderr });
    run.mockClear().mockImplementation(() => {
      throw failure;
    });
    wait.mockClear();
    await expect(runUpdatePreflight(run, wait)).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(status === 75 ? 25 : 1);
    expect(wait).toHaveBeenCalledTimes(status === 75 ? 24 : 0);
  }
});

it("checks the effective Image Manager start and readiness commands for each installation", async () => {
  const service = "latex-renderer-image-manager.service";
  let policy = "";
  await stageLegacyUnitPolicy((name: string, content: string) => {
    if (name === service + ".d/zz-host-policy.conf") policy = content;
  });
  const base = await readFile("deploy/systemd/" + service, "utf8");
  for (const retained of [true, false]) {
    const show = (key: string) => {
      const lines = (retained ? policy : base).split("\n");
      const cmd = lines
        .find((line) => line.startsWith(key + "=") && line !== key + "=")
        ?.slice(key.length + 1);
      if (!cmd) throw new Error("Missing unit command " + key);
      return `{ path=${cmd.split(" ")[0]} ; argv[]=${cmd} ; ignore_errors=no ; status=0/0 }`;
    };
    const effective = {
      ExecStart: show("ExecStart"),
      ExecStartPost: show("ExecStartPost"),
    };
    assertImageManagerCommands(effective, retained);
    expect(() => assertImageManagerCommands(effective, !retained)).toThrow();
    for (const changed of [
      effective.ExecStartPost.replace(
        "wait-image-manager-http",
        "start-image-manager",
      ),
      effective.ExecStartPost.replace("ignore_errors=no", "ignore_errors=yes"),
      effective.ExecStartPost.replace("path=/", "path=/other/"),
      effective.ExecStartPost.replace(retained ? "-I -B -S " : "/bin/sh ", ""),
    ]) {
      expect(() =>
        assertImageManagerCommands(
          { ...effective, ExecStartPost: changed },
          retained,
        ),
      ).toThrow();
    }
  }
});

it.each([false, true])(
  "removes the controller fixture when work expires (legacy %s)",
  async (legacyVerifier) => {
    const source = await readFile(
      "deploy/ci/installed-update-apply.mjs",
      "utf8",
    );
    const fixture = source.match(
      /async function withReleaseFixture[^]*?\n}/,
    )?.[0];
    if (!fixture) throw new Error("Missing release fixture");
    const commands: string[][] = [];
    const removed: string[] = [];
    let expired = false;
    const check = runInNewContext(
      `
    ${fixture.replace("import.meta.url", JSON.stringify(import.meta.url))}
    withReleaseFixture({}, run, false, legacyVerifier, false, apply)
  `,
      {
        join,
        URL,
        staging: "/stage",
        controller: "controller",
        legacyVerifier,
        mkdtemp: () => "/fixture",
        pinnedReleaseFixture: () => ({}),
        chmod: vi.fn(),
        link: vi.fn(),
        mkdir: vi.fn(),
        copyAsCaller: vi.fn(),
        writeFile: vi.fn(),
        guardedFixture: () => "override",
        rm: (path: string) => removed.push(path),
        run: () => {
          if (expired) throw new Error("no time left for work");
        },
        apply: () => {
          expired = true;
          throw new Error("Apply timed out");
        },
        execFileSync: (
          _cmd: string,
          args: string[],
          { timeout }: { timeout: number },
        ) => {
          expect(timeout).toBe(30_000);
          commands.push(args);
        },
      },
    ) as Promise<void>;
    await expect(check).rejects.toThrow("Apply timed out");
    expect(commands).toEqual(
      legacyVerifier
        ? [["daemon-reload"]]
        : [["daemon-reload"], ["restart", "controller"]],
    );
    expect(removed.at(-1)).toBe("/fixture");
  },
);

it.each([false, true])(
  "leaves time to restore the transition after a late Apply (automatic %s)",
  async (automatic) => {
    const root = await temporaryDirectory();
    const id = "updop_late";
    await writeFile(
      join(root, id + ".json"),
      JSON.stringify({
        id,
        type: automatic ? "automatic-apply" : "apply",
        requestedVersion: release.version,
        status: "running",
      }),
    );
    const { performance } = await import("node:perf_hooks");
    let now = 83 * 60_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubEnv("TRANSITION_PHASE_SECONDS", "5400");
    const call = vi.fn(() =>
      Promise.resolve({ id, status: "started", release, operation: { id } }),
    );
    const wait = vi.fn(() => {
      now += 60_000;
      if (now >= 90 * 60_000) throw new Error("Docker killed the guest");
      return Promise.resolve();
    });
    try {
      await expect(
        requireAppliedOperation({
          call,
          release,
          automatic,
          operationsRoot: root,
          wait,
        }),
      ).rejects.toThrow(/Timed out waiting for persisted apply updop_late/);
      expect(now).toBe(85 * 60_000);
      const starts = call.mock.calls.length;
      await expect(
        requireAppliedOperation({
          call,
          release,
          automatic,
          operationsRoot: root,
          wait,
        }),
      ).rejects.toThrow(/phase/i);
      expect(call.mock.calls).toHaveLength(starts);
    } finally {
      clock.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);
