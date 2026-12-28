import { AppError, messageOf } from "@werft-ai/runtime-core";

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
export function loggedMessageOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const words = logged.get(error);
    if (words !== undefined) return words;
    const { code, syscall } = error as { code?: unknown; syscall?: unknown };
    if (typeof code === "string" && typeof syscall === "string") {
      return `${code}: ${syscall}`;
    }
  }
  return messageOf(error);
}

/** What a log line's `error` field takes: the error, or its sentence for one. */
export const loggedError = (error: unknown): unknown =>
  loggedMessageOf(error) === messageOf(error) ? error : loggedMessageOf(error);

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
