import { expect, test } from "bun:test";
import { linkedKindOf } from "./linked-surface-kind.ts";

test("of a person's accounts the one that says most against them answers, in any order", () => {
  const order = [
    "guest",
    "external",
    "unconfirmed",
    "unreadable",
    "member",
  ] as const;
  for (const [at, kind] of order.entries()) {
    const known = order.slice(at);
    expect(linkedKindOf([...known, null])).toBe(kind);
    expect(linkedKindOf([null, ...[...known].reverse()])).toBe(kind);
  }
  expect(linkedKindOf([])).toBe("member");
});
