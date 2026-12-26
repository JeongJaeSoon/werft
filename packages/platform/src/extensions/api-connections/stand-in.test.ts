import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SecretKey } from "../../secrets/secret-cipher.ts";
import { apiConnectionStandIn, apiConnectionStandInKey } from "./stand-in.ts";

const newKey = () =>
  apiConnectionStandInKey(
    SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
  );
const key = await newKey();
const of = { sessionId: randomUUID(), connectionId: randomUUID(), fieldNo: 1 };
const plain = { fakePrefix: "", fakeLength: null };

test("a stand-in is the same for the same session, connection and field alone", async () => {
  const value = apiConnectionStandIn(key, of, plain);
  expect(value).toMatch(/^werft_fake_[0-9A-Za-z]{32}$/);
  expect(apiConnectionStandIn(key, { ...of }, plain)).toBe(value);
  for (const other of [
    { ...of, sessionId: randomUUID() },
    { ...of, connectionId: randomUUID() },
    { ...of, fieldNo: 2 },
  ]) {
    expect(apiConnectionStandIn(key, other, plain)).not.toBe(value);
  }
  expect(apiConnectionStandIn(await newKey(), of, plain)).not.toBe(value);
});

test("a stand-in takes the field's prefix and whole length", () => {
  const prefix = "sk_test_";
  expect(
    apiConnectionStandIn(key, of, { fakePrefix: prefix, fakeLength: null }),
  ).toHaveLength(prefix.length + 32);
  // Past one HMAC block.
  const long = apiConnectionStandIn(key, of, {
    fakePrefix: prefix,
    fakeLength: 200,
  });
  expect(long).toMatch(/^sk_test_[0-9A-Za-z]{192}$/);
  // The whole alphabet is drawn from, not one corner of it.
  expect(new Set(long.slice(prefix.length)).size).toBeGreaterThan(30);
});
