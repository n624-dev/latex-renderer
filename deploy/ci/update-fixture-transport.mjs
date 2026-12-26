import childProcess from "node:child_process";
import { openAsBlob, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname } from "node:path";
import { fileURLToPath, URL } from "node:url";

// Loaded only by the disposable-host fixtures. Keep the production controller
// and root helper, including their archive, digest and gh verification, intact.
/**
 * @param {{ responses: Record<string, unknown>, assetUrl: string }} fixture
 * @param {string} artifact
 * @param {typeof globalThis.fetch} upstream
 * @returns {typeof globalThis.fetch}
 */
export function fixtureFetch(fixture, artifact, upstream) {
  return async (input, options) => {
    const url = String(input);
    if (Object.hasOwn(fixture.responses, url) || url === fixture.assetUrl) {
      if ((options?.method ?? "GET") !== "GET")
        throw new Error("Unexpected method for sealed release fixture");
      options?.signal?.throwIfAborted();
      if (url === fixture.assetUrl) {
        const bundle = await openAsBlob(artifact);
        return new globalThis.Response(bundle, {
          headers: { "Content-Length": String(bundle.size) },
        });
      }
      return globalThis.Response.json(fixture.responses[url]);
    }
    return upstream(input, options);
  };
}

/**
 * @param {string} command
 * @param {string[] | undefined} args
 * @param {{ releaseArgs: string[], validationArgs: string[] | null, name: string, legacyVerifier?: boolean }} fixture
 * @returns {string[] | undefined}
 */
export function validationVerifierArgs(command, args, fixture) {
  const { releaseArgs, validationArgs, name } = fixture;
  // Published predecessors use fixed package paths. Modern helpers may
  // carry the mutation lock in slot 3 and the verifier in slot 4.
  const verifier = fixture.legacyVerifier
    ? /^\/usr\/(?:local\/)?bin\/gh$/
    : /^\/proc\/self\/fd\/[34]$/;
  const bootstrap =
    /^\/opt\/latex-renderer\/updater\/stage-[a-f0-9-]{36}$/.test(
      dirname(args?.[2] ?? ""),
    );
  if (
    !validationArgs ||
    !verifier.test(command) ||
    args?.length !== releaseArgs.length ||
    basename(args[2]) !== name ||
    (!bootstrap &&
      !/^\/(?:var\/lib\/latex-renderer\/update-manager\/staging|opt\/latex-renderer\/update-staging)\/[A-Za-z0-9.-]+$/.test(
        dirname(args[2]),
      )) ||
    args[4] !==
      `${dirname(args[2])}/${bootstrap ? "attestation" : "release-attestations"}.jsonl` ||
    !releaseArgs.every(
      (value, index) => index === 2 || index === 4 || args[index] === value,
    )
  )
    return args;
  // Branch validation has its own attestation identity. The actual gh binary
  // still verifies the pinned commit, bundle, predicate and runner identity.
  return validationArgs.map((value, index) =>
    index === 2 || index === 4 ? args[index] : value,
  );
}

const entry = process.argv[1] ?? "";
if (
  entry === "/usr/local/libexec/latex-renderer-updater-controller.mjs" ||
  entry === "/usr/lib/n624-latex/server/deploy/scripts/upgrade-updater.mjs" ||
  (entry === "/usr/local/libexec/latex-renderer-updater-slot-entry.mjs" &&
    ["controller", "helper"].includes(process.argv[2])) ||
  /^\/opt\/latex-renderer\/updater\/slots\/[a-f0-9]{64}\/deploy\/scripts\/update-manager(?:-helper)?\.mjs$/.test(
    entry,
  )
) {
  const fixture = JSON.parse(
    readFileSync(new URL("./release.json", import.meta.url), "utf8"),
  );
  globalThis.fetch = fixtureFetch(
    fixture,
    fileURLToPath(new URL("./artifact.tar.gz", import.meta.url)),
    globalThis.fetch,
  );
  if (fixture.validationArgs) {
    // Translate the branch workflow identity only after guarded dispatch
    // has checked the complete release command and verifier descriptor.
    const { ChildProcess, execFileSync } = childProcess;
    const spawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function (options) {
      const [first, ...args] = options.args;
      return spawn.call(this, {
        ...options,
        args: [first, ...validationVerifierArgs(options.file, args, fixture)],
      });
    };
    childProcess.execFileSync = (file, args, options) =>
      execFileSync(file, validationVerifierArgs(file, args, fixture), options);
    syncBuiltinESMExports();
  }
}
