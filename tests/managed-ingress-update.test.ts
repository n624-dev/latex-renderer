import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderServerIngressNginx,
  wrapManagedIngressNginx,
} from "../packages/server-setup-core/src/ingress-nginx.mjs";
import {
  ingressDigest,
  planManagedIngressMigration,
} from "../deploy/scripts/managed-ingress-layout.mjs";
import {
  managedIngressBackup,
  migrateManagedIngress,
  recoverManagedIngress,
} from "../deploy/scripts/managed-ingress-update.mjs";
import { predecessorIngress } from "./fixtures/managed-ingress.js";

const current = wrapManagedIngressNginx(
  renderServerIngressNginx({
    format: 1,
    mode: "standalone",
    publicOrigin: "https://localhost:8443",
    accessScope: "local",
    tlsProvider: "custom",
    listenAddress: "127.0.0.1",
  }),
);

describe("managed Nginx route migration", () => {
  let root: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "managed-nginx-update-"));
    path = join(root, "ingress.conf");
    await writeFile(path, predecessorIngress, { mode: 0o640 });
    await chmod(path, 0o640);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("installs the current setup output once and retains the previous file and permissions", async () => {
    const validate = vi.fn(async (staged: string) => {
      expect(await readFile(staged, "utf8")).toBe(current);
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
    });
    const reload = vi.fn(async () => {
      expect(await readFile(path, "utf8")).toBe(current);
    });
    const verify = vi.fn(async () => {});
    const options = { path, validate, reload, verify };
    expect(await migrateManagedIngress(options)).toBe("custom-tls");
    expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
      predecessorIngress,
    );
    expect((await lstat(path)).mode & 0o777).toBe(0o640);
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ origin: "https://localhost:8443" }),
    );
    expect(await migrateManagedIngress(options)).toBeNull();
    expect(validate).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
      predecessorIngress,
    );
    await expect(lstat(`${path}.update-pending`)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.each([
    predecessorIngress.replace("burst=20", "burst=99"),
    predecessorIngress.replace(
      "ssl_certificate /etc/",
      "ssl_certificate /operator/",
    ),
    predecessorIngress.replace(
      "# Generated standalone ingress;",
      "# Operator-owned standalone ingress;",
    ),
  ])(
    "keeps changed or operator-owned configurations untouched",
    async (contents) => {
      await writeFile(path, contents);
      const unused = vi.fn();
      expect(
        await migrateManagedIngress({
          path,
          validate: unused,
          reload: unused,
          verify: unused,
        }),
      ).toBeNull();
      expect(unused).not.toHaveBeenCalled();
      expect(await readFile(path, "utf8")).toBe(contents);
      await expect(lstat(managedIngressBackup(path))).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("leaves a site symlink and its target untouched", async () => {
    const link = join(root, "site.conf");
    await symlink(path, link);
    const unused = vi.fn();
    expect(
      await migrateManagedIngress({
        path: link,
        validate: unused,
        reload: unused,
        verify: unused,
      }),
    ).toBeNull();
    expect(unused).not.toHaveBeenCalled();
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(path, "utf8")).toBe(predecessorIngress);
  });

  it.each(["validate", "reload", "verify"])(
    "restores and reloads the previous file when %s fails",
    async (stage) => {
      const failure = new Error(`${stage} failed`);
      const validate = vi.fn(async () => {});
      const reload = vi.fn(async () => {});
      const verify = vi.fn(async () => {});
      const callbacks = { validate, reload, verify };
      callbacks[stage as keyof typeof callbacks].mockRejectedValueOnce(failure);
      await expect(migrateManagedIngress({ path, ...callbacks })).rejects.toBe(
        failure,
      );
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      expect(await readFile(managedIngressBackup(path), "utf8")).toBe(
        predecessorIngress,
      );
      expect(reload).toHaveBeenCalledTimes(stage === "validate" ? 1 : 2);
      await expect(lstat(`${path}.update-pending`)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it.each([true, false])(
    "recovers an interrupted migration without replacing newer edits (published=%s)",
    async (published) => {
      const backup = managedIngressBackup(path);
      await writeFile(backup, predecessorIngress, { mode: 0o640 });
      await chmod(backup, 0o640);
      const pending = `${path}.update-pending`;
      await writeFile(
        pending,
        `${ingressDigest(predecessorIngress)}\n${ingressDigest(current)}\n`,
        { mode: 0o600 },
      );
      const edited = current + "# operator edit\n";
      await writeFile(path, edited);
      await expect(recoverManagedIngress(path)).rejects.toThrow(
        "config changed",
      );
      expect(await readFile(path, "utf8")).toBe(edited);
      await writeFile(path, published ? current : predecessorIngress);
      expect(await recoverManagedIngress(path)).toBe(true);
      expect(await readFile(path, "utf8")).toBe(predecessorIngress);
      expect(await recoverManagedIngress(path)).toBe(false);
      expect(await readFile(backup, "utf8")).toBe(predecessorIngress);
    },
  );

  it("keeps a valid managed IPv6 endpoint and its reviewed client networks", () => {
    const v6 = predecessorIngress
      .replaceAll("localhost", "[::1]")
      .replace("listen 127.0.0.1:", "listen [::1]:");
    const plan = planManagedIngressMigration(v6);
    expect(plan?.origin).toBe("https://[::1]:8443");
    expect(plan?.contents).toContain("listen [::1]:8443 ssl http2;");
    expect(plan?.contents).toContain("  ::1/128 1;");
  });
});
