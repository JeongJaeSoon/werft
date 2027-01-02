import { expect, spyOn, test } from "bun:test";
import { sayingWhereItStands } from "./postgres.ts";

test("work that stands still is logged once with the step it is at, then again at a later one, and quick work is not", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await sayingWhereItStands("quick", async (at) => at("one"), 20);
    await sayingWhereItStands(
      "slow",
      async (at) => {
        at("one");
        await Bun.sleep(110);
        at("two");
        await Bun.sleep(110);
      },
      20,
    );
    expect(
      log.mock.calls.map(([line]) => String(line).replace(/\d+ ms$/, "N ms")),
    ).toEqual(["slow: still one after N ms", "slow: still two after N ms"]);
  } finally {
    log.mockRestore();
  }
});
