/** Application success and Updater activation must confirm the same outcome. */
export function updateCompletion(
  status: unknown,
  outcome: unknown,
): "complete" | "activating" | "unconfirmed" {
  if (
    status !== "succeeded" ||
    typeof outcome !== "object" ||
    outcome === null ||
    !("application" in outcome) ||
    outcome.application !== "succeeded" ||
    !("updater" in outcome) ||
    !("complete" in outcome)
  )
    return "unconfirmed";
  if (
    outcome.complete === true &&
    (outcome.updater === "succeeded" || outcome.updater === "not-required")
  )
    return "complete";
  if (outcome.updater === "activating" && outcome.complete === false)
    return "activating";
  return "unconfirmed";
}
