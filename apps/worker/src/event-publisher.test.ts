import { describe, expect, test } from "bun:test";
import {
  type AppendEventsRequest,
  type AppendEventsResponse,
  REQUEST_BODY_MAX_BYTES,
  type SessionEvent,
  type ToolDecisionReport,
  type WorkerScope,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { installedRuntimes } from "@werft-ai/runtime-registry";

import { EventPublisher } from "./event-publisher.ts";
import { SecretScrubber } from "./secret-scrubber.ts";

const HELD = crypto.randomUUID();
const scrubber = new SecretScrubber([HELD]);

const scope: WorkerScope = {
  session_id: "11111111-1111-4111-8111-111111111111",
  turn_id: null,
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};

function systemEvent(id: string): SessionEvent {
  return { id, event: "system", data: { type: "system", subtype: id } };
}

function publisher(
  appendEvents: (request: AppendEventsRequest) => Promise<AppendEventsResponse>,
  turnId: string | null = "1",
) {
  const batches: AppendEventsRequest[] = [];
  const instance = new EventPublisher({
    gateway: {
      appendEvents: (request) => {
        batches.push(request);
        return appendEvents(request);
      },
    },
    scrubber,
    scope: () => ({ ...scope, turn_id: turnId }),
    eventCodec: () => installedRuntimes[0]?.eventCodec,
    retryDelayMs: 1,
  });
  return { batches, publisher: instance };
}

function accepted(request: AppendEventsRequest): AppendEventsResponse {
  const last = request.events.at(-1)?.source_sequence ?? 0;
  return { accepted_through: last, cursor: `cursor-${last}` };
}

const LIMIT = REQUEST_BODY_MAX_BYTES;
const sizeOf = (request: AppendEventsRequest) =>
  Buffer.byteLength(JSON.stringify(request));

/** Publishes the event carrying a call, then names the call, as the pump does. */
function publishCall(events: EventPublisher, toolCallId: string): void {
  events.publish([systemEvent(`call:${toolCallId}`)], "1");
  events.toolCalled(toolCallId);
}

const carriesCall = (request: AppendEventsRequest) =>
  request.events.some(
    (event) =>
      event.event === "system" &&
      String(event.data.subtype).startsWith("call:"),
  );

describe("EventPublisher", () => {
  test("lets a permission callback wait until the frame carrying its tool call is stored", async () => {
    let release: (() => void) | undefined;
    const { publisher: events } = publisher(async (request) => {
      if (carriesCall(request)) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return accepted(request);
    });
    let stored = false;
    const waiting = events.toolUseStored("toolu_1", 5_000).then(() => {
      stored = true;
    });
    events.publish([systemEvent("a")], "1");
    publishCall(events, "toolu_other");
    await Bun.sleep(5);
    expect(stored).toBe(false);
    release?.();
    publishCall(events, "toolu_1");
    // Numbered is not enough: it has to be stored.
    await Bun.sleep(5);
    expect(stored).toBe(false);
    release?.();
    await waiting;
    expect(stored).toBe(true);
  });

  test("a tool call answers one wait, and a wait that runs out or a failed stream rejects", async () => {
    const { publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    publishCall(events, "toolu_1");
    await events.toolUseStored("toolu_1", 5_000);
    // The engine used the id again: this wait is for a frame not seen yet.
    await expect(events.toolUseStored("toolu_1", 30)).rejects.toThrow(
      "did not reach the event stream within 30ms",
    );

    const failing = publisher(async () => {
      throw new WorkerGatewayRequestError(409, "STALE_EPOCH", "fenced", false);
    }).publisher;
    const waiting = failing.toolUseStored("toolu_2", 5_000);
    publishCall(failing, "toolu_2");
    await expect(waiting).rejects.toThrow("fenced");
    // A call stored before the stream failed does not let a request through.
    publishCall(events, "toolu_3");
    await events.idle();
    events.abandon("owner lost");
    await expect(events.toolUseStored("toolu_3", 5_000)).rejects.toThrow(
      "abandoned",
    );
  });

  test("waits for the call to be named, not for an event that looks like one", async () => {
    const { publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.publish(
      [
        {
          id: "toolu_1",
          event: "tool_use",
          data: {
            type: "assistant",
            message: {
              role: "assistant",
              content: [{ type: "tool_use", id: "toolu_1", name: "Bash" }],
            },
            parent_tool_use_id: null,
          },
        },
      ],
      "1",
    );

    await expect(events.toolUseStored("toolu_1", 30)).rejects.toThrow(
      "did not reach the event stream within 30ms",
    );
    events.toolCalled("toolu_1");
    await events.toolUseStored("toolu_1", 5_000);
  });

  test("counts a wait from when the engine asked, not from when the host began waiting", async () => {
    const { publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    const started = performance.now();

    await expect(
      events.toolUseStored("toolu_late", 1_000, performance.now() - 990),
    ).rejects.toThrow("did not reach the event stream within 1000ms");
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("numbers the attempt's stream from one and keeps frame order", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.publish([systemEvent("a"), systemEvent("b")], "1");
    events.publish([systemEvent("c")], "1");
    await events.idle();

    expect(
      batches.flatMap((batch) =>
        batch.events.map((event) => event.source_sequence),
      ),
    ).toEqual([1, 2, 3]);
    expect(events.acceptedThrough).toBe(3);
  });

  test("never mixes two turns into one batch", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    // Both are queued before the first append resolves, so a publisher that
    // batched by size alone would put them in one request.
    events.publish([systemEvent("a")], "1");
    events.publish([systemEvent("b")], "2");
    await events.idle();

    expect(batches.map((batch) => batch.turn_id)).toEqual(["1", "2"]);
  });

  test("replays the same batch key after a retryable failure", async () => {
    let attempts = 0;
    const { batches, publisher: events } = publisher(async (request) => {
      attempts += 1;
      if (attempts === 1) {
        throw new WorkerGatewayRequestError(503, null, "gateway down", true);
      }
      return accepted(request);
    });
    events.publish([systemEvent("a")], "1");
    await events.idle();

    expect(attempts).toBe(2);
    expect(batches[0]?.batch_key).toBe(batches[1]?.batch_key);
    expect(batches[1]?.events[0]?.source_sequence).toBe(1);
  });

  test("stops retrying a batch once its retry budget is spent, and fails the stream", async () => {
    const failed: unknown[] = [];
    let attempts = 0;
    const events = new EventPublisher({
      gateway: {
        appendEvents: async () => {
          attempts += 1;
          throw new WorkerGatewayRequestError(503, null, "gateway down", true);
        },
      },
      scrubber,
      scope: () => ({ ...scope, turn_id: "1" }),
      retryDelayMs: 5,
      retryBudgetMs: 50,
      onFailed: (error) => failed.push(error),
    });
    events.publish([systemEvent("a")], "1");

    await expect(events.idle()).rejects.toThrow("gateway down");
    expect(attempts).toBeGreaterThan(1);
    expect(failed).toHaveLength(1);
  });

  test("surfaces a fenced-out write to whoever waits for the tail", async () => {
    const { publisher: events } = publisher(async () => {
      throw new WorkerGatewayRequestError(
        409,
        "LEASE_EXPIRED",
        "lease expired",
        false,
      );
    });
    events.publish([systemEvent("a")], "1");

    await expect(events.idle()).rejects.toThrow("lease expired");
  });

  test("drops the undelivered tail once the attempt is abandoned", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.abandon("ownership lost");
    events.publish([systemEvent("a")], "1");

    expect(batches).toEqual([]);
    await expect(events.idle()).rejects.toThrow("ownership lost");
  });

  test("holds back what was published past a cut until it is released", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.publish([systemEvent("a"), systemEvent("b")], "1");
    expect(events.hold()).toBe(2);
    events.publish([systemEvent("late")], null);
    await events.idle();

    // Idle means durable up to the cut; the late event is still waiting.
    expect(events.acceptedThrough).toBe(2);
    expect(batches.flatMap((batch) => batch.events)).toHaveLength(2);
    // A second hold does not move the cut.
    expect(events.hold()).toBe(2);

    events.release();
    await events.idle();
    expect(events.acceptedThrough).toBe(3);
    expect(batches.at(-1)?.turn_id).toBeNull();
  });

  describe("tool decisions", () => {
    const report = (id: string): ToolDecisionReport => ({
      call_key: `t:${id}`,
      tool_name: "Bash",
      tool_use_id: id,
      decision: "allow",
      basis: "permission_mode",
    });

    test("ride in the append of their own turn and not another's", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      events.audit(report("a"), "1");
      events.audit(report("b"), "2");
      events.publish([systemEvent("x")], "1");
      await events.idle();
      expect(batches).toHaveLength(1);
      expect(batches[0]?.tool_decisions).toEqual([report("a")]);

      events.publish([systemEvent("y")], "2");
      await events.idle();
      expect(batches[1]?.tool_decisions).toEqual([report("b")]);
    });

    test("are sent again with a batch that is retried, and dropped once it is acknowledged", async () => {
      let attempts = 0;
      const { batches, publisher: events } = publisher(async (request) => {
        attempts += 1;
        if (attempts === 1) {
          throw new WorkerGatewayRequestError(503, null, "gateway down", true);
        }
        return accepted(request);
      });
      events.audit(report("a"), "1");
      events.publish([systemEvent("x")], "1");
      await events.idle();
      expect(batches.map((batch) => batch.tool_decisions)).toEqual([
        [report("a")],
        [report("a")],
      ]);

      events.publish([systemEvent("y")], "1");
      await events.idle();
      expect(batches[2]).not.toHaveProperty("tool_decisions");
    });

    test("go out whole: the append of their turn waits for what one still lacks, and carries it without if that fails", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      const digest = { input_sha256: "a".repeat(64), input_bytes: 2 };
      const rest = Promise.withResolvers<typeof digest>();
      events.audit(report("a"), "1", rest.promise);
      events.audit(report("b"), "1", Promise.reject(new Error("no digest")));
      events.publish([systemEvent("x")], "1");
      await Bun.sleep(5);
      expect(batches).toHaveLength(0);
      rest.resolve(digest);
      await events.idle();
      expect(batches.map((batch) => batch.tool_decisions)).toEqual([
        [{ ...report("a"), ...digest }, report("b")],
      ]);
    });

    test("a stream abandoned while one is waited for writes nothing more", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      const rest = Promise.withResolvers<object>();
      events.audit(report("a"), "1", rest.promise);
      events.publish([systemEvent("x")], "1");
      events.abandon("lost");
      rest.resolve({});
      await events.idle().catch(() => {});
      await Bun.sleep(5);
      expect(batches).toHaveLength(0);
    });

    test("leave the field out when there is nothing to report, so an older API is unaffected", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      events.publish([systemEvent("x")], "1");
      await events.idle();
      expect(batches[0]).not.toHaveProperty("tool_decisions");
    });

    test("past the queue bound the oldest are dropped and the drop is reported", () => {
      const dropped: number[] = [];
      const events = new EventPublisher({
        gateway: { appendEvents: async (request) => accepted(request) },
        scrubber,
        scope: () => ({ ...scope, turn_id: "1" }),
        onAuditsDropped: (count) => dropped.push(count),
      });
      for (let index = 0; index < 2_002; index += 1) {
        events.audit(report(`toolu_${index}`), "1");
      }
      expect(dropped).toEqual([1, 1]);
    });

    test("more than one request takes go with the turn's next one", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      const calls = Array.from({ length: 200 }, (_, at) => report(`t${at}`));
      for (const call of calls) {
        events.audit({ ...call, tool_use_id: "u".repeat(400) }, "1");
      }
      events.publish([systemEvent("x")], "1");
      await events.idle();
      events.publish([systemEvent("y")], "1");
      await events.idle();
      expect(batches.map(sizeOf).filter((bytes) => bytes > LIMIT)).toEqual([]);
      expect(
        batches.flatMap(({ tool_decisions: sent }) =>
          (sent ?? []).map((one) => one?.call_key),
        ),
      ).toEqual(calls.map((call) => call.call_key));
    });

    test("an abandoned stream forgets them", async () => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      events.audit(report("a"), "1");
      events.abandon("lost");
      events.audit(report("b"), "1");
      events.publish([systemEvent("x")], "1");
      await events.idle().catch(() => {});
      expect(batches).toHaveLength(0);
    });
  });

  test("says what was masked once, on the first of the events it was masked out of", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.publish([systemEvent("a"), systemEvent("b")], "1", 3);
    events.publish([systemEvent("c")], "1");
    await events.idle();
    const sent = batches.flatMap((batch) => batch.events);
    expect(sent.map((event) => event.masked_secrets)).toEqual([
      3,
      undefined,
      undefined,
    ]);
    expect(sent[2]).not.toHaveProperty("masked_secrets");
  });

  describe("an event larger than one request takes", () => {
    const sentOf = async (event: SessionEvent) => {
      const { batches, publisher: events } = publisher(async (request) =>
        accepted(request),
      );
      events.publish([event], "1");
      await events.idle();
      const [request] = batches as [AppendEventsRequest];
      expect(sizeOf(request)).toBeLessThanOrEqual(LIMIT);
      return JSON.stringify(request.events[0]?.data);
    };
    const result = (content: unknown): SessionEvent => ({
      id: "r",
      event: "tool_result",
      data: { type: "tool_result", tool_use_id: "toolu_1", content },
    });

    test("is cut in the middle, which says how much is gone of how much", async () => {
      // Bytes of JSON are what counts: these are 3 and 6 of them each.
      for (const letter of ["가", "\u0001"]) {
        const text = letter.repeat(100_000);
        const sent = JSON.parse(await sentOf(result(text))).content as string;
        const cut = sent.split("\n");
        expect(cut).toHaveLength(3);
        const kept = (cut[0] ?? "").length + (cut[2] ?? "").length;
        expect(cut[1]).toBe(
          `... [${100_000 - kept} of 100000 characters truncated] ...`,
        );
        expect(kept).toBeGreaterThan(5_000);
      }
    });

    test("keeps no half of a surrogate pair at a cut", async () => {
      for (const lead of ["", "a"]) {
        const sent = JSON.parse(
          await sentOf(result(lead + "😀".repeat(40_000))),
        ).content as string;
        // Throws on half a pair.
        expect(() => encodeURI(sent)).not.toThrow();
      }
    });

    test("keeps no part of a masked value at a cut", async () => {
      const sent = await sentOf(result(`${HELD} `.repeat(10_000)));
      expect(sent).toContain("characters truncated");
      for (let at = 0; at + 6 <= HELD.length; at += 1) {
        expect(sent).not.toContain(HELD.slice(at, at + 6));
      }
    });

    test("of more parts than fit however short each is still names its call and says what is missing", async () => {
      const sent = await sentOf({
        id: "c",
        event: "tool_use",
        data: {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_1",
                name: "Write",
                input: { rows: Array.from({ length: 40_000 }, (_, at) => at) },
              },
            ],
          },
        },
      });
      expect(sent).toContain('"id":"toolu_1","name":"Write"');
      expect(sent).toMatch(/\[\d+ of \d+ characters truncated\]/);
    });
  });

  describe("an answer larger than one request takes", () => {
    const answer = (text: string): SessionEvent => ({
      id: "a",
      event: "assistant",
      data: {
        type: "assistant",
        message: { id: "msg_1", content: [{ type: "text", text }] },
      },
    });
    /** Each part's words, with every request's first try lost on its way back. */
    const partsOf = async (text: string) => {
      const stored = new Map<number, AppendEventsRequest["events"][number]>();
      const order: number[] = [];
      const { batches, publisher: events } = publisher(async (request) => {
        const first = request.events.every(
          ({ source_sequence: at }) => !stored.has(at),
        );
        for (const event of request.events) {
          const at = event.source_sequence;
          expect(stored.get(at) ?? event).toEqual(event);
          if (!stored.has(at)) order.push(at);
          stored.set(at, event);
        }
        if (first) {
          throw new WorkerGatewayRequestError(503, "UNAVAILABLE", "lost", true);
        }
        return accepted(request);
      });
      events.publish([answer(text)], "1", 2);
      await events.idle();
      expect(batches.map(sizeOf).filter((bytes) => bytes > LIMIT)).toEqual([]);
      expect(order).toEqual(order.map((_, at) => at + 1));
      const sent = order.map((at) => stored.get(at));
      expect(sent.map((event) => event?.masked_secrets)).toEqual(
        sent.map((_, at) => (at === 0 ? 2 : undefined)),
      );
      return sent.map(
        (event) =>
          (event?.data as { message: { content: { text: string }[] } }).message
            .content[0]?.text ?? "",
      );
    };

    test("goes as parts that make it whole again, resent or not, and breaks no character", async () => {
      for (const text of [
        "가".repeat(60_000),
        // Of several beats, so that a cut falls inside a pair of some of them.
        "😀".repeat(40_000),
        "😀a".repeat(40_000),
        "가😀a".repeat(20_000),
        "😀😀a".repeat(20_000),
        "\u0001".repeat(30_000),
      ]) {
        const parts = await partsOf(text);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.join("")).toBe(text);
        // Throws on half a pair.
        for (const part of parts) expect(() => encodeURI(part)).not.toThrow();
      }
    });

    test("is parted at a line's end where one is near", async () => {
      const parts = await partsOf(`${"나".repeat(99)}\n`.repeat(600));
      expect(parts.length).toBeGreaterThan(1);
      for (const part of parts) expect(part).toEndWith("\n");
    });

    test("keeps no part of a masked value where it is parted", async () => {
      const parts = await partsOf(`${HELD} `.repeat(20_000));
      expect(parts.length).toBeGreaterThan(1);
      const kept = parts.join("");
      expect(kept).toBe(`${scrubber.forReader(HELD)} `.repeat(20_000));
    });
  });

  test("strips the frame cursor that is not this stream's", async () => {
    const { batches, publisher: events } = publisher(async (request) =>
      accepted(request),
    );
    events.publish([systemEvent("sdk:0:1")], "1");
    await events.idle();

    expect(batches[0]?.events[0]).not.toHaveProperty("id");
  });
});
