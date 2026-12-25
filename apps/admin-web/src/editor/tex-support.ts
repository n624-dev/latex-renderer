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

// CodeMirror's default colors are made for a white background. Replace those
// which the TeX mode uses with readable ones for the light and the dark theme.
// A browser without light-dark() shows such text in the normal text color.
const syntaxColors: Readonly<Record<string, string>> = {
  "#708": "light-dark(#708, #d9a0ff)",
  "#219": "light-dark(#219, #a9b6ff)",
  "#164": "light-dark(#164, #8fd6a0)",
  "#085": "light-dark(#007a4d, #5fd3a0)",
  "#256": "light-dark(#256, #8cc8d8)",
  "#940": "light-dark(#940, #e0b080)",
  "#f00": "light-dark(#c00, #ff8f8f)",
};
const texHighlightStyle = HighlightStyle.define(
  defaultHighlightStyle.specs.map((spec) =>
    typeof spec.color === "string"
      ? { ...spec, color: syntaxColors[spec.color] ?? spec.color }
      : spec,
  ),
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
