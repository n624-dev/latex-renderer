import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(path, "utf8");

describe("public supply-chain controls", () => {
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
    ["ci", "validate"],
    ["security", "secret-scan"],
  ])("uses base-revision leak scan controls in %s/%s", (workflow, job) => {
    const jobs = read(`.github/workflows/${workflow}.yml`).split("\njobs:\n")[1];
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
    expect(scan).toContain(
      "PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}",
    );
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
    expect(script).toContain('git init --bare --quiet --template= "$repository"');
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
    expect(script).toContain('git rev-list --min-parents=3 "${base_sha}..${head_sha}"');
    expect(script).toContain('git diff-tree -z -r --no-renames "$base_sha" "$octopus"');
    expect(script).toContain('git update-index -z --index-info');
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
      expect(dockerfile).toContain("ARG DEBIAN_SNAPSHOT=20261101T235959Z");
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
    expect(manager).toContain("await resolveBaseIdentity(imageId, record");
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
    expect(updater).toContain('const githubCli = "/usr/local/bin/gh"');
    expect(updater).toContain("releaseAttestationArgs({");
    expect(updater).toContain("commit: release.commit");
    expect(read("deploy/scripts/release-attestation.mjs")).toContain(
      '"--predicate-type",',
    );
    expect(release).toContain(
      '[[ "$GITHUB_REF" == "refs/tags/$RELEASE_TAG" ]]',
    );
    const installer = read("deploy/scripts/install-github-cli.sh");
    expect(installer).toContain("required_version=2.98.0");
    expect(installer).toContain(
      "3b8ac6b30336802fc1a858d7c084e11cdf24ac1a761ca90b68022d7d729208de",
    );
    expect(installer).toContain(
      "cf689084f3a3618f7eae4a2420d335d74626d65f5e594b9828d125d69f800d86",
    );
  });
});
