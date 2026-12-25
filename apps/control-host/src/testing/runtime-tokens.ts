// Test fixtures only.
import { randomUUID } from "node:crypto";
import {
  createMemoryConversationRuntimeTokenStore,
  hashToken,
} from "@werft-ai/platform";
import { conversationRuntimeTokenOf } from "../api/conversation-runtime.ts";

/**
 * The runtime routes' bearer check with a runtime enrolled under each of
 * these bearers (seat `runtime-<index>`), over the memory store, as the API
 * wires the table's. `lookups` counts what the table was asked.
 */
export function enrolledRuntimeTokens(values: readonly string[]) {
  const store = createMemoryConversationRuntimeTokenStore();
  const enrolled = Promise.all(
    values.map((value, index) =>
      store.enroll({
        tokenHash: hashToken(value),
        seat: `runtime-${index}`,
        runtimeId: randomUUID(),
        via: { kind: "socket" },
        now: new Date(),
      }),
    ),
  );
  const counted = { lookups: 0 };
  const tokenOf = conversationRuntimeTokenOf({
    byHash: async (hash) => {
      counted.lookups += 1;
      await enrolled;
      return store.byHash(hash);
    },
  });
  return { tokenOf, counted, store };
}

/** `enrolledRuntimeTokens(values).tokenOf`, for a test that counts nothing. */
export const enrolledRuntimeTokenOf = (values: readonly string[]) =>
  enrolledRuntimeTokens(values).tokenOf;
