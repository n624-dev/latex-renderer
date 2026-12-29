import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { stageHostMutationBoot } from "../deploy/scripts/host-mutation-policy.mjs";

it("orders protected lock provisioning and stopped recovery before both ingress listeners", async () => {
  const staged = new Map<string, string>();
  await stageHostMutationBoot((path: string, contents: string) => {
    staged.set(path, contents);
  });
  const provision = "latex-renderer-host-mutation.service";
  const recovery = "latex-renderer-authentication-recovery.service";
  const ingress = "latex-renderer-ingress.service";
  const unit = (name: string) => readFile("deploy/systemd/" + name, "utf8");
  const beforeStart = await unit(recovery);
  const override = staged.get(recovery + ".d/30-host-mutation.conf");
  const runtimeUnit = "latex-renderer-host-runtime-recovery.service";
  const runtime = await unit(runtimeUnit);
  expect(runtime).toContain("Before=" + recovery + " ");
  const refresh = "latex-renderer-host-runtime-refresh.service";
  const normal = await unit(refresh);
  expect(normal).toContain(
    "Requires=" + runtimeUnit + "\nAfter=" + runtimeUnit,
  );
  expect(normal).toContain("ProtectSystem=strict\n");
  for (const [name, source, args] of [
    [runtimeUnit, runtime, "runtime-refresh --recover"],
    [refresh, normal, "runtime-refresh"],
  ] as const) {
    const dropIn = staged.get(name + ".d/30-host-mutation.conf");
    expect(dropIn).toContain("Requires=" + provision + "\nAfter=" + provision);
    for (const policy of [source, dropIn]) {
      expect(policy).toContain("privileged-runtime.py " + args + "\n");
      expect(policy).not.toMatch(
        /systemctl|systemd-run|recover-online|ReadWritePaths=.*\/etc\//,
      );
    }
  }
  const finish = staged.get(
    "latex-renderer-authentication-recovery-finish.service.d/30-host-mutation.conf",
  );
  expect(finish).toContain("privileged-runtime.py host-boot finish\n");
  expect(finish).not.toMatch(/recover-online|post-start/);
  expect(staged.get(provision)).toContain(
    "privileged-runtime.py host-boot provision",
  );
  expect(override).toContain("Requires=" + provision + "\nAfter=" + provision);
  expect(override).toContain(
    "ReadWritePaths=/opt/latex-renderer/generation-locks\n",
  );
  for (const source of [beforeStart, override]) {
    expect(source).toContain(
      "ExecStart=/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py host-boot auth\n",
    );
    expect(source).not.toMatch(
      /systemd-run|systemctl|recover-online|host-boot finish/,
    );
  }
  expect(beforeStart).toContain("Before=" + ingress + "\n");
  expect(beforeStart).toContain("ProtectSystem=strict\n");
  expect(beforeStart).toContain("ReadWritePaths=/etc/latex-renderer ");
  expect(beforeStart).toContain("RemainAfterExit=yes\n");
  const backend = await unit(ingress);
  const front = await unit("latex-renderer-lan-https.service");
  for (const listener of [backend, front]) {
    expect(listener).toContain("Requires=" + recovery);
    expect(listener).toContain("After=network-online.target " + recovery);
    expect(listener).toContain("Type=simple\n");
    expect(listener).not.toMatch(/ExecStartPost=|recover-online/);
  }
  expect(front).toContain("Requires=" + recovery + " " + ingress + "\n");
  expect(front).toContain(
    "After=network-online.target " + recovery + " " + ingress + "\n",
  );
  expect(front).toContain(
    "ConditionPathExists=/etc/latex-renderer/lan-https-client.json\n",
  );
  for (const name of ["api", "internal-api", "standalone-gateway"]) {
    const socket = await unit("latex-renderer-" + name + ".socket");
    expect(socket).toContain("DefaultDependencies=no\n");
    expect(socket).toContain("After=" + recovery + "\nRequires=" + recovery);
    expect(socket).toContain("WantedBy=sockets.target\n");
  }
});
