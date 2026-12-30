import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { generateManagedIngressFiles } from "../../packages/server-setup-core/src/ingress-management.mjs";
import { parseCertificateChain } from "../../packages/server-setup-core/src/ingress-tls.mjs";
import { profileRecord } from "../../packages/server-setup-core/src/profile-shape.mjs";
import { standaloneTemplateVersion } from "../../packages/server-setup-core/src/public-routing-nginx.mjs";
import { importServerSetupReview } from "../../packages/server-setup-core/src/runtime-review.mjs";
import { checkRemoteMcp } from "./check-remote-mcp.mjs";
import { verifyServingRoutes } from "./ingress-serving-routes.mjs";
import { installationSnapshotDigest } from "./server-install-transaction.mjs";

function requireProof(value) {
  if (!value) throw new Error("Unverified public address destination");
}

async function json(response, status) {
  requireProof(response.status === status);
  const reader = response.body.getReader();
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      requireProof(length <= 8192);
      chunks.push(value);
    }
    return JSON.parse(
      new globalThis.TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(chunks),
      ),
    );
  } finally {
    await reader.cancel();
  }
}

function digest(value) {
  requireProof(typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
  return value;
}

// The trusted reader must derive each event from the challenged sign-in
// and live session. Never accept browser-supplied assertions or tokens.
function ownerProof(evidence, challenge, auth, leaf, adminApiUrl) {
  const { origin, challengeSha256, issuedAt } = challenge;
  const expected = {
    ...challenge,
    trustedLeaf: leaf.fingerprint256,
    adminApiUrl,
    password: null,
    oidc: null,
    admin: null,
  };
  profileRecord(evidence, "Destination proof", Object.keys(expected));
  const now = Date.now();
  function event(record, fields) {
    profileRecord(record, "Owner event", [
      "challengeSha256",
      "ownerIdSha256",
      "sessionSha256",
      "at",
      ...Object.keys(fields),
    ]);
    const { at, ownerIdSha256, sessionSha256 } = record;
    requireProof(Number.isSafeInteger(at) && issuedAt <= at && at <= now);
    return {
      challengeSha256,
      ownerIdSha256: digest(ownerIdSha256),
      sessionSha256: digest(sessionSha256),
      at,
      ...fields,
    };
  }
  if (auth.passwordEnabled)
    expected.password = event(evidence.password, { event: "password-login" });
  if (auth.oidcEnabled)
    expected.oidc = event(evidence.oidc, {
      event: "oidc-callback",
      callback: origin + "/auth/oidc/callback",
      clientSha256: installationSnapshotDigest([
        auth.oidc.issuer,
        auth.oidc.clientId,
      ]),
    });
  const admin = event(evidence.admin, {
    method: "GET",
    url: origin + "/admin/api/v1/me",
    status: 200,
    role: "owner",
  });
  expected.admin = admin;
  const sessions = new Set();
  for (const login of [expected.password, expected.oidc]) {
    if (!login) continue;
    requireProof(
      login.ownerIdSha256 === admin.ownerIdSha256 &&
        login.at <= admin.at &&
        !sessions.has(login.sessionSha256),
    );
    sessions.add(login.sessionSha256);
  }
  requireProof(
    sessions.has(admin.sessionSha256) && isDeepStrictEqual(evidence, expected),
  );
  // Keep a snapshot independent of objects retained by the reader.
  return {
    ownerIdSha256: admin.ownerIdSha256,
    sha256: installationSnapshotDigest(expected),
  };
}

async function bounded(signal, live, operation) {
  signal.throwIfAborted();
  live();
  let abort;
  const deadline = new Promise((_, reject) => {
    abort = () => reject(new Error("Destination verification interrupted"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([operation(), deadline]);
    signal.throwIfAborted();
    live();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// The observer belongs to the locked host. There is deliberately no ambient
// fetch, login, credential, render job or provider registration fallback.
/** @param {(name: string) => void} [stage] */
export async function verifyReturnDestination(
  journal,
  { observer, ownerSha256, confirm },
  start,
  installed,
  stage = undefined,
) {
  stage?.("routes");
  const files = journal.after;
  const { ingress, authentication } = importServerSetupReview(
    files.environment,
  ).deployment;
  const auth = authentication.authentication;
  const origin = ingress.publicOrigin;
  stage?.("routes-generate");
  const generated = generateManagedIngressFiles(ingress);
  requireProof(
    ingress.mode === "standalone" && ingress.tlsProvider === "custom",
  );
  stage?.("routes-nginx");
  requireProof(generated.nginx === files.nginx);
  stage?.("routes-management");
  requireProof(generated.ingressManagement === files.ingressManagement);
  stage?.("routes-auth");
  requireProof(
    auth.backend === "native" &&
      (auth.passwordEnabled || auth.oidcEnabled) &&
      (!auth.oidcEnabled || files.oidcSecret?.trim()),
  );
  stage?.("routes-certificate");
  const [leaf] = parseCertificateChain(files.certificate);
  stage?.("routes-open");
  const transport = observer.open ? observer.open(journal, stage) : observer;
  stage?.("routes-window");
  const windowMs = 5 * 60 * 1000;
  const expiresAt = start.wall + windowMs;
  const until = start.monotonic + windowMs;
  function remaining() {
    const now = Date.now();
    const elapsed = globalThis.performance.now();
    const left = Math.min(expiresAt - now, until - elapsed);
    requireProof(now >= start.wall && elapsed >= start.monotonic && left > 0);
    return Math.ceil(left);
  }
  const budget = Math.min(30000, remaining());
  const probeEnd = globalThis.performance.now() + budget;
  const signal = globalThis.AbortSignal.timeout(budget);
  function live() {
    signal.throwIfAborted();
    remaining();
    requireProof(globalThis.performance.now() < probeEnd);
  }

  async function request(url, options = {}) {
    live();
    requireProof(new globalThis.URL(url).origin === origin);
    const response = await transport.request(url, {
      ...options,
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: options.signal
        ? globalThis.AbortSignal.any([options.signal, signal])
        : signal,
    });
    live();
    requireProof(
      response.url === url &&
        response.redirected === false &&
        !response.headers.has("location") &&
        !response.headers.has("set-cookie") &&
        !response.headers.has("mcp-session-id") &&
        response.headers.get("content-type")?.split(";", 1)[0] ===
          "application/json",
    );
    return response;
  }

  stage?.("routes-origin");
  const io = transport.serving(origin);
  let worker;
  await bounded(signal, live, async () => {
    const routes = await verifyServingRoutes(
      ingress,
      standaloneTemplateVersion,
      {
        ...io,
        routeStage: stage,
        async routeWorker(review, version) {
          const current = await io.routeWorker(review, version, stage);
          if (current && !worker) worker = { ...current };
          return current;
        },
        // The route verifier checks SNI, trust and process ownership. Also
        // require the installed leaf on every actual request socket.
        request(options, mark = undefined) {
          mark?.("leaf-read");
          const socket = options.createConnection();
          const peer = socket.getPeerX509Certificate();
          mark?.("leaf-match");
          requireProof(peer && peer.fingerprint256 === leaf.fingerprint256);
          mark?.("send");
          return mark && observer.open
            ? io.request(options, mark)
            : io.request(options);
        },
      },
      signal,
    );
    stage?.("routes-result");
    requireProof(
      routes.routesVerified &&
        routes.templateVerified &&
        routes.generationSha256 === worker.generationSha256,
    );
    stage?.("config");
    const response = await request(origin + "/auth/config");
    const config = await json(response, 200);
    requireProof(
      response.headers.get("x-renderer-access") === "open" &&
        config.publicOrigin === origin &&
        config.backend === auth.backend &&
        config.loginPath ===
          (auth.passwordEnabled ? "/login/" : "/auth/oidc/start") &&
        isDeepStrictEqual(config.methods, [
          ...(auth.passwordEnabled ? [{ id: "password" }] : []),
          ...(auth.oidcEnabled
            ? [{ id: "oidc", displayName: auth.oidc.displayName ?? "OIDC" }]
            : []),
        ]),
    );
    // ADMIN_API_URL controls publication. Both standalone aliases must
    // still reach the protected Admin API even when the URL is omitted.
    for (const path of ["/admin/api/v1/me", "/admin/v1/me"]) {
      stage?.(path === "/admin/api/v1/me" ? "admin" : "legacy-admin");
      const denial = await json(await request(origin + path), 401);
      requireProof(denial.error?.code === "LOGIN_REQUIRED");
    }
    stage?.("mcp");
    requireProof((await checkRemoteMcp(origin, request)).ok);
    // Passive readiness includes an idle worker with no demand. Neither
    // running nor idle is evidence of an actual successful render.
    stage?.("rendering");
    const rendering = await json(
      await request(origin + "/health/rendering"),
      200,
    );
    requireProof(
      rendering.api === true &&
        rendering.rendering === true &&
        ["running", "idle"].includes(rendering.worker) &&
        !Object.hasOwn(rendering, "workerReason"),
    );
    live();
  });

  const target = {
    origin,
    accessScope: ingress.accessScope,
    generation: journal.id,
    issuedAt: Date.now(),
    expiresAt,
  };
  const challenge = Object.freeze({
    ...target,
    challengeSha256: installationSnapshotDigest({
      ...target,
      nonce: randomBytes(32).toString("hex"),
      transition: journal.publicAddressReturn.transitionSha256,
      phase: journal.phase,
      ownerSha256,
      worker,
    }),
  });

  // Keep the wait alive even if the reader has no active handles. An
  // unresponsive callback cannot extend the window or resume a late commit.
  async function wait(operation) {
    const controller = new globalThis.AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), remaining());
    try {
      return await bounded(controller.signal, remaining, () =>
        operation(controller.signal),
      );
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
  const { attest } = observer;
  async function read(operation) {
    const evidence = await wait((signal) =>
      attest(challenge, signal, operation, transport.ownerProbe),
    );
    return ownerProof(
      evidence,
      challenge,
      auth,
      leaf,
      authentication.deployment.adminApiUrl ?? null,
    );
  }
  const proof = await read("collect");
  async function recheck() {
    requireProof((await read("recheck")).sha256 === proof.sha256);
    await wait(async () => {
      await installed(proof.ownerIdSha256);
      requireProof(
        isDeepStrictEqual(
          worker,
          await io.routeWorker(ingress, standaloneTemplateVersion),
        ),
      );
    });
    remaining();
  }
  await recheck();
  // Foreground committed recovery verifies the destination again. It
  // cannot reopen a decision or issue another permission to commit.
  if (journal.phase === "committed") return;
  const details = {
    currentOrigin: importServerSetupReview(journal.before.environment)
      .deployment.ingress.publicOrigin,
    destinationOrigin: origin,
    generation: journal.id,
    accessScope: ingress.accessScope,
    methods: Object.freeze([
      ...(auth.passwordEnabled ? ["password"] : []),
      ...(auth.oidcEnabled ? ["oidc"] : []),
    ]),
    adminRead: origin + "/admin/api/v1/me",
    expiresAt,
  };
  const confirmationSha256 = installationSnapshotDigest({ details, proof });
  const review = Object.freeze({ ...details, confirmationSha256 });
  requireProof(
    (await wait((signal) => confirm(review, signal))) === confirmationSha256,
  );
  await recheck();
  let used = false;
  let ready = false;
  return {
    async beforeRename() {
      requireProof(!used);
      used = true;
      await recheck();
      ready = true;
    },
    atRename() {
      requireProof(ready);
      ready = false;
      remaining();
    },
  };
}
