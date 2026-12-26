import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { verifyBootstrap } from "../deploy/ci/current-stable.mjs";
import { installUpdaterBootstrap } from "../deploy/scripts/install-updater-bootstrap.mjs";
import { UpdaterSlots } from "../deploy/scripts/updater-slots.mjs";

// Unchanged modules from the published bootstrap protocol.
const frozen = {
  "updater-bootstrap.mjs":
    "ec59e9d2ead82c24b2ee1cbad27eb205c1824f87c5689764c19ae51f3d43b561",
  "updater-entry.mjs":
    "330b972ad055a815f0c7c2972f09aa853e604dafe176dbcdf35943eead841ac0",
  "updater-slots.mjs":
    "402ebdba9d848bf80ef461ef4c1a8fd8a055cb2248a54ac19c28ded4ca81fd8e",
  "published-release.mjs":
    "8c9d729f8ebc09cc520fa856a5185594bfbc717966cdc1fa7af39643dda771c8",
  "release-attestation.mjs":
    "b7acdd46acb37e89147776000801ea709410585e37d0e733b8c3c40f05a85131",
  "release-version.mjs":
    "d7a4ef1be08e3b6eadaabd007731b7d560f9bc6e110e82151542a6591f512eb6",
  "release-archive.mjs":
    "3a764abbbea928ed7a598154602d06dc2cc5797dacfc6d2c07bb3018d58bd298",
};

it.each(Object.entries(frozen))(
  "preserves installed bootstrap-v1 bytes: %s",
  (name, hash) => {
    expect(
      createHash("sha256")
        .update(readFileSync(`deploy/scripts/${name}`))
        .digest("hex"),
    ).toBe(hash);
  },
);

it("uses the shared managed verifier for package, bootstrap and CI downloads", () => {
  execFileSync(process.execPath, [
    "tests/fixtures/managed-download-dispatch.mjs",
  ]);
});

it("runs the historical baseline lanes", () => {
  const entry = readFileSync("deploy/ci/update-e2e.mjs", "utf8");
  expect(entry).toContain('from "./update-baseline.mjs"');
  const baseline = readFileSync("deploy/ci/update-baseline.mjs", "utf8");
  expect(baseline).toContain('from "./published-release.mjs"');
  expect(baseline).toContain('installed: `v${[1, 3, 5].join(".")}-rc.1`');
  for (const name of ["server-release", "server-update-validation"]) {
    const workflow = readFileSync(`.github/workflows/${name}.yml`, "utf8");
    if (name === "server-release") {
      expect(workflow).toContain(
        `'["legacy","installed","configured-predecessor"]'`,
      );
      expect(workflow).toContain(`'["legacy","installed"]'`);
    } else {
      expect(workflow).toContain(
        `format('["legacy","installed","current-stable","previous-stable","compact-origin","predecessor","managed-predecessor","policy-predecessor"{0}{1}]'`,
      );
      expect(workflow).toContain("default: all");
    }
    expect(workflow).toMatch(
      /CI_UPDATE_BASELINE: \$\{\{ (?:matrix\.baseline == 'idle' && 'installed' \|\| )?matrix\.baseline \}\}/,
    );
    expect(workflow).toContain('CI_UPDATE_BASELINE="$CI_UPDATE_BASELINE"');
  }
});

const modules = [...Object.keys(frozen), "mutation-lock.mjs"];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "updater-bootstrap-"));
  const source = join(root, "candidate");
  const scripts = join(source, "deploy/scripts");
  const slots = new UpdaterSlots(join(root, "updater"));
  await slots.initialize();
  const bootstrap = join(slots.root, "bootstrap-v1");
  await mkdir(bootstrap, { mode: 0o755 });
  await mkdir(scripts, { recursive: true });
  for (const name of modules)
    await writeFile(
      join(scripts, name),
      await readFile(join("deploy/scripts", name)),
      { mode: 0o644 },
    );
  return { root, source, slots, bootstrap };
}

it("checks the entire installed bootstrap without repairing missing or different modules", async () => {
  const f = await fixture();
  try {
    for (const name of modules)
      await writeFile(
        join(f.bootstrap, name),
        await readFile(join(f.source, "deploy/scripts", name)),
      );
    await verifyBootstrap(f.bootstrap, f.source);
    const lock = join(f.bootstrap, "mutation-lock.mjs");
    await writeFile(lock, "unexpected");
    await expect(verifyBootstrap(f.bootstrap, f.source)).rejects.toThrow(
      /differs: mutation-lock/,
    );
    expect(await readFile(lock, "utf8")).toBe("unexpected");
    await rm(lock);
    await expect(verifyBootstrap(f.bootstrap, f.source)).rejects.toThrow();
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

it("resumes bootstrap installation and preserves matching installed modules", async () => {
  const f = await fixture();
  try {
    const prepareHost = vi
      .fn<() => Promise<void>>()
      .mockResolvedValue(undefined);
    const writeModule = f.slots.atomic.bind(f.slots);
    const atomic = vi.spyOn(f.slots, "atomic");
    atomic
      .mockImplementationOnce(writeModule)
      .mockRejectedValueOnce(new Error("interrupted"));
    await expect(
      installUpdaterBootstrap(f.source, f.slots, prepareHost),
    ).rejects.toThrow("interrupted");
    const installed = join(f.bootstrap, "updater-entry.mjs");
    const { ino } = await lstat(installed);
    await installUpdaterBootstrap(f.source, f.slots, prepareHost);
    expect((await lstat(installed)).ino).toBe(ino);
    atomic.mockClear();
    await installUpdaterBootstrap(f.source, f.slots, prepareHost);
    expect(atomic).not.toHaveBeenCalled();
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

it("rejects unrecognized installed modules before preparing the host", async () => {
  const f = await fixture();
  try {
    const prepareHost = vi.fn<() => Promise<void>>();
    const installed = join(f.bootstrap, "mutation-lock.mjs");
    await writeFile(installed, "export const unexpected = true;\n", {
      mode: 0o644,
    });
    await expect(
      installUpdaterBootstrap(f.source, f.slots, prepareHost),
    ).rejects.toThrow("explicit bootstrap migration required");
    expect(prepareHost).not.toHaveBeenCalled();
    expect(await readFile(installed, "utf8")).toBe(
      "export const unexpected = true;\n",
    );
    await expect(
      lstat(join(f.bootstrap, "updater-entry.mjs")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

// Every published release may be the source of an update. Full-history
// checkouts exercise each distinct bootstrap layout, including new releases.
const layouts = new Map<string, string>();
const releaseTags = spawnSync(
  "git",
  ["tag", "--list", "v1.*", "--sort=version:refname"],
  { encoding: "utf8" },
).stdout.split("\n");
for (const tag of releaseTags) {
  if (!/^v1\.\d+\.\d+(?:-rc\.\d+)?$/.test(tag)) continue;
  const blobs = spawnSync(
    "git",
    ["rev-parse", ...modules.map((name) => `${tag}:deploy/scripts/${name}`)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  // Releases before v1.3.4 have no bootstrap.
  if (blobs.status === 0 && !layouts.has(blobs.stdout))
    layouts.set(blobs.stdout, tag);
}

it.skipIf(!layouts.size)("finds each published bootstrap layout", () => {
  const published = [...layouts.keys()].map(
    (blobs) => blobs.trim().split("\n").at(-1) ?? "",
  );
  const hashes = published.map((blob) =>
    createHash("sha256")
      .update(execFileSync("git", ["cat-file", "blob", blob]))
      .digest("hex"),
  );
  // Current Stable layout and the reformatted copy shipped in v1.9.0-rc.1.
  expect(hashes).toContain(
    "baf792a172fdd2e7cc8af330167ccfa8aad9413a13fe45d217f91e4ae40c1883",
  );
  expect(hashes).toContain(
    "22316f48ecbcecd49f05e84a99988912904b814f62b4e5257801a23bdd2dff26",
  );
});

for (const tag of layouts.values())
  it.skipIf(process.platform !== "linux")(
    `updates installed bootstrap ${tag}`,
    async () => {
      const f = await fixture();
      try {
        for (const name of modules)
          await writeFile(
            join(f.bootstrap, name),
            execFileSync("git", ["show", `${tag}:deploy/scripts/${name}`]),
            { mode: 0o644 },
          );
        await installUpdaterBootstrap(f.source, f.slots, async () => {});
        for (const name of modules)
          expect(await readFile(join(f.bootstrap, name))).toEqual(
            await readFile(join(f.source, "deploy/scripts", name)),
          );
      } finally {
        await rm(f.root, { recursive: true, force: true });
      }
    },
  );
