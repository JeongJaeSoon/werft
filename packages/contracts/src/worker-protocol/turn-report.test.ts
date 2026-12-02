import { describe, expect, test } from "bun:test";

import { finalizeRequestSchema } from "./index.ts";

const body = (terminal: Record<string, unknown>) => ({
  session_id: "11111111-1111-4111-8111-111111111111",
  turn_id: "1",
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 1,
  finalize_key: "att_1:1",
  final_source_sequence: 0,
  terminal: {
    status: "completed",
    reason: null,
    result: null,
    usage: null,
    ...terminal,
  },
  checkpoint: null,
});
const CONTEXT = {
  tokens: 1_260,
  window: 200_000,
  model: "claude-test",
  compacted_from_tokens: null,
  compaction: { threshold_tokens: 167_000, max_tokens: 200_000 },
};
const PHASES = { run: 10, model: 4, tool: 3, approval_wait: 2, wrap_up: 1 };

describe("a finalize's context and phases", () => {
  test("are taken as the worker sent them", () => {
    const parsed = finalizeRequestSchema.parse(
      body({ context: CONTEXT, phases_ms: PHASES }),
    );
    expect(parsed.terminal.context).toEqual(CONTEXT);
    expect(parsed.terminal.phases_ms).toEqual(PHASES);
  });

  test("a key a newer worker adds is dropped, never a reason to refuse the terminal", () => {
    const parsed = finalizeRequestSchema.parse(
      body({
        context: { ...CONTEXT, later: 1 },
        phases_ms: { ...PHASES, later: 1 },
        later: true,
      }),
    );
    expect(parsed.terminal).not.toHaveProperty("later");
    expect(parsed.terminal.context).toEqual(CONTEXT);
    expect(parsed.terminal.phases_ms).toEqual(PHASES);
  });

  test("a count that is no whole non-negative number is refused", () => {
    for (const terminal of [
      { context: { ...CONTEXT, tokens: -1 } },
      { context: { ...CONTEXT, window: 0 } },
      {
        context: {
          ...CONTEXT,
          compaction: { threshold_tokens: 0, max_tokens: 200_000 },
        },
      },
      { context: { ...CONTEXT, compaction: { threshold_tokens: null } } },
      { phases_ms: { ...PHASES, tool: 1.5 } },
      { phases_ms: { ...PHASES, run: undefined } },
    ]) {
      expect(finalizeRequestSchema.safeParse(body(terminal)).success).toBe(
        false,
      );
    }
  });
});
