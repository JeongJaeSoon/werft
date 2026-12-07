import { expect, test } from "bun:test";
import {
  LOG_TAIL_READ_BYTES,
  readLogTail,
  withoutSecrets,
} from "./execution-backend-common.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("an empty log is no tail at all", async () => {
  expect(
    await readLogTail(async () => ({ cut: false, output: bytes("") })),
  ).toBeUndefined();
});

test("a read that hit the cut is asked again for fewer lines, and the last cut one keeps its start", async () => {
  const asked: number[] = [];
  const long = "x".repeat(LOG_TAIL_READ_BYTES);
  const tail = await readLogTail(async (lines) => {
    asked.push(lines);
    return { cut: true, output: bytes(long) };
  });
  expect(asked).toEqual([200, 20, 1]);
  expect(tail?.startsWith("xxx")).toBe(true);
  expect(tail?.endsWith("its end was not read]\n")).toBe(true);
});

test("a secret that appears twice in an error message is redacted both times", () => {
  const error = withoutSecrets(
    new Error("start fake-nonce-1 failed; retry with fake-nonce-1 refused"),
    ["fake-nonce-1"],
  );
  expect((error as Error).message).toBe(
    "start [redacted] failed; retry with [redacted] refused",
  );
});
