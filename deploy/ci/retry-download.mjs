import { spawnSync } from "node:child_process";
import { linkSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [program, ...args] = process.argv.slice(2);
const api =
  program === "gh" &&
  args[0] === "api" &&
  args.every(
    (arg) => !arg.startsWith("-") || ["--paginate", "--jq"].includes(arg),
  );
const asset =
  program === "gh" && args[0] === "release" && args[1] === "download";
const verify =
  program === "gh" && args[0] === "attestation" && args[1] === "verify";
const pull = program === "docker" && args[0] === "pull";
if (!(api || asset || verify || pull))
  throw new Error(
    "Expected a release lookup, download, attestation check or image pull",
  );

function refused(stderr) {
  const integrity =
    /certificate|x509|signature|checksum|\bhash\b|mismatch|integrity|verification failed|failed to verify|invalid (?:attestation|digest)/i;
  const local =
    /permission|denied|forbidden|unauthorized|failed to (?:register|extract)|no space left/i;
  return integrity.test(stderr) || local.test(stderr);
}

function transient(stderr) {
  const line = stderr.trimEnd().split(/\r?\n/).at(-1);
  const status =
    /\b(?:HTTP(?:\/\d(?:\.\d)?)? |status(?: code)?[: ]+|unexpected status(?: code)? from (?:GET|HEAD) request[^\n]*: )(\d{3})\b/gi;
  for (const [, code] of stderr.matchAll(status))
    if (verify || (code !== "429" && !code.startsWith("5"))) return false;
  if (line.match(status)) return true;
  const base = process.env.CI_TRANSITION_BASE_DIGEST;
  // A native Base manifest has already been selected. Retry only a missing
  // remote layer on that exact pull, never discovery or a different digest.
  if (
    pull &&
    args.length === 2 &&
    /^sha256:[a-f0-9]{64}$/.test(base ?? "") &&
    args[1] === "ghcr.io/n624-dev/latex-renderer-texlive@" + base &&
    /^failed to copy: httpReadSeeker: failed open: could not fetch content descriptor sha256:[a-f0-9]{64} \(application\/vnd\.docker\.image\.rootfs\.diff\.tar\.gzip\) from remote: not found$/.test(
      line,
    )
  )
    return true;
  // A truncated local bundle can also report EOF. Require a network operation
  // for attestation lookups and never repeat a failed verification.
  if (verify && !/\b(?:Get|Head) "https:\/\/[^"]+": |\bdial tcp /i.test(line))
    return false;
  return /(?:^|: )(?:unexpected EOF|EOF|connection reset by peer|connection refused|i\/o timeout|TLS handshake timeout|temporary failure in name resolution|network is unreachable|context deadline exceeded)$/i.test(
    line,
  );
}

function attempt() {
  const command = [...args];
  let stage, destination, name;
  if (asset) {
    const dir = args.indexOf("--dir");
    const pattern = args.indexOf("--pattern");
    name = args[pattern + 1];
    if (
      dir < 0 ||
      pattern < 0 ||
      !name ||
      !/^[a-z0-9][a-z0-9._-]*$/i.test(name)
    )
      throw new Error("Expected a single named release asset and destination");
    destination = join(args[dir + 1], name);
    stage = mkdtempSync(join(args[dir + 1], ".download-"));
    command[dir + 1] = stage;
  }
  try {
    const result = spawnSync(program, command, {
      stdio: ["ignore", api ? "pipe" : "inherit", "pipe"],
      encoding: "utf8",
      timeout: pull ? 1_800_000 : 180_000,
      maxBuffer: 16 * 1024 ** 2,
    });
    if (result.error && result.error.code !== "ETIMEDOUT") throw result.error;
    if (stage && result.status === 0) linkSync(join(stage, name), destination);
    return result;
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
  }
}

for (let count = 1; ; count++) {
  const result = attempt();
  process.stderr.write(result.stderr);
  if (result.status === 0) {
    if (api) process.stdout.write(result.stdout);
    break;
  }
  const timedOut = result.error?.code === "ETIMEDOUT";
  if (timedOut) console.error(`${program} ${args[0]} timed out`);
  if (
    count === 3 ||
    refused(result.stderr) ||
    !(timedOut || (result.status === 1 && transient(result.stderr)))
  ) {
    process.exitCode = result.status ?? 1;
    break;
  }
  console.error(`Retrying ${program} ${args[0]} (attempt ${count + 1}/3)`);
  await sleep(count * 1000);
}
