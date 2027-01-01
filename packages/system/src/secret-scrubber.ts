import { REDACTED } from "./redaction.ts";
import {
  FILE_LIMIT_MS,
  type Found,
  findLiterals,
  findSecrets,
  replaceSecrets,
  rulePathOf,
  SecretFilterError,
} from "./secret-filter.ts";
import { hiddenValueIn, withheldTextFor } from "./secret-mask.ts";

export type ScrubMarks = {
  /** For a value in the given text; `REDACTED` unless said. */
  readonly hidden?: (text: string) => string;
  /** For a text that could not be checked, which throws unless said. */
  readonly withheld?: (text: string) => string;
};

/**
 * A value this short is replaced only where it stands alone: the local
 * object store's key is `test`, and replacing it inside every word would
 * wreck the text while a dump of the environment still shows it whole.
 */
const MIN_SUBSTRING_LENGTH = 8;
const WORD = /[A-Za-z0-9]/;

/**
 * Replaces the values of secrets a process holds wherever they appear in what
 * it sends out, keys included. By value, not by pattern: these tokens are
 * shaped like nothing in particular. A value split across lines passes
 * through.
 *
 * Throws `SecretFilterError` for a text that could not be checked, since it
 * may hold one of them.
 */
export class SecretScrubber {
  private readonly long: string[];
  private readonly short: readonly string[];

  /**
   * `changing` is a value that something else replaces while this process
   * runs, such as a token the kubelet keeps in a file: read at each text, and
   * every one read is kept out from then on.
   */
  constructor(
    values: ReadonlyArray<string | null | undefined>,
    private readonly changing?: () => string,
  ) {
    const known = [
      ...new Set(
        values.filter(
          (value): value is string =>
            typeof value === "string" && value.length > 0,
        ),
      ),
    ];
    this.long = known.filter((value) => value.length >= MIN_SUBSTRING_LENGTH);
    this.short = known.filter((value) => value.length < MIN_SUBSTRING_LENGTH);
  }

  scrub<T>(value: T, marks: ScrubMarks = {}): T {
    this.learn();
    return this.walk(value, marks) as T;
  }

  private learn(): void {
    let value: string | undefined;
    try {
      value = this.changing?.();
    } catch {
      // Not there to be read by what runs beside this process either.
      return;
    }
    if (value && !this.long.includes(value)) this.long.push(value);
  }

  /**
   * `value` for what a person reads, such as an event of a session. A text
   * that could not be checked is left out and a sentence says so.
   */
  forReader<T>(value: T): T {
    return this.scrub(value, {
      hidden: hiddenValueIn,
      withheld: withheldTextFor,
    });
  }

  /** `value` for a log, whose line is written whatever is in it. */
  forLog<T>(value: T): T {
    return this.scrub(value, {
      withheld: () => "[text withheld: secret check failed]",
    });
  }

  /**
   * Whether `text`, a file's name or what is in the file `path`, holds one of
   * the values or anything else that keeps a file from being sent.
   */
  refuses(text: string, path = ""): boolean {
    this.learn();
    return (
      this.find(text).length > 0 ||
      findSecrets(text, "file", {
        ...rulePathOf(path),
        timeLimitMs: FILE_LIMIT_MS,
      }).length > 0
    );
  }

  private find(text: string): Found[] {
    return [
      ...findLiterals(text, this.long),
      // As written alone: inside an encoded text it is a word like any other.
      ...findLiterals(text, this.short).filter(
        ({ start, end }) =>
          this.short.includes(text.slice(start, end)) &&
          !WORD.test(text[start - 1] ?? "") &&
          !WORD.test(text[end] ?? ""),
      ),
    ];
  }

  private text(value: string, marks: ScrubMarks): string {
    try {
      return replaceSecrets(
        value,
        this.find(value),
        () => marks.hidden?.(value) ?? REDACTED,
      );
    } catch (error) {
      if (marks.withheld && error instanceof SecretFilterError) {
        return marks.withheld(value);
      }
      throw error;
    }
  }

  private walk(value: unknown, marks: ScrubMarks): unknown {
    if (typeof value === "string") return this.text(value, marks);
    if (Array.isArray(value)) {
      return value.map((item) => this.walk(item, marks));
    }
    if (value instanceof Error) return this.error(value, new Set(), marks);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          this.text(key, marks),
          this.walk(item, marks),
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
  private error(value: Error, seen: Set<Error>, marks: ScrubMarks): Error {
    seen.add(value);
    const under = (held: unknown) =>
      held instanceof Error && !seen.has(held)
        ? this.error(held, seen, marks)
        : undefined;
    // Anything may have been assigned to a name or a text.
    const message = this.text(String(value.message), marks);
    const scrubbed =
      value instanceof AggregateError
        ? new AggregateError(value.errors.map(under), message)
        : new Error(message);
    scrubbed.name = this.text(String(value.name), marks);
    if (value.stack !== undefined)
      scrubbed.stack = this.text(String(value.stack), marks);
    const cause = under(value.cause);
    if (cause !== undefined) scrubbed.cause = cause;
    for (const [name, held] of Object.entries(value)) {
      if (ERROR_NAMES.has(name) && /^(string|boolean)$/.test(typeof held)) {
        Object.assign(scrubbed, { [name]: this.walk(held, marks) });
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
