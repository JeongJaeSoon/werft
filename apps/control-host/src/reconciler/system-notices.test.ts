import { expect, test } from "bun:test";
import { runSystemNotices } from "./system-notices.ts";

test.each([
  [false, ["collect", "purge", "System notices listed"]],
  [true, []],
])("with a dry pass %p it does %p", async (dryRun, did) => {
  const done: string[] = [];
  const work = (name: string) => async () => {
    done.push(name);
    return 1;
  };
  const say = (message: string) => void done.push(message);
  await runSystemNotices({
    logger: { info: say, warn: say },
    dryRun,
    collect: work("collect"),
    purge: work("purge"),
  });
  expect(done).toEqual(did);
});
