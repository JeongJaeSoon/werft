import { describe, expect, test } from "bun:test";
import {
  wakeupDroppedEventDataSchema,
  wakeupFiredEventDataSchema,
  wakeupSetEventDataSchema,
} from "./event.ts";
import {
  eventEngineEvent,
  eventToolResult,
  SEAT_HANDOVER_REASON,
  stashLeftOutOf,
  stoppedBackgroundCommands,
  stoppedForSeatHandover,
  stoppedForWorkerChange,
  stoppedWithTurn,
  TURN_INTERRUPT_REASON,
  UNRESTORED_PATH_PATTERN,
  unrestoredPathsOf,
  WORKER_CHANGE_REASON,
  wakeupNoticeOf,
  withStoredNeutralFields,
} from "./neutral-event.ts";

// Slack shows a name inside backticks, and an engine reads it as text: a name
// that holds one of these could close the code span or read as markup.
const MARKUP_NAMES = [
  "a`b.txt",
  "```x",
  "<!channel>.txt",
  "<@U0ADA>",
  "<http://evil.com|x>",
  "*b*.txt",
  "~s~.txt",
  // One bracket alone: a pattern that lets either through still refuses the
  // pairs above by the other, so each needs a name of its own.
  "<a",
  "a>",
];

describe("UNRESTORED_PATH_PATTERN", () => {
  for (const name of MARKUP_NAMES) {
    test(`refuses ${JSON.stringify(name)}`, () => {
      expect(UNRESTORED_PATH_PATTERN.test(name)).toBe(false);
    });
  }

  test("accepts plain names", () => {
    for (const name of ["dist/", "@channel.txt", "_it_.txt", "a.b@c.com"]) {
      expect(UNRESTORED_PATH_PATTERN.test(name)).toBe(true);
    }
  });
});

describe("unrestoredPathsOf", () => {
  test("drops names with markup from the list and still counts them", () => {
    expect(
      unrestoredPathsOf({
        type: "system",
        subtype: "workspace_paths_not_restored",
        paths: ["dist/", ...MARKUP_NAMES],
        count: MARKUP_NAMES.length + 1,
      }),
    ).toEqual({ paths: ["dist/"], count: MARKUP_NAMES.length + 1 });
  });
});

describe("stashLeftOutOf", () => {
  const event = (fields: Record<string, unknown>) => ({
    type: "system",
    subtype: "workspace_stash_not_restored",
    ...fields,
  });

  test("reads the count of each reason", () => {
    expect(
      stashLeftOutOf(event({ ignored: 1, over_limit: 2, skipped: 3 })),
    ).toEqual({ ignored: 1, overLimit: 2, skipped: 3 });
  });

  test("reads a malformed count as none, and none at all as null", () => {
    expect(stashLeftOutOf(event({ ignored: 2, over_limit: -1 }))).toEqual({
      ignored: 2,
      overLimit: 0,
      skipped: 0,
    });
    expect(stashLeftOutOf(event({ ignored: "2", over_limit: 0 }))).toBeNull();
    expect(
      stashLeftOutOf({ type: "system", subtype: "other", ignored: 1 }),
    ).toBeNull();
  });
});

describe("a background_tasks_stopped event's reason", () => {
  const stopped = (fields: Record<string, unknown>) => ({
    type: "system",
    subtype: "background_tasks_stopped",
    commands: ["npm", "tsc"],
    ...fields,
  });

  test("leaves the commands read as they were", () => {
    expect(
      stoppedBackgroundCommands(stopped({ reason: SEAT_HANDOVER_REASON })),
    ).toEqual(["npm", "tsc"]);
  });

  test("marks a seat handover only for that reason", () => {
    expect(
      stoppedForSeatHandover(stopped({ reason: SEAT_HANDOVER_REASON })),
    ).toBe(true);
    expect(stoppedForSeatHandover(stopped({}))).toBe(false);
    expect(stoppedForSeatHandover(stopped({ reason: "idle" }))).toBe(false);
    expect(stoppedForSeatHandover(null)).toBe(false);
  });

  test("marks a worker change only for that reason", () => {
    const changed = stopped({ reason: WORKER_CHANGE_REASON });
    expect(stoppedForWorkerChange(changed)).toBe(true);
    expect(stoppedForSeatHandover(changed)).toBe(false);
    expect(
      stoppedForWorkerChange(stopped({ reason: SEAT_HANDOVER_REASON })),
    ).toBe(false);
    expect(stoppedForWorkerChange(null)).toBe(false);
  });

  test("marks a stop with an interrupted turn only for that reason", () => {
    const cut = stopped({ reason: TURN_INTERRUPT_REASON });
    expect(stoppedWithTurn(cut)).toBe(true);
    expect(stoppedForWorkerChange(cut)).toBe(false);
    expect(stoppedWithTurn(stopped({}))).toBe(false);
  });
});

describe("eventToolResult", () => {
  const read = (fields: Record<string, unknown>) =>
    eventToolResult({
      tool_result: {
        tool_call_id: "toolu_1",
        is_error: true,
        text: "rejected",
        ...fields,
      },
    });

  test("reads the mark of a call that never ran only when it is true", () => {
    expect(read({ not_run: true })).toEqual({
      tool_call_id: "toolu_1",
      is_error: true,
      text: "rejected",
      not_run: true,
    });
    expect(read({})).toEqual({
      tool_call_id: "toolu_1",
      is_error: true,
      text: "rejected",
    });
    expect(read({ not_run: false })).toEqual({
      tool_call_id: "toolu_1",
      is_error: true,
      text: "rejected",
    });
  });
});

describe("withStoredNeutralFields", () => {
  // A control plane that did not know a worker's notice stored the engine's
  // mark beside it; a reader that knows the notice still reads that mark.
  test("an engine mark stored beside a platform notice stays the engine's", () => {
    const data = withStoredNeutralFields(
      { type: "system", subtype: "wakeup_dropped", reason: "idle_exit" },
      { engine_event: { name: "wakeup_dropped", category: "other" } },
    );

    expect(eventEngineEvent(data)).toEqual({
      name: "wakeup_dropped",
      category: "other",
    });
  });
});

describe("wakeupNoticeOf", () => {
  const at = "2027-01-15T01:20:00.000Z";

  test("reads each of a worker's three notices", () => {
    expect(
      wakeupNoticeOf({
        type: "system",
        subtype: "wakeup_set",
        at,
        after_turn: true,
      }),
    ).toEqual({ kind: "set", at: "2027-01-15T01:20:00.000Z" });
    expect(
      wakeupNoticeOf({ type: "system", subtype: "wakeup_fired", at }),
    ).toEqual({ kind: "fired", at: "2027-01-15T01:20:00.000Z" });
    expect(
      wakeupNoticeOf({
        type: "system",
        subtype: "wakeup_dropped",
        reason: "turned_off",
        at,
      }),
    ).toEqual({
      kind: "dropped",
      at: "2027-01-15T01:20:00.000Z",
      reason: "turned_off",
    });
  });

  test.each(["later", "toString", "constructor"])(
    "reads no notice from a drop for the unknown reason %s",
    (reason) => {
      expect(
        wakeupNoticeOf({
          type: "system",
          subtype: "wakeup_dropped",
          reason,
          at,
        }),
      ).toBeNull();
    },
  );

  test.each(["later", "toString", "wakeup_later"])(
    "reads no notice from the unknown subtype %s",
    (subtype) => {
      expect(wakeupNoticeOf({ type: "system", subtype, at })).toBeNull();
    },
  );

  test("reads no notice from an engine's event of the same name", () => {
    expect(
      wakeupNoticeOf({
        type: "system",
        subtype: "wakeup_set",
        at,
        engine_event: { name: "wakeup_set", category: "other" },
      }),
    ).toBeNull();
  });

  test("reads no notice without a time it can read", () => {
    expect(
      wakeupNoticeOf({ type: "system", subtype: "wakeup_set" }),
    ).toBeNull();
    expect(
      wakeupNoticeOf({ type: "system", subtype: "wakeup_set", at: "soon" }),
    ).toBeNull();
    expect(
      wakeupNoticeOf({ type: "assistant", subtype: "wakeup_set", at }),
    ).toBeNull();
  });

  test("a worker's notice is held to its fields", () => {
    expect(
      wakeupSetEventDataSchema.safeParse({
        type: "system",
        subtype: "wakeup_set",
        at,
      }).success,
    ).toBe(true);
    expect(
      wakeupFiredEventDataSchema.safeParse({
        type: "system",
        subtype: "wakeup_fired",
        at,
        cost_usd: "0.03",
      }).success,
    ).toBe(false);
    expect(
      wakeupDroppedEventDataSchema.safeParse({
        type: "system",
        subtype: "wakeup_dropped",
        reason: "later",
        at,
      }).success,
    ).toBe(false);
    expect(
      wakeupDroppedEventDataSchema.safeParse({
        type: "system",
        subtype: "wakeup_dropped",
        reason: "idle_exit",
        at,
      }).success,
    ).toBe(true);
  });
});
