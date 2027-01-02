import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, expect } from "vitest";
import type * as source from "../../apps/renderer-worker/src/font-inspection.js";
import { runDocker } from "../../apps/renderer-worker/src/docker.js";

// Explicit disposable rootless CI only. Missing restrictions or compiled
// inputs must fail a requested run. Never build, fetch or relax isolation here.
export const image = process.env.FONT_INSPECTION_TEST_IMAGE;
export const loadImage = process.env.FONT_LOAD_TEST_IMAGE;
export const required = process.env.FONT_INSPECTION_REQUIRED !== undefined;
if (loadImage !== undefined && (!required || image !== undefined))
  throw new Error("Expected only the verified guest Runtime");
if (required && !/^sha256:[a-f0-9]{64}$/.test(loadImage ?? image ?? ""))
  throw new Error("Missing verified font inspection image");
// Load the same compiled Worker as the guest handoff. The ordinary source
// suite can still be collected before a workspace build.
export const worker = required
  ? ((await import(
      pathToFileURL(resolve("apps/renderer-worker/dist/font-inspection.js"))
        .href
    )) as typeof source)
  : await import("../../apps/renderer-worker/src/font-inspection.js");
export const proof = "/var/lib/font-proof/";
export const results = "/var/lib/font-test/results/";
export const config = {
  image: loadImage ?? image ?? "",
  containerUid: 10000,
  containerGid: 10000,
  jobTimeoutMs: 60000,
  seccompProfile: resolve("deploy/security/seccomp.json"),
  apparmorProfile: undefined,
};
export async function absent() {
  expect(
    (
      await runDocker([
        "ps",
        "-aq",
        "--filter",
        "name=^/latex-render-font-inspection-g0$",
      ])
    ).trim(),
  ).toBe("");
}

if (required) {
  beforeAll(async () => {
    expect(process.env.FONT_INSPECTION_REQUIRED).toBe("1");
    expect(process.cwd()).toBe("/opt/font-test");
    expect(process.execPath).toBe("/usr/lib/n624-latex/runtime/bin/node");
    const uid = process.getuid?.();
    expect(uid).toBeGreaterThan(0);
    expect(process.geteuid?.()).toBe(uid);
    expect(process.env.DOCKER_CONTEXT).toBeUndefined();
    expect(process.env.DOCKER_HOST).toBe(
      "unix:///run/user/" + String(uid) + "/docker.sock",
    );
    const expected = JSON.parse(
      readFileSync(proof + "images.json", "utf8"),
    ) as {
      daemon: string;
      candidate: { image: string };
    };
    if (loadImage !== undefined) {
      expect(readFileSync(proof + "runtime.id", "utf8").trim()).toBe(loadImage);
      const runtime = JSON.parse(
        readFileSync(proof + "runtime.json", "utf8"),
      ) as { image: string; daemon: string };
      expect(runtime.image).toBe(loadImage);
      expect(runtime.daemon).toBe(expected.daemon);
      expect(expected.candidate.image).not.toBe(loadImage);
    } else {
      expect(readFileSync(proof + "candidate.id", "utf8").trim()).toBe(image);
      expect(expected.candidate.image).toBe(image);
    }
    expect((await runDocker(["info", "--format", "{{.ID}}"])).trim()).toBe(
      expected.daemon,
    );
    expect((await runDocker(["ps", "-q"])).trim()).toBe("");
    await absent();
  }, 60000);
}
