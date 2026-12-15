// Test fixtures only.
import {
  createMemoryConversationRuntimeTokenStore,
  hashToken,
} from "@werft-ai/platform";
import { conversationRuntimeTokenOf } from "../api/conversation-runtime.ts";

/**
 * The runtime routes' bearer check for an API started with these bearers in
 * its environment, over the memory store, as the API wires the table's.
 * `lookups` counts what the table was asked.
 */
export function envRuntimeTokens(values: readonly string[]) {
  const store = createMemoryConversationRuntimeTokenStore();
  const adopted = store.adoptEnv(
    values.map((value) => hashToken(value)),
    new Date(),
  );
  const counted = { lookups: 0 };
  const tokenOf = conversationRuntimeTokenOf({
    byHash: async (hash) => {
      counted.lookups += 1;
      await adopted;
      return store.byHash(hash);
    },
  });
  return { tokenOf, counted, store };
}

/** `envRuntimeTokens(values).tokenOf`, for a test that counts nothing. */
export const envRuntimeTokenOf = (values: readonly string[]) =>
  envRuntimeTokens(values).tokenOf;
