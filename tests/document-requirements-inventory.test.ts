import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectDocumentRequirementsInventory } from "../deploy/scripts/document-requirements-inventory.mjs";

const runtime = `sha256:${"a".repeat(64)}`;

async function collect(failure = "") {
  const root = await mkdtemp(join(tmpdir(), "requirements-inventory-"));
  const commands = {
    tlmgr: String.raw`
      if [ "$INVENTORY_FAILURE" = tlmgr ]; then
        echo 'tlmgr: cannot create temporary directory' >&2
        exit 41
      fi
      printf 'name: luatexja\n'
    `,
    find: String.raw`
      case "$*" in
        *'*.sty'*) scan=packages; printf 'package\tluatexja-fontspec.sty\n' ;;
        *'*.cls'*) scan=classes; printf 'class\tltjsarticle.cls\n' ;;
        *) scan=fonts; printf '/texmf/Example Bold.otf\000' ;;
      esac
      if [ "$INVENTORY_FAILURE" = "$scan" ]; then
        echo "find: $scan traversal failed after partial output" >&2
        exit 42
      fi
    `,
    "fc-list": String.raw`printf 'font\tExample Sans\tRegular\t41\n'`,
    "fc-scan": String.raw`
      [ "$#" -eq 3 ] && [ "$3" = '/texmf/Example Bold.otf' ] || exit 43
      printf 'font\tExample Sans\tBold\t5b57\n'
    `,
  };
  try {
    await Promise.all(
      Object.entries(commands).map(([name, body]) =>
        writeFile(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 }),
      ),
    );
    return await collectDocumentRequirementsInventory(
      runtime,
      (args: string[]) => {
        expect(args.slice(0, -1)).toEqual([
          "run",
          "--rm",
          "--pull=never",
          "--network",
          "none",
          "--read-only",
          "--tmpfs",
          "/tmp:rw,noexec,nosuid,nodev,size=64m",
          "--entrypoint",
          "/bin/sh",
          runtime,
          "-ec",
        ]);
        return execFileSync("/bin/sh", args.slice(-2), {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10_000,
          env: {
            ...process.env,
            TMPDIR: root,
            PATH: [root, process.env.PATH ?? "/usr/bin:/bin"].join(delimiter),
            INVENTORY_FAILURE: failure,
          },
        });
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== "linux")(
  "Runtime requirements collector",
  () => {
    it("requests bounded scratch space and serializes a complete scan", async () => {
      await expect(collect()).resolves.toBe(
        JSON.stringify({
          version: 1,
          runtime,
          entries: [
            "distribution\tluatexja",
            "package\tluatexja-fontspec",
            "class\tltjsarticle",
            "font\tExample Sans\tRegular\t41",
            "font\tExample Sans\tBold\t5b57",
            "",
          ].join("\n"),
        }) + "\n",
      );
    });

    it("keeps tlmgr stderr in the failure diagnostic", async () => {
      await expect(collect("tlmgr")).rejects.toThrow(
        "tlmgr: cannot create temporary directory",
      );
    });

    it.each(["packages", "classes", "fonts"])(
      "rejects the entire inventory when the %s traversal fails after emitting entries",
      async (scan) => {
        await expect(collect(scan)).rejects.toMatchObject({
          status: 42,
          stderr: `find: ${scan} traversal failed after partial output\n`,
        });
      },
    );
  },
);
