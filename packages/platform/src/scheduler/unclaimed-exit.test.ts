import { expect, test } from "bun:test";
import { leftUnclaimed, unclaimedExit } from "./unclaimed-exit.ts";

test("only a worker that ended by itself with nothing claimed left the session unclaimed", () => {
  const said = {
    none: null,
    another: "the provider never answered the launch",
    unknown: unclaimedExit({}),
    crashed: unclaimedExit({ exitCode: 1, terminationReason: "Error" }),
    left: unclaimedExit({ exitCode: 0 }),
    completed: unclaimedExit({ exitCode: 0, terminationReason: "Completed" }),
  };
  expect(
    Object.entries(said)
      .filter(([, error]) => leftUnclaimed(error))
      .map(([name]) => name),
  ).toEqual(["left", "completed"]);
});
