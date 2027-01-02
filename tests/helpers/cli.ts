import { execFile } from "node:child_process";
import process from "node:process";

/** Run the CLI from its sources against a fixture server and read its JSON or terminal output. */
export function cli(
  f: { origin: string; token: string | undefined },
  args: string[],
  mode: "json" | "text" = "json",
) {
  return new Promise<{ code: number; reply: Record<string, unknown> }>(
    (done, reject) => {
      execFile(
        process.execPath,
        [
          "--import",
          "tsx",
          "apps/cli/src/index.ts",
          ...args,
          ...(mode === "json" ? ["--json"] : []),
        ],
        {
          cwd: new URL("../..", import.meta.url),
          timeout: 60_000,
          env: {
            ...process.env,
            LC_ALL: "C",
            LANGUAGE: "",
            LATEX_RENDER_PROFILE: undefined,
            LATEX_RENDER_BASE_URL: f.origin,
            LATEX_RENDER_API_KEY: f.token,
          },
        },
        (error, stdout, stderr) => {
          try {
            done({
              code:
                typeof error?.code === "number" ? error.code : error ? -1 : 0,
              reply:
                mode === "json"
                  ? (JSON.parse(stdout) as Record<string, unknown>)
                  : { text: stdout, stderr },
            });
          } catch {
            reject(new Error(`CLI did not print JSON: ${stdout}${stderr}`));
          }
        },
      );
    },
  );
}
