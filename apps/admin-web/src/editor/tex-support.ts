import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import {
  defaultHighlightStyle,
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";

const tex = StreamLanguage.define(stex);
const commands = [
  "begin",
  "end",
  "documentclass",
  "usepackage",
  "input",
  "include",
  "section",
  "subsection",
  "chapter",
  "paragraph",
  "label",
  "ref",
  "pageref",
  "cite",
  "bibliography",
  "bibliographystyle",
  "includegraphics",
  "caption",
  "item",
  "textbf",
  "textit",
  "emph",
  "frac",
  "sqrt",
  "left",
  "right",
  "newcommand",
  "renewcommand",
  "newenvironment",
  "setlength",
  "maketitle",
].map((command) => ({ label: `\\${command}`, type: "keyword" }));

// Map the legacy TeX mode's token colours to the current theme.
const syntaxColors: Readonly<Record<string, string>> = {
  "#708": "var(--code-command)",
  "#219": "var(--code-brace)",
  "#164": "var(--code-math)",
  "#085": "var(--code-command)",
  "#256": "var(--code-command)",
  "#940": "var(--code-comment)",
  "#f00": "var(--danger)",
};
const texHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) => {
    if (typeof spec.color === "string")
      return { ...spec, color: syntaxColors[spec.color] ?? "var(--text)" };
    return spec.fontWeight === "bold" ? { ...spec, fontWeight: "500" } : spec;
  }),
);

const texEditing: Extension = [
  tex,
  syntaxHighlighting(texHighlightStyle, { fallback: true }),
  EditorState.languageData.of(() => [
    { closeBrackets: { brackets: ["(", "[", "{"] } },
  ]),
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
  autocompletion({
    override: [
      (context) => {
        const command = context.matchBefore(/\\[a-zA-Z]*/);
        return command
          ? { from: command.from, options: commands, validFor: /^\\[a-zA-Z]*$/ }
          : null;
      },
    ],
  }),
];

export function editorTools(path: string): Extension {
  return [
    search({ top: true }),
    keymap.of(searchKeymap),
    /\.(?:tex|sty|cls)$/i.test(path) ? texEditing : [],
  ];
}
