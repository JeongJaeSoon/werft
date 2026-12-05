import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// The language a Slack notice for one reader is written in: theirs, else the
// one the agent's card fixes, as the thread's own lines are; a person of
// another organization has no Werft language of their own.

const WORKSPACE = "00000000-0000-4000-8000-0000000000c1";
let client: PGlite;
let db: Database;
let fixed: string;
let following: string;

async function agentAnswering(language: "ko" | "ja" | "en" | null) {
  const agentId = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId: WORKSPACE,
    slug: `a-${randomUUID().slice(0, 8)}`,
    name: "agent",
    managingTeamId: randomUUID(),
  });
  const releaseId = `rel-${agentId}`;
  await db.execute(sql`
    INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
      connection_id, runtime_config_snapshot, effective_tools, runtime_spec,
      spec_source, spec_source_digest, spec_digest)
    VALUES (${releaseId}, ${agentId}::uuid, gen_random_uuid(), 'c1', 'c1',
      ${JSON.stringify(language === null ? {} : { language })}::jsonb,
      '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 'c1', 'c1')`);
  await db.execute(sql`
    UPDATE agents SET active_release_id = ${releaseId}, activation_revision = 0
    WHERE id = ${agentId}::uuid`);
  return agentId;
}

beforeAll(async () => {
  client = await migratedPGlite();
  // Only the rows the reads take; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  fixed = await agentAnswering("ja");
  following = await agentAnswering(null);
  const personId = randomUUID();
  await db.execute(sql`
    INSERT INTO users (id, email, display_name, locale)
    VALUES (${personId}::uuid, ${`${personId}@example.invalid`}, 'member', 'en')`);
  await db.execute(sql`
    INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
      external_tenant, external_user_id, verified_via, verified_at)
    VALUES (gen_random_uuid(), ${WORKSPACE}::uuid, ${personId}::uuid,
      'slack', 'T0C1', 'U0MEMBER', 'slack_oidc', now())`);
}, 60_000);

afterAll(() => client.close());

test("a reader's own language first; one with none reads the language the agent's card fixes, else none", async () => {
  const store = createPostgresSlackOutboxStore(db);
  const reader = (slackUserId: string, agentId?: string) =>
    store.readerLocale({
      workspaceId: WORKSPACE,
      teamId: "T0C1",
      surfaceUserId: slackUserId,
      ...(agentId === undefined ? {} : { agentId }),
    });
  expect({
    member: await reader("U0MEMBER", fixed),
    outsider: await reader("U0OUTSIDER", fixed),
    outsiderNoAgent: await reader("U0OUTSIDER"),
    outsiderAgentFollowingUser: await reader("U0OUTSIDER", following),
  }).toEqual({
    member: "en",
    outsider: "ja",
    outsiderNoAgent: null,
    outsiderAgentFollowingUser: null,
  });
});
