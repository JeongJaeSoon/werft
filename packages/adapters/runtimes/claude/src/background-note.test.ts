import { describe, expect, test } from "bun:test";
import {
  BACKGROUND_ENDED,
  BACKGROUND_NEWS,
  BACKGROUND_NEWS_WITHOUT_NOTE,
  backgroundNote,
} from "./background-note.ts";
import { TurnLedger } from "./turn-ledger.ts";

const tasks = (ledger: TurnLedger, ...ids: string[]) =>
  ledger.observe({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: ids.map((task_id) => ({ task_id, task_type: "local_bash" })),
  });
const ends = (ledger: TurnLedger, status: string) =>
  ledger.observe({ type: "system", subtype: "task_notification", status });
const answers = (ledger: TurnLedger, over: Record<string, unknown> = {}) => {
  ledger.observe({ type: "assistant" });
  ledger.observe({ type: "result", subtype: "success", ...over });
  return ledger.leftInBackground();
};

describe("what the engine's own answer leaves in the background", () => {
  test("two tasks: one ended is news on the way, both is the end", () => {
    const ledger = new TurnLedger("s1");
    ledger.queued("a");
    tasks(ledger, "one", "two");
    expect(answers(ledger, { user_message_uuid: "a" })).toBeUndefined();
    ends(ledger, "completed");
    tasks(ledger, "two");
    expect(answers(ledger)).toEqual({
      running: true,
      failed: false,
      ended_meanwhile: false,
    });
    ends(ledger, "completed");
    tasks(ledger);
    expect(answers(ledger)).toEqual({
      running: false,
      failed: false,
      ended_meanwhile: false,
    });
  });

  test("work that ends under an answer is left to the next; one it stopped itself is not", () => {
    const ledger = new TurnLedger("s1");
    tasks(ledger, "one", "two");
    ends(ledger, "completed");
    ledger.observe({ type: "assistant" });
    ends(ledger, "completed");
    tasks(ledger);
    expect(answers(ledger)?.ended_meanwhile).toBe(true);
    expect(answers(ledger)?.ended_meanwhile).toBe(false);

    ledger.observe({ type: "assistant" });
    ends(ledger, "stopped");
    expect(answers(ledger)?.ended_meanwhile).toBe(false);
  });

  test("a task that failed is told in the next answer, and in the one after when it failed under an answer", () => {
    const ledger = new TurnLedger("s1");
    tasks(ledger, "one", "two", "three");
    ends(ledger, "failed");
    tasks(ledger, "two", "three");
    expect(answers(ledger)?.failed).toBe(true);
    expect(answers(ledger)?.failed).toBe(false);

    ledger.observe({ type: "assistant" });
    ends(ledger, "failed");
    expect(answers(ledger)?.failed).toBe(true);
    expect(answers(ledger)?.failed).toBe(true);
    expect(answers(ledger)?.failed).toBe(false);
  });

  test("one that failed while a turn ran is told in the engine's next own answer", () => {
    const ledger = new TurnLedger("s1");
    tasks(ledger, "one", "two");
    ledger.queued("a");
    ends(ledger, "failed");
    expect(answers(ledger, { user_message_uuid: "a" })).toBeUndefined();
    expect(answers(ledger)?.failed).toBe(true);
  });

  test("an answer that broke off is a failure", () => {
    const ledger = new TurnLedger("s1");
    tasks(ledger, "one");
    expect(answers(ledger, { is_error: true })?.failed).toBe(true);
  });
});

describe("the model is told whether what it writes is posted", () => {
  const told = (
    ledger: TurnLedger,
    prompt = "<task-notification>",
    servesProgress = true,
  ) => backgroundNote(ledger, prompt, servesProgress);

  test("as the engine wakes it while other work runs, and once none does", () => {
    const ledger = new TurnLedger("s1");
    tasks(ledger, "one");
    expect(told(ledger)).toBe(BACKGROUND_NEWS);
    expect(told(ledger, undefined, false)).toBe(BACKGROUND_NEWS_WITHOUT_NOTE);
    tasks(ledger);
    expect(told(ledger, undefined, false)).toBe(BACKGROUND_ENDED);
    // The note is brought up to date before the answer.
    expect(told(ledger)).toMatch(/^If the progress note still shows a step/);
    expect(told(ledger)).toEndWith(BACKGROUND_ENDED);
  });

  test("not with a person's message, nor at a time it set itself", () => {
    const ledger = new TurnLedger("s1");
    expect(told(ledger, "Look again.")).toBeUndefined();
    tasks(ledger, "one");
    ledger.queued("a");
    expect(told(ledger, "How is it going?")).toBeUndefined();
  });
});
