import { expect, test } from "bun:test";
import { testCaller } from "@werft-ai/testkit/callers";
import { askedOnce, createReadingPolicy } from "./one-read.ts";
import type { AuthorizationPolicy, SessionAccess } from "./policy.ts";
import { wouldAllow } from "./require-permitted.ts";

function shared(open: Set<string>) {
  let asked = 0;
  const sessions: SessionAccess = {
    async visibleTo(_ownerId, sessionId) {
      asked += 1;
      return open.has(sessionId);
    },
    originOf: async () => null,
    cleanedUp: async () => null,
    hiddenByAdmin: async () => false,
  };
  return { policy: createReadingPolicy({ sessions }), asked: () => asked };
}

const caller = testCaller(crypto.randomUUID());
const reads = (policy: AuthorizationPolicy, id: string) =>
  wouldAllow(policy, caller, "session.read", { kind: "session", id });

test("one read's decisions ask the store once and answer as the policy itself does", async () => {
  const [seen, unseen] = [crypto.randomUUID(), crypto.randomUUID()];
  const { policy, asked } = shared(new Set([seen]));
  const oneRead = policy.forOneRead();
  for (const id of [seen, unseen, seen, unseen]) {
    expect(await reads(oneRead, id)).toBe(id === seen);
  }
  expect(asked()).toBe(2);
  for (const id of [seen, unseen, seen, unseen]) {
    expect(await reads(policy, id)).toBe(id === seen);
  }
  expect(asked()).toBe(6);
});

test("a session no longer shared is refused from the next read on", async () => {
  const id = crypto.randomUUID();
  const open = new Set([id]);
  const { policy } = shared(open);
  expect(await reads(policy.forOneRead(), id)).toBe(true);
  open.delete(id);
  expect(await reads(policy.forOneRead(), id)).toBe(false);
});

test("only the same method with the same arguments shares an answer", () => {
  const store = askedOnce({
    seen: (...args: unknown[]) => ({ seen: args }),
    held: (...args: unknown[]) => ({ held: args }),
  });
  const answer = store.seen("a", { agents: ["x"] });
  expect(store.seen("a", { agents: ["x"] })).toBe(answer);
  expect(store.held("a", { agents: ["x"] })).toEqual({
    held: ["a", { agents: ["x"] }],
  });
  for (const other of [
    ["a", { agents: ["y"] }],
    ["a", { agents: ["x"] }, "control"],
    ["a", new Set(["x"])],
    ["a", new Set(["y"])],
    ["a", null],
    ["a", undefined],
  ]) {
    expect(store.seen(...other)).toEqual({ seen: other });
  }
});
