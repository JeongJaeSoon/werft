import { expect, test } from "bun:test";
import {
  RequestDeadline,
  RequestDeadlineExceededError,
  runWithDeadline,
  runWithRequestSignal,
} from "../request-deadline.ts";
import { inTurn } from "./in-turn.ts";

/** A place of one, held by "first" until `end` is called. */
function held() {
  const run = inTurn(1);
  const ran: string[] = [];
  const end = Promise.withResolvers<void>();
  const first = run(async () => {
    ran.push("first");
    await end.promise;
  });
  const next = (name: string) => run(async () => void ran.push(name));
  return { run, ran, end, first, next };
}

test("as many as there are places run at once, the rest in the order they came", async () => {
  const run = inTurn(2);
  const ran: number[] = [];
  const ends = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  const all = ends.map(({ promise }, nth) =>
    run(async () => {
      ran.push(nth);
      await promise;
      return nth;
    }),
  );
  await Bun.sleep(0);
  expect(ran).toEqual([0, 1]);
  ends[1]?.resolve();
  await all[1];
  await Bun.sleep(0);
  expect(ran).toEqual([0, 1, 2]);
  for (const { resolve } of ends) resolve();
  expect(await Promise.all(all)).toEqual([0, 1, 2, 3]);
});

test("one that fails gives its place back", async () => {
  const { end, first, next, ran } = held();
  const second = next("second");
  end.reject(new Error("unreadable"));
  await expect(first).rejects.toThrow("unreadable");
  await second;
  await next("third");
  expect(ran).toEqual(["first", "second", "third"]);
});

test("one whose client hangs up while it waits, or before, leaves the line and never runs", async () => {
  const { end, first, next, ran } = held();
  const [during, before] = [new AbortController(), new AbortController()];
  before.abort();
  const gone = Promise.allSettled(
    [during, before].map(({ signal }) =>
      runWithRequestSignal(signal, () => next("gone")),
    ),
  );
  const behind = next("behind");
  during.abort();
  const refused = {
    status: "rejected",
    reason: expect.any(RequestDeadlineExceededError),
  };
  expect(await gone).toEqual([refused, refused] as never);
  expect(ran).toEqual(["first"]);
  end.resolve();
  await Promise.all([first, behind]);
  // Neither took a place with it.
  await next("later");
  expect(ran).toEqual(["first", "behind", "later"]);
});

test("one whose deadline passes while it waits leaves the line", async () => {
  const { end, first, next, ran } = held();
  const deadline = new RequestDeadline(performance.now() + 60_000);
  const late = runWithDeadline(deadline, () => next("late"));
  deadline.expire();
  await expect(late).rejects.toBeInstanceOf(RequestDeadlineExceededError);
  end.resolve();
  await first;
  await next("later");
  expect(ran).toEqual(["first", "later"]);
});

test("one that had its turn is not put out of a line it has left", async () => {
  const { end, first, run, ran } = held();
  const client = new AbortController();
  const middle = Promise.withResolvers<void>();
  const running = runWithRequestSignal(client.signal, () =>
    run(async () => {
      ran.push("second");
      await middle.promise;
    }),
  );
  const last = run(async () => void ran.push("last"));
  end.resolve();
  await first;
  client.abort();
  await Bun.sleep(0);
  expect(ran).toEqual(["first", "second"]);
  middle.resolve();
  await Promise.all([running, last]);
  expect(ran).toEqual(["first", "second", "last"]);
});
