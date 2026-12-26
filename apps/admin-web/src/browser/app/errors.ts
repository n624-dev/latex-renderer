import { displayError } from "../errors.js";
import { matchDisplayLocale } from "@latex-renderer/shared/locale";
import type { AppMessage } from "../../app-messages.js";
import { appLanguage, appMessage } from "./messages.js";
import { RenderDiagnostic } from "../render/diagnostics.js";

export function friendly(error: unknown): { message: string; detail: string } {
  const value = (error ?? {}) as { code?: string; message?: string },
    messages: Record<string, string> = {
      ENTRYPOINT_MISSING: appMessage("couldNotCreateThePdfSelect"),
      SOURCE_NOT_READY: appMessage("filesAreNotReadyYetWait"),
      QUEUE_FULL: appMessage("theConversionQueueIsCurrentlyBusy"),
      ACCOUNT_QUEUE_LIMIT: appMessage(
        "concurrentConversionLimitReachedWaitFor",
      ),
      USER_QUEUE_LIMIT: appMessage("concurrentConversionLimitReachedWaitFor"),
      USER_STORAGE_QUOTA: appMessage("storageQuotaReachedDeleteUnneededJobs"),
      STORAGE_PRESSURE: appMessage("theServerIsLowOnDisk"),
      RESOURCE_SHORTAGE: appMessage("newConversionsPausedByShortage"),
      JOB_UNAVAILABLE: appMessage("thisConversionResultHasExpiredAnd"),
      JOB_IDENTITY_REVOKED: appMessage("accessToThisConversionResultHas"),
      FINAL_VERSION_CHANGED: appMessage("finalVersionChangedElsewhere"),
      FINAL_VERSION_UNAVAILABLE: appMessage("finalVersionUnavailable"),
    },
    diagnostics: Readonly<Record<RenderDiagnostic["code"], AppMessage>> = {
      INVALID_RESPONSE: "theServerReturnedAnInvalidResponse",
      UNEXPECTED_ENDPOINT: "unexpectedServerEndpoint",
      ARTIFACT_MISMATCH: "downloadedFileDoesNotMatch",
      SESSION_UNCONFIRMED: "sessionNotConfirmedAfterSignIn",
    };
  if (error instanceof RenderDiagnostic)
    return {
      message: appMessage(diagnostics[error.code]),
      detail: `${error.code}: ${error.message}`,
    };
  return {
    message:
      messages[value.code ?? ""] ??
      (value.code === undefined && value.message
        ? value.message
        : appMessage("couldNotCompleteTheOperationPlease")),
    detail: [value.code, value.message].filter(Boolean).join(": "),
  };
}

export function errorNodes(error: unknown): ChildNode[] {
  const value = (error ?? {}) as { code?: string; message?: string } | null;
  if (value?.code === "USER_STORAGE_QUOTA" && value.message) {
    const history = document.createElement("a");
    history.href = "/app/storage/";
    history.textContent = appMessage("storageTitle");
    return [document.createTextNode(`${value.message} `), history];
  }
  if (
    value?.message &&
    (value.code === "PROJECT_HAS_FINAL_VERSION" ||
      value.code === "FINAL_VERSION_PROTECTED")
  ) {
    const guide = document.createElement("a");
    guide.href = `/${matchDisplayLocale(appLanguage()) ?? "en"}/docs/cli/#project-final-version`;
    guide.textContent = appMessage("projectFinalVersionGuide");
    return [document.createTextNode(`${value.message} `), guide];
  }
  const shown = friendly(error);
  const nodes: ChildNode[] = [document.createTextNode(shown.message)];
  if (shown.detail) {
    const details = document.createElement("details"),
      summary = document.createElement("summary"),
      code = document.createElement("code");
    summary.textContent = appMessage("showTechnicalDetails");
    code.textContent = shown.detail;
    details.append(summary, code);
    nodes.push(details);
  }
  return nodes;
}

export function showError(error: unknown) {
  const output = document.querySelector<HTMLElement>("#app-error");
  if (output) displayError(output, ...errorNodes(error));
}

export function showInitialLoadError(
  container: ParentNode | null,
  error: unknown,
) {
  container?.querySelector("[data-app-loading]")?.remove();
  showError(error);
}
