import { expect, test } from "bun:test";
import {
  conversationCallKeySchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  parseUserId,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  createConversationCalls,
  hashConversationCallToken,
} from "./conversation-calls.ts";
import type {
  ConversationCallStore,
  ConversationWebInputTurnInput,
  ConversationWebInputTurnIssue,
} from "./ports/conversation-call-store.ts";

const catalog = {
  connections: {
    conn: {
      provider: { kind: "anthropic", endpoint: "https://api.example.invalid" },
      models: ["claude-haiku-4-5"],
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

function calls(answer: ConversationWebInputTurnIssue) {
  const written: ConversationWebInputTurnInput[] = [];
  const store = {
    issueWebInputTurnAtomic: async (input: ConversationWebInputTurnInput) => {
      written.push(input);
      return answer;
    },
  } as unknown as ConversationCallStore;
  return { written, calls: createConversationCalls({ store, catalog }) };
}

const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
const webTurn = {
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  conversationId: conversationIdSchema.parse(crypto.randomUUID()),
  topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
  turnId,
  requesterUserId: parseUserId(crypto.randomUUID()),
  inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
  releaseId: null,
  connectionId: "conn",
  model: "claude-haiku-4-5",
  maxTokens: 256,
  maxRequestBytes: 4_096,
  ttlMs: 180_000,
};

test("issueWebInputTurn checks its sizes, keys its permit by the turn, and gives no permit on a connection that is gone", async () => {
  const issued = calls({
    outcome: "issued",
    expiresAt: new Date(),
    place: "dm",
  });
  const answer = await issued.calls.issueWebInputTurn(webTurn);
  if (answer.outcome !== "issued") throw new Error(answer.outcome);
  expect(answer.place).toBe("dm");
  expect(answer.token.startsWith(CONVERSATION_TURN_PERMIT_TOKEN_PREFIX)).toBe(
    true,
  );
  expect(issued.written).toHaveLength(1);
  const [written] = issued.written;
  expect(written).toMatchObject({
    requesterUserId: webTurn.requesterUserId,
    inputId: webTurn.inputId,
    path: "/v1/messages",
    callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
  });
  // Only its hash is kept.
  expect(written?.tokenHash).toEqual(hashConversationCallToken(answer.token));

  for (const [name, bad] of [
    ["maxTokens", { maxTokens: 0 }],
    ["maxRequestBytes", { maxRequestBytes: 1.5 }],
    ["ttlMs", { ttlMs: -1 }],
  ] as const) {
    await expect(
      issued.calls.issueWebInputTurn({ ...webTurn, ...bad }),
    ).rejects.toThrow(new RegExp(`${name} must be a positive integer`));
  }
  for (const [connectionId, model, reason] of [
    ["gone", "claude-haiku-4-5", "connection_missing"],
    ["conn", "claude-removed", "model_removed"],
  ] as const) {
    expect(
      await issued.calls.issueWebInputTurn({ ...webTurn, connectionId, model }),
    ).toEqual({ outcome: "unavailable", reason });
  }
  // None of those reached the store.
  expect(issued.written).toHaveLength(1);

  // What the store refuses comes back as it is.
  for (const refused of [
    { outcome: "duplicate" },
    { outcome: "unknown_input" },
    { outcome: "rollout_off" },
    { outcome: "agent_inactive" },
    { outcome: "unknown_conversation" },
  ] as const) {
    expect(await calls(refused).calls.issueWebInputTurn(webTurn)).toEqual(
      refused,
    );
  }
});
