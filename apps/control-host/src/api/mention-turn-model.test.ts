import { expect, test } from "bun:test";
import { MODEL_OF_FAMILY } from "@werft-ai/contracts";
import type { QueuedConversationTurn } from "@werft-ai/platform";
import { createMentionConversationTurns } from "./conversation-runtime.ts";

const PLACES = ["channel", "dm"] as const;

test.each(
  Object.entries(MODEL_OF_FAMILY).flatMap(([family, model]) =>
    PLACES.map((place) => [family, place, model] as const),
  ),
)(
  "a Slack mention of an agent on %s in a %s is granted and run on %s",
  async (family, place, model) => {
    const granted: string[] = [];
    const queued: QueuedConversationTurn[] = [];
    const request = {
      workspaceId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      conversationId: crypto.randomUUID(),
      topicId: crypto.randomUUID(),
      installationId: "install-1",
      message: { teamId: "T1", channelId: "C1", ts: "100.000001" },
      requesterUserId: "user-1",
      text: "hello",
      surfaceSubject: null,
      written: [],
    };
    const mentions = createMentionConversationTurns({
      slackGrant: async () => null,
      calls: {
        issueMentionTurn: async (input) => {
          granted.push(input.model);
          return {
            outcome: "issued",
            token: crypto.randomUUID(),
            expiresAt: new Date(Date.now() + 180_000),
            place,
          };
        },
        endTurn: async () => {
          throw new Error("a queued turn is not ended here");
        },
      },
      queue: {
        async enqueue(turn) {
          queued.push(turn);
          return "queued";
        },
      },
      statuses: { releaseReset: async () => {} },
      agents: {
        get: async () => ({
          agent: {},
          active_settings: {
            id: crypto.randomUUID(),
            connection_id: "anthropic",
            runtime_config_snapshot: { model: family },
          },
        }),
      } as never,
      catalog: {
        connections: {
          anthropic: {
            provider: {
              kind: "anthropic",
              endpoint: "https://api.anthropic.com",
            },
          },
        },
      } as never,
      runtimeKinds: ["claude_agent_sdk"],
      retries: {
        requestOf: async () => null as never,
        requesterRefusal: async () => null,
      },
    });
    expect(
      await mentions.start(request as never, async () => {}),
    ).toMatchObject({ outcome: "queued" });
    expect(granted).toEqual([model]);
    expect(queued.map((turn) => turn.model)).toEqual([model]);
  },
);
