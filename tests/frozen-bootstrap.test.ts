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
  for (const path of [
    "scripts/n624-latex-server", "scripts/bootstrap-published-host",
    "scripts/upgrade-updater", "ci/published-release",
  ]) {
    const source = readFileSync(`deploy/${path}.mjs`, "utf8");
    expect(source).toContain("managed-release.mjs");
    expect(source).not.toContain("published-release.mjs");
  }
  expect(readFileSync("deploy/apt/build-package.mjs", "utf8")).not.toContain("published-release.mjs");
  expect(readFileSync("deploy/scripts/managed-release.mjs", "utf8")).not.toContain("published-release.mjs");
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
        `format('["legacy","installed","previous-stable","compact-origin","predecessor","managed-predecessor","policy-predecessor"{0}]'`,
      );
      expect(workflow).toContain("default: all");
    }
    expect(workflow).toContain("CI_UPDATE_BASELINE: ${{ matrix.baseline }}");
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

// Full-history checkouts exercise the byte layouts shipped by each predecessor.
for (const tag of ["v1.3.4-rc.6", "v1.3.5-rc.1", "v1.3.5-rc.2"]) {
  const available =
    spawnSync(
      "git",
      ["cat-file", "-e", `${tag}:deploy/scripts/updater-bootstrap.mjs`],
      { stdio: "ignore" },
    ).status === 0;
  it.skipIf(process.platform !== "linux" || !available)(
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
}
