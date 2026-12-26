import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const read = (path: string): string => readFileSync(path, "utf8");

type Permissions = "read-all" | "write-all" | Record<string, string>;
type Workflow = {
  permissions?: Permissions;
  jobs: Record<
    string,
    {
      permissions?: Permissions;
      if?: string;
      needs?: string[];
      steps?: {
        uses?: string;
        with?: Record<string, unknown>;
        run?: string;
        env?: Record<string, string>;
        if?: string;
        "continue-on-error"?: boolean;
      }[];
    }
  >;
};

function writeScopes(permissions: Permissions): string[] {
  if (typeof permissions === "string")
    return permissions === "read-all" ? [] : [permissions];
  return Object.entries(permissions)
    .filter(([, access]) => access === "write")
    .map(([scope]) => scope)
    .sort();
}

describe("public supply-chain controls", () => {
  it("verifies reused renderer indexes before promoting latest on a retry", () => {
    const { jobs } = parse(
      read(".github/workflows/renderer-image-daily.yml"),
    ) as Workflow;
    const publication = jobs["publish-index"];
    const verification = jobs["verify-public"];
    const promotion = jobs["promote-latest"];
    expect(publication?.if).toContain(
      "(needs.validate-source.outputs.mode == 'reuse' && needs.upload-base.result == 'skipped')",
    );
    const verifiedIndex =
      "!cancelled() && needs.validate-source.result == 'success' && needs.publish-index.result == 'success'";
    expect(verification?.needs).toEqual(["validate-source", "publish-index"]);
    expect(verification?.if).toBe(verifiedIndex);
    expect(promotion?.needs).toEqual([
      "validate-source",
      "publish-index",
      "verify-public",
    ]);
    expect(promotion?.if).toBe(
      verifiedIndex +
        " && needs.verify-public.result == 'success' && " +
        "(github.event.inputs.texlive_date == 'latest' || github.event_name == 'schedule')" +
        " && github.ref == 'refs/heads/main'",
    );
  });

  it("requires the pinned shell and workflow linters in the checks job", () => {
    const { jobs } = parse(read(".github/workflows/ci.yml")) as Workflow;
    const lint = jobs.checks?.steps?.find(
      (step) => step.run === "bash deploy/ci/lint-scripts.sh",
    );
    expect(lint).toBeDefined();
    expect(lint?.if).toBeUndefined();
    expect(lint?.["continue-on-error"]).toBeUndefined();
    const script = read("deploy/ci/lint-scripts.sh");
    const downloads = [
      ...script.matchAll(/^fetch "https:\/\/github\.com\/.*$/gm),
    ];
    expect(downloads).toHaveLength(2);
    expect(script.match(/^ {2}[a-f0-9]{64} \\$/gm)).toHaveLength(2);
    expect(script).toContain("sha256sum --strict --check -");
  });

  describe.skipIf(process.platform !== "linux")(
    "signer checksum contracts",
    () => {
      it.each([
        { workflow: "server-release", version: "1.2.3" },
        { workflow: "server-release", version: "1.2.3-rc.1" },
        { workflow: "server-update-validation", version: "1.2.3-rc.1" },
      ])(
        "checks the exact assets for $workflow $version",
        ({ workflow, version }) => {
          const { jobs } = parse(
            read(`.github/workflows/${workflow}.yml`),
          ) as Workflow;
          const steps = jobs.attest?.steps ?? [];
          const index = steps.findIndex((step) =>
            step.uses?.startsWith("actions/attest-build-provenance@"),
          );
          const check = steps[index - 1];
          if (!check?.run) throw new Error("Missing signer checksum check");
          const script = check.run;
          expect(check.if).toBeUndefined();
          expect(check["continue-on-error"]).toBeUndefined();
          expect(steps[index]?.if).toBeUndefined();
          expect(steps[index]?.with?.["subject-checksums"]).toBe(
            "${{ runner.temp }}/attestation-checksums",
          );

          const release = workflow === "server-release";
          expect(check.env).toEqual(
            release
              ? { RELEASE_TAG: "${{ inputs.version }}" }
              : { GH_TOKEN: "${{ github.token }}" },
          );
          const commit = "a".repeat(40);
          const fixtureApi = `gh() {
        [[ "$*" == 'api repos/workflow/fixture/contents/package.json?ref=${commit} -H Accept: application/vnd.github.raw+json' ]] || return 2
        printf '%s\\n' '${JSON.stringify({ version })}'
      }
`;
          const names = [
            `latex-renderer-server-${version}-managed.tar.gz`,
            `latex-renderer-client-${version}.zip`,
            `latex-renderer-local-${version}.mcpb`,
          ];
          if (release)
            names.push(
              `latex-renderer-authoring-plugin-${version}.zip`,
              `latex-renderer-chatgpt-plugin-${version}.zip`,
              `latex-renderer-claude-plugin-${version}.zip`,
              `n624-latex-${version}-windows-x64.zip`,
              `n624-latex-${version}-windows-arm64.zip`,
            );
          const root = mkdtempSync(join(tmpdir(), "subject-checks-"));
          try {
            const assets = join(root, "assets");
            mkdirSync(assets);
            const checksum = (name: string) => {
              writeFileSync(join(assets, name), name);
              return `${createHash("sha256").update(name).digest("hex")}  ${name}`;
            };
            const expected = names.map(checksum).sort();
            const transferred = [...expected].reverse();
            const run = (checksums: string[]) => {
              writeFileSync(
                join(assets, "SHA256SUMS"),
                checksums.join("\n") + "\n",
              );
              return spawnSync("bash", ["-s"], {
                input: fixtureApi + script,
                cwd: assets,
                encoding: "utf8",
                env: {
                  PATH: process.env.PATH,
                  TMPDIR: root,
                  RUNNER_TEMP: root,
                  RELEASE_TAG: `v${version}`,
                  GITHUB_REF: release
                    ? `refs/tags/v${version}`
                    : "refs/heads/fixture",
                  GITHUB_REPOSITORY: "workflow/fixture",
                  GITHUB_SHA: commit,
                },
              });
            };

            const valid = run(transferred);
            expect(valid.status, valid.stderr).toBe(0);
            expect(read(join(root, "attestation-checksums"))).toBe(
              expected.join("\n") + "\n",
            );
            const historical = `latex-renderer-server-${version}.tar.gz`;
            checksum(historical);
            expect(run(transferred).status).not.toBe(0);
            rmSync(join(assets, historical));
            expect(run([...transferred, checksum("extra.zip")]).status).toBe(
              65,
            );
            expect(run(transferred.slice(1)).status).toBe(65);
            expect(
              run([...transferred, ...transferred.slice(0, 1)]).status,
            ).toBe(65);
            writeFileSync(
              join(assets, `latex-renderer-client-${version}.zip`),
              "changed",
            );
            expect(run(transferred).status).toBe(65);
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      );
    },
  );

  it("grants write scopes only to the jobs that use them", () => {
    const permittedWrites = {
      "actions-cache-cleanup.yml:cleanup": ["actions"],
      "ghcr-publish-access.yml:verify": ["packages"],
      "renderer-image-notice.yml:notify": ["issues"],
      "renderer-image-daily.yml:check-publish-access": ["packages"],
      "renderer-image-daily.yml:promote-latest": ["contents", "packages"],
      "renderer-image-daily.yml:publish-index": ["contents", "packages"],
      "renderer-image-daily.yml:registry-maintenance": ["contents"],
      "renderer-image-daily.yml:upload-base": ["packages"],
      "renderer-security-advisories.yml:publish": [
        "attestations",
        "contents",
        "id-token",
        "packages",
      ],
      "security.yml:codeql": ["security-events"],
      "server-release.yml:attest": ["attestations", "id-token"],
      "server-release.yml:upload-draft": ["contents"],
      "server-update-validation.yml:attest": ["attestations", "id-token"],
    };
    const actualWrites: Record<string, string[]> = {};
    for (const name of readdirSync(".github/workflows")) {
      if (!/\.ya?ml$/.test(name)) continue;
      const workflow = parse(read(`.github/workflows/${name}`), {
        merge: true,
      }) as Workflow;
      const defaults = workflow.permissions;
      if (defaults === undefined)
        throw new Error(`${name} must declare workflow permissions`);
      expect(writeScopes(defaults), name).toEqual([]);
      for (const [id, job] of Object.entries(workflow.jobs)) {
        const scopes = writeScopes(job.permissions ?? defaults);
        if (scopes.length > 0) actualWrites[`${name}:${id}`] = scopes;
        for (const step of job.steps ?? []) {
          if (step.uses?.toLowerCase().startsWith("actions/checkout@"))
            expect(step.with?.["persist-credentials"], `${name}:${id}`).toBe(
              false,
            );
        }
      }
    }
    expect(actualWrites).toEqual(permittedWrites);
  });

  it("pins every external GitHub Action to a full commit SHA", () => {
    for (const name of readdirSync(".github/workflows")) {
      if (!name.endsWith(".yml") && !name.endsWith(".yaml")) continue;
      const workflow = read(`.github/workflows/${name}`);
      for (const match of workflow.matchAll(
        /^\s*uses:\s*([^\s@]+)@([^\s#]+).*$/gm,
      )) {
        const action = match[1],
          reference = match[2];
        if (action?.startsWith("./")) continue;
        expect(reference, `${name}: ${action}`).toMatch(/^[a-f0-9]{40}$/);
      }
    }
  });

  it("keeps dependency, action, and container update streams enabled", () => {
    const dependabot = read(".github/dependabot.yml");
    expect(dependabot).toContain("package-ecosystem: npm");
    expect(dependabot).toContain("package-ecosystem: github-actions");
    expect(dependabot).toContain("package-ecosystem: docker");
    // schedule.day accepts weekdays, not a numeric day of the month.
    expect(dependabot).not.toMatch(/^\s+day:\s*["']?\d+["']?\s*$/m);
    expect(read(".github/workflows/ci.yml")).toContain(
      "gitleaks/gitleaks-action@",
    );
    const gitleaks = read(".gitleaks.toml");
    expect(gitleaks).not.toContain("[allowlist]");
    expect(gitleaks).not.toContain('regexTarget = "line"');
    const ignoredFindings = read(".gitleaksignore")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
      .sort();
    expect(ignoredFindings).toEqual(
      [
        // Only the two reviewed historical synthetic JWT fixture findings.
        "882635718292436f705303edc817a510ee0ee2ba:tests/published-release.test.ts:generic-api-key:19",
        "882635718292436f705303edc817a510ee0ee2ba:tests/published-release.test.ts:jwt:20",
        "c97864181501dc212dcd68ecc60829332d4993ef:renderer/Dockerfile.base:generic-api-key:5",
        "c97864181501dc212dcd68ecc60829332d4993ef:renderer/Dockerfile:generic-api-key:5",
        "c97864181501dc212dcd68ecc60829332d4993ef:tests/tex-environment-contract.test.ts:generic-api-key:37",
        // Reviewed synthetic idempotency key in the squashed #549 commit on main.
        "32247c391c616f926821818d65ef157e5f325227:tests/remote-mcp.test.ts:generic-api-key:580",
      ].sort(),
    );
    const security = read(".github/workflows/security.yml");
    expect(security).toContain("github/codeql-action/init@");
    expect(security).toContain("languages: javascript-typescript");
    expect(security).toContain("dependency-audit:");
    expect(security).toContain("pnpm audit --prod --audit-level=high");
    expect(security).toContain("aquasecurity/trivy-action@");
    expect(security).toContain("anchore/sbom-action@");
  });

  it.each([
    ["ci", "checks"],
    ["security", "secret-scan"],
  ])("uses base-revision leak scan controls in %s/%s", (workflow, job) => {
    const jobs = read(`.github/workflows/${workflow}.yml`).split(
      "\njobs:\n",
    )[1];
    const jobBody = jobs?.split(`\n  ${job}:\n`)[1]?.split(/^ {2}\S/m)[0];
    expect(jobBody).toBeDefined();
    expect(jobBody).toContain("fetch-depth: 0");
    expect(jobBody).toContain("uses: gitleaks/gitleaks-action@");

    const scan = jobBody
      ?.split(
        "      - name: Scan pull request commits and squash diff for secrets\n",
      )[1]
      ?.split(/^ {6}- /m)[0];
    expect(scan).toContain(
      "if: ${{ !cancelled() && github.event_name == 'pull_request' }}",
    );
    // The base in the event can be older than the base of the test merge.
    expect(scan).toContain(
      'PR_BASE_SHA=$(git rev-parse --verify "$GITHUB_SHA^1")',
    );
    expect(scan).not.toContain("github.event.pull_request.base.sha");
    expect(scan).toContain(
      "PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}",
    );
    expect(scan).toContain(
      'controls_dir=$(mktemp -d "$RUNNER_TEMP/pr-leak-controls.XXXXXX")',
    );
    expect(scan).toContain("scanner=deploy/ci/scan-pr-leaks.sh");
    expect(scan).toContain(
      'git show "$PR_BASE_SHA:$scanner" > "$controls_dir/scan-pr-leaks.sh"',
    );
    for (const file of [".gitleaks.toml", ".gitleaksignore"]) {
      expect(scan).toContain(
        `git show "$PR_BASE_SHA:${file}" > "$controls_dir/${file}"`,
      );
    }
    expect(scan).toContain(
      'bash "$controls_dir/scan-pr-leaks.sh" "$PR_BASE_SHA" "$PR_HEAD_SHA" "$GITHUB_SHA"',
    );
    expect(scan).not.toContain("bash deploy/ci/scan-pr-leaks.sh");

    // The scanner always comes from the base revision; there is no PR exception.
    expect(scan).not.toContain("PR_NUMBER");
    expect(scan).not.toContain("elif");
    expect(scan).toMatch(
      /if \[\[ -z "\$\(git ls-tree "\$PR_BASE_SHA" -- "\$scanner"\)" \]\]; then\n\s+echo .*pull request base is missing.*\n\s+exit 1/,
    );
  });

  it("scans both PR patches with the pinned Gitleaks and isolated policy files", () => {
    const script = read("deploy/ci/scan-pr-leaks.sh");
    expect(script).toContain("version=8.24.3");
    expect(script).toContain("sha256sum --strict --check");
    expect(script).toContain(
      'git init --bare --quiet --template= "$repository"',
    );
    expect(script).toContain('git --config "$controls_dir/.gitleaks.toml"');
    expect(script).toContain(
      '--gitleaks-ignore-path "$controls_dir/.gitleaksignore" --verbose --redact=100 "$repository"',
    );
    expect(script).toContain(
      '--log-opts="-p --no-merges ${base_sha}..${head_sha}"',
    );
    expect(script).toContain(
      '--log-opts="-p --diff-merges=remerge --merges ${base_sha}..${head_sha}"',
    );
    // Octopus merges are scanned without content that already matches the base.
    expect(script).toContain(
      'git rev-list --min-parents=3 "${base_sha}..${head_sha}"',
    );
    expect(script).toContain(
      'git diff-tree -z -r --no-renames "$base_sha" "$octopus"',
    );
    expect(script).toContain("git update-index -z --index-info");
    expect(script).toContain('--log-opts="-p --max-count=1 ${added}"');
    expect(script).toContain(
      '--log-opts="-p --diff-merges=1 --max-count=1 ${merge_sha}"',
    );
    // Merge patches would replay base content merged into the PR branch.
    // Every non-merge commit is still traversed through all merge parents.
    expect(script).not.toMatch(/--first-parent\b/);
    expect(script.match(/--no-merges\b/g)).toHaveLength(1);
  });

  it("bounds the Windows toolchain to tested stable patches and records a reproducible Debian inventory", () => {
    const mcpb = read(".github/workflows/mcpb.yml");
    expect(mcpb).toContain("node client/select-mcpb-openssl.mjs");
    expect(mcpb).not.toContain("choco install openssl");
    const selection = read("client/select-mcpb-openssl.mjs");
    expect(selection).toContain('WINDOWS_OPENSSL_MINIMUM_VERSION = "3.6.4"');
    expect(selection).toContain(
      "Expected stable OpenSSL 3.6.x >= ${WINDOWS_OPENSSL_MINIMUM_VERSION}",
    );
    expect(selection).toContain('["cms", "req", "x509"]');
    expect(mcpb).toContain("pnpm build:mcpb && pnpm verify:mcpb");
    for (const path of ["renderer/Dockerfile", "renderer/Dockerfile.base"]) {
      const dockerfile = read(path);
      expect(dockerfile).toContain("FROM debian:bookworm-slim@sha256:");
      expect(dockerfile).toContain("ARG DEBIAN_SNAPSHOT=20261224T235959Z");
      expect(dockerfile).toContain("sh /tmp/install-debian-packages.sh");
    }
    const acquisition = read("renderer/install-debian-packages.sh");
    expect(acquisition).toContain("mkdir -p /opt/renderer");
    expect(acquisition).toContain("dpkg-query -W -f='");
    expect(acquisition).toContain("debian-packages.txt");
  });

  it("locks Base by digest and never publishes a derived Runtime", () => {
    const manager = read("deploy/scripts/image-manager.mjs");
    expect(manager).toContain("RUNTIME_EXPECTED_BASE_ID: base.imageId");
    expect(manager).toMatch(
      /await resolveBaseIdentity\(\s*imageId,\s*record\b/,
    );
    expect(read("deploy/scripts/base-native-identity.mjs")).toContain(
      "buildRef: buildDigest ? prefix + buildDigest : imageId",
    );
    const workflow = read(".github/workflows/renderer-image-daily.yml");
    expect(workflow).toContain(
      'base="$IMAGE_REPOSITORY@$EXISTING_MANIFEST_DIGEST"',
    );
    expect(workflow).toContain(
      '[[ "$EXISTING_MANIFEST_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]',
    );
    expect(workflow).toContain("ci-validate-texlive-base.sh");
    expect(workflow).not.toContain('docker push "$runtime_ref"');
    expect(manager).toContain('source: "local-build"');
    expect(manager).toContain("packageRef: null");
  });

  it("binds releases to the protected keyless attestation workflow", () => {
    const release = read(".github/workflows/server-release.yml");
    expect(release).toContain("actions/attest-build-provenance@");
    expect(release).toContain(
      "--signer-workflow n624-dev/latex-renderer/.github/workflows/server-release.yml",
    );
    expect(release).toContain("--deny-self-hosted-runners");
    const updater = read("deploy/scripts/update-manager.mjs");
    expect(updater).toContain("await resolveGitHubCli(env)");
    expect(updater).toContain("executableFd: githubCli.fd");
    expect(updater).toContain("releaseAttestationArgs({");
    expect(updater).toContain("commit: release.commit");
    expect(read("deploy/scripts/release-attestation.mjs")).toContain(
      '"--predicate-type",',
    );
    expect(release).toContain(
      '[[ "$GITHUB_REF" == "refs/tags/$RELEASE_TAG" ]]',
    );
    const installer = read("deploy/scripts/install-github-cli.py");
    expect(installer).toContain('VERSION = "2.98.0"');
    expect(installer).toContain(
      "3b8ac6b30336802fc1a858d7c084e11cdf24ac1a761ca90b68022d7d729208de",
    );
    expect(installer).toContain(
      "cf689084f3a3618f7eae4a2420d335d74626d65f5e594b9828d125d69f800d86",
    );
  });
});
