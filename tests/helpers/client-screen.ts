import type { Page } from "playwright";
import { createSetupWebServer } from "../../packages/setup-web/src/index.js";

export function startClientFixture(
  packageManager?: "apt",
  skillTarget: import("../../packages/setup-core/src/index.js").SkillTarget = "none",
) {
  const unexpectedAction = () =>
    Promise.reject(new Error("Unexpected setup action"));
  return createSetupWebServer({
    ...(packageManager === undefined ? {} : { packageManager }),
    actions: {
      status: () =>
        Promise.resolve({
          status: "healthy",
          ...(packageManager === "apt"
            ? {}
            : { state: { skillTarget, mcpTarget: "none" } }),
        }),
      doctor: () =>
        Promise.resolve({
          status: "degraded",
          checks: [
            {
              id: "credential",
              status: "pass",
              message: "Renderer connection: work · https://work.example",
            },
            {
              id: "credential.store",
              status: "warn",
              message: "Fixture credential warning",
            },
          ],
        }),
      sampleRender: () =>
        Promise.resolve({
          job: { status: "failed", errorMessage: "<b>Fixture failure</b>" },
        }),
      saveApiKey: unexpectedAction,
      removeApiKey: unexpectedAction,
      update: unexpectedAction,
      repair: unexpectedAction,
    },
  });
}
export async function openClientSetupScreen(page: Page) {
  const web = await startClientFixture();
  page.once("close", () => {
    void web.close();
  });
  await page.goto(web.bootstrapUrl);
  await page.locator("#status-summary .lead").waitFor();
}
