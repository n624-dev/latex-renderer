import type { english } from "../upload-english.js";

type Message = keyof typeof english;
type Slots<Text> = Text extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Slots<Rest>
  : never;
type Values<Key extends Message> = Record<Slots<(typeof english)[Key]>, number>;
type Args<Key extends Message> = keyof Values<Key> extends never
  ? []
  : [values: Values<Key>];
type Replacement = Readonly<Record<string, number>>;

export type UploadCatalog = Readonly<Record<Message, string>>;

export class UploadDiagnostic extends Error {
  private constructor(
    readonly code: Message,
    readonly values: Replacement,
  ) {
    super(code);
  }

  static create<Key extends Message>(code: Key, ...args: Args<Key>) {
    return new UploadDiagnostic(code, args[0] ?? {});
  }
}

export function uploadMessages(catalog: UploadCatalog, locale: string) {
  const numbers = new Intl.NumberFormat(locale);
  function format(key: Message, values: Replacement): string {
    return catalog[key].replaceAll(
      /\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
      (match, slot: string) => {
        const value = Object.hasOwn(values, slot) ? values[slot] : undefined;
        return value === undefined ? match : numbers.format(value);
      },
    );
  }
  return {
    text<Key extends Message>(key: Key, ...args: Args<Key>) {
      return format(key, args[0] ?? {});
    },
    error(error: unknown): string {
      if (error instanceof UploadDiagnostic)
        return format(error.code, error.values);
      return error instanceof Error ? error.message : String(error);
    },
  };
}

export type UploadMessages = ReturnType<typeof uploadMessages>;
