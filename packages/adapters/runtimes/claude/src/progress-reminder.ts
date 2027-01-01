import {
  currentProgressStep,
  MCP_TOOL_PREFIX,
  type ProgressStep,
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

/** How long the work goes on before the model is asked of the step shown. */
export const STEP_REMINDER_MS = 30_000;

/**
 * Asks whether the step the note shows the work at still is the one. Nothing
 * to ask of a job of one step, which is not shown as a list.
 */
export function stepReminder(
  steps: readonly ProgressStep[],
): string | undefined {
  const current = currentProgressStep(steps);
  if (current === undefined || steps.length === 1) return undefined;
  return [
    `The progress note still shows step ${steps.indexOf(current) + 1} of ${steps.length} as under way: "${current.title}".`,
    `If it is done, your next message calls \`${PROGRESS_TOOL}\` to say so: beside the first call of the next step, or alone, before your answer, when no step is left.`,
    "If it is not, go on. Do not write about this reminder.",
  ].join(" ");
}

/**
 * When to tell the model that the note of its long work is old, or may show a
 * step that is over. Time a call waited on a person is not work, and does not
 * count.
 */
export class ProgressReminder {
  #since: number | undefined;
  #stepSince = 0;
  #steps: readonly ProgressStep[] = [];

  /** The turn's first call starts the time. */
  toolStarted(): void {
    this.#since ??= Date.now();
  }

  noteWritten(steps: readonly ProgressStep[]): void {
    this.#since = Date.now();
    this.#stepSince = this.#since;
    this.#steps = steps;
  }

  turnEnded(): void {
    this.#since = undefined;
    this.#steps = [];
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
        this.#stepSince = Math.min(now, this.#stepSince + now - asked);
      }
    }
  }

  /** What to say with the results of a batch, each at most once in its time. */
  due(): string | undefined {
    const now = Date.now();
    if (this.#since === undefined) return undefined;
    if (now - this.#since >= PROGRESS_REMINDER_MS) {
      this.#since = now;
      this.#stepSince = now;
      return PROGRESS_REMINDER;
    }
    if (now - this.#stepSince < STEP_REMINDER_MS) return undefined;
    this.#stepSince = now;
    return stepReminder(this.#steps);
  }
}
