// `Secret`: a value that cannot reach a log by being printed.
//
// A broker password travels through a tenant's own code, this SDK and one HTTP request. On that
// path it can pass through `String()`, a template literal, `console.log`, `util.inspect` and
// `JSON.stringify`. This type renders as `***` in all of them, so revealing the value takes the one
// explicit call that is easy to see in review: `.reveal()`. It mirrors the Python SDK's
// `mfx.Secret`.

const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/** A string that renders as `***` everywhere except {@link Secret.reveal}. */
export class Secret {
  readonly #value: string;

  /** Wrap a string, or take the value of another Secret. Anything else is a TypeError. */
  constructor(value: string | Secret) {
    if (value instanceof Secret) {
      this.#value = value.reveal();
    } else if (typeof value === "string") {
      this.#value = value;
    } else {
      // The message names the type only: the value may be the secret in the wrong shape.
      throw new TypeError(`a Secret wraps a string; got ${typeof value}`);
    }
  }

  /** The value itself. Every call site is a place a secret can escape: keep them few. */
  reveal(): string {
    return this.#value;
  }

  /** `Secret(***)`: what `String()`, a template literal and string concatenation show. */
  toString(): string {
    return "Secret(***)";
  }

  /** `***`: what `JSON.stringify` writes in place of the value. */
  toJSON(): string {
    return "***";
  }
}

// What `console.log` and `util.inspect` show. Set on the prototype, not written in the class, so
// the reference documents the three methods a caller uses and not Node's hook.
Object.defineProperty(Secret.prototype, INSPECT, {
  value: (): string => "Secret(***)",
});
