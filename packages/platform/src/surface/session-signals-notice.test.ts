import { expect, test } from "bun:test";
import { sessionSignalsDmKey } from "./session-signals-notice.ts";

const AT = new Date("2026-11-03T00:00:00Z");

test("the key tells a person once per window of a session, with the person third", () => {
  const [session, user] = [crypto.randomUUID(), crypto.randomUUID()];
  const key = sessionSignalsDmKey(session, user, AT);
  expect(key.split(":")[2]).toBe(user);
  const next = new Date(AT.getTime() + 1);
  expect(sessionSignalsDmKey(session, user, next)).not.toBe(key);
});
