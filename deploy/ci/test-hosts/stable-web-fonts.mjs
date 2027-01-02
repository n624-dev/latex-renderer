// Exercise the two Web clients' HTTPS contracts on the disposable upgraded host.
// No browser, injected catalogue, test transport or direct database writes.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile, realpath, lstat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { ciHostname } from "../standalone-fixture.mjs";
import {
  verifiedOwnerSession,
  verifiedPasswordSession,
} from "../predecessor-recovery.mjs";
import { stage } from "./transition-stage.mjs";
import { googleAttempt } from "./stable-google.mjs";
import { checkWeekly, monitor, registration } from "./stable-weekly.mjs";

const system = "/admin/api/v1/system/";
const policy = system + "font-fetch-policy";
const fonts = "/app/api/v1/fonts/";
const transfers = fonts + "transfers";
const origin = "https://" + ciHostname;

function client({ session, csrf, csrfToken }, role, id) {
  assert(csrfToken && csrf === "__Host-latex_renderer_csrf=" + csrfToken);
  return async (path, method = "GET", body, status = 200) => {
    const html = path.endsWith("/");
    const binary = Buffer.isBuffer(body);
    const response = await globalThis.fetch(origin + path, {
      method,
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(30000),
      headers: {
        Origin: origin,
        Cookie: session + "; " + csrf,
        Accept: html ? "text/html" : "application/json",
        ...(path.startsWith(system) && {
          "X-Expected-Admin-Actor": role + ":" + encodeURIComponent(id),
        }),
        ...(method === "GET"
          ? { "X-Background-Refresh": "1" }
          : {
              "X-CSRF-Token": csrfToken,
              "Content-Type": binary
                ? "application/octet-stream"
                : "application/json",
            }),
      },
      body: binary ? body : JSON.stringify(body),
    });
    assert(
      [status].flat().includes(response.status),
      role + " " + method + " " + path + " returned " + response.status,
    );
    if (html) {
      assert.match(response.headers.get("content-type"), /^text\/html/);
      const page = await response.text();
      const area = role === "admin" ? "admin" : "app";
      assert(
        page.includes(
          role === "admin" ? 'data-page="fonts"' : 'data-app-page="fonts"',
        ),
      );
      const script = page.match(
        /<script[^>]*integrity="(sha256-[A-Za-z0-9+/=]+)"[^>]*type="module"[^>]*src="([^"]+)"/,
      );
      assert(script);
      const asset = script[2].replaceAll("&amp;", "&");
      assert(
        asset.startsWith("/" + area + "/assets/" + area + ".js?") &&
          /[?&]page=fonts&/.test(asset),
      );
      const bundle = await globalThis.fetch(origin + asset, {
        redirect: "error",
        signal: globalThis.AbortSignal.timeout(30000),
      });
      assert.equal(bundle.status, 200);
      assert.equal(
        "sha256-" +
          createHash("sha256")
            .update(Buffer.from(await bundle.arrayBuffer()))
            .digest("base64"),
        script[1],
      );
      return;
    }
    const value = await response.json();
    if (Array.isArray(status))
      return { status: response.status, code: value.error?.code };
    return value;
  };
}

async function account(owner, role) {
  const loginName = "ci-font-" + role;
  const password = randomBytes(32).toString("base64url");
  const { id } = await owner(
    "/admin/api/v1/users",
    "POST",
    {
      role,
      displayName: "CI " + role,
      authentication: { type: "password", loginName, password },
    },
    201,
  );
  assert(id);
  const api = client(
    await verifiedPasswordSession({ id, role, loginName, password }),
    role,
    id,
  );
  const scope = role === "admin" ? "shared" : "private";
  await api(role === "admin" ? "/admin/fonts/" : "/app/fonts/");
  const families = () => api(fonts + "families?scope=" + scope);
  return { id, role, scope, api, families };
}

async function providers({ families }, expected) {
  const page = await families();
  assert.equal(page.local, true);
  assert.deepEqual(page.providers.sort(), expected);
  return page.providers;
}
async function denied(actor, source, scope = actor.scope) {
  if (source === "debian-main") {
    const rejection = await actor.api(
      transfers,
      "POST",
      { scope, request: { source, query: "Abel" } },
      [400, 403],
    );
    assert.equal(
      rejection.code,
      rejection.status === 400 ? "INVALID_REQUEST" : "FONT_FETCH_DENIED",
    );
    return rejection.code;
  }
  const result = await actor.api(
    transfers,
    "POST",
    { scope, request: { source, query: "Abel" } },
    403,
  );
  assert.equal(result.error.code, "FONT_FETCH_DENIED");
}

async function permissions(admin, user, record, pid) {
  const initial = await admin.api(policy);
  assert.deepEqual(initial, {
    enabled: false,
    allowUsers: false,
    providers: ["google-fonts"],
    revision: 0,
    fontsourcePaused: false,
  });
  for (const actor of [admin, user]) {
    await providers(actor, []);
    await denied(actor, "google-fonts");
  }
  for (const name of ["debian.json", "archive-key", "InRelease", "Packages"])
    await assert.rejects(lstat("/run/latex-renderer-fonts/" + name), {
      code: "ENOENT",
    });
  for (const allowUsers of [false, true]) {
    const expectedRevision = Number(allowUsers);
    const settings = {
      enabled: true,
      providers: ["google-fonts", "fontsource"],
      allowUsers,
    };
    const saved = await admin.api(policy, "PATCH", {
      ...settings,
      expectedRevision,
    });
    assert.deepEqual(saved, {
      ...settings,
      revision: expectedRevision + 1,
      fontsourcePaused: false,
    });
    assert.deepEqual(await admin.api(policy), saved);
    await providers(admin, ["fontsource", "google-fonts"]);
    await providers(user, allowUsers ? ["google-fonts"] : []);
    if (!allowUsers) await denied(user, "google-fonts");
  }
  await denied(user, "fontsource");
  await denied(user, "google-fonts", "shared");
  const rejections = [];
  for (const actor of [admin, user])
    rejections.push(await denied(actor, "debian-main"));
  await user.api(system + "font-updates", "GET", undefined, 403);
  assert.match(
    await readFile("/etc/hosts", "utf8"),
    /^[^#\n]+[ \t]api\.github\.com[ \t]*$/m,
  );
  await record("stable-font-policy", {
    transport: "https-web-api",
    browser: false,
    bundlesVerified: true,
    adminPid: pid,
    githubRelay: true,
    initialEnabled: initial.enabled,
    initialDenied: true,
    adminOnlyDeniedUser: true,
    admin: await providers(admin, ["fontsource", "google-fonts"]),
    user: await providers(user, ["google-fonts"]),
    userSharedDenied: true,
    userUpdatesDenied: true,
    debian: "inputs-absent-and-denied",
    rejections,
  });
}

export async function transfer({ api, scope }, source) {
  const local = source === "local";
  const filename = scope === "shared" ? "Features.otf" : "Axis.ttf";
  const bytes = local
    ? await readFile("tests/fixtures/managed-fonts/" + filename)
    : undefined;
  const request = local
    ? {
        source,
        files: [
          {
            filename,
            size: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          },
        ],
      }
    : { source, query: "Abel" };
  const { transferId } = await api(transfers, "POST", { scope, request }, 202);
  assert.match(transferId, /^[0-9a-f-]{36}$/);
  const path = transfers + "/" + transferId;
  const progress = { selected: false, confirmed: false };
  const deadline = Date.now() + 240000;
  for (;;) {
    assert(Date.now() < deadline, "Font transfer timed out");
    const view = await api(path);
    assert.equal(view.transferId, transferId);
    switch (view.state) {
      case "choose": {
        assert(!local && !progress.selected);
        const index = view.candidates.findIndex((c) => c.name === "Abel");
        assert(index >= 0, "Missing exact Abel candidate");
        const { subsets } = view.candidates[index];
        if (subsets) assert(subsets.includes("latin"));
        await api(
          path + "/selection",
          "POST",
          { index, ...(subsets && { subset: "latin" }) },
          202,
        );
        progress.selected = true;
        break;
      }
      case "upload":
        assert(local);
        await api(path + "/files", "POST", bytes, 202);
        break;
      case "confirm":
        assert(scope === "shared" && !progress.confirmed);
        assert(view.sharing.shareTerms.length && view.sharing.names.length);
        if (!local) assert.deepEqual(view.sharing.names, ["Abel"]);
        await api(path + "/selection", "POST", { confirm: true }, 202);
        progress.confirmed = true;
        break;
      case "added":
        assert.equal(progress.selected, !local);
        assert.equal(progress.confirmed, scope === "shared");
        assert.match(view.fontId, /^font_[0-9a-f]{32}$/);
        return { ...progress, result: "added", fontId: view.fontId };
      case "empty":
      case "failed":
        return {
          ...progress,
          result: view.state === "empty" ? "empty" : view.error,
        };
      default:
        assert(
          ["waiting", "fetching", "inspecting", "registering"].includes(
            view.state,
          ),
        );
    }
    await delay(300);
  }
}

async function add(actor, other, source, record) {
  const { scope, role, families } = actor;
  await stage("stable-font-" + role);
  let remote;
  const receipt = await monitor("search", async () => {
    remote = await transfer(actor, source);
  });
  const fetched = remote.result === "added";
  const evidence = {
    scope,
    source,
    search: remote.result,
    selected: remote.selected,
    receipt,
  };
  console.log("stable-font search", role, evidence);
  if (!fetched) {
    console.log("QUESTION", role, source, remote);
    if (
      remote.confirmed ||
      ![
        "empty",
        "FONT_FETCH_BUSY",
        "FONT_FETCH_MISSING",
        "FONT_FETCH_CONNECTION",
        "FONT_FETCH_UNSAFE",
        "FONT_FETCH_SIZE",
      ].includes(remote.result)
    ) {
      await record("stable-font-" + role, { ...evidence, registered: null });
      throw new Error("Remote font processing failed for " + role);
    }
  }
  const added = fetched ? remote : await transfer(actor, "local");
  if (added.result !== "added") {
    await record("stable-font-" + role, {
      ...evidence,
      registered: null,
      manual: added.result,
    });
  }
  assert.equal(added.result, "added");
  const item = (await families()).items.find((i) => i.id === added.fontId);
  assert.equal(item?.scope, scope);
  assert.equal(item.state, "ready");
  assert.equal(item.source, fetched ? source : "manual");
  assert.equal(item.automaticActive, false);
  assert.equal(item.automaticReason, fetched ? "disabled" : "manual");
  const row = await registration(actor, item.id, item.source);
  if (fetched && source === "google-fonts") {
    assert.match(row.version, /^[a-f0-9]{40}$/);
    evidence.googleCommit = row.version;
    assert(receipt, "Missing Worker receipt for the Google font");
  }
  if (fetched && receipt) {
    assert.equal(receipt.original, row.original);
    assert.equal(receipt.output, row.sha256);
  }
  const visible = await other.api("/app/api/v1/fonts");
  assert.equal(visible.hasMore, false);
  assert.equal(
    visible.items.some((f) => f.id === item.id),
    scope === "shared",
  );
  // A duplicate registration is evidence for intake failure only. A failed
  // automatic switch needs a separate operation tied to a refresh event.
  const failure = await transfer(actor, fetched ? source : "local");
  assert.equal(failure.result, "FONT_CONFLICT");
  assert.equal(failure.confirmed, added.confirmed);
  assert.equal(failure.selected, added.selected);
  assert.deepEqual(await registration(actor, item.id, item.source), row);
  await record("stable-font-" + role, {
    ...evidence,
    visibleToOther: scope === "shared",
    registered: item.source,
    confirmed: added.confirmed,
    fontId: item.id,
    sha256: row.sha256,
    automaticReason: item.automaticReason,
    duplicate: failure.result,
    preserved: row.sha256,
    original: row.original,
    targetId: row.targetId,
  });
  return row;
}

export async function checkWebFonts({
  login,
  slot,
  target,
  record,
  ctl,
  show,
}) {
  await stage("stable-font-policy");
  console.log(
    "QUESTION HTTPS coverage only. Browser interaction and a full seven-day interval remain unverified.",
  );
  const unit = "latex-renderer-admin-api.service";
  const worker = "latex-renderer-worker.service";
  ctl("start", worker);
  const pid = show(unit, "MainPID");
  assert.match(pid, /^[1-9]\d*$/);
  assert.equal(
    await realpath("/proc/" + pid + "/cwd"),
    await realpath("/opt/latex-renderer/current"),
  );
  assert(
    !(await readFile("/proc/" + pid + "/environ", "utf8"))
      .split("\0")
      .some((v) => v.startsWith("NODE_OPTIONS=")),
  );
  for (const service of [unit, worker]) {
    assert.equal(
      show(service, "User"),
      service === unit ? "latex-renderer" : "latex-render-worker",
    );
    assert.equal(show(service, "Group"), "latex-renderer");
    assert.equal(show(service, "ProtectSystem"), "strict");
    assert.equal(show(service, "NoNewPrivileges"), "yes");
    assert(!show(service, "DropInPaths").includes("ci-font-clock"));
  }
  const owner = client(
    await verifiedOwnerSession(login),
    "owner",
    login.fixture.owner.id,
  );
  const admin = await account(owner, "admin");
  const user = await account(owner, "user");
  await permissions(admin, user, record, pid);
  // The two real providers can fail at different boundaries. Finish both
  // attempts and retain every failure, including a failed local fallback.
  const failures = [];
  const capture = (error) => {
    failures.push(error);
  };
  const shared = await add(admin, user, "fontsource", record).catch(capture);
  assert.equal(show(unit, "MainPID"), pid);
  // Only the product's Google Fonts reader needs direct access to
  // google/fonts. Restore the relay view before any scheduled refresh.
  await stage("stable-font-google");
  const google = await googleAttempt({ ctl, show, record }, () =>
    add(user, admin, "google-fonts", record).catch(capture),
  );
  if (!google.freshIndex)
    console.log(
      "QUESTION Google Fonts returned no fresh index. Check the user transfer result.",
    );
  await checkWeekly({
    admin,
    shared,
    slot,
    target,
    record,
    show,
    ctl,
    worker,
  }).catch(capture);
  assert.equal(show(unit, "MainPID"), google.restoredPid);
  if (failures.length)
    throw new AggregateError(failures, "Web font validation failed");
}
