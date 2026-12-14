/** A model of how systemd reads `EnvironmentFile=` assignments (systemd.exec(5)):
 * a quote opens a quoted section only where a value starts, a backslash
 * escapes the next character or joins the following line, "#" starts a comment
 * only at the start of a line, and unquoted trailing whitespace is dropped. */
export function systemdEnvironment(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
  let state:
    | "start"
    | "key"
    | "before-value"
    | "value"
    | "value-escape"
    | "single"
    | "double"
    | "double-escape"
    | "comment"
    | "comment-escape" = "start";
  let key = "",
    value = "",
    kept = 0;
  const finish = () => {
    values[key.trim()] = value.slice(0, kept);
    key = "";
    value = "";
    kept = 0;
    state = "start";
  };
  const keep = (text: string) => {
    value += text;
    kept = value.length;
  };
  for (const character of contents) {
    const newline = character === "\n" || character === "\r";
    const blank = character === " " || character === "\t";
    switch (state) {
      case "start":
        if (character === "#" || character === ";") state = "comment";
        else if (!newline && !blank) {
          state = "key";
          key = character;
        }
        break;
      case "key":
        if (newline) {
          state = "start";
          key = "";
        } else if (character === "=") state = "before-value";
        else key += character;
        break;
      case "before-value":
        if (newline) finish();
        else if (character === "'") state = "single";
        else if (character === '"') state = "double";
        else if (character === "\\") state = "value-escape";
        else if (!blank) {
          state = "value";
          keep(character);
        }
        break;
      case "value":
        if (newline) finish();
        else if (character === "\\") state = "value-escape";
        else if (blank) value += character;
        else keep(character);
        break;
      case "value-escape":
        state = "value";
        if (!newline) keep(character);
        break;
      case "single":
        if (character === "'") state = "before-value";
        else keep(character);
        break;
      case "double":
        if (character === '"') state = "before-value";
        else if (character === "\\") state = "double-escape";
        else keep(character);
        break;
      case "double-escape":
        state = "double";
        if ('"\\`$'.includes(character)) keep(character);
        else if (character !== "\n") keep(`\\${character}`);
        break;
      case "comment":
        if (character === "\\") state = "comment-escape";
        else if (newline) state = "start";
        break;
      case "comment-escape":
        state = "comment";
        break;
    }
  }
  if (key !== "" && state !== "key") finish();
  return values;
}
