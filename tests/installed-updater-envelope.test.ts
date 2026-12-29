import { stageUpdaterSource } from "./fixtures/packaged-updater.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { installedUpdaterEnvelope } from "../deploy/scripts/host-mutation-policy.mjs";
import {
  UpdaterSlots,
  updaterEnvelope,
} from "../deploy/scripts/updater-slots.mjs";

const roots: string[] = [];
const manifest = { version: "7.8.9-rc.4", commit: "a".repeat(40) };
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "installed-updater-envelope-"));
  roots.push(root);
  const source = join(root, "source");
  await stageUpdaterSource(source);
  const envelope = await updaterEnvelope(source, manifest);
  return { root, source, envelope };
}
it("selects and installs the complete modern controller on a staged first install", async () => {
  const { root, source, envelope } = await fixture();
  await writeFile(
    join(source, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
  );
  const selected = await installedUpdaterEnvelope(source, manifest);
  expect(selected).toEqual(envelope);
  const slots = new UpdaterSlots(
    join(root, "updater"),
    process.getuid?.() ?? 0,
  );
  const id = await slots.stage(source, selected);
  await slots.nominate(id);
  expect((await slots.state()).current).toBe(id);
  const installed = await slots.verify(id);
  const file = "deploy/scripts/host-tools.mjs";
  expect(installed.envelope.files).toHaveProperty([
    "deploy/scripts/privileged-process-output.mjs",
  ]);
  expect(
    Object.keys(installed.envelope.files).some((name) =>
      name.includes("ingress-status"),
    ),
  ).toBe(false);
  expect(Object.keys(installed.envelope.files)).toHaveLength(64);
  const contents = await readFile(join(installed.root, file), "utf8");
  const tools = JSON.parse(
    contents.slice("export default ".length, -2),
  ) as Record<string, string>;
  expect(tools["privileged-runtime.py"]).toContain(
    "def _observe_ingress_status(",
  );
  for (const name of ["privileged-runtime.py", "install-github-cli.py"])
    expect(tools[name]).toBe(
      await readFile(join(source, "deploy/scripts", name), "utf8"),
    );
  expect(
    await readFile(join(installed.root, "deploy/scripts/github-json.mjs")),
  ).toEqual(await readFile(join(source, "deploy/scripts/github-json.mjs")));
});
it("retains legacy migration when the installed release has no envelope", async () => {
  const { source } = await fixture();
  expect(await installedUpdaterEnvelope(source, manifest)).toEqual(
    await updaterEnvelope(source, manifest, true),
  );
});
it.each(["malformed", "wrong-version", "wrong-commit"])(
  "refuses %s metadata rather than silently using the incomplete legacy controller",
  async (kind) => {
    const { source, envelope } = await fixture();
    const value =
      kind === "malformed"
        ? "{"
        : JSON.stringify({
            ...envelope,
            ...(kind === "wrong-version"
              ? { version: "7.8.9-rc.3" }
              : { commit: "b".repeat(40) }),
          });
    await writeFile(join(source, ".latex-renderer-updater.json"), value);
    await expect(installedUpdaterEnvelope(source, manifest)).rejects.toThrow();
  },
);
it("still verifies declared payload hashes before nomination", async () => {
  const { root, source, envelope } = await fixture();
  await writeFile(
    join(source, ".latex-renderer-updater.json"),
    JSON.stringify(envelope),
  );
  await writeFile(
    join(source, "deploy/scripts/github-json.mjs"),
    "tampered payload",
  );
  const selected = await installedUpdaterEnvelope(source, manifest);
  const slots = new UpdaterSlots(
    join(root, "updater"),
    process.getuid?.() ?? 0,
  );
  await expect(slots.stage(source, selected)).rejects.toThrow(
    "checksum mismatch",
  );
  await expect(slots.state()).rejects.toMatchObject({ code: "ENOENT" });
});
