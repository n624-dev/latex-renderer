/** Bounded memo which drops the least recently used entry. Only for values
 * derived from files of the installed release, never from a request or user. */
export class LruCache<Key, Value> {
  readonly #entries = new Map<Key, { value: Value }>();

  constructor(private readonly maximum: number) {}

  get size(): number {
    return this.#entries.size;
  }

  getOrCreate(key: Key, create: () => Value): Value {
    const found = this.#entries.get(key);
    const entry = found ?? { value: create() };
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    if (this.#entries.size > this.maximum)
      for (const oldest of this.#entries.keys()) {
        this.#entries.delete(oldest);
        break;
      }
    return entry.value;
  }
}
