import { expect, test } from "bun:test";
import { listAt } from "./list-before.tsx";

test.each([
  ["/inbox", "/inbox"],
  ["/my-sessions?status=running", "/my-sessions?status=running"],
  // What was open over the list stays closed.
  ["/my-sessions?session=a&status=running", "/my-sessions?status=running"],
  ["/sessions?panel=open", "/sessions"],
  ["/sessions/hidden", "/sessions/hidden"],
  ["/agents/a?tab=conversations", "/agents/a?tab=conversations"],
  ["/agents/a/routines/b", "/agents/a/routines/b"],
])("%s is a list to go back to, at %s", (from, to) => {
  expect(listAt(from)).toBe(to);
});

test.each(["/sessions/a", "/sessions/a/carry", "/dm/a", "/agents", "/"])(
  "%s is no list of sessions",
  (from) => {
    expect(listAt(from)).toBeNull();
  },
);
