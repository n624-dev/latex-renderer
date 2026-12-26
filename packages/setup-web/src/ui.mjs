// Browser bundle only. Do not pull the administration server into the CLI.
export {
  openDialog,
  installDialogTriggers,
} from "../../../apps/admin-web/src/browser/dialogs.js";
export { installSecretField } from "../../../apps/admin-web/src/browser/secret-field.js";
export { statusIcon } from "../../../apps/admin-web/src/browser/status.js";
export { installMenus } from "../../../apps/admin-web/src/browser/menus.js";
export { displayLocales } from "../../shared/src/locale.js";
export { requestError } from "../../../apps/admin-web/src/browser/request-error.js";
