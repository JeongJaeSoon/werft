import { expect, test } from "bun:test";
import { sayUnsetAddress } from "./say-unset-address.ts";

function saying(read: () => Promise<string | null>) {
  const said: string[] = [];
  return {
    said,
    started: sayUnsetAddress(
      {
        warn: (message, fields) =>
          said.push(`${message}: ${fields?.error_name}`),
      },
      "Test settings",
      { read, unset: () => said.push("unset"), retryMs: 5 },
    ),
  };
}

test("says an unset address once, and nothing of a set one", async () => {
  const unset = saying(async () => null);
  await unset.started;
  const set = saying(async () => "https://events.example.test");
  await set.started;
  await Bun.sleep(30);
  expect(unset.said).toEqual(["unset"]);
  expect(set.said).toEqual([]);
});

test("a database that does not answer yet is retried, not a stopped start", async () => {
  let down = true;
  const { said, started } = saying(async () => {
    if (down) throw new TypeError("connect ECONNREFUSED");
    return null;
  });
  await started;
  const failed = "Test settings could not be read; retrying: TypeError";
  expect(said).toEqual([failed]);
  down = false;
  await Bun.sleep(50);
  expect(said).toEqual([failed, "unset"]);
});
