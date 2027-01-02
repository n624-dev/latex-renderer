import { unchangedGetty } from "../deploy/ci/current-stable.mjs";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import {
  rejectedFontsource,
  transfer,
  webFailure,
} from "../deploy/ci/test-hosts/stable-web-fonts.mjs";
import { publicFontHosts } from "../deploy/ci/test-hosts/stable-google.mjs";
import { prepareGoogle } from "../deploy/ci/test-hosts/stable-mcp-fonts.mjs";
import {
  gatewayProxy,
  gatewayOrigin,
  callback,
} from "../deploy/ci/test-hosts/stable-agent.mjs";
import {
  grant,
  revokeAgent,
} from "../deploy/ci/test-hosts/stable-mcp-client.mjs";
import {
  canDiagnose,
  workerFailures,
} from "../deploy/ci/test-hosts/stable-font-diagnostic.mjs";
import {
  FontCheckError,
  probeWorkerReader,
  waitForWorker,
} from "../deploy/ci/test-hosts/stable-host.mjs";
import { verifiedPasswordSession } from "../deploy/ci/predecessor-recovery.mjs";
import {
  predecessorSeedTag,
  transitionBaselineTag,
  updateBaselineTag,
  usesInstalledBaselineUpdater,
} from "../deploy/ci/update-baseline.mjs";

const cells = ["debian-amd64-classic", "ubuntu-arm64-compact"];
const stable = "v" + [1, 12, 2].join(".");
const candidate = "v" + [1, 13, 0].join(".") + "-rc.901";
const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);

afterEach(() => {
  vi.unstubAllEnvs();
});

it("keeps backup exclusion synchronous through a delayed acknowledgement", async () => {
  const { waitForBackupAck } =
    await import("../deploy/ci/test-hosts/transition.mjs");
  let elapsed = 0;
  const clock = () => elapsed;
  const pause = () => {
    elapsed += 10;
  };
  const retry = () => {
    throw Object.assign(new Error("pipe"), { code: "EAGAIN" });
  };
  expect(
    waitForBackupAck(
      (buf: Buffer) => (elapsed < 30 ? retry() : buf.write("1")),
      clock,
      pause,
    ),
  ).toBeUndefined();
  expect(elapsed).toBe(30);
  expect(() => waitForBackupAck(() => 0, clock, pause)).toThrow(/Missing/);
  expect(() =>
    waitForBackupAck((buf: Buffer) => buf.write("0"), clock, pause),
  ).toThrow();
  expect(() => waitForBackupAck(retry, clock, pause)).toThrow(/timeout/);
  expect(elapsed).toBe(15030);
});

it("probes only the pinned rootless Worker reader and discards unexpected output", () => {
  const env = {
    DOCKER_HOST: "unix:///run/user/112/docker.sock",
    RENDERER_IMAGE: "sha256:" + "a".repeat(64),
    RENDERER_CONTAINER_UID: "10001",
    RENDERER_SECCOMP_PROFILE: "/etc/latex-renderer/seccomp.json",
    SECRET: "secret-value",
  };
  const run = vi.fn<(command: string, args: string[]) => string>(() => "ok\n");
  for (const invalid of [
    { RENDERER_IMAGE: "latest" },
    { RENDERER_CONTAINER_UID: "0" },
    { DOCKER_HOST: "unix:///var/run/docker.sock" },
    { DOCKER_CONTEXT: "other" },
  ]) {
    expect(probeWorkerReader(112, { ...env, ...invalid }, run)).toBe(
      "worker-unverified",
    );
  }
  expect(run).not.toHaveBeenCalled();
  expect(probeWorkerReader(112, env, run)).toBe("ok");
  const args = run.mock.calls[0]?.[1] ?? [];
  expect(args).toEqual(
    expect.arrayContaining([
      "latex-render-worker",
      "DOCKER_HOST=" + env.DOCKER_HOST,
      "--rm",
      "--network=none",
      "--read-only",
      "--pull=never",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--security-opt=seccomp=/etc/latex-renderer/seccomp.json",
      "10001:10000",
      "--ulimit=fsize=0:0",
      env.RENDERER_IMAGE,
    ]),
  );
  expect(args.join(" ")).not.toMatch(
    /secret-value|--mount|--volume|--privileged/,
  );
  for (const code of [
    "reader-missing",
    "reader-noexec",
    "pin-missing",
    "hash-mismatch",
    "libs-missing",
    "libs-failed",
  ]) {
    run.mockReturnValueOnce(code + "\n");
    expect(probeWorkerReader(112, env, run)).toBe(code);
  }
  run.mockReturnValueOnce("ok\n/private\n");
  expect(probeWorkerReader(112, env, run)).toBe("probe-invalid");
  run.mockImplementationOnce(() => {
    throw new Error("/private");
  });
  expect(probeWorkerReader(112, env, run)).toBe("probe-failed");
});

it("requires a live heartbeat from the same Worker after systemd starts it", async () => {
  let time = 0;
  const starting = { state: "unavailable", operational: false };
  const running = { state: "running", operational: true };
  const options = {
    mainPid: () => "120",
    now: () => time,
    pause: (ms: number) => {
      time += ms;
      return Promise.resolve();
    },
    health: () => (time === 0 ? starting : running),
  };
  await expect(waitForWorker("120", options)).resolves.toBe(2);
  await expect(waitForWorker("110", options)).rejects.toThrow(/changed/);
  for (const state of ["idle", "paused", "draining"]) {
    await expect(
      waitForWorker("120", {
        ...options,
        health: () => ({ state, operational: state === "idle" }),
      }),
    ).rejects.toThrow(/not running/);
  }
  time = 0;
  await expect(
    waitForWorker("120", { ...options, health: () => starting }),
  ).rejects.toThrow(/heartbeat timeout/);
  expect(time).toBe(30000);
});

it("keeps enrollment and WebSocket traffic inside the TLS guest", async () => {
  const proxy = await gatewayProxy();
  expect(proxy.match(/\blisten\s+[^;]+;/g)).toEqual([
    "listen 127.0.0.1:14443 ssl;",
  ]);
  expect(proxy).toContain("server_name latex-renderer-ci.test;");
  expect(proxy).toContain("proxy_set_header Host $http_host;");
  expect(proxy).toContain("proxy_set_header Upgrade $http_upgrade;");
  expect(proxy).toContain("proxy_pass http://127.0.0.1:3120;");
  expect(proxy).toContain("access_log off;");
});

it.each([false, true])(
  "separates the gateway and Renderer cookie jars during pairing and revocation (opt in %s)",
  async (prepare) => {
    const renderer = "https://latex-renderer-ci.test",
      session = "session=renderer",
      csrf = "x".repeat(43);
    const token = "gateway_access_" + "t".repeat(43);
    let state = "",
      approved = false,
      revoked = false;
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (typeof input !== "string")
          throw new Error("Expected a fixed origin");
        const url = new URL(input);
        expect(init?.redirect).toBe("manual");
        const headers = new Headers(init?.headers);
        const form =
          init?.body instanceof URLSearchParams
            ? new URLSearchParams(await new Request(input, init).text())
            : undefined;
        const action = form?.get("action");
        if (url.origin === renderer) {
          expect(url.pathname).toBe("/oauth/relay");
          if (!form) {
            expect(headers.get("cookie")).toBe(session);
            return new Response(
              'name="csrf" value="' + csrf + '" name="grant" value="local"',
              { headers: { "Set-Cookie": "relay_csrf=" + csrf + "; Secure" } },
            );
          }
          expect(headers.get("cookie")).toBe(session + "; relay_csrf=" + csrf);
          expect(headers.get("origin")).toBe(renderer);
          expect(form.get("csrf")).toBe(csrf);
          if (action === "claim") {
            expect(form.get("code")).toBe("12345678");
            return new Response(
              '<input name="claim" value="claimed"><input type="checkbox" name="allow_fonts_prepare">',
            );
          }
          if (action === "approve") {
            expect(form.get("claim")).toBe("claimed");
            expect(form.get("allow_fonts_prepare")).toBe(prepare ? "1" : null);
            approved = true;
            return new Response();
          }
          expect(action).toBe("revoke");
          expect(form.get("grant")).toBe("local");
          revoked = true;
          return new Response(null, { status: 303 });
        }
        expect(url.origin).toBe(gatewayOrigin);
        expect(headers.get("cookie")).toBe(action ? "browser=gateway" : null);
        if (url.pathname === "/oauth/register")
          return Response.json(
            { client_id: "gateway_client_" + "a".repeat(32) },
            { status: 201 },
          );
        if (url.pathname === "/oauth/token") {
          expect(approved).toBe(true);
          expect(form?.get("code")).toBe("issued");
          return Response.json({
            token_type: "Bearer",
            access_token: token,
            scope:
              "mcp:read mcp:render" + (prepare ? " mcp:fonts:prepare" : ""),
          });
        }
        expect(url.pathname).toBe("/oauth/authorize");
        if (!action) {
          state = url.searchParams.get("state") ?? "";
          return new Response('name="flow" value="start"', {
            headers: { "Set-Cookie": "browser=gateway; Secure" },
          });
        }
        expect(headers.get("origin")).toBe(gatewayOrigin);
        expect(form?.get("flow")).toBe("start");
        if (action === "pair")
          return new Response('<p class="code">1234<span>5678</span></p>');
        expect(action).toBe("approve");
        const location =
          callback +
          "?" +
          new URLSearchParams({
            state,
            code: "issued",
            iss: gatewayOrigin,
          }).toString();
        return new Response(null, { status: 303, headers: { location } });
      });
    try {
      expect(await grant(session, prepare, true)).toBe(token);
      await revokeAgent(session);
      expect(revoked).toBe(true);
    } finally {
      fetch.mockRestore();
    }
  },
);

it.each([false, true])(
  "binds MCP approval to the inspected selection and checks replayed IDs (sealed %s)",
  async (agent) => {
    const name = "prepare_personal_fonts",
      source = "google-fonts",
      fontId = agent ? "lrref_" + "a".repeat(96) : "font_" + "a".repeat(32);
    const receipt = { worker: 105, request: sha, original: sha, output: sha };
    const actions: string[] = [];
    let changed = false;
    let confirmStatus = "committed";
    const rpc = (
      method: string,
      params: { name: string; arguments: Record<string, unknown> },
    ) => {
      if (method === "tools/list")
        return {
          tools: [
            {
              name,
              inputSchema: {
                source: [source, "fontsource", "github-releases"],
                action: ["search", "select"],
              },
            },
          ],
        };
      expect(params.name).toBe(name);
      const input = params.arguments;
      const success = (result: unknown) => ({
        structuredContent: { success: true, operation: name, result },
      });
      const decline = { isError: true };
      if (
        input.action === "search" &&
        (input.source !== source ||
          input.query !== "Actor" ||
          input.scope ||
          input.userId)
      )
        return decline;
      actions.push(String(input.action));
      const reference = agent ? "lrref_" + "r".repeat(96) : "r".repeat(43);
      if (input.action === "search")
        return success({
          status: "candidates",
          source,
          candidates: [{ name: "Actor" }],
          reference,
          digest: "1".repeat(64),
        });
      if (input.action === "cancel")
        return success({ status: "cancellation_requested" });
      if (input.action === "select") {
        if (actions.at(-2) === "cancel") return decline;
        expect(input.index).toBe(0);
        return success({
          status: "confirmation_required",
          source,
          fileCount: 1,
          names: ["Actor"],
          reference,
          digest: "2".repeat(64),
        });
      }
      if (input.index !== undefined) return decline;
      expect(input.digest).toBe("2".repeat(64));
      if (confirmStatus !== "committed")
        return success({ status: confirmStatus });
      return success({
        status: "committed",
        fontIds: [changed && input.action === "result" ? "other" : fontId],
      });
    };
    const observe = async (_mode: string, start: () => Promise<void>) => {
      await start();
      return receipt;
    };
    const run = () => prepareGoogle(rpc, "Actor", () => {}, observe, agent);
    await expect(run()).resolves.toEqual({ fontId, receipt });
    expect(actions).toEqual([
      "search",
      "cancel",
      "select",
      "search",
      "select",
      "confirm",
      "confirm",
      "result",
      "confirm",
    ]);
    changed = true;
    await expect(run()).rejects.toThrow();
    changed = false;
    await expect(
      prepareGoogle(rpc, "Actor", () => {}, observe, !agent),
    ).rejects.toThrow();
    for (confirmStatus of ["unknown", "stopped", "private-secret"]) {
      const step = vi.fn();
      await expect(
        prepareGoogle(rpc, "Actor", step, observe, agent),
      ).rejects.toThrow();
      expect(step).toHaveBeenLastCalledWith(
        confirmStatus === "private-secret"
          ? "confirm"
          : "confirm-" + confirmStatus,
      );
    }
  },
);

it("keeps the original failures private when Node prints both checks and their cause", () => {
  const command = Object.assign(new Error("private-command"), {
    spawnargs: ["--eval", "private-argument"],
  });
  const session = new Error("private-session");
  const worker = new FontCheckError("Font inspection failed", command);
  const web = new FontCheckError("Web font validation failed", session);
  const failure = FontCheckError.combined(worker, web);
  expect(failure.errors).toEqual([worker, web]);
  expect(failure.cause).toBe(web);
  expect(worker.original()).toBe(command);
  expect(web.original()).toBe(session);
  const log = inspect(failure, { depth: null, showHidden: true });
  expect(log).toContain(worker.message);
  expect(log).toContain(web.message);
  expect(log).not.toContain("private-");
});

it("reports only recognized failure codes and locations", () => {
  const failure = {
    code: "EACCES",
    stack:
      "Error: private-value\n    at read (file:///home/private-user/stable-web-fonts.mjs:57:3)",
    spawnargs: ["private-argument"],
  };
  expect(webFailure(failure)).toEqual({
    code: "EACCES",
    source: "stable-web-fonts",
    line: 57,
  });
  expect(
    webFailure({ ...failure, code: "private-secret", stack: "private" }),
  ).toEqual({ code: "check-failed" });
});

it("removes only a single dedicated GitHub relay alias for the Google Fonts read", () => {
  const local = "127.0.0.1 latex-renderer-ci.test\n";
  const alias = "172.17.0.1\tapi.github.com\n";
  expect(publicFontHosts(local + alias)).toBe(local);
  for (const hosts of [
    local,
    local + alias + alias,
    local + alias.trim() + " extra\n",
    local + alias + "::1 api.github.com\n",
    local + "8.8.8.8 api.github.com\n",
  ])
    expect(() => {
      publicFontHosts(hosts);
    }).toThrow();
});

it("limits the temporary ACL to a matched Debian Worker denial and exact input", () => {
  const original = "1".repeat(64);
  const first = {
    status: 503,
    error: "FONT_UNAVAILABLE",
    worker: 105,
    request: "2".repeat(64),
    original,
  };
  const reader = { mode: "0640", uid: 0, gid: 103, readable: false, errno: 13 };
  const access = {
    daemonMapping: "matched",
    rootless: true,
    seccomp: true,
    apparmor: false,
    worker: 105,
    group: 103,
    mounts: {
      node: { readable: true, executable: true },
      "font-inspector": reader,
      "font-structure": reader,
    },
  };
  const eligible = (change = {}, reply = {}) => {
    const decision: unknown = canDiagnose(
      "true",
      cells[0],
      { ...access, ...change },
      original,
      {
        ...first,
        ...reply,
      },
    );
    if (typeof decision !== "boolean") throw new Error("Missing ACL decision");
    return decision;
  };
  expect(eligible()).toBe(true);
  expect(canDiagnose("false", cells[0], access, original, first)).toBe(false);
  expect(canDiagnose("true", cells[1], access, original, first)).toBe(false);
  for (const change of [
    { status: 200 },
    { error: "INVALID_FONT" },
    { worker: 100 },
    { original: "0".repeat(64) },
    { request: undefined },
  ])
    expect(eligible({}, change)).toBe(false);
  for (const change of [
    { daemonMapping: "unobserved" },
    { rootless: false },
    { seccomp: false },
    { apparmor: true },
  ])
    expect(eligible(change)).toBe(false);
  for (const name of ["font-structure", "font-inspector"])
    for (const change of [
      { uid: 105 },
      { mode: "0600" },
      { readable: true },
      { errno: 2 },
    ])
      expect(
        eligible({
          mounts: { ...access.mounts, [name]: { ...reader, ...change } },
        }),
      ).toBe(false);
});

it("rejects another role on replay even with the right ID and a valid cookie", async () => {
  const session = {
    authenticated: true,
    authMode: "password",
    user: { id: "account", role: "user" },
  };
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(session, {
        headers: {
          "Set-Cookie":
            "__Host-latex_renderer_session=test; Secure; HttpOnly; Path=/; SameSite=Lax",
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ ...session, user: { id: "account", role: "admin" } }),
    );
  await expect(
    verifiedPasswordSession(
      { ...session.user, loginName: "ci-font-user", password: "fixture" },
      request,
    ),
  ).rejects.toThrow("Session replay did not authenticate");
});

it("selects the exact family and subset and requires consent before accepting a shared registration", async () => {
  const transferId = "a".repeat(36);
  const fontId = "font_" + "a".repeat(32);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({
      transferId,
      state: "choose",
      candidates: [{ name: "Other" }, { name: "Abel", subsets: ["latin"] }],
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({
      transferId,
      state: "confirm",
      sharing: { names: ["Abel"], shareTerms: [{}] },
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ transferId, state: "added", fontId });
  await expect(
    transfer({ api, scope: "shared" }, "fontsource"),
  ).resolves.toEqual({
    selected: true,
    confirmed: true,
    result: "added",
    fontId,
  });
  const path = "/app/api/v1/fonts/transfers/" + transferId + "/selection";
  expect(api).toHaveBeenNthCalledWith(
    3,
    path,
    "POST",
    { index: 1, subset: "latin" },
    202,
  );
  expect(api).toHaveBeenNthCalledWith(5, path, "POST", { confirm: true }, 202);
  api
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({ transferId, state: "added", fontId });
  await expect(
    transfer({ api, scope: "shared" }, "fontsource"),
  ).rejects.toThrow();
});

it("only recognizes the same pre-deploy tty1 failure in the same boot", () => {
  const failed = {
    ActiveState: "failed",
    SubState: "failed",
    Result: "exit-code",
    boot: "12345678-1234-1234-1234-123456789abc",
    StateChangeTimestampMonotonic: "1234",
    InvocationID: "a".repeat(32),
  };
  expect(unchangedGetty(failed, { ...failed })).toBe(true);
  expect(unchangedGetty(null, failed)).toBe(false);
  for (const change of [
    { ActiveState: "active" },
    { boot: "b".repeat(36) },
    { StateChangeTimestampMonotonic: "5678" },
    { InvocationID: "c".repeat(32) },
  ])
    expect(unchangedGetty({ ...failed, ...change }, failed)).toBe(false);
  const unknown = { ...failed, StateChangeTimestampMonotonic: "0" };
  expect(unchangedGetty(unknown, unknown)).toBe(false);
});

const imageId = "sha256:" + "1".repeat(64);
const fontsourceFailure = {
  reader: "reader-missing",
  imageId,
  registered: false,
  workerCodes: ["inspect-exit70", "exchange", "dispatch"],
  scope: "shared",
  source: "fontsource",
  family: "Abel",
  selected: true,
  confirmed: false,
  search: "FONT_FETCH_UNSAFE",
  receipt: {
    request: "2".repeat(64),
    worker: 105,
    error: "FONT_UNAVAILABLE",
    original:
      "2ce3140cfa5583a6a0dcef55439fd0a621026762cecdd440b9777cbd8f0fdf1d",
  },
};

it("requires the inspected Abel rejection before confirming a distinct shared family", async () => {
  expect(rejectedFontsource(fontsourceFailure)).toBe(true);
  for (const change of [
    { scope: "private" },
    { source: "google-fonts" },
    { family: "Other" },
    { search: "FONT_FETCH_DENIED" },
    { selected: false },
    { confirmed: true },
    { receipt: null },
    { reader: "ok" },
    { workerCodes: ["empty"] },
    { registered: true },
    { registrationObserved: true },
    { receipt: { ...fontsourceFailure.receipt, error: "INVALID_FONT" } },
  ])
    expect(rejectedFontsource({ ...fontsourceFailure, ...change })).toBe(false);
  const transferId = "c".repeat(36);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({
      transferId,
      state: "choose",
      candidates: [{ name: "Abel" }, { name: "Allerta" }],
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({
      transferId,
      state: "confirm",
      sharing: { names: ["Allerta"], shareTerms: [{}] },
    })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({
      transferId,
      state: "added",
      fontId: "font_" + "d".repeat(32),
    });
  await expect(
    transfer({ api, scope: "shared" }, "google-fonts"),
  ).resolves.toMatchObject({
    selected: true,
    confirmed: true,
    result: "added",
  });
  const path = "/app/api/v1/fonts/transfers";
  expect(api).toHaveBeenNthCalledWith(
    1,
    path,
    "POST",
    { scope: "shared", request: { source: "google-fonts", query: "Allerta" } },
    202,
  );
  expect(api).toHaveBeenNthCalledWith(
    3,
    path + "/" + transferId + "/selection",
    "POST",
    { index: 1 },
    202,
  );
  await expect(transfer({ api, scope: "shared" }, "local")).rejects.toThrow();
});

it("records observed registration without accepting a failed transfer", async () => {
  const transferId = "b".repeat(36);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({ transferId, state: "registering" })
    .mockResolvedValueOnce({
      transferId,
      state: "failed",
      error: "FONT_FETCH_UNSAFE",
    });
  await expect(
    transfer({ api, scope: "private" }, "google-fonts"),
  ).resolves.toMatchObject({
    registrationObserved: true,
    result: "FONT_FETCH_UNSAFE",
  });
});

it("keeps a failed user search separate from a private registration", async () => {
  const transferId = "b".repeat(36);
  const api = vi
    .fn()
    .mockResolvedValueOnce({ transferId })
    .mockResolvedValueOnce({
      transferId,
      state: "failed",
      error: "FONT_FETCH_UNSAFE",
    });
  await expect(
    transfer({ api, scope: "private" }, "google-fonts"),
  ).resolves.toEqual({
    selected: false,
    confirmed: false,
    result: "FONT_FETCH_UNSAFE",
  });
  expect(api).toHaveBeenCalledWith(
    "/app/api/v1/fonts/transfers",
    "POST",
    { scope: "private", request: { source: "google-fonts", query: "Abel" } },
    202,
  );
});

it("pins both native hosts to the published pointer independently of the historical transition", () => {
  vi.stubEnv("TRANSITION_BASELINE", "latest");
  vi.stubEnv("CI_PROMOTION_STABLE", undefined);
  expect(usesInstalledBaselineUpdater("stable-host")).toBe(true);
  expect(predecessorSeedTag("stable-host")).toBe(
    transitionBaselineTag("earliest"),
  );
  for (const arch of ["x64", "arm64"]) {
    expect(updateBaselineTag("stable-host", arch)).toBe(stable);
    expect(updateBaselineTag("transition", arch)).toBe(
      transitionBaselineTag("latest"),
    );
  }
  expect(() => updateBaselineTag("stable-host", "arm")).toThrow(/architecture/);
  expect(() => updateBaselineTag("current-stable", "arm64")).toThrow(
    /architecture/,
  );
  vi.stubEnv("CI_PROMOTION_STABLE", stable.slice(1));
  expect(() => updateBaselineTag("stable-host", "arm64")).toThrow(
    /published Stable/,
  );
});

it("adds the guest only to the two individual validation cells and keeps the historical guest", () => {
  const workflow = (name: string) =>
    readFileSync(".github/workflows/" + name + ".yml", "utf8");
  expect(workflow("server-release")).not.toContain("stable_host");
  expect(workflow("server-update-validation")).toContain(
    "stable_host: ${{ inputs.baseline == 'transition' && !inputs.ingress_rehearsal }}",
  );
  const transition = workflow("installed-transition");
  expect(workflow("server-release")).not.toContain("diagnose_font_503");
  expect(workflow("server-update-validation")).toMatch(
    /diagnose_font_503:\s+description: [^\n]+\s+type: boolean\s+default: false\b/,
  );
  expect(workflow("server-update-validation")).toContain(
    "inputs.diagnose_font_503 && inputs.baseline == 'transition' && !inputs.ingress_rehearsal && inputs.transition_cell == 'debian-amd64-classic'",
  );
  expect(transition).toContain(
    "inputs.diagnose_font_503 && matrix.baseline == 'stable-host' && matrix.image == 'debian'",
  );
  expect(transition).toContain("baseline: [earliest]");
  const gate = transition
    .split("include: >-")[1]
    ?.split("inputs.https-predecessor-id")[0];
  expect(gate).toContain("inputs.stable_host && !inputs.ingress_rehearsal");
  expect(gate).toContain(
    "server-update-validation.yml@refs/heads/test/v1.13-hosts",
  );
  expect(gate).not.toContain("inputs.cell == 'all'");
  for (const cell of cells) {
    const [image, architecture, mode] = cell.split("-");
    expect(gate).toContain("inputs.cell == '" + cell + "'");
    expect(gate).toContain(
      JSON.stringify([{ architecture, mode, image, baseline: "stable-host" }]),
    );
  }
});

function evidence(cell: string) {
  const slot = "d".repeat(64);
  const hash = "9".repeat(64);
  const reader = { uid: 0, gid: 103, mode: "0644", readable: true };
  const proof = {
    archive: "latex-renderer-2026-10-10T00-00-00.000Z.tar.age",
    verifiedAt: "2026-10-10T00:01:00.000Z",
    sha256: "e".repeat(64),
    digest: "f".repeat(64),
  };
  return [
    {
      phase: "stable-source",
      workerPid: "100",
      workerUid: 105,
      heartbeatPolls: 1,
      tag: stable,
      commit: "84f1bcb17285e93b6c914054f87de7f823bcaeb5",
      digest: "sha256:" + "0".repeat(64),
      slot: "c".repeat(64),
      timeoutSeconds: 180,
    },
    {
      phase: "stable-target",
      imageId,
      workerPid: "110",
      workerUid: 105,
      heartbeatPolls: 1,
      tag: candidate,
      commit: sha,
      digest,
      slot,
      timeoutSeconds: 180,
      recoveryPoint: "rp-1700000000000-0123456789ab",
      ciphertext: "d".repeat(64),
    },
    ...(cell.startsWith("ubuntu")
      ? [
          {
            phase: "stable-cloudflare",
            result: "offline-profile-admin-url-absent",
          },
        ]
      : []),
    {
      phase: "stable-dpkg",
      changes: 10,
      initial: 0,
      burst: 10,
      followUp: 20,
      restored: 30,
    },
    {
      phase: "stable-font-access",
      diagnosticRequested: false,
      pid: 120,
      worker: 105,
      group: 103,
      uid: 10000,
      gid: 10000,
      mappedUid: 109999,
      mappedGid: 109999,
      daemonMapping: "matched",
      rootless: true,
      seccomp: true,
      apparmor: false,
      timeout: 180,
      mounts: {
        node: { mode: "0755", readable: true, executable: true },
        "font-inspector": reader,
        "font-structure": reader,
        "font-load-probe": reader,
        "font-archive": reader,
        "font-zip": reader,
        "font-debian": reader,
        "source-path": reader,
        "server-icon": reader,
      },
    },
    {
      phase: "stable-font-handoff",
      daemonMapping: "matched",
      status: 200,
      operations: {
        loaded: 3,
        archive: hash,
        extracted: proof.sha256,
        icon: "4".repeat(64),
        touch: "5".repeat(64),
      },
      worker: 105,
      request: "1".repeat(64),
      original: proof.sha256,
      output: proof.sha256,
      registered: true,
    },
    {
      phase: "stable-backup",
      refresh: {
        id: "2".repeat(32),
        at: "2026-10-09T23:59:00.000Z",
        result: "success",
      },
      slot,
      ...proof,
      readersExited: true,
      directories: ["storage", "backups", "coordination", "verification"],
    },
    {
      phase: "stable-retirement",
      ...proof,
      retired_at: "2026-10-10T00:02:00.000Z",
      removed: true,
      preserved: 2,
      archiveRecovered: true,
    },
    {
      phase: "stable-font-policy",
      transport: "https-web-api",
      browser: false,
      bundlesVerified: true,
      adminPid: "123",
      githubRelay: true,
      initialEnabled: false,
      initialDenied: true,
      adminOnlyDeniedUser: true,
      admin: ["fontsource", "google-fonts"],
      user: ["google-fonts"],
      userSharedDenied: true,
      userUpdatesDenied: true,
      debian: "inputs-absent-and-denied",
      rejections: ["INVALID_REQUEST", "INVALID_REQUEST"],
    },
    {
      phase: "stable-font-admin",
      reader: "ok",
      imageId,
      family: "Abel",
      scope: "shared",
      visibleToOther: true,
      source: "fontsource",
      search: "added",
      receipt: {
        request: "3".repeat(64),
        original: proof.sha256,
        output: hash,
        worker: 105,
      },
      selected: true,
      registered: "fontsource",
      confirmed: true,
      fontId: "font_" + "a".repeat(32),
      sha256: hash,
      automaticReason: "disabled",
      duplicate: "FONT_CONFLICT",
      preserved: hash,
      original: proof.sha256,
      targetId: 3,
    },
    {
      phase: "stable-font-user",
      family: "Abel",
      scope: "private",
      visibleToOther: false,
      source: "google-fonts",
      search: "added",
      selected: true,
      registered: "google-fonts",
      original: "6".repeat(64),
      targetId: 4,
      googleCommit: "b".repeat(40),
      receipt: {
        original: "6".repeat(64),
        request: "7".repeat(64),
        output: proof.digest,
        worker: 105,
      },
      confirmed: false,
      fontId: "font_" + "b".repeat(32),
      sha256: proof.digest,
      automaticReason: "disabled",
      duplicate: "FONT_CONFLICT",
      preserved: proof.digest,
    },
    {
      phase: "stable-font-google",
      relayUnchanged: true,
      restored: true,
      adminPid: "456",
      restoredPid: "789",
      freshIndex: true,
      indexDigest: "8".repeat(64),
    },
    {
      phase: "stable-font-weekly",
      provider: "fontsource",
      personal: {
        fontId: "font_" + "b".repeat(32),
        preserved: proof.digest,
        automaticOperations: 0,
        writeDenied: true,
        reason: "disabled",
      },
      slot,
      event: { id: "a".repeat(32), at: proof.verifiedAt, result: "success" },
      weekElapsed: false,
      saved: true,
      id: 3,
      revision: 4,
      normal: true,
      security: false,
      automaticActive: true,
      previous: hash,
      active: hash,
      execution: "reinspected-unchanged",
      previousVersion: "1.0.0",
      activeVersion: "1.0.0",
      offline: {
        request: hash,
        original: proof.sha256,
        waitedMs: 30000,
        event: {
          id: "1".repeat(32),
          at: "2026-10-10T00:00:00.000Z",
          result: "success",
        },
        preserved: hash,
        stage: "before-admission",
      },
      probe: {
        request: proof.digest,
        original: proof.sha256,
        output: hash,
        worker: 105,
      },
    },
    ...["local", "direct", "agent"].map((route, i) => ({
      phase: "stable-mcp-" + route,
      scope: "private",
      source: "google-fonts",
      family: ["Actor", "Alata", "Aboreto"][i],
      googleCommit: "a".repeat(40),
      fontId: "font_" + "cde".charAt(i).repeat(32),
      ...(route === "agent" && {
        enrolled: true,
        paired: true,
        sealed: true,
        retired: true,
        guestRestored: true,
      }),
      original: "678".charAt(i).repeat(64),
      sha256: proof.digest,
      pdf: "a".repeat(64),
      receipt: {
        worker: 105,
        original: "678".charAt(i).repeat(64),
        output: proof.digest,
        request: "543".charAt(i).repeat(64),
      },
      disabled: true,
      ungranted: true,
      explicit: true,
      revoked: true,
      replay: true,
      cancelled: true,
      debianHidden: true,
      relayUnchanged: true,
      restored: true,
    })),
    {
      phase: "stable-mcp-public",
      loopbackRejected: true,
      publicTransfer: false,
    },
    {
      phase: "stable-debian-policy",
      fixture: true,
      hidden: true,
      rejected: "INVALID_REQUEST",
      preserved: true,
      revision: 3,
    },
    {
      phase: "stable-restart",
      tag: candidate,
      commit: sha,
      digest,
      slot,
      timeoutSeconds: 180,
      workerPid: "120",
      workerUid: 105,
      heartbeatPolls: 2,
      previousPid: "110",
      publicationVerified: true,
    },
    {
      phase: "stable-restored",
      reader: {
        socket: "latex-renderer-backup-control.socket",
        activated: true,
        status: true,
        idle: true,
      },
      tag: stable,
      commit: "84f1bcb17285e93b6c914054f87de7f823bcaeb5",
      digest: "sha256:" + "0".repeat(64),
      slot,
      timeoutSeconds: 180,
      workerPid: "999",
      workerUid: 105,
      heartbeatPolls: 1,
      updaterCommit: sha,
      recoveryPoint: "rp-1700000000000-0123456789ab",
      ciphertext: "d".repeat(64),
      route: "full-recovery",
      schemaRefused: true,
      ownerLogin: true,
      render: true,
    },
  ].map((row) => ({ ...row, cell }));
}

it.each(cells)(
  "requires a complete, ordered, matching real-host proof for %s",
  (cell) => {
    const rows = evidence(cell);
    const accepts = (records: unknown[]) => {
      const result = spawnSync(
        "jq",
        [
          "-se",
          "--arg",
          "cell",
          cell,
          "--arg",
          "sha",
          sha,
          "--arg",
          "tag",
          candidate,
          "--arg",
          "digest",
          digest,
          "-f",
          "deploy/ci/test-hosts/stable-host.jq",
        ],
        {
          input: records.map((row) => JSON.stringify(row)).join("\n"),
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(result.error).toBeUndefined();
      return result.status === 0;
    };
    expect(accepts(rows)).toBe(true);
    expect(
      accepts([
        ...rows,
        {
          phase: "stable-font-diagnostic",
          cell,
          resolved503: true,
          restored: true,
        },
      ]),
    ).toBe(false);
    const replace = (phase: string, change: object) =>
      rows.map((r) => (r.phase === phase ? { ...r, ...change } : r));
    expect(
      accepts(replace("stable-mcp-public", { publicTransfer: undefined })),
    ).toBe(true);
    expect(
      accepts(rows.filter((row) => row.phase !== "stable-mcp-agent")),
    ).toBe(false);
    const access = rows.find((row) => row.phase === "stable-font-access");
    if (!access || !("mounts" in access))
      throw new Error("Missing reader mounts");
    const { mounts } = access;
    for (const name of Object.keys(mounts))
      expect(
        accepts(
          replace("stable-font-access", {
            mounts: {
              ...mounts,
              [name]: { mode: "0640", readable: false, errno: 13 },
            },
          }),
        ),
      ).toBe(false);
    const handoff = rows.find((row) => row.phase === "stable-font-handoff");
    if (!handoff || !("operations" in handoff))
      throw new Error("Missing reader operations");
    const { operations } = handoff;
    for (const name of Object.keys(operations))
      expect(
        accepts(
          replace("stable-font-handoff", {
            operations: { ...operations, [name]: undefined },
          }),
        ),
      ).toBe(false);
    expect(
      accepts(
        replace("stable-font-google", {
          freshIndex: false,
          indexDigest: undefined,
        }),
      ),
    ).toBe(false);
    const failed = {
      execution: "failed-preserved",
      operation: "updop_font_" + "a".repeat(32) + "_" + "x".repeat(42),
      error: "interrupted",
    };
    expect(accepts(replace("stable-font-weekly", failed))).toBe(true);
    const applied = { execution: "applied", operation: failed.operation };
    expect(accepts(replace("stable-font-weekly", applied))).toBe(false);
    expect(
      accepts(
        replace("stable-font-weekly", { ...applied, activeVersion: "1.0.1" }),
      ),
    ).toBe(true);
    expect(
      accepts(
        replace("stable-font-weekly", { ...failed, active: "0".repeat(64) }),
      ),
    ).toBe(false);
    expect(
      accepts(
        replace("stable-font-weekly", {
          ...failed,
          operation: failed.operation.replace("aaa", "bbb"),
        }),
      ),
    ).toBe(false);
    const googleCommit = "b".repeat(40);
    const secondProvider = (
      admin: object = {},
      weekly: object = {},
      rejection: object | null = {},
    ) => {
      const alternate = replace("stable-font-admin", {
        source: "google-fonts",
        registered: "google-fonts",
        family: "Allerta",
        googleCommit,
        reader: undefined,
        imageId: undefined,
        ...admin,
      }).map((row) =>
        row.phase === "stable-font-weekly"
          ? {
              ...row,
              provider: "google-fonts",
              previousVersion: googleCommit,
              activeVersion: googleCommit,
              ...weekly,
            }
          : row,
      );
      const i = alternate.findIndex(
        (row) => row.phase === "stable-font-google",
      );
      // The admin reader must keep the isolated resolver until the scheduled fetch ends.
      return [
        ...alternate.slice(0, i - 2),
        ...(rejection
          ? [
              {
                phase: "stable-fontsource-rejected",
                cell,
                ...fontsourceFailure,
                ...rejection,
              },
            ]
          : []),
        ...alternate.slice(i - 2, i),
        alternate[i + 1],
        alternate[i],
        ...alternate.slice(i + 2),
      ];
    };
    expect(accepts(secondProvider())).toBe(true);
    for (const change of [
      null,
      { reader: "ok" },
      { reader: "worker-unverified" },
      { imageId: "sha256:" + "2".repeat(64) },
      { registered: true },
      { search: "FONT_FETCH_DENIED" },
      { confirmed: true },
      { receipt: null },
      { workerCodes: ["exchange"] },
      { receipt: { ...fontsourceFailure.receipt, worker: 106 } },
      { receipt: { ...fontsourceFailure.receipt, original: "0".repeat(64) } },
    ])
      expect(accepts(secondProvider({}, {}, change))).toBe(false);
    for (const change of [
      { fontsourceFailure },
      { registered: "manual" },
      { googleCommit: "c".repeat(40) },
      { family: "Abel" },
      { receipt: null },
    ])
      expect(accepts(secondProvider(change))).toBe(false);
    for (const change of [
      { provider: "fontsource" },
      { previousVersion: "c".repeat(40) },
      { execution: "no-eligible-family" },
      { probe: undefined },
    ])
      expect(accepts(secondProvider({}, change))).toBe(false);
    const local = replace("stable-font-admin", {
      registered: "manual",
      receipt: null,
      search: "FONT_FETCH_CONNECTION",
      selected: false,
      automaticReason: "manual",
      targetId: undefined,
      original: undefined,
    });
    expect(accepts(local)).toBe(false);
    expect(
      accepts(
        local.map((r) =>
          r.phase === "stable-font-weekly"
            ? {
                phase: r.phase,
                cell,
                slot: "d".repeat(64),
                event: {
                  id: "1".repeat(32),
                  at: "2026-10-10T00:00:00.000Z",
                  result: "success",
                },
                execution: "no-eligible-family",
                saved: false,
                weekElapsed: false,
              }
            : r,
        ),
      ),
    ).toBe(false);
    for (const row of rows)
      expect(accepts(rows.filter((r) => r !== row))).toBe(false);
    for (const [phase, change] of [
      ["stable-source", { tag: transitionBaselineTag("earliest") }],
      ["stable-source", { timeoutSeconds: 420 }],
      ["stable-target", { commit: "0".repeat(40) }],
      ["stable-target", { timeoutSeconds: 420 }],
      ["stable-dpkg", { followUp: 10 }],
      ["stable-font-access", { mappedGid: 103 }],
      ["stable-font-access", { daemonMapping: "mismatch" }],
      ["stable-font-access", { diagnosticRequested: true }],
      ["stable-font-handoff", { daemonMapping: "unobserved" }],
      ["stable-font-access", { seccomp: false }],
      ["stable-font-handoff", { error: "FONT_UNAVAILABLE", registered: false }],
      ["stable-font-handoff", { worker: 106 }],
      ["stable-font-handoff", { status: 503 }],
      ["stable-font-handoff", { output: "2".repeat(64) }],
      ["stable-backup", { readersExited: false }],
      ["stable-backup", { refresh: undefined }],
      [
        "stable-retirement",
        { archive: "latex-renderer-2026-10-11T00-00-00.000Z.tar.age" },
      ],
      ["stable-retirement", { digest: "a".repeat(64) }],
      ["stable-retirement", { removed: false }],
      ["stable-retirement", { archiveRecovered: false }],
      ["stable-font-policy", { browser: true }],
      ["stable-font-policy", { initialEnabled: true }],
      ["stable-font-policy", { debian: "available" }],
      ["stable-font-policy", { rejections: ["INVALID_REQUEST", "allowed"] }],
      ["stable-font-google", { relayUnchanged: false }],
      ["stable-font-google", { restored: false }],
      ["stable-font-google", { restoredPid: "456" }],
      ["stable-font-policy", { adminOnlyDeniedUser: false }],
      ["stable-font-admin", { reader: "reader-missing" }],
      ["stable-font-admin", { reader: undefined }],
      ["stable-font-admin", { confirmed: false }],
      ["stable-font-admin", { receipt: null }],
      ["stable-font-admin", { receipt: { error: "FONT_UNAVAILABLE" } }],
      ["stable-font-user", { visibleToOther: true }],
      ["stable-font-admin", { preserved: "0".repeat(64) }],
      ["stable-font-user", { scope: "shared" }],
      [
        "stable-font-user",
        {
          search: "FONT_FETCH_CONNECTION",
          registered: "manual",
          automaticReason: "manual",
          receipt: null,
          selected: false,
          googleCommit: undefined,
          targetId: undefined,
          original: undefined,
        },
      ],
      ["stable-font-user", { receipt: null }],
      ["stable-font-weekly", { personal: undefined }],
      ["stable-mcp-local", { source: "manual" }],
      ["stable-mcp-local", { receipt: null }],
      ["stable-mcp-local", { scope: "shared" }],
      ["stable-mcp-local", { disabled: false }],
      ["stable-mcp-direct", { pdf: undefined }],
      ["stable-mcp-direct", { revoked: false }],
      ["stable-mcp-direct", { explicit: false }],
      ["stable-mcp-direct", { restored: false }],
      ["stable-mcp-direct", { debianHidden: false }],
      ["stable-mcp-agent", { enrolled: false }],
      ["stable-mcp-agent", { paired: false }],
      ["stable-mcp-agent", { family: "Abel" }],
      ["stable-mcp-agent", { sealed: false }],
      ["stable-mcp-agent", { retired: false }],
      ["stable-mcp-agent", { guestRestored: false }],
      ["stable-mcp-agent", { fontId: "font_" + "d".repeat(32) }],
      ["stable-mcp-agent", { receipt: null }],
      ["stable-mcp-agent", { pdf: undefined }],
      ["stable-mcp-agent", { revoked: false }],
      ["stable-mcp-agent", { source: "manual" }],
      ["stable-mcp-public", { loopbackRejected: false }],
      ["stable-debian-policy", { preserved: false }],
      ["stable-debian-policy", { hidden: false }],
      ["stable-restart", { workerPid: "110" }],
      ["stable-restart", { workerUid: 106 }],
      ["stable-restart", { heartbeatPolls: 0 }],
      ["stable-restored", { reader: undefined }],
      [
        "stable-restored",
        {
          reader: {
            socket: "latex-renderer-backup-control.socket",
            activated: true,
            status: true,
            idle: false,
          },
        },
      ],
      ["stable-restored", { heartbeatPolls: undefined }],
      ["stable-restart", { publicationVerified: false }],
      ["stable-restored", { commit: sha }],
      ["stable-restored", { schemaRefused: false }],
      ["stable-restored", { ciphertext: "a".repeat(64) }],
      ["stable-restored", { updaterCommit: "0".repeat(40) }],
      ["stable-restored", { recoveryPoint: "rp-1700000000001-0123456789ab" }],
      ["stable-restored", { render: false }],
      ["stable-font-user", { search: "FONT_FETCH_DENIED" }],
      ["stable-font-weekly", { probe: undefined }],
      ["stable-font-weekly", { offline: undefined }],
      ["stable-font-weekly", { automaticActive: false }],
      ["stable-font-weekly", { normal: false }],
      ["stable-font-weekly", { execution: "saved" }],
      ["stable-font-weekly", { execution: "unverified" }],
      ["stable-font-weekly", { id: 4 }],
      ["stable-font-weekly", { slot: "c".repeat(64) }],
      ["stable-font-weekly", { event: { result: "failure" } }],
    ] as const)
      expect(accepts(replace(phase, change))).toBe(false);
  },
);

it("collects only fixed Worker codes after each guest journal boundary", () => {
  const read = vi
    .fn<(args: string[]) => string>(() => "")
    .mockReturnValueOnce(JSON.stringify({ __CURSOR: "start" }))
    .mockReturnValueOnce(
      [
        "font-ci engine",
        "font-ci create\nprivate",
        "font-ci /secret",
        "font-ci exchange",
        "font-ci cleanup",
        "font-ci verify",
        "font-ci runtime",
        ["font-ci wait"],
      ]
        .map((MESSAGE, i) => JSON.stringify({ MESSAGE, __CURSOR: String(i) }))
        .join("\n"),
    )
    .mockImplementationOnce(() => {
      throw new Error("private");
    });
  const collect = workerFailures(read);
  expect(collect()).toEqual([
    "engine",
    "exchange",
    "cleanup",
    "verify",
    "runtime",
  ]);
  expect(read.mock.calls[1]?.[0]).toEqual(
    expect.arrayContaining([
      "--after-cursor=start",
      "_SYSTEMD_UNIT=latex-renderer-worker.service",
      "MESSAGE=font-ci warming",
      "MESSAGE=font-ci ready",
    ]),
  );
  expect(collect()).toEqual(["unavailable"]);
  expect(read.mock.calls[2]?.[0]).toContain("--after-cursor=7");
  expect(collect()).toEqual(["empty"]);
  const bad = vi.fn(() => "private");
  expect(workerFailures(bad)()).toEqual(["no-cursor"]);
  expect(bad).toHaveBeenCalledOnce();
});
