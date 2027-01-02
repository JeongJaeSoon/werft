import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthorizationDecision } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { createPostgresLinkedAccountStore } from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import type { SecretStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { slackListenChanger } from "./slack-listen-change.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const allow = {
  outcome: "allow",
  reason_code: "role",
  effective_scopes: [],
  policy_version: "test",
} as unknown as AuthorizationDecision;

function changerFor(
  stage: ProposalPressStage,
  decide: () => AuthorizationDecision = () => allow,
) {
  const asked: unknown[] = [];
  const changer = slackListenChanger({
    db,
    secrets: () =>
      ({ get: async () => "bot-token-for-tests" }) as unknown as SecretStore,
    botApi: {
      userInfo: async (_token: string, id: string) => ({
        id,
        team_id: "T0PRESS",
        is_bot: false,
        deleted: false,
      }),
    } as never,
    authorization: {
      authorize: async (request: unknown) => {
        asked.push(request);
        return decide();
      },
      refuse: async () => {
        throw new Error("never refused before the policy");
      },
    } as never,
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: stage.workspaceId,
        agentId: stage.agentId,
        identity: { id: randomUUID(), revision: 1 },
        installationId: stage.installationId,
        botUserId: "U0BOT",
        credentialRef: "slack-bot",
        allowedBotUserIds: [],
        werftBotUserIds: ["U0BOT"],
      }),
    } as never,
    links: createPostgresLinkedAccountStore(db),
    bindings: schema.createPostgresSurfaceBindingStore(db),
    consoleOrigin: "https://console.example",
  });
  const change = (slackUserId: string) =>
    changer.change({
      press: { kind: "mention_only", proposalId: stage.proposalId },
      agentId: stage.agentId,
      workspaceId: stage.workspaceId,
      slackAppId: randomUUID(),
      appId: stage.appId,
      teamId: "T0PRESS",
      slackUserId,
      channelId: "C0PRESS",
      messageTs: stage.cardTs,
      locale: "en",
    });
  return { change, asked };
}

const listenOf = async (stage: ProposalPressStage) =>
  (
    await client.query<{ listen: string }>(
      "SELECT listen FROM surface_bindings WHERE agent_id = $1",
      [stage.agentId],
    )
  ).rows[0]?.listen;

const outboxLines = async (stage: ProposalPressStage) =>
  (
    await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM slack_outbox WHERE agent_id = $1 AND kind = 'listen_change'",
      [stage.agentId],
    )
  ).rows[0]?.n;

describe("the mention-only button through its changer", () => {
  test("a linked workspace owner changes the channel once and the line is queued", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    await client.query(
      "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
      [userId],
    );
    const { change } = changerFor(stage);

    expect(await change(slackUserId)).toEqual({ kind: "changed" });

    expect(await listenOf(stage)).toBe("mention");
    expect(await outboxLines(stage)).toBe(1);
    expect(await change(slackUserId)).toEqual({
      kind: "told",
      message: "listenAlready",
    });
    expect(await outboxLines(stage)).toBe(1);
  });

  test("a linked member without the right to manage the agent is refused and nothing changes", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const { change, asked } = changerFor(stage);

    expect(await change(slackUserId)).toEqual({
      kind: "told",
      message: "listenNoRight",
    });

    expect(asked).toHaveLength(1);
    expect(await listenOf(stage)).toBe("free");
    expect(await outboxLines(stage)).toBe(0);
  });

  test("a Slack user with no linked account is told to link it and nothing changes", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member(null);
    // As the policy decides for a Slack user no account is linked to.
    const { change } = changerFor(
      stage,
      () =>
        ({
          outcome: "deny",
          reason_code: "unlinked",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    const result = await change(slackUserId);

    expect(result).toEqual({
      kind: "told",
      message: "connect",
      link_url: "https://console.example/settings/linked-accounts",
    });
    expect(await listenOf(stage)).toBe("free");
    expect(await outboxLines(stage)).toBe(0);
  });

  test("a policy that denies the presser changes nothing", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    await client.query(
      "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
      [userId],
    );
    const { change } = changerFor(
      stage,
      () =>
        ({
          outcome: "deny",
          reason_code: "restricted_by_policy",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    // The policy's own words, not the store's refusal of a presser it drops.
    expect(await change(slackUserId)).toEqual({
      kind: "told",
      message: "restrictedByAdmin",
    });
    expect(await listenOf(stage)).toBe("free");
    expect(await outboxLines(stage)).toBe(0);
  });
});
