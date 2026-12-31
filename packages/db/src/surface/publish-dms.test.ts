import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import { type PublishDmTarget, publishDmKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { createPostgresPublishDmStore } from "./publish-dms.ts";

const NOW = new Date("2026-12-22T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const TEAM = "T0ACME";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

type Link = { team?: string; status?: "active" | "stale" | "revoked" } | null;

async function person(locale: UserLocale | null = null, link: Link = {}) {
  const userId = randomUUID();
  await client.query(
    "INSERT INTO users (id, email, display_name, locale) VALUES ($1, $2, 'person', $3)",
    [userId, `${userId}@example.invalid`, locale],
  );
  return { userId, link, slackUserId: `U${userId.slice(0, 8).toUpperCase()}` };
}

type Person = Awaited<ReturnType<typeof person>>;

/**
 * A published agent of its own team with its own app installed in `TEAM`.
 * `activations` are its `activated` events, oldest first: who saved and when.
 */
async function agentOf(
  activations: { by: Person; at: Date }[],
  more: {
    channel?: string | null;
    status?: "active" | "paused" | "archived";
    deleted?: boolean;
    published?: boolean;
    hold?: "invite_needed";
    language?: UserLocale;
    kind?: "assistant";
  } = {},
) {
  const workspaceId = randomUUID();
  if (more.kind) {
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1::uuid, $1::text, 'ws')",
      [workspaceId],
    );
  }
  const teamId = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name, managing_slack_channel_id) VALUES ($1, $2, 'Platform', $3)",
    [teamId, workspaceId, more.channel ?? null],
  );
  const agentId = randomUUID();
  const last = activations.at(-1)?.by;
  const releaseId = `rel-${randomUUID()}`;
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      kind: more.kind ?? "agent",
      slug: `a-${agentId.slice(0, 8)}`,
      name: "Ops",
      description: "Triages issues",
      status: more.deleted ? "archived" : (more.status ?? "active"),
      ...(more.published === false
        ? {}
        : { activeReleaseId: releaseId, activationRevision: 0 }),
      ...(more.deleted
        ? { deletedAt: NOW, deletedBy: last?.userId ?? randomUUID() }
        : {}),
    },
    more.kind ? undefined : { teamId },
  );
  await db.insert(schema.agentReleases).values({
    id: releaseId,
    agentId,
    versionId: randomUUID(),
    cardSha256: "a".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot:
      more.language === undefined ? {} : { language: more.language },
    effectiveTools: [],
    createdBy: last?.userId ?? null,
  });
  const appRowId = randomUUID();
  const slackAppId = `A${agentId.slice(0, 8).toUpperCase()}`;
  const installationId = randomUUID();
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url, bot_token_ref, events_state, events_url, notice_hold, notice_hold_channel_id)
     VALUES ($1, $2, 'agent', $3, 'created', $4, $5, 'https://example.invalid/cb', 'ref', 'verified', 'https://example.invalid/ev', $6, $7)`,
    [
      appRowId,
      workspaceId,
      agentId,
      slackAppId,
      `1.${slackAppId}`,
      more.hold ?? null,
      more.hold === undefined ? null : more.channel,
    ],
  );
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at) VALUES ($1, $2, $3, $4, 'U0BOT', 'verified', now())",
    [installationId, workspaceId, slackAppId, TEAM],
  );
  await client.query(
    "INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref, status) VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', 'ref', 'active')",
    [randomUUID(), workspaceId, agentId, installationId],
  );
  for (const [index, { by, at }] of activations.entries()) {
    await client.query(
      "INSERT INTO agent_activation_events (id, workspace_id, agent_id, kind, release_id, activation_revision, actor_user_id, receipt_id, created_at) VALUES ($1, $2, $3, 'activated', $4, $5, $6, $7, $8)",
      [
        randomUUID(),
        workspaceId,
        agentId,
        releaseId,
        index,
        by.userId,
        randomUUID(),
        at,
      ],
    );
  }
  for (const { by } of activations) {
    if (by.link === null) continue;
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, revoked_at, revoked_reason, verified_via, verified_at)
       VALUES ($1, $2, $3, 'slack', $4, $5, $6, CASE WHEN $6 = 'revoked' THEN now() END, CASE WHEN $6 = 'revoked' THEN 'unlinked' END, 'slack_oidc', now())
       ON CONFLICT DO NOTHING`,
      [
        randomUUID(),
        workspaceId,
        by.userId,
        by.link.team ?? TEAM,
        by.slackUserId,
        by.link.status ?? "active",
      ],
    );
  }
  return { agentId, workspaceId, releaseId, installationId, appRowId };
}

/** The agents owed their DM at `now`, as their publisher's Slack user ids. */
async function owedOf(agentId: string, now = NOW) {
  const store = createPostgresPublishDmStore(db);
  const owed: PublishDmTarget[] = await store.due(1000, null, now);
  return owed.filter((each) => each.agentId === agentId);
}

const recently = new Date(NOW.getTime() - DAY);

describe("the publish DMs that are owed", () => {
  test("a published agent's first publisher, with an active account in the install's team, is owed one with everything the card says", async () => {
    const ada = await person("ko");
    const world = await agentOf([{ by: ada, at: recently }]);
    expect(await owedOf(world.agentId)).toEqual([
      {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        agentName: "Ops",
        agentSummary: "Triages issues",
        emoji: false,
        teamName: "Platform",
        appId: world.appRowId,
        installationId: world.installationId,
        slackUserId: ada.slackUserId,
        locale: "ko",
      },
    ]);
  });

  test("the assistant, which nobody publishes, is owed none", async () => {
    const ada = await person("ko");
    const { agentId } = await agentOf([{ by: ada, at: recently }], {
      kind: "assistant",
    });
    expect(await owedOf(agentId)).toEqual([]);
  });

  test("whoever published first is told, not whoever saved last, in the first's language", async () => {
    const ada = await person("ko");
    const bob = await person("ja");
    const world = await agentOf([
      { by: ada, at: new Date(NOW.getTime() - 2 * DAY) },
      { by: bob, at: recently },
    ]);
    const owed = await owedOf(world.agentId);
    expect(owed.map((each) => [each.slackUserId, each.locale])).toEqual([
      [ada.slackUserId, "ko"],
    ]);
  });

  test("a language the agent's card fixes wins over the publisher's", async () => {
    const ada = await person("ko");
    const world = await agentOf([{ by: ada, at: recently }], {
      language: "ja",
    });
    expect((await owedOf(world.agentId)).map((each) => each.locale)).toEqual([
      "ja",
    ]);
  });

  test("a publisher with no language is told in the default one", async () => {
    const world = await agentOf([{ by: await person(), at: recently }]);
    expect((await owedOf(world.agentId)).map((each) => each.locale)).toEqual([
      "en",
    ]);
  });

  test("a row under the agent's key ends it, however many releases are published after", async () => {
    const world = await agentOf([{ by: await person(), at: recently }]);
    expect(await owedOf(world.agentId)).toHaveLength(1);
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'publish_dm', 'U0SOMEONE', '', '{"text":"x"}', $5, 'failed')`,
      [
        world.workspaceId,
        world.agentId,
        world.appRowId,
        world.installationId,
        publishDmKey(world.agentId.toUpperCase()),
      ],
    );
    expect(await owedOf(world.agentId)).toEqual([]);
    await client.query(
      "INSERT INTO agent_activation_events (id, workspace_id, agent_id, kind, release_id, activation_revision, actor_user_id, receipt_id) VALUES ($1, $2, $3, 'activated', $4, 1, $5, $6)",
      [
        randomUUID(),
        world.workspaceId,
        world.agentId,
        `rel-${randomUUID()}`,
        randomUUID(),
        randomUUID(),
      ],
    );
    expect(await owedOf(world.agentId)).toEqual([]);
  });

  test("a team with no channel, and an agent whose notice waits on an invite, are owed one all the same", async () => {
    const none = await agentOf([{ by: await person(), at: recently }], {
      channel: null,
    });
    expect(await owedOf(none.agentId)).toHaveLength(1);
    const waiting = await agentOf([{ by: await person(), at: recently }], {
      channel: "C0TEAM",
      hold: "invite_needed",
    });
    expect(await owedOf(waiting.agentId)).toHaveLength(1);
  });

  test("a publisher with no Slack account is owed none until one is linked", async () => {
    const ada = await person(null, null);
    const world = await agentOf([{ by: ada, at: recently }]);
    expect(await owedOf(world.agentId)).toEqual([]);
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, 'active', 'slack_oidc', now())",
      [randomUUID(), world.workspaceId, ada.userId, TEAM, ada.slackUserId],
    );
    expect(
      (await owedOf(world.agentId)).map((each) => each.slackUserId),
    ).toEqual([ada.slackUserId]);
  });

  test("an account linked in another Slack team, a stale one and a revoked one are owed none", async () => {
    for (const link of [
      { team: "T0OTHER" },
      { status: "stale" },
      { status: "revoked" },
    ] as const) {
      const world = await agentOf([
        { by: await person(null, link), at: recently },
      ]);
      expect(await owedOf(world.agentId)).toEqual([]);
    }
  });

  test("a week after the first publish is too late, a second short of it is not", async () => {
    const world = await agentOf([
      { by: await person(), at: new Date(NOW.getTime() - 7 * DAY) },
    ]);
    expect(await owedOf(world.agentId)).toEqual([]);
    const late = await agentOf([
      { by: await person(), at: new Date(NOW.getTime() - 7 * DAY + 1000) },
    ]);
    expect(await owedOf(late.agentId)).toHaveLength(1);
  });

  test("an archived, a deleted, a paused and an unpublished agent are owed none", async () => {
    for (const more of [
      { status: "archived" },
      { deleted: true },
      { status: "paused" },
      { published: false },
    ] as const) {
      const world = await agentOf([{ by: await person(), at: recently }], more);
      expect(await owedOf(world.agentId)).toEqual([]);
    }
  });

  test("pages follow the agents' ids", async () => {
    const world = await agentOf([{ by: await person(), at: recently }]);
    const store = createPostgresPublishDmStore(db);
    const all = (await store.due(1000, null, NOW)).map((each) => each.agentId);
    expect(all).toEqual([...all].sort());
    const [first] = all;
    const rest = await store.due(1000, first ?? null, NOW);
    expect(rest.map((each) => each.agentId)).toEqual(all.slice(1));
    expect(all).toContain(world.agentId);
  });
});
