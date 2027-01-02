import { expect, test } from "bun:test";
import { liveAutoMode, PLATFORM_AUTO_MODE } from "./auto-mode.ts";

test("a call that may write to a repository is sent back for as long as the engine cannot be told what is private now", async () => {
  let known = { names: ["github.com/acme/app"], every: true };
  let takes = true;
  const start = { autoMode: PLATFORM_AUTO_MODE, room: 100_000 };
  const live = liveAutoMode(
    start,
    { ...start },
    { allowRules: undefined, privateRepositories: async () => known },
    async () => {
      if (!takes) throw new Error("the engine did not answer");
    },
  );
  await live.asInputStarts();
  expect(await live.sentBack(undefined)).toBeNull();

  known = { names: [], every: false };
  takes = false;
  expect(await live.sentBack(undefined)).not.toBeNull();
  expect(await live.sentBack(undefined)).not.toBeNull();

  takes = true;
  await live.asInputStarts();
  expect(await live.sentBack(undefined)).toBeNull();
});
