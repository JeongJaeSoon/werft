import { expect, test } from "bun:test";
import { oneRead, readEach } from "./one-read.ts";
import type { Database } from "./queries.ts";

const db = {} as Database;

function doubling() {
  const sent: number[][] = [];
  const twice = readEach(async (_db, calls: [n: number][]) => {
    sent.push(calls.map(([n]) => n));
    return calls.map(([n]) => n * 2);
  });
  return { sent, twice };
}

test("calls made at once go out together, a repeated one once, each with its own answer", async () => {
  const { sent, twice } = doubling();
  const read = oneRead(db);
  expect(
    await Promise.all([3, 1, 3, 2].map(async (n) => twice(read, n))),
  ).toEqual([6, 2, 6, 4]);
  expect(sent).toEqual([[3, 1, 2]]);
});

test("no answer is kept, and outside a read each call goes by itself", async () => {
  const { sent, twice } = doubling();
  const read = oneRead(db);
  await twice(read, 1);
  await twice(read, 1);
  await Promise.all([twice(db, 2), twice(db, 3)]);
  // Two reads at one moment share nothing.
  await Promise.all([twice(oneRead(db), 4), twice(oneRead(db), 5)]);
  expect(sent).toEqual([[1], [1], [2], [3], [4], [5]]);
});

test("a statement that fails fails its calls, not the next ones", async () => {
  let broken = true;
  const ask = readEach(async (_db, calls: [n: number][]) => {
    if (broken) throw new Error("gone");
    return calls.map(([n]) => n);
  });
  const read = oneRead(db);
  const both = await Promise.allSettled([ask(read, 1), ask(read, 2)]);
  expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  broken = false;
  expect(await ask(read, 1)).toBe(1);
});
