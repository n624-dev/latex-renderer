import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  authenticatedPushInvocation,
  gitEnvironment,
} from "../deploy/ci/publish-renderer-advisories.mjs";

const token = "dummy-token-value";
const environment = {
  PATH: "/usr/bin",
  HOME: "/home/runner",
  GH_TOKEN: token,
  GITHUB_TOKEN: "other-token",
  GHCR_TOKEN: "registry-token",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-token",
  ACTIONS_RUNTIME_TOKEN: "runtime-token",
  GIT_TRACE: "1",
  GIT_TRACE2_EVENT: "/tmp/trace.json",
  GIT_TRACE_CURL: "1",
  GIT_CURL_VERBOSE: "1",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.sshCommand",
  GIT_CONFIG_VALUE_0: "unexpected",
};

describe("advisory publication credentials", () => {
  it("runs Git without tokens, traces or inherited configuration", () => {
    expect(gitEnvironment(environment)).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/runner",
    });
  });

  it("authenticates each publication push only through a process-scoped header", () => {
    const refs = [
      "a".repeat(40) + ":refs/heads/hold",
      "b".repeat(40) + ":refs/heads/publish",
    ];
    const pushes: { args: string[]; env: Record<string, string> }[] = refs.map(
      (ref) =>
        authenticatedPushInvocation([ref], environment) as {
          args: string[];
          env: Record<string, string>;
        },
    );
    expect(pushes.map(({ args }) => args)).toEqual(
      refs.map((ref) => ["push", "origin", ref]),
    );
    for (const { args, env } of pushes) {
      expect(args.join(" ")).not.toContain(token);
      expect(env).toEqual({
        PATH: "/usr/bin",
        HOME: "/home/runner",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      });
    }
  });

  it("refuses to push without a token", () => {
    expect(() =>
      authenticatedPushInvocation(["x:refs/heads/y"], { PATH: "/usr/bin" }),
    ).toThrow("GH_TOKEN is required");
  });

  it("publishes the hold before the advisory branch and drops the registry token after login", () => {
    const source = readFileSync(
      "deploy/ci/publish-renderer-advisories.mjs",
      "utf8",
    );
    const hold = source.search(
      /authenticatedPush\(\s*`\$\{commit\(priorHold, "Hold fixed renderer Bases"\)\}:\$\{holdRef\}`,?\s*\)/,
    );
    const publish = source.search(
      /authenticatedPush\(\s*`\$\{commit\(parent, "Publish signed renderer advisories"\)\}:\$\{ref\}`,?\s*\)/,
    );
    expect(hold).toBeGreaterThan(0);
    expect(publish).toBeGreaterThan(hold);
    const workflow = readFileSync(
      ".github/workflows/renderer-image-daily.yml",
      "utf8",
    );
    const login = workflow.indexOf(
      'skopeo login --username "$GHCR_ACTOR" --password-stdin ghcr.io',
    );
    const unset = workflow.indexOf("unset GHCR_TOKEN", login);
    expect(login).toBeGreaterThan(0);
    expect(unset).toBeGreaterThan(login);
    expect(unset).toBeLessThan(
      workflow.indexOf("ghcr-base-publication.mjs upload", login),
    );
  });
});
