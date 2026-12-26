import axe from "axe-core";
import type { Page } from "playwright";

/** One accepted finding. Never switch off a rule for a whole page. */
export interface AccessibilityException {
  rule: string;
  /** The affected elements themselves, not an area which contains them. */
  selector: string;
  reason: string;
}

const failingImpacts = ["serious", "critical"];

// Playwright's action timeout does not apply to page.evaluate.
async function bounded<T>(stage: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Accessibility check timed out during ${stage}`)),
          5000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Check the current state of a page with axe. Returns one readable entry for
 * each serious or critical violation. The caller waits for the content first.
 */
export async function accessibilityViolations(
  page: Page,
  exceptions: readonly AccessibilityException[] = [],
): Promise<string[]> {
  // The browser runs automation scripts apart from the page's own scripts, so
  // the shipped Content Security Policy stays active.
  if (!(await page.evaluate(() => "axe" in window)))
    await page.evaluate(axe.source);
  // A transition inside a closed disclosure may never resolve finished.
  // Recheck the live animations instead of retaining their promises.
  await page.waitForFunction(
    () =>
      document.fonts.status === "loaded" &&
      !document.getAnimations().some((animation) => {
        const effect = animation.effect;
        return (
          animation.playState === "running" &&
          effect instanceof KeyframeEffect &&
          effect.getComputedTiming().endTime !== Infinity &&
          effect.target?.getClientRects().length
        );
      }),
    undefined,
    { timeout: 5000 },
  );
  await bounded(
    "fonts and paint",
    page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    }),
  );
  return bounded(
    "axe.run",
    page.evaluate(
      async ({ exceptions, failingImpacts }) => {
        const { axe: checker } = window as unknown as {
          axe: typeof import("axe-core");
        };
        const { violations } = await checker.run(document, {
          elementRef: true,
          resultTypes: ["violations"],
        });
        return violations.flatMap(({ id, impact, help, helpUrl, nodes }) => {
          if (!impact || !failingImpacts.includes(impact)) return [];
          const remaining = nodes.filter(
            ({ element }) =>
              !exceptions.some(
                ({ rule, selector }) =>
                  rule === id && element?.matches(selector),
              ),
          );
          if (remaining.length === 0) return [];
          return [
            [
              `${id} (${impact}): ${help}`,
              `  ${helpUrl}`,
              ...remaining.flatMap(({ target, failureSummary }) => [
                `  ${target.join(" ")}`,
                `    ${(failureSummary ?? "").replace(/\s*\n\s*/g, " ")}`,
              ]),
            ].join("\n"),
          ];
        });
      },
      { exceptions: [...exceptions], failingImpacts },
    ),
  );
}
