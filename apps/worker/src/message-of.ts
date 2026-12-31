import { AppError, type CodedError, messageOf } from "@werft-ai/runtime-core";

export { messageOf };

/** One sentence twice: as people are told it, and as a log line says it. */
export type Quoting = { text: string; logged: string };

/** Stands in a log line where the sentence quotes a program, a person or a file. */
const LEFT_OUT = "…";

/** `say` is handed what marks the words it quotes; a log line has none of them. */
export function quoting(
  say: (quote: (words: string) => string) => string,
): Quoting {
  return { text: say((words) => words), logged: say(() => LEFT_OUT) };
}

/** A refusal of the file at `path`, which its `reason` names in quotes. */
export const withoutPath = (reason: string, path: string): Quoting => ({
  text: reason,
  logged: reason.replaceAll(JSON.stringify(path), LEFT_OUT),
});

export const textOf = (said: string | Quoting): string =>
  typeof said === "string" ? said : said.text;

export const loggedOf = (said: string | Quoting): string =>
  typeof said === "string" ? said : said.logged;

const logged = new WeakMap<object, string>();

/** `error`, whose own message quotes: a log line says `words` in its place. */
export function loggedAs<E extends object>(error: E, words: string): E {
  logged.set(error, words);
  return error;
}

/**
 * An error as a log line says it. A file error is its code and call: the rest
 * of its message is the name of the file.
 */
export const loggedMessageOf = (error: unknown): string =>
  markedWordsOf(error) ?? messageOf(error);

function markedWordsOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const words = logged.get(error);
  if (words !== undefined) return words;
  const { code, syscall } = error as { code?: unknown; syscall?: unknown };
  return typeof code === "string" && typeof syscall === "string"
    ? `${code}: ${syscall}`
    : undefined;
}

/** What a log line keeps of git's own words: a status or a passed deadline. */
export function causeIn(said: string): string {
  const [cause, status] =
    /returned error: (\d{3})\b|git ran past its \d+ms deadline/.exec(said) ??
    [];
  if (cause === undefined) return "";
  return status === undefined ? `: ${cause}` : ` (HTTP ${status})`;
}

/** Runs a step whose errors are in the worker's own words, as its settings' are. */
export function inOwnWords<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw error instanceof Error
      ? loggedAs(error, loggedMessageOf(error))
      : error;
  }
}

/**
 * The error a process ends on, for its last line. Nobody caught it, so nothing
 * says whose words it has: one that is not the worker's own is its kind and
 * the places in its stack.
 */
export function lastError(thrown: unknown): { error: Error; at: string[] } {
  const error = thrown instanceof Error ? thrown : new Error("");
  const words = markedWordsOf(error) ?? "No words of its own";
  const shown = Object.assign(new Error(words), {
    name: /^[\w.]{1,64}$/.test(error.name) ? error.name : "Error",
    // At debug a line has the stack, which starts with the message.
    stack: undefined,
  });
  if (error instanceof AppError) {
    const { category, code, retryable, source, sourceCode } =
      error as Partial<CodedError>;
    Object.assign(shown, { category, code, retryable, source, sourceCode });
  }
  return { error: shown, at: placesOf(error) };
}

/** The files and lines of a stack, which are after the message it repeats. */
function placesOf({ message, stack = "" }: Error): string[] {
  const from = stack.indexOf(message);
  if (from === -1) return [];
  return stack
    .slice(from + message.length)
    .split("\n")
    .flatMap((line) => {
      const place = /^\s+at (?:.*\()?([^\s()]+:\d+):\d+\)?$/.exec(line)?.[1];
      return place === undefined ? [] : [place];
    })
    .slice(0, 10);
}

/** Both of an error's sentences, to go on in another one. */
export const quotingOf = (error: unknown): Quoting => ({
  text: messageOf(error),
  logged: loggedMessageOf(error),
});

/** What failed, then the error it failed with. */
export const failedWith = (what: string, error: unknown): Quoting => ({
  text: `${what}: ${messageOf(error)}`,
  logged: `${what}: ${loggedMessageOf(error)}`,
});

/**
 * An error the engine or its SDK raised. Its message may repeat what the model
 * or the provider said, so a log line names its kind; how the process ended is a
 * line of its own (`worker.engine.exited`).
 */
export function fromEngine(error: unknown): unknown {
  if (!(error instanceof Error)) return "The engine failed";
  if (error instanceof AppError || logged.has(error) || "syscall" in error) {
    return error;
  }
  return loggedAs(error, `The engine failed (${error.name})`);
}

/** `loggedMessageOf` for an error that came from the engine. */
export const engineLogged = (error: unknown): string =>
  loggedMessageOf(fromEngine(error));
