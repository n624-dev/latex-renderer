// Read-only observer in the installed slot, as the API account. Never create
// a request, wake a Worker, change a lease or supply an inspection result.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const {
  fontPeerUid,
  openFontWorkspace,
  readOwnedFile,
  parseDispatch,
  readFontTransfer,
  planFetchedFont,
  familyRequestLimit,
} = await import("./packages/database/dist/font-handoff.js");
const { intakeSlots } = await import("./packages/zip-validation/dist/index.js");
const api = process.getuid(),
  worker = fontPeerUid("api");
assert(api > 0 && worker > 0 && worker !== api);
const root = "/var/lib/latex-renderer/storage";
const offline = process.argv[1] === "offline";
const retirement = process.argv[1] === "retirement";
const deadline = Date.now() + (retirement ? 130000 : 220000);
console.log("ready");
async function observe() {
  while (Date.now() < deadline) {
    for (const slot of intakeSlots) {
      if (!existsSync(root + "/.zip-intake/" + slot + "/work/font-request"))
        continue;
      const directory = await openFontWorkspace(root, slot, api);
      try {
        const request = await readOwnedFile(
          directory,
          "font-request",
          api,
          familyRequestLimit,
        );
        const dispatch = parseDispatch(request);
        assert.equal(dispatch.kind, "font-fetched-v1");
        const digest = createHash("sha256").update(request).digest("hex");
        const { filename, size, sha256 } = dispatch.files[0];
        if (retirement) {
          assert.equal(dispatch.files.length, 1);
          assert.equal(filename, "Axis.ttf");
        }
        const plan = planFetchedFont({ filename, original: { size, sha256 } });
        const [bytes] = await readFontTransfer(
          directory,
          api,
          dispatch,
          Buffer.from("font-fetched-v1\n"),
        );
        if (offline) {
          // The normal request lease and the workspace go away when the
          // fetch gives up. No test process replies on the Worker's behalf.
          const start = Date.now();
          while ((await directory.stat()).nlink > 0) {
            assert(
              !existsSync("/proc/self/fd/" + directory.fd + "/font-result"),
            );
            assert(Date.now() < deadline);
            await delay(100);
          }
          const waitedMs = Date.now() - start;
          assert(waitedMs >= 1000);
          return { request: digest, original: sha256, waitedMs };
        }
        while (Date.now() < deadline) {
          const reply = await readOwnedFile(
            directory,
            "font-result",
            worker,
            65 + plan.limit,
          ).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (reply) {
            assert(reply.subarray(0, 65).equals(Buffer.from(digest + "\n")));
            if (retirement || process.argv[1] === "search") {
              for (const error of ["FONT_UNAVAILABLE", "INVALID_FONT"])
                if (reply.subarray(65).equals(Buffer.from(error)))
                  return { request: digest, original: sha256, worker, error };
            }
            const { inspection } = plan.verify(bytes, reply.subarray(65))
              .files[0];
            return {
              request: digest,
              original: sha256,
              output: inspection.output.sha256,
              worker,
            };
          }
          await delay(2);
        }
      } finally {
        await directory.close();
      }
    }
    await delay(5);
  }
  throw new Error("No scheduled fetch with verified Worker response");
}
console.log(JSON.stringify(await observe()));
