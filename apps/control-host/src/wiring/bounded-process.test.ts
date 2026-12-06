import { describe, expect, test } from "bun:test";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { Hono } from "hono";
import type { ApiEnvironment } from "../api/app.ts";
import { requestDeadline } from "../api/deadline.ts";
import { boundedTurns } from "./bounded-process.ts";

const never = new Promise<never>(() => {});

describe("boundedTurns", () => {
  test("a waiter leaves the line before its deadline, with time left for its caller's answer", async () => {
    const inTurn = boundedTurns(1);
    void inTurn(
      undefined,
      () => "waited out",
      () => never,
    );
    const deadline = new RequestDeadline(performance.now() + 1_500);
    let leftWith = Number.NaN;
    const answer = await runWithDeadline(deadline, () =>
      inTurn(
        undefined,
        () => {
          leftWith = deadline.remainingMs();
          return "waited out";
        },
        async () => "ran",
      ),
    );
    expect(answer).toBe("waited out");
    expect(leftWith).toBeGreaterThan(500);
  });

  test("a request that waited out its turn answers the check's own failure, not the deadline's 503", async () => {
    const inTurn = boundedTurns(1);
    void inTurn(
      undefined,
      () => "waited out",
      () => never,
    );
    const app = new Hono<ApiEnvironment>();
    app.use(
      "*",
      requestDeadline({
        deadlineMs: 1_500,
        logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        expired: () => new Error("deadline"),
      }),
    );
    app.get("/check", async (context) => {
      const answer = await inTurn(
        undefined,
        () => "gate_unavailable",
        async () => "checked",
      );
      // What a real handler still does between the check and its answer.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return context.json({ answer });
    });
    app.onError((error, context) => context.text(error.message, 503));

    const response = await app.request("/check");
    expect(await response.text()).toBe('{"answer":"gate_unavailable"}');
    expect(response.status).toBe(200);
  });

  test("a deadline already past when a slot is free runs nothing and gives the slot back", async () => {
    const inTurn = boundedTurns(1);
    let ran = 0;
    const answer = await runWithDeadline(
      new RequestDeadline(performance.now() - 1),
      () =>
        inTurn(
          undefined,
          () => "waited out",
          async () => {
            ran += 1;
            return "ran";
          },
        ),
    );
    expect(answer).toBe("waited out");
    expect(ran).toBe(0);
    expect(
      await inTurn(
        undefined,
        () => "waited out",
        async () => "next",
      ),
    ).toBe("next");
  });
});
