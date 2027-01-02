import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { sha256Hex } from "@latex-renderer/shared";
import {
  fontInputs,
  debianInputs,
} from "../apps/admin-api/src/services/font-inputs.js";
import { offlineSigningKeys } from "./helpers/offline-signing.js";
import {
  includeDebianInAdapterTest,
  transferFixture,
} from "./helpers/font-transfer.js";
import { debianFixture } from "./helpers/debian-font.js";
import { defined } from "./helpers/assert-defined.js";

it.runIf(process.env.CI === "true" && process.platform === "linux")(
  "loads a signed Debian index through service startup and refuses altered host files",
  async () => {
    const { gpg, pin, subkey, close } = offlineSigningKeys();
    onTestFinished(close);
    const { metadata, policy } = debianFixture(
      Math.floor(Date.now() / 1000) * 1000,
    );
    const key = gpg(["--armor", "--export", pin]);
    const { release, packages } = metadata();
    const signed = gpg(
      [
        "--local-user",
        pin,
        "--digest-algo",
        "SHA256",
        "--clearsign",
        "--output",
        "-",
      ],
      release.bytes,
    );
    const trust = {
      suite: policy.suite,
      codename: policy.codename,
      architecture: policy.architecture,
      keySha256: sha256Hex(key),
      primaryFingerprint: pin,
      signerFingerprint: subkey,
      trustExpiresAt: policy.trustExpiresAt,
      minimumReleaseDate: policy.minimumReleaseDate,
    };
    const f = await transferFixture("admin", ({ storageRoot }) => {
      for (const [name, data] of Object.entries({
        "archive-key": key,
        "debian.json": JSON.stringify(trust),
        InRelease: signed,
        Packages: packages.bytes,
      }))
        writeFileSync(join(storageRoot, name), data, { mode: 0o640 });
    });
    f.policy();
    const root = f.deps.storageRoot;
    const inputs = fontInputs(root, defined(process.geteuid?.()));
    expect(f.deps.fontFamilyIntake?.debian).toBeDefined();
    const page = await f.request("GET", "families");
    expect(page.status).toBe(200);
    const { providers } = (await page.json()) as { providers: string[] };
    expect(Array.isArray(providers)).toBe(true);
    expect(providers).toContain("google-fonts");
    expect(providers).not.toContain("debian-main");
    for (const request of [
      { source: "debian-main", query: "axis" },
      { source: "debian-main", packageName: "fonts-axis" },
    ])
      expect(
        (await f.request("POST", "transfers", { scope: "private", request }))
          .status,
      ).toBe(400);
    includeDebianInAdapterTest();
    const search = async () => {
      const response = await f.request("POST", "transfers", {
        scope: "private",
        request: { source: "debian-main", query: "axis" },
      });
      expect(response.status).toBe(202);
      return ((await response.json()) as { transferId: string }).transferId;
    };
    const first = await search();
    expect(await f.status(first, "choose")).toMatchObject({
      candidates: [{ name: "fonts-axis" }],
    });
    await f.request("DELETE", "transfers/" + first);
    await f.status(first, "cancelled");
    writeFileSync(
      join(root, "Packages"),
      Buffer.from(packages.bytes.toString().replace("Example", "Changed")),
    );
    await f.status(await search(), "failed");
    writeFileSync(join(root, "Packages"), packages.bytes);
    writeFileSync(join(root, "InRelease"), signed.subarray(0, -1));
    await f.status(await search(), "failed");
    writeFileSync(join(root, "archive-key"), Buffer.from("wrong key"));
    expect(debianInputs(inputs)).toBeUndefined();
    writeFileSync(join(root, "archive-key"), key);
    chmodSync(join(root, "archive-key"), 0o664);
    expect(debianInputs(inputs)).toBeUndefined();
    symlinkSync("debian.json", join(root, "linked"));
    expect(() => inputs.read("linked")).toThrow();
    writeFileSync(
      join(root, "debian.json"),
      JSON.stringify({ ...trust, trustExpiresAt: Date.now() - 1 }),
    );
    expect(
      (
        await f.request("POST", "transfers", {
          scope: "private",
          request: { source: "debian-main", query: "axis" },
        })
      ).status,
    ).toBe(403);
    expect(f.fetched).not.toHaveBeenCalled();
  },
  30000,
);
