import { describe, expect, test } from "bun:test";
import { type BusyTurn, busyAdmit } from "./busy-answers.ts";
import type { RecordedRequest } from "./fakes/anthropic.ts";

const call = (spec: string, tools: unknown[] = [{ name: "Read" }]) =>
  ({
    body: {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `GATE-SPEC {"id":"${spec}","steps":[],"final":"done"}`,
            },
          ],
        },
      ],
      tools,
    },
    headers: {},
    path: "/v1/messages",
    signal: new AbortController().signal,
  }) satisfies RecordedRequest;

async function answers(admit: ReturnType<typeof busyAdmit>, spec: string) {
  const out: Array<{ status: number; type: unknown } | "went"> = [];
  for (let i = 0; i < 5; i++) {
    const turned = admit(call(spec));
    out.push(
      turned === undefined
        ? "went"
        : {
            status: turned.status,
            type: ((await turned.json()) as { error: { type: unknown } }).error
              .type,
          },
    );
  }
  return out;
}

describe("busyAdmit", () => {
  test("a busy-mix spec's engine calls are turned away with a 429, a busy 503 and a 529, then a 503 that is a failure, and go after", async () => {
    const told: BusyTurn[] = [];
    const admit = busyAdmit((turn) => told.push(turn));
    expect(await answers(admit, "busy-mix-1")).toEqual([
      { status: 429, type: "rate_limit_error" },
      { status: 503, type: "overloaded_error" },
      { status: 529, type: "overloaded_error" },
      { status: 503, type: "api_error" },
      "went",
    ]);
    expect(told.map((turn) => turn.status)).toEqual([429, 503, 529, 503, 200]);
    const first = busyAdmit(() => {})(call("busy-mix-2"));
    expect([first?.status, first?.headers.get("retry-after")]).toEqual([
      429,
      null,
    ]);
  });

  test("a busy-bare spec's first three engine calls are 503 failures; each spec counts its own calls", async () => {
    const admit = busyAdmit(() => {});
    expect(await answers(admit, "busy-bare-1")).toEqual([
      { status: 503, type: "api_error" },
      { status: 503, type: "api_error" },
      { status: 503, type: "api_error" },
      "went",
      "went",
    ]);
    expect(admit(call("busy-bare-2"))?.status).toBe(503);
  });

  test("a busy-end spec's first engine call is told to come back in two hours", () => {
    const turned = busyAdmit(() => {})(call("busy-end-1"));
    expect([turned?.status, turned?.headers.get("retry-after")]).toEqual([
      529,
      "7200",
    ]);
  });

  test("a side call with no tools, a spec of no busy run and a call with no spec always go", () => {
    const admit = busyAdmit(() => {});
    expect(admit(call("busy-mix-1", []))).toBeUndefined();
    expect(admit(call("v1"))).toBeUndefined();
    expect(
      admit({ ...call("busy-mix-1"), body: { messages: [], tools: [{}] } }),
    ).toBeUndefined();
  });
});
