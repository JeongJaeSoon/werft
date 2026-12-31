import { expect, test } from "bun:test";
import { requireSeen, type Seen } from "./list-change.ts";

type Rule = { paths: string[]; methods: string[] | null };

const STORED: Rule = { paths: ["a"], methods: null };
const NEXT: Rule = { paths: ["b"], methods: null };

const judged = (next: Rule, read: Seen<Rule>["read"]) => {
  try {
    requireSeen(STORED, next, { read });
    return "taken";
  } catch (error) {
    const { code, details } = error as {
      code: string;
      details: { reason_code: string };
    };
    return `${code} ${details.reason_code}`;
  }
};

test("[보안] a change is taken when it was made on what is stored, or says nothing and leaves it as it is", () => {
  const refused = "REVISION_CONFLICT settings_changed";
  expect([
    judged(NEXT, STORED),
    judged(NEXT, { methods: null, paths: ["a"] }),
    judged(STORED, undefined),
    judged(NEXT, undefined),
    judged(NEXT, NEXT),
    judged(NEXT, { ...STORED, methods: ["GET"] }),
    // What it says it read is judged, though it would change nothing.
    judged(STORED, NEXT),
  ]).toEqual(["taken", "taken", "taken", refused, refused, refused, refused]);
});
