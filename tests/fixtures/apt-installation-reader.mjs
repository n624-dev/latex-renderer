import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

// Native Node resolution in the extracted server, outside the test runner.
const [, , directory, kind] = process.argv;
const root = await fs.realpath(directory);
const parent = dirname(root);
const { lstat } = fs;
fs.lstat = (path, options) =>
  lstat(parent.startsWith(path + "/") ? "/" : path, options);
syncBuiltinESMExports();

const script = (name) => pathToFileURL(resolve("deploy/scripts", name)).href;
const attempted = [];
registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== "./public-address-return-store.mjs")
      return next(specifier, context);
    try {
      return next(specifier, context);
    } catch (error) {
      attempted.push([context.parentURL, error.code]);
      throw error;
    }
  },
});
const { ServerInstallStore, installationJournalSlots } = await import(
  script("server-install-store.mjs")
);
const store = new ServerInstallStore(
  root,
  installationJournalSlots,
  process.getuid(),
);
const slot = store.journalSlot();
store.journalSlot = () => ({ ...slot, gid: process.getgid() });
if (kind === "legacy") {
  const journal = await store.journal();
  assert(
    JSON.stringify(journal) ===
      JSON.stringify(JSON.parse(await fs.readFile(slot.path, "utf8"))),
  );
  assert.equal(attempted.length, 0);
} else {
  assert.equal(kind, "intent");
  await assert.rejects(
    store.journal(),
    (error) =>
      error.message === "Invalid installation recovery journal" && !error.cause,
  );
  assert.deepEqual(attempted, [
    [script("server-install-transaction.mjs"), "ERR_MODULE_NOT_FOUND"],
  ]);
}
