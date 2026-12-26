import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";

// Called only after provision-update-host's disposable-host checks. Never used
// by the production installer. Keep the repository scoped to its own keyring.
export async function configureDockerRepository(
  run,
  architecture = process.arch,
) {
  const debianArchitecture = { x64: "amd64", arm64: "arm64" }[architecture];
  const release = await readFile("/etc/os-release", "utf8");
  const debian =
    /^ID=debian$/m.test(release) && /^VERSION_CODENAME=trixie$/m.test(release);
  const ubuntu =
    /^ID=(?:ubuntu|"ubuntu")$/m.test(release) &&
    /^VERSION_CODENAME=(?:noble|"noble")$/m.test(release);
  if ((!debian && !ubuntu) || !debianArchitecture)
    throw new Error(
      "Release E2E requires a Debian 13 or Ubuntu 24.04 amd64 or arm64 runner",
    );

  await mkdir("/etc/apt/keyrings", { recursive: true, mode: 0o755 });
  run("/usr/bin/curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--location",
    "--proto",
    "=https",
    "--proto-redir",
    "=https",
    "--max-time",
    "60",
    "--retry",
    "2",
    "--output",
    "/etc/apt/keyrings/latex-renderer-ci-docker.asc",
    `https://download.docker.com/linux/${debian ? "debian" : "ubuntu"}/gpg`,
  ]);
  await chmod("/etc/apt/keyrings/latex-renderer-ci-docker.asc", 0o644);
  await writeFile(
    "/etc/apt/sources.list.d/latex-renderer-ci-docker.sources",
    "Types: deb\n" +
      `URIs: https://download.docker.com/linux/${debian ? "debian" : "ubuntu"}\n` +
      `Suites: ${debian ? "trixie" : "noble"}\n` +
      "Components: stable\n" +
      `Architectures: ${debianArchitecture}\n` +
      "Signed-By: /etc/apt/keyrings/latex-renderer-ci-docker.asc\n",
    { mode: 0o644, flag: "wx" },
  );
  run("/usr/bin/apt-get", ["update"]);
}

export function installCiPackages(run, packages) {
  const args = ["install", "--no-install-recommends", "-y", ...packages];
  run("/usr/bin/apt-get", [...args, "--download-only"], { timeout: 1_800_000 });
  run("/usr/bin/apt-get", [...args, "--no-download"]);
}
