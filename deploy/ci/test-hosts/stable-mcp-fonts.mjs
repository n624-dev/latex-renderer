import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ciHostname } from "../standalone-fixture.mjs";
import {
  readSetupDatabase,
  setupDatabasePath,
} from "../../scripts/server-setup-state.mjs";
import { stage } from "./transition-stage.mjs";
import {
  direct,
  grant,
  local,
  revokeAgent,
  remoteMetadata,
  withMcpDiagnostics,
} from "./stable-mcp-client.mjs";
import { withAgent } from "./stable-agent.mjs";
import { googleAttempt } from "./stable-google.mjs";
import { monitor, registration } from "./stable-weekly.mjs";

const name = "prepare_personal_fonts";
const source = "google-fonts";
const agentFamily = "Aboreto";
const admin = "/admin/api/v1/";
const rows = (sql, ...args) =>
  readSetupDatabase(setupDatabasePath, (db) => db.prepare(sql).all(...args));
const owned = (id) =>
  rows(
    "SELECT id FROM font_versions WHERE owner_user_id=? ORDER BY id",
    id,
  ).map((r) => r.id);
const search = (query) => ({ action: "search", source, query });
const call = (rpc, input) => rpc("tools/call", { name, arguments: input });
async function tool(rpc, operation, args) {
  const reply = await rpc("tools/call", { name: operation, arguments: args });
  const content = reply.structuredContent;
  assert(!reply.isError && content.success && content.operation === operation);
  return content.result;
}
async function catalogue(rpc, allowed) {
  const { tools } = await rpc("tools/list", {});
  const entries = tools.filter((t) => t.name === name);
  assert.equal(entries.length, Number(allowed));
  if (allowed) {
    const schema = JSON.stringify(entries[0].inputSchema);
    for (const value of [
      source,
      "github-releases",
      "fontsource",
      "search",
      "select",
    ])
      assert(schema.includes('"' + value + '"'));
    assert(!schema.includes("debian-main"));
  }
}
async function denied(rpc, input) {
  const result = await call(rpc, input);
  assert(
    result.isError === true ||
      result.structuredContent?.result?.status === "stopped",
  );
}
async function withKey(owner, user, prepare, run) {
  const service = await owner(
    admin + "service-accounts",
    "POST",
    {
      ownerUserId: user.id,
      name: "Font client " + randomBytes(6).toString("hex"),
      clientType: "mcp",
    },
    201,
  );
  const scopes = [
    "render:create",
    "render:read:own",
    "render:project:read",
    "render:fonts:read",
    "render:fonts:write",
  ];
  if (prepare) scopes.push("render:fonts:prepare");
  const key = await owner(
    admin + "service-accounts/" + service.id + "/api-keys",
    "POST",
    { name: "CI local fonts", scopes },
    201,
  );
  assert(key.apiKey && key.id);
  let revoked = false;
  const revoke = async () => {
    const reply = await owner(
      admin + "api-keys/" + key.id + "/revoke",
      "POST",
      {},
    );
    assert(reply.revoked && reply.id === key.id);
    revoked = true;
  };
  try {
    return await run(key.apiKey, revoke);
  } finally {
    if (!revoked) await revoke();
  }
}

export async function withRemote({ ctl, show, progress, route }, run) {
  const unit = "latex-renderer-remote-mcp.service";
  const socket = "latex-renderer-remote-mcp.socket";
  const before = show(unit, "ActiveState");
  const listener = show(socket, "ActiveState");
  assert(
    ["active", "inactive"].includes(before) &&
      ["active", "inactive"].includes(listener),
  );
  const previous = progress.step;
  progress.step = "mcp-" + route + "-startup";
  try {
    // A classic guest may have neither listener running. Compact uses its installed socket.
    if (before === "inactive" && listener === "inactive") ctl("start", unit);
    await remoteMetadata();
    progress.step = previous;
    return await run();
  } finally {
    if (before === "inactive") ctl("stop", unit);
    assert.equal(show(socket, "ActiveState"), listener);
    assert.equal(show(unit, "ActiveState"), before);
  }
}

function routeCheck(options, run) {
  if (options.route === "local") return run();
  return withMcpDiagnostics(options.progress, () =>
    options.route === "agent"
      ? withAgent(options, async () => {
          await remoteMetadata();
          return run();
        })
      : withRemote(options, run),
  );
}

export async function disabledMcp(options) {
  return routeCheck(options, () => checkDisabled(options));
}

async function checkDisabled(options) {
  const { owner, user, target, route } = options;
  if (route === "local") {
    await withKey(owner, user, true, (key) =>
      local(key, target, async (rpc) => {
        await catalogue(rpc, false);
        await denied(rpc, search("Actor"));
      }),
    );
  } else if (route === "agent") {
    const connection = await direct(
      await grant(user.session, true, true),
      target,
      true,
    );
    await denied(connection.rpc, search(agentFamily));
    await revokeAgent(user.session);
    await connection.revoked();
  } else {
    const { rpc } = await direct(await grant(user.session, true), target);
    await denied(rpc, search("Alata"));
  }
  assert.deepEqual(owned(user.id), []);
}

function lookupFields(reply, agent) {
  if (agent) assert(/^lrref_[\w-]+$/.test(reply.reference));
  assert(
    typeof reply.reference === "string" && /^[a-f0-9]{64}$/.test(reply.digest),
  );
  return { reference: reply.reference, digest: reply.digest };
}

export async function prepareGoogle(
  rpc,
  query,
  step,
  observe = monitor,
  agent = false,
) {
  await catalogue(rpc, true);
  for (const invalid of [
    { source: "debian-main" },
    { scope: "shared" },
    { userId: "other" },
    { query: "https://example.invalid" },
  ])
    await denied(rpc, { ...search(query), ...invalid });
  const prepare = (input) => tool(rpc, name, input);
  step("cancel");
  const cancelled = await prepare(search(query));
  assert.equal(cancelled.status, "candidates");
  const prior = lookupFields(cancelled, agent);
  assert.equal(
    (await prepare({ ...prior, action: "cancel" })).status,
    "cancellation_requested",
  );
  await denied(rpc, { ...prior, action: "select", index: 0 });
  step("search");
  const page = await prepare(search(query));
  assert.equal(page.status, "candidates");
  assert.equal(page.source, source);
  const index = page.candidates.findIndex((c) => c.name === query);
  assert(index >= 0);
  step("fetch-inspect");
  let ready;
  const receipt = await observe("search", async () => {
    ready = await prepare({
      ...lookupFields(page, agent),
      action: "select",
      index,
    });
  });
  assert(receipt && !receipt.error);
  assert(
    ready.status === "confirmation_required" &&
      ready.source === source &&
      ready.fileCount === 1 &&
      ready.names.includes(query),
  );
  step("confirm");
  const binding = lookupFields(ready, agent);
  await denied(rpc, { ...binding, action: "confirm", index });
  const confirm = { ...binding, action: "confirm" };
  const done = await prepare(confirm);
  if (done.status === "unknown" || done.status === "stopped")
    step("confirm-" + done.status);
  assert.equal(done.status, "committed");
  assert.equal(done.fontIds.length, 1);
  const [fontId] = done.fontIds;
  assert((agent ? /^lrref_[\w-]+$/ : /^font_[a-f0-9]{32}$/).test(fontId));
  step("replay");
  assert.deepEqual(await prepare({ ...binding, action: "result" }), done);
  assert.deepEqual(await prepare(confirm), done);
  return { fontId, receipt };
}

async function render(rpc, user, fontId, client, reference) {
  const [{ filename }] = rows(
    "SELECT filename FROM font_versions WHERE id=? AND owner_user_id=?",
    fontId,
    user.id,
  );
  assert.match(filename, /^[A-Za-z0-9-]+\.(ttf|otf)$/);
  const inlineSource =
    "\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{" +
    filename +
    "}\n\\begin{document}Font validation\\end{document}\n";
  const input = {
    engine: "lualatex",
    outputs: ["pdf"],
    fontIds: [reference ?? fontId],
    idempotencyKey: randomBytes(24).toString("hex"),
  };
  let job, pdf;
  if (client) {
    client.io("/usr/bin/tee", client.root + "/project/main.tex", inlineSource);
    const result = await tool(rpc, "render_project", {
      ...input,
      directory: client.root + "/project",
    });
    job = result.job;
    const path = resolve(client.root, result.artifacts.pdf);
    assert(path.startsWith(client.root + "/project/"));
    pdf = client.io("/usr/bin/cat", path);
  } else {
    job = (await tool(rpc, "create_render", { ...input, inlineSource })).job;
    const jobId = job.id;
    if (reference) assert(/^lrref_[\w-]+$/.test(jobId));
    const deadline = Date.now() + 240000;
    while (job.status !== "succeeded") {
      assert(
        Date.now() < deadline &&
          ["queued", "validating", "running"].includes(job.status),
      );
      await delay(300);
      job = (await tool(rpc, "get_render_status", { jobId, waitSeconds: 10 }))
        .job;
      assert.equal(job.id, jobId);
    }
    const uri = reference
      ? job.artifacts.find((a) => a.type === "pdf")?.resourceUri
      : "latex-renderer://jobs/" + jobId + "/output.pdf";
    if (reference) assert(/^latex-renderer:\/\/relay\/lrref_[\w-]+$/.test(uri));
    const { contents } = await rpc("resources/read", { uri });
    assert(
      contents.length === 1 &&
        contents[0].uri === uri &&
        contents[0].mimeType === "application/pdf",
    );
    pdf = Buffer.from(contents[0].blob, "base64");
  }
  assert.equal(job.status, "succeeded");
  assert(pdf.subarray(0, 5).toString() === "%PDF-");
  const digest = createHash("sha256").update(pdf).digest("hex");
  const proof = rows(
    "SELECT f.font_id,a.sha256,a.size FROM jobs j JOIN job_fonts f ON f.job_id=j.id JOIN artifacts a ON a.job_id=j.id WHERE " +
      (reference ? "a.sha256=?" : "j.id=?") +
      " AND j.user_id=? AND j.status='succeeded' AND a.type='pdf'",
    reference ? digest : job.id,
    user.id,
  );
  assert(
    proof.length === 1 &&
      proof[0].font_id === fontId &&
      proof[0].sha256 === digest &&
      proof[0].size === pdf.length,
  );
  return digest;
}

export async function checkMcp(options) {
  const { route, record } = options;
  await stage("stable-mcp-" + route);
  const agent = route === "agent";
  options.progress.step = "mcp-" + route;
  const proof = await routeCheck(options, () => exerciseMcp(options));
  await record("stable-mcp-" + route, {
    ...proof,
    ...(agent && {
      enrolled: true,
      paired: true,
      sealed: true,
      retired: true,
      guestRestored: true,
    }),
  });
}

async function exerciseMcp({
  owner,
  user,
  target,
  route,
  ctl,
  show,
  progress,
  disabled,
}) {
  const step = (value) => {
    progress.step = "mcp-" + route + "-" + value;
    delete progress.request;
  };
  const stdio = route === "local",
    agent = route === "agent",
    query = stdio ? "Actor" : agent ? agentFamily : "Alata";
  const unit = stdio
    ? "latex-renderer-internal-api.service"
    : "latex-renderer-remote-mcp.service";
  let evidence, reader;
  step("ungranted");
  const limited = async (rpc) => {
    await catalogue(rpc, false);
    await denied(rpc, search(query));
  };
  if (stdio)
    await withKey(owner, user, false, (key) => local(key, target, limited));
  else {
    const connection = await direct(
      await grant(user.session, false, agent),
      target,
      agent,
    );
    await limited(connection.rpc);
    if (agent) {
      await revokeAgent(user.session);
      await connection.revoked();
    }
  }
  assert.deepEqual(owned(user.id), []);
  const exercise = async (rpc, client) => {
    step("reader");
    let prepared;
    reader = await googleAttempt(
      { ctl, show },
      async () => {
        prepared = await prepareGoogle(rpc, query, step, monitor, agent);
        step("restore");
      },
      unit,
    );
    const { receipt } = prepared;
    const fontId = agent ? owned(user.id)[0] : prepared.fontId;
    assert(/^font_[a-f0-9]{32}$/.test(fontId));
    step("registration");
    const row = await registration(user, fontId, source);
    assert.match(row.version, /^[0-9a-f]{40}$/);
    assert.equal(row.original, receipt.original);
    assert.equal(row.sha256, receipt.output);
    assert.deepEqual(owned(user.id), [fontId]);
    step("pdf");
    const pdf = await render(
      rpc,
      user,
      fontId,
      client,
      agent ? prepared.fontId : undefined,
    );
    evidence = {
      fontId,
      scope: user.scope,
      source,
      family: query,
      googleCommit: row.version,
      receipt,
      sha256: row.sha256,
      original: row.original,
      pdf,
    };
    step("revocation");
  };
  step("authorization");
  if (stdio) {
    await withKey(owner, user, true, (key, revoke) =>
      local(key, target, async (rpc, client) => {
        await exercise(rpc, client);
        await revoke();
        await catalogue(rpc, false);
        await denied(rpc, search(query));
      }),
    );
  } else {
    const connection = await direct(
      await grant(user.session, true, agent),
      target,
      agent,
    );
    await exercise(connection.rpc);
    if (agent) await revokeAgent(user.session);
    else await owner(admin + "users/" + user.id + "/disable", "POST", {});
    await connection.revoked();
  }
  assert.deepEqual(owned(user.id), [evidence.fontId]);
  return {
    ...evidence,
    disabled,
    ungranted: true,
    explicit: true,
    revoked: true,
    replay: true,
    cancelled: true,
    debianHidden: true,
    relayUnchanged: reader.relayUnchanged,
    restored: reader.restored,
  };
}

// No egress to a production gateway and no injected DNS or relay transport.
export async function publicPrerequisites(record) {
  await stage("stable-mcp-public");
  const addresses = await lookup(ciHostname, { all: true });
  assert(
    addresses.length &&
      addresses.every((a) => a.address === "127.0.0.1" || a.address === "::1"),
  );
  // Run the installed Gateway's destination check without opening a connection.
  execFileSync(
    "/usr/sbin/runuser",
    [
      "-u",
      "latex-renderer",
      "--",
      "/usr/bin/env",
      "-i",
      "PATH=/usr/local/bin:/usr/bin:/bin",
      "/usr/local/bin/node",
      "--input-type=module",
      "--eval",
      `
   import {pinPublicHttps} from "./packages/shared/dist/public-https.js";
   const url=new URL("https://"+process.argv[1]+"/mcp");
   if(await pinPublicHttps(url,url.origin,AbortSignal.timeout(3000))!==null)process.exitCode=1;
 `,
      ciHostname,
    ],
    { cwd: "/opt/latex-renderer/current", stdio: "pipe", timeout: 10000 },
  );
  for (const path of [
    "/etc/latex-renderer-mcp-gateway/gateway.env",
    "/etc/latex-renderer/chatgpt/agent.env",
  ])
    await assert.rejects(lstat(path), { code: "ENOENT" });
  const evidence = { loopbackRejected: true, publicTransfer: false };
  await record("stable-mcp-public", evidence);
  console.log("QUESTION public MCP", evidence);
}
