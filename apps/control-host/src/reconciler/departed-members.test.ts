import { expect, test } from "bun:test";
import { runDepartedMembers } from "./departed-members.ts";

function pass(dryRun: boolean) {
  const ran: string[] = [];
  const logged: unknown[] = [];
  const step = (name: string, count: number) => () => {
    ran.push(name);
    return name === "leftovers"
      ? Promise.reject(new Error("one could not be ended"))
      : Promise.resolve(count);
  };
  const line = (...said: unknown[]) => void logged.push(said);
  return {
    ran,
    logged,
    run: () =>
      runDepartedMembers({
        logger: { info: line, warn: line },
        dryRun,
        ends: {
          disableBlocked: step("blocked", 0),
          endLeftovers: step("leftovers", 0),
        },
        deleteTraces: step("traces", 0),
        purgeMemory: step("memory", 2),
      }),
  };
}

test("a step that fails is told, and the steps after it still run", async () => {
  const { ran, logged, run } = pass(false);
  await run();
  expect(ran).toEqual(["blocked", "leftovers", "traces", "memory"]);
  expect(logged).toHaveLength(2);
});

test("a dry pass changes nothing", async () => {
  const { ran, run } = pass(true);
  await run();
  expect(ran).toEqual([]);
});
