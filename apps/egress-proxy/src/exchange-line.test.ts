import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createExchangeLine, type ExchangeLine } from "./exchange-line.ts";
import { LINE_HOLD_MS, type LineGrade } from "./provider-line-hold.ts";

const tokenOf = () => randomBytes(12).toString("hex");
const never = new AbortController().signal;

function lineOf(
  options: Partial<Parameters<typeof createExchangeLine>[0]> = {},
): ExchangeLine {
  return createExchangeLine({
    slots: 1,
    holdMs: LINE_HOLD_MS,
    waitMs: 20_000,
    ...options,
  });
}

/** A token the authorizer has said this of. */
function known(line: ExchangeLine, grade: LineGrade, conversation = false) {
  const token = tokenOf();
  line.learned(line.place(token, true), grade, conversation);
  return token;
}

/** Enters a model call of `token`; `served` gets its name when its turn comes. */
function entering(
  line: ExchangeLine,
  token: string,
  name: string,
  served: string[],
) {
  return line.enter(line.place(token, true), never).then((release) => {
    if (release !== null) served.push(name);
    return release;
  });
}

test("the first grade goes ahead of the second, and inside a grade whoever has waited longest; a call nothing is known of stands with the first", async () => {
  const line = lineOf();
  const second = known(line, "second");
  const first = known(line, "first");
  const held = await line.enter(line.place(tokenOf(), true), never);
  const served: string[] = [];
  // Arrival order: a second-grade call, then a first-grade one, then one
  // nothing is known of, then another second-grade one.
  const waiting = [
    entering(line, second, "second-1", served),
    entering(line, first, "first", served),
    entering(line, tokenOf(), "unknown", served),
    entering(line, second, "second-2", served),
  ];
  await Bun.sleep(20);
  expect(served).toEqual([]);

  held?.();
  for (const turn of waiting) {
    // Each release serves the next in line, whatever order they are awaited in.
    await Bun.sleep(5);
    void turn.then((release) => release?.());
  }
  await Promise.all(waiting);

  expect(served).toEqual(["first", "unknown", "second-1", "second-2"]);
});

test("a model call is held 120 s as a conversation call, 240 s in the first grade and 120 s in the second", () => {
  expect(LINE_HOLD_MS).toEqual({
    conversation: 120_000,
    first: 240_000,
    second: 120_000,
  });
});

test("a call still waiting when its hold ends is told so, each kind at its own time: a conversation call, the two grades, one nothing is known of, and an exchange that is no model call", async () => {
  const holdMs = { conversation: 300, first: 1_100, second: 700 };
  const line = lineOf({ holdMs, waitMs: 50 });
  const held = await line.enter(line.place(tokenOf(), true), never);
  const startedAt = performance.now();
  const ended = async (place: ReturnType<ExchangeLine["place"]>) => {
    expect(await line.enter(place, never)).toBeNull();
    return performance.now() - startedAt;
  };

  const [conversation, first, second, unknown, other] = await Promise.all([
    ended(line.place(known(line, "first", true), true)),
    ended(line.place(known(line, "first"), true)),
    ended(line.place(known(line, "second"), true)),
    ended(line.place(tokenOf(), true)),
    ended(line.place(tokenOf(), false)),
  ]);

  // At its own time and before the next kind's: a loaded runner's timers are
  // late, never early.
  const between = (ms: number, want: number, next: number) => {
    expect(ms).toBeGreaterThanOrEqual(want - 15);
    expect(ms).toBeLessThan(next - 15);
  };
  between(other, 50, holdMs.conversation);
  between(conversation, holdMs.conversation, holdMs.second);
  between(second, holdMs.second, holdMs.first);
  // Unknown: the second grade's, the shorter of the two.
  between(unknown, holdMs.second, holdMs.first);
  between(first, holdMs.first, holdMs.first + 2_000);
  held?.();
});

test("a wait that ended keeps its place: the same token's next request stands ahead of one that came in between", async () => {
  const line = lineOf({
    holdMs: { conversation: 80, first: 80, second: 80 },
  });
  const again = tokenOf();
  const held = await line.enter(line.place(tokenOf(), true), never);
  expect(await line.enter(line.place(again, true), never)).toBeNull();
  const served: string[] = [];
  const between = entering(line, tokenOf(), "between", served);
  await Bun.sleep(10);
  const retried = entering(line, again, "retried", served);
  await Bun.sleep(10);

  held?.();
  (await retried)?.();
  (await between)?.();

  expect(served).toEqual(["retried", "between"]);
});

test("a caller that hangs up leaves the line, and keeps no place", async () => {
  const line = lineOf();
  const quitter = tokenOf();
  const held = await line.enter(line.place(tokenOf(), true), never);
  const hangUp = new AbortController();
  const gone = line.enter(line.place(quitter, true), hangUp.signal);
  const served: string[] = [];
  const next = entering(line, tokenOf(), "next", served);
  await Bun.sleep(10);
  hangUp.abort();
  expect(await gone).toBeNull();
  const back = entering(line, quitter, "back", served);
  await Bun.sleep(10);

  held?.();
  (await next)?.();
  (await back)?.();

  expect(served).toEqual(["next", "back"]);
});

test("a judgment's call goes at once past a full line and takes no slot", async () => {
  const line = lineOf();
  const held = await line.enter(line.place(tokenOf(), true), never);
  const judgment = line.place(`wec_${tokenOf()}`, true);
  const served: string[] = [];
  const next = entering(line, tokenOf(), "next", served);

  const release = await line.enter(judgment, never);

  expect(release).not.toBeNull();
  release?.();
  await Bun.sleep(20);
  expect(served).toEqual([]);
  held?.();
  (await next)?.();
  expect(served).toEqual(["next"]);
});

test("a slot released twice frees one slot", async () => {
  const line = lineOf();
  const held = await line.enter(line.place(tokenOf(), true), never);
  const served: string[] = [];
  const one = entering(line, tokenOf(), "one", served);
  const two = entering(line, tokenOf(), "two", served);
  held?.();
  held?.();
  await one;
  await Bun.sleep(20);
  expect(served).toEqual(["one"]);
  (await one)?.();
  (await two)?.();
});
