import { invertedEffects } from "@codemirror/commands";
import {
  type EditorState,
  type Extension,
  MapMode,
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  StateEffect,
  StateField,
} from "@codemirror/state";

/** A line break that differs from the usual one of its file. */
class LineEnding extends RangeValue {
  // Stay with the break when text is inserted before it, and go with it.
  override startSide = 1;
  override endSide = 1;
  override mapMode = MapMode.TrackAfter;
  constructor(readonly text: string) {
    super();
  }
  override eq(other: LineEnding) {
    return this.text === other.text;
  }
}

interface LineEndings {
  usual: string;
  others: RangeSet<LineEnding>;
}

const setOthers = StateEffect.define<RangeSet<LineEnding>>({
  map: (others, changes) => others.map(changes),
});

const lineEndings = StateField.define<LineEndings>({
  create: () => ({
    usual: "\n",
    others: RangeSet.empty as RangeSet<LineEnding>,
  }),
  update(value, transaction) {
    let others = value.others.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setOthers)) others = effect.value;
    return others === value.others ? value : { ...value, others };
  },
});

function usualEnding(text: string): string {
  const counts = { "\n": 0, "\r\n": 0, "\r": 0 };
  for (const [ending] of text.matchAll(/\r\n?|\n/g))
    counts[ending as keyof typeof counts]++;
  if (counts["\r\n"] > counts["\n"] && counts["\r\n"] >= counts["\r"])
    return "\r\n";
  return counts["\r"] > counts["\n"] ? "\r" : "\n";
}

function otherEndings(text: string, usual: string): RangeSet<LineEnding> {
  const others = new RangeSetBuilder<LineEnding>();
  // CodeMirror counts every line break as one character.
  let extra = 0;
  for (const { 0: ending, index } of text.matchAll(/\r\n?|\n/g)) {
    const position = index - extra;
    extra += ending.length - 1;
    if (ending !== usual)
      others.add(position, position, new LineEnding(ending));
  }
  return others.finish();
}

/**
 * Remember the line breaks of a file. CodeMirror splits lines at CRLF, LF and
 * CR, as TeX does, but does not keep which one it was. New lines use the most
 * common break of the file.
 */
export function keepLineEndings(text: string): Extension {
  const usual = usualEnding(text);
  return [
    lineEndings.init(() => ({ usual, others: otherEndings(text, usual) })),
    invertedEffects.of((transaction) =>
      transaction.docChanged
        ? [setOthers.of(transaction.startState.field(lineEndings).others)]
        : [],
    ),
  ];
}

/** Replace the whole file and its line breaks. */
export function replaceFileText(state: EditorState, text: string) {
  return {
    changes: { from: 0, to: state.doc.length, insert: text },
    effects: setOthers.of(otherEndings(text, state.field(lineEndings).usual)),
  };
}

/** The text to save, with the line breaks of the opened file. */
export function fileText(state: EditorState): string {
  const { usual, others } = state.field(lineEndings);
  if (others.size === 0) return state.doc.sliceString(0, undefined, usual);
  const other = others.iter();
  const parts: string[] = [];
  let position = 0;
  let previous = "";
  for (const line of state.doc.iterLines()) {
    if (position > 0) {
      let ending = usual;
      if (other.value && other.from === position - 1) {
        ending = other.value.text;
        other.next();
      }
      parts.push(ending);
      // An empty line between CR and LF would disappear, because the two
      // would be read as one break. End the line before it with CRLF.
      if (previous === "\r" && ending === "\n") parts.push(ending);
      previous = ending;
    }
    parts.push(line);
    if (line) previous = "";
    position += line.length + 1;
  }
  return parts.join("");
}
