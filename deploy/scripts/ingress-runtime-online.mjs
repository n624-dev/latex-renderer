import fs from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { connect as tlsConnect } from "node:tls";
import { isDeepStrictEqual } from "node:util";
import { ingressIdentity } from "./ingress-candidate-host.mjs";
import { validateInstallationLanFiles } from "./ingress-lan-configuration.mjs";
import { setupIngressUnit } from "./server-setup-units.mjs";

function deny() {
  throw new Error("Unverified online ingress operation");
}

// The observer needs Linux process evidence but never a writable filesystem
// or the host's connection primitives. Its only descriptor is the TCP table.
function observerProc(verify) {
  let table;
  const config = "/etc/latex-renderer/ingress-nginx.conf";
  function close() {
    if (table !== undefined) {
      const fd = table;
      table = undefined;
      fs.closeSync(fd);
    }
  }
  const proc = Object.freeze({
    openSync(path, flags) {
      verify();
      if (
        table !== undefined ||
        !["/proc/net/tcp", "/proc/net/tcp6"].includes(path) ||
        flags !== (fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      )
        deny();
      table = fs.openSync(path, flags);
      return table;
    },
    readSync(fd, ...args) {
      verify();
      if (table === undefined || fd !== table) deny();
      return fs.readSync(fd, ...args);
    },
    closeSync(fd) {
      verify();
      if (table === undefined || fd !== table) deny();
      close();
    },
    readFileSync(path, encoding) {
      verify();
      if (
        encoding !== "utf8" ||
        typeof path !== "string" ||
        !/^\/proc\/([1-9]\d*)\/(?:stat|status|cmdline|io|task\/\1\/children)$/.test(
          path,
        )
      )
        deny();
      return fs.readFileSync(path, encoding);
    },
    readdirSync(path) {
      verify();
      if (typeof path !== "string" || !/^\/proc\/[1-9]\d*\/fd$/.test(path))
        deny();
      return fs.readdirSync(path);
    },
    readlinkSync(path) {
      verify();
      if (
        typeof path !== "string" ||
        !/^\/proc\/[1-9]\d*\/(?:exe|fd\/\d+)$/.test(path)
      )
        deny();
      return fs.readlinkSync(path);
    },
    lstatSync(path) {
      verify();
      if (
        typeof path !== "string" ||
        (path !== config &&
          (!path.endsWith(config) ||
            !/^\/proc\/[1-9]\d*\/root$/.test(path.slice(0, -config.length))))
      )
        deny();
      return fs.lstatSync(path, { bigint: true });
    },
  });
  return { proc, close };
}

// Called only under the fresh protected lock, before importing the release.
// Recovery without a journal needs no installation or probes. Only the
// admitted apply provider gets the private pre-release account lookup.
export async function selectOnline(
  gid,
  setup,
  reload,
  generation,
  verify,
  lookup,
) {
  const initial = await reload.journal();
  const apply = typeof lookup === "function";
  if (apply && initial !== null) deny();
  const environment = setup.slot("environment");
  const lanConfig = setup.slot("lanConfig");
  const files = (initial || apply) && {
    environment: await setup.read(environment),
    lanConfig: await setup.read(lanConfig),
  };
  const review = files && validateInstallationLanFiles(files);
  if (
    files &&
    (review?.mode !== "standalone" ||
      (initial && !isDeepStrictEqual(review, initial.ingress)))
  )
    deny();
  const automatic = review?.tlsProvider === "automatic";
  let application;
  if (apply) {
    const { selectApply } = await import("./ingress-runtime-apply.mjs");
    application = await selectApply(setup, review, gid, lookup);
  }
  const bridge = automatic
    ? (await import("./ingress-lan-bridge.mjs")).selectedLanBridge
    : undefined;
  const { proc, close } = observerProc(verify);
  let phase, account;
  const signalled = new Set();
  let verifiedPhase;
  let lanVerified = !automatic;

  function reviewed(input) {
    verify();
    if (
      !review ||
      (!phase && !application) ||
      !isDeepStrictEqual(input, review)
    )
      deny();
  }
  return {
    automatic,
    application,
    close,
    verifiedHealth(current) {
      return (
        current === phase &&
        current === verifiedPhase &&
        lanVerified &&
        (current === "committed" ||
          (current === "rollback-reloading" && signalled.has(current)))
      );
    },
    checkJournal(current) {
      if (current && (!review || !isDeepStrictEqual(current.ingress, review)))
        deny();
      phase = current?.phase;
    },
    checkFile(slot, value) {
      if (!phase) application?.checkInitial(slot, value);
      if (
        (slot.path === environment.path && value !== files.environment) ||
        (slot.path === lanConfig.path && value !== files.lanConfig) ||
        (slot.path === "/etc/systemd/system/" + setupIngressUnit &&
          value !== generation.ingressUnit())
      )
        deny();
    },
    compose(run, checks, exec, postStart) {
      const interfaces = () => {
        verify();
        return networkInterfaces();
      };
      function command(path, args, options) {
        verify();
        if (path === "/usr/bin/systemctl") {
          const forward = phase === "reloading" && application?.canReload();
          if (
            signalled.has(phase) ||
            (!forward && phase !== "rollback-reloading") ||
            !account
          )
            deny();
          signalled.add(phase);
        }
        const result = run(path, args, options);
        if (path === "/usr/bin/id") {
          account ??= result;
          if (
            result !== account ||
            (application && result !== String(application.binding.uid) + "\n")
          )
            deny();
        }
        return result;
      }
      const transport = {
        proc,
        postStart,
        interfaces,
        verifyIngressInterface(input, addresses) {
          reviewed(input);
          return checks.verifyIngressInterface(review, addresses);
        },
        verifyServingRoutes(input, version, { routeWorker }) {
          reviewed(input);
          verifiedPhase = undefined;
          const decision = phase;
          return checks
            .verifyServingRoutes(review, version, {
              proc,
              interfaces,
              connect,
              tlsConnect,
              request,
              routeWorker,
            })
            .then((result) => {
              if (result.routesVerified === true && decision === phase)
                verifiedPhase = phase;
              return result;
            });
        },
      };
      if (!automatic) return { run: command, transport };
      const lan = bridge(
        generation,
        () => {
          if (!account) deny();
          return ingressIdentity(
            (file, args) => command(file, args, { timeout: 5000 }),
            gid,
          );
        },
        exec,
      );
      return {
        run: command,
        transport,
        checkLanBridge(input) {
          reviewed(input);
          lanVerified = false;
          return checks
            .checkLanBridge(review, undefined, lan)
            .then((result) => {
              lanVerified = result?.coverage === "verified";
              return result;
            });
        },
      };
    },
  };
}
