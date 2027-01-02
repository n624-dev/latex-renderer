import { readFile, readdir } from "node:fs/promises";
import { expect, it } from "vitest";
import { stageHostMutationBoot } from "../deploy/scripts/host-mutation-policy.mjs";

it("ships one boot trigger with no reverse dependency or listener activation", async () => {
  const unit = "latex-renderer-ingress-completion.service";
  const timer = "latex-renderer-ingress-completion.timer";
  const read = (name: string) => readFile("deploy/systemd/" + name, "utf8");
  const service = await read(unit);
  const schedule = await read(timer);
  const auth = await read("latex-renderer-authentication-recovery.service");
  expect(service.match(/^Exec.*$/gm)).toEqual([
    "ExecStart=/usr/bin/python3 -I -B -S /usr/local/libexec/privileged-runtime.py ingress-post-start",
  ]);
  expect(service.match(/^UnsetEnvironment=.*$/gm)).toEqual(
    auth.match(/^UnsetEnvironment=.*$/gm),
  );
  expect(service.match(/^ReadWritePaths=.*$/gm)).toEqual([
    "ReadWritePaths=-/etc/latex-renderer/installation-transaction",
  ]);
  for (const property of [
    "Type=oneshot",
    "TimeoutStartSec=2min",
    "KillMode=control-group",
    "NoNewPrivileges=true",
    "PrivateTmp=true",
    "ProtectHome=true",
    "ProtectSystem=strict",
    "User=root",
    "Group=latex-renderer",
    "After=multi-user.target latex-renderer-authentication-recovery.service",
  ])
    expect(service.split("\n")).toContain(property);
  expect(schedule.match(/^(?:On\w+|Unit|RemainAfterElapse)=.*$/gm)).toEqual([
    "OnBootSec=15s",
    "RemainAfterElapse=yes",
    "Unit=" + unit,
  ]);
  expect(service + schedule).not.toMatch(
    /^(?:Wants|Requires|Before|PartOf|BindsTo|Restart|WantedBy|RequiredBy|AmbientCapabilities)=|systemctl|systemd-run|lan-https|ingress\.service/m,
  );
  for (const name of await readdir("deploy/systemd")) {
    if (name === timer || !/\.(service|timer|socket|path)$/.test(name))
      continue;
    expect(await read(name)).not.toContain(unit);
    expect(await read(name)).not.toContain(timer);
  }
  const install = await readFile("deploy/scripts/prepare-host.sh", "utf8");
  expect(install).toContain("timer=" + timer);
  expect(install).toContain("wants=/etc/systemd/system/timers.target.wants");
  expect(install).toContain('ln -sT "../$timer" "$wants/$timer"');
  expect(install).not.toMatch(/systemctl .*ingress-completion/);
});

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
