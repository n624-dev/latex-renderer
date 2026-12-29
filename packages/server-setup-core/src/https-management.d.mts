export type HttpsManagement =
  | {
      policy: "unavailable";
      eligibility: "unavailable";
      recovery: "unavailable" | "setup-pending" | "reload-pending";
    }
  | {
      policy: "managed";
      eligibility:
        "host-unproven" | "runtime-unconfirmed" | "unsupported-sandbox";
      recovery: "none";
    }
  | { policy: "disabled"; eligibility: "disabled"; recovery: "none" }
  | {
      policy: "confirmation-required";
      eligibility: "management-unconfirmed";
      recovery: "none";
    }
  | {
      policy: "unmanaged";
      eligibility: "configuration-changed";
      recovery: "none";
    };
export const unavailableHttps: Readonly<{
  policy: "unavailable";
  eligibility: "unavailable";
  recovery: "unavailable";
}>;
export function isHttpsManagement(value: unknown): value is HttpsManagement;
export function encodeHttpsStatus(
  nonce: string,
  generation: string,
  checkedAt: number,
  status: HttpsManagement,
): string | null;
type HttpsMessage =
  | "httpsUnavailable"
  | "httpsManaged"
  | "httpsHost"
  | "httpsRuntime"
  | "httpsSandbox"
  | "httpsConfirm"
  | "httpsDisabled"
  | "httpsChanged"
  | "httpsClear"
  | "httpsSetupPending"
  | "httpsReloadPending";
export const httpsEnglish: Readonly<
  Record<
    | HttpsMessage
    | "httpsInspect"
    | "httpsInterrupted"
    | "httpsConflict"
    | "httpsOperator",
    string
  >
>;
export function httpsStatusMessages(status: HttpsManagement): HttpsMessage[];
