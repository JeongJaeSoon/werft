import { REDACTED } from "./redaction.ts";

/**
 * A value this short is replaced only where it stands alone: the local
 * object store's key is `test`, and replacing it inside every word would
 * wreck the text while a dump of the environment still shows it whole.
 */
const MIN_SUBSTRING_LENGTH = 8;

/**
 * Replaces the values of secrets a process holds wherever they appear in what
 * it sends out, keys included. By value, not by pattern: these tokens are
 * shaped like nothing in particular. A value re-encoded on the way (base64,
 * split across lines) passes through.
 */
export class SecretScrubber {
  private readonly secrets: string[];
  private readonly shortSecrets: RegExp | null;

  constructor(values: ReadonlyArray<string | null | undefined>) {
    const known = [
      ...new Set(
        values.filter(
          (value): value is string =>
            typeof value === "string" && value.length > 0,
        ),
      ),
    ];
    // Longest first, so a secret that contains another is replaced whole.
    this.secrets = known
      .filter((value) => value.length >= MIN_SUBSTRING_LENGTH)
      .sort((a, b) => b.length - a.length);
    const short = known.filter((value) => value.length < MIN_SUBSTRING_LENGTH);
    this.shortSecrets =
      short.length === 0
        ? null
        : new RegExp(
            `(?<![A-Za-z0-9])(?:${short.map(escapeRegExp).join("|")})(?![A-Za-z0-9])`,
            "g",
          );
  }

  scrub<T>(value: T): T {
    return this.walk(value) as T;
  }

  private text(value: string): string {
    let out = value;
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    if (this.shortSecrets !== null) {
      out = out.replace(this.shortSecrets, REDACTED);
    }
    return out;
  }

  private walk(value: unknown): unknown {
    if (typeof value === "string") return this.text(value);
    if (Array.isArray(value)) return value.map((item) => this.walk(item));
    if (value instanceof Error) return this.error(value, new Set());
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          this.text(key),
          this.walk(item),
        ]),
      );
    }
    return value;
  }

  /**
   * An Error has no enumerable keys; walked as an object it would come out as
   * `{}` and the logger would lose what failed. Kept is what a log line shows
   * of one (log-record.ts), the errors under it included.
   */
  private error(value: Error, seen: Set<Error>): Error {
    seen.add(value);
    const under = (held: unknown) =>
      held instanceof Error && !seen.has(held)
        ? this.error(held, seen)
        : undefined;
    // Anything may have been assigned to a name or a text.
    const message = this.text(String(value.message));
    const scrubbed =
      value instanceof AggregateError
        ? new AggregateError(value.errors.map(under), message)
        : new Error(message);
    scrubbed.name = this.text(String(value.name));
    if (value.stack !== undefined)
      scrubbed.stack = this.text(String(value.stack));
    const cause = under(value.cause);
    if (cause !== undefined) scrubbed.cause = cause;
    for (const [name, held] of Object.entries(value)) {
      if (ERROR_NAMES.has(name) && /^(string|boolean)$/.test(typeof held)) {
        Object.assign(scrubbed, { [name]: this.walk(held) });
      }
    }
    return scrubbed;
  }
}

/** What an error says of itself besides its text, as the log reads it. */
const ERROR_NAMES: ReadonlySet<string> = new Set([
  "category",
  "code",
  "retryable",
  "source",
  "sourceCode",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
