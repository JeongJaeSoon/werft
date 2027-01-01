import {
  MCP_TOOL_PREFIX,
  WERFT_MCP_SERVER,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";

export const PROGRESS_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${WERFT_PROGRESS_TOOL}`;

/** How long a turn works on before the model is told its note is old. */
export const PROGRESS_REMINDER_MS = 3 * 60_000;

export const PROGRESS_REMINDER = [
  `This work has gone on for some minutes since the progress note was last written, and the people waiting see only that note. Call \`${PROGRESS_TOOL}\` now.`,
  "`steps`: all of them, as they stand now.",
  "`changed`: what already works differently because of this work. Leave it out if nothing does.",
  "`learned`: the cause or fact you have confirmed. Leave it out if there is none, and never give a guess as one.",
  "Then go on with the work. If they asked to be told at intervals, do not wait here for them: that tool says how. Do not write about this reminder.",
].join("\n");

/**
 * When to tell the model that the note of its long work is old. Time a call
 * waited on a person is not work, and does not count.
 */
export class ProgressReminder {
  #since: number | undefined;

  /** The turn's first call starts the time. */
  toolStarted(): void {
    this.#since ??= Date.now();
  }

  noteWritten(): void {
    this.#since = Date.now();
  }

  turnEnded(): void {
    this.#since = undefined;
  }

  async waiting<T>(answer: Promise<T>): Promise<T> {
    const asked = Date.now();
    try {
      return await answer;
    } finally {
      if (this.#since !== undefined) {
        const now = Date.now();
        // Calls that waited side by side each add their wait.
        this.#since = Math.min(now, this.#since + now - asked);
      }
    }
  }

  /** What to say with the results of a batch, at most once in the time. */
  due(): string | undefined {
    const now = Date.now();
    if (this.#since === undefined || now - this.#since < PROGRESS_REMINDER_MS) {
      return undefined;
    }
    this.#since = now;
    return PROGRESS_REMINDER;
  }
}
