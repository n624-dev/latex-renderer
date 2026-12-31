import { terminalIO } from "../../../packages/server-setup-core/src/terminal-picker.mjs";
export {
  terminalText,
  writeMenuLine,
  readMenuAnswer,
  type MenuTerminal,
} from "../../../packages/server-setup-core/src/terminal-picker.mjs";
export const menuTerminal = terminalIO();
