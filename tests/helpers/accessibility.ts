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
  return page.evaluate(
    async ({ exceptions, failingImpacts }) => {
      // Colors and sizes are only final when fonts and animations have ended.
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter(
            (item) => item.effect?.getComputedTiming().endTime !== Infinity,
          )
          .map((item) => item.finished.catch(() => undefined)),
      );
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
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
              ({ rule, selector }) => rule === id && element?.matches(selector),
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
  );
}
