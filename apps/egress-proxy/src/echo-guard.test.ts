import { expect, test } from "bun:test";
import { createEchoGuard } from "./echo-guard.ts";

const key = `not-a-real-key-${crypto.randomUUID()}`;
const bytes = (text: string) => new TextEncoder().encode(text);
const sent = (text: string) => ({ bytes: Buffer.from(text) });
const cut = { error: "response echoed a key" };

test("[보안] bytes that may begin a key are held until the rest tells", () => {
  const guard = createEchoGuard([key]);
  expect(guard.release(bytes("plain "), false)).toEqual(sent("plain "));
  expect(guard.release(bytes(key.slice(0, 9)), false)).toEqual(sent(""));
  expect(guard.release(bytes(" end."), false)).toEqual(
    sent(`${key.slice(0, 9)} end.`),
  );
  expect(guard.release(bytes(key.slice(0, 9)), false)).toEqual(sent(""));
  expect(guard.release(bytes(key.slice(9)), false)).toEqual(cut);
});

test("an answer that ends is handed whole, whatever its tail looks like", () => {
  const tail = key.slice(0, 9);
  expect(createEchoGuard([key]).release(bytes(tail), true)).toEqual(sent(tail));
});

test("[보안] a key the chunk framing splits is seen in the body", () => {
  const guard = createEchoGuard([key]);
  guard.body(bytes(key.slice(0, 9)));
  // Held on the body's tail alone: the framing ends the wire's.
  expect(guard.release(bytes("chunk\r\n"), false)).toEqual(sent(""));
  guard.body(bytes(key.slice(9)));
  expect(guard.release(bytes("chunk\r\n"), false)).toEqual(cut);
});
