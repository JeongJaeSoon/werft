import { describe, expect, test } from "bun:test";
import { SLACK_INBOUND_MAX_ATTEMPTS } from "@werft-ai/contracts";
import { type Caller, SessionServiceError } from "@werft-ai/platform";
import { SlackInboundDropped } from "./slack-inbox.ts";
import { stopThreadWork } from "./slack-stop-request.ts";

/** A stop word in a thread whose stop ends in `error`, and what was said. */
function stopEnding(error: Error, attempts: number) {
  const said: unknown[] = [];
  const done = stopThreadWork(
    {
      stops: {
        stop: async () => {
          throw error;
        },
      },
      notices: {
        record: async ({ reason, notice }: Record<string, unknown>) => {
          said.push({ reason, notice });
        },
      },
      logger: { info: () => {} },
    } as unknown as Parameters<typeof stopThreadWork>[0],
    {
      caller: {} as Caller,
      session: { id: "s1", linkId: "l1" },
      here: {} as Parameters<typeof stopThreadWork>[1]["here"],
      surfaceRef: "C0OPS:1.1",
      ts: "1.2",
      slackUserId: "U0ADA",
      stopKey: "k1",
      attempts,
      ids: {},
      handedOnStopped: false,
      told: () => said.push("their writer knows"),
    },
  );
  return { done, said };
}

describe("a stop word whose stop fails", () => {
  test.each(["NOT_FOUND", "UNSUPPORTED_CAPABILITY", "IDEMPOTENCY_CONFLICT"])(
    "refused with %s, which waiting cannot clear, is dropped and told at once",
    async (code) => {
      const { done, said } = stopEnding(
        new SessionServiceError(
          code as ConstructorParameters<typeof SessionServiceError>[0],
          "refused",
        ),
        1,
      );
      await expect(done).rejects.toBeInstanceOf(SlackInboundDropped);
      expect(said).toEqual([
        { reason: "stop_failed", notice: { message: "stopFailed" } },
        "their writer knows",
      ]);
    },
  );

  test.each([
    ["a busy backend", new SessionServiceError("BACKEND_UNAVAILABLE", "busy")],
    ["an unknown error", new Error("connection reset")],
  ])(
    "on %s is tried again, and told only on the last try",
    async (_, error) => {
      const early = stopEnding(error, SLACK_INBOUND_MAX_ATTEMPTS - 1);
      await expect(early.done).rejects.toBe(error);
      expect(early.said).toEqual([]);

      const last = stopEnding(error, SLACK_INBOUND_MAX_ATTEMPTS);
      await expect(last.done).rejects.toBe(error);
      expect(last.said).toEqual([
        { reason: "stop_failed", notice: { message: "stopGaveUp" } },
        "their writer knows",
      ]);
    },
  );
});
