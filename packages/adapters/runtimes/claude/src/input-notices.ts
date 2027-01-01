import { HOOK_TEXT_MAX } from "./repository-guides.ts";

/**
 * As many texts as one input is told of by. Any two that follow each other
 * are longer than one may be, and the worker's notices, each of some twenty
 * names cut short, come to about 100,000 characters at the most.
 */
const TEXTS_AN_INPUT = 24;

/**
 * Hands over each input's `notices` by a hook as the input starts, for what
 * `firstInputHooks` says of a repository's words: a name in them is not to
 * stand beside what a person said.
 */
export class InputNotices {
  private waiting: string[] = [];

  /** Those of the input sent now alone: a later one may not be told of them. */
  set(notices: readonly string[] = []): void {
    this.waiting = textsOf(notices);
  }

  /** A callback for each text, as the engine measures each one's by itself. */
  readonly matcher = {
    hooks: Array.from({ length: TEXTS_AN_INPUT }, () => async () => {
      const text = this.waiting.shift();
      return text === undefined
        ? {}
        : {
            hookSpecificOutput: {
              hookEventName: "UserPromptSubmit" as const,
              additionalContext: text,
            },
          };
    }),
  };
}

/** The notices in as few texts as hold them, one too long for a text cut between its lines. */
function textsOf(notices: readonly string[]): string[] {
  const texts: string[] = [];
  const add = (part: string, between: string) => {
    const last = texts.at(-1);
    const joined = last === undefined ? part : `${last}${between}${part}`;
    if (last !== undefined && joined.length <= HOOK_TEXT_MAX) {
      texts[texts.length - 1] = joined;
    } else texts.push(part);
  };
  for (const notice of notices) {
    if (notice.length <= HOOK_TEXT_MAX) add(notice, "\n\n");
    else {
      for (const [at, line] of notice.split("\n").entries()) {
        add(line, at === 0 ? "\n\n" : "\n");
      }
    }
  }
  return texts;
}
