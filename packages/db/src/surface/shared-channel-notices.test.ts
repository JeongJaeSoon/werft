import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UserLocale } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { externalSharingRecords } from "./external-sharing.ts";

const [WORKSPACE, OTHER_WORKSPACE] = [randomUUID(), randomUUID()];
const [AGENT, OTHER_AGENT] = [randomUUID(), randomUUID()];
/** Each agent's app, in the one Slack workspace. */
const INSTALLS = { [AGENT]: randomUUID(), [OTHER_AGENT]: randomUUID() };
const [TEAM, OTHER_TEAM] = ["T0SHARED", "T0OTHER"];
const [CHANNEL, OTHER_CHANNEL] = ["C0SHARED", "C0OTHER"];

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // Only the rows the notices read; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  for (const [i, [agentId, install]] of Object.entries(INSTALLS).entries()) {
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, $3, $4)",
      [install, WORKSPACE, `A0SHARED${i}`, TEAM],
    );
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url) VALUES ($1, $2, 'agent', $3, 'created', $4, $5, 'https://example.test')",
      [randomUUID(), WORKSPACE, agentId, `A0SHARED${i}`, `${i}.shared`],
    );
  }
}, 60_000);

afterAll(() => client.close());

/** The agent's connection of a channel; `heardShared` for one ended since. */
async function binding(
  agentId: string,
  channelId: string,
  heardShared?: boolean,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, external_shared,
       external_shared_at, status, revoked_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', '{}', 'full',
       $6, to_timestamp(2000), $7, $8)`,
    [
      id,
      WORKSPACE,
      agentId,
      INSTALLS[agentId],
      channelId,
      heardShared ?? false,
      heardShared === undefined ? "ready" : "revoked",
      heardShared === undefined ? null : new Date(),
    ],
  );
  return id;
}

type Account = {
  workspaceId?: string;
  provider?: "slack" | "github";
  tenant?: string;
  status?: "active" | "stale";
};
/** A person and the accounts linked to them; their Slack id names `name`. */
async function person(
  name: string,
  accounts: Account[] = [{}],
  locale: UserLocale | null = null,
): Promise<string> {
  const userId = randomUUID();
  await seedRequester(client, { userId, locale });
  for (const account of accounts) {
    const tenant = account.tenant ?? TEAM;
    await client.query(
      `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
         external_tenant, external_user_id, status, verified_via, verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'slack_oidc', now())`,
      [
        randomUUID(),
        account.workspaceId ?? WORKSPACE,
        userId,
        account.provider ?? "slack",
        tenant,
        `${name}@${tenant}`,
        account.status ?? "active",
      ],
    );
  }
  return userId;
}

/** An open task in a channel's thread `thread`. */
async function task(
  thread: string,
  input: {
    bindingId: string;
    agentId?: string;
    channelId?: string;
    /** Who asked its first turn; null for a turn no person asked. */
    askedBy: string | null;
    openedBy?: string;
    card?: UserLocale | null;
  },
): Promise<void> {
  const agentId = input.agentId ?? AGENT;
  const releaseId = `rel-${randomUUID()}`;
  await seedCardRelease(client, {
    releaseId,
    agentId,
    card: input.card ?? null,
  });
  const sessionId = randomUUID();
  await client.query(
    "INSERT INTO sessions (id, owner_id, repository_mode, agent_release_id) VALUES ($1, 'owner', 'none', $2)",
    [sessionId, releaseId],
  );
  await client.query(
    "INSERT INTO turns (session_id, sequence, message, status, actor_id) VALUES ($1, 1, 'go', 'completed', $2)",
    [sessionId, input.askedBy],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
       opened_by_ts, agent_id, release_id, created_by)
     VALUES ($1, $2, 'owner', $3, $4, $5, $6, $7, $8, $8, $9, $10, $11)`,
    [
      randomUUID(),
      WORKSPACE,
      sessionId,
      INSTALLS[agentId],
      input.bindingId,
      `ref-${sessionId}`,
      input.channelId ?? CHANNEL,
      thread,
      agentId,
      releaseId,
      input.openedBy ?? input.askedBy,
    ],
  );
}

const told = async () =>
  (
    await client.query<{ thread: string; to: string; locale: string }>(
      `SELECT thread_ts AS thread, slack_user_id AS "to",
         body ->> 'locale' AS locale
       FROM slack_outbox ORDER BY thread_ts`,
    )
  ).rows;

test("who is told, and in which language, of the tasks open where a channel's sharing changed", async () => {
  const here = await binding(AGENT, CHANNEL);
  const before = await binding(AGENT, CHANNEL, false);
  const sharedBefore = await binding(AGENT, CHANNEL, true);
  const elsewhere = await binding(AGENT, OTHER_CHANNEL);
  const others = await binding(OTHER_AGENT, CHANNEL);

  // In both Slack workspaces: told in the channel's own.
  const both = [{}, { tenant: OTHER_TEAM }];
  const asker = await person("asker", both);
  const opener = await person("opener");
  await task("100.1", { bindingId: here, askedBy: asker, openedBy: opener });
  await task("100.2", { bindingId: here, askedBy: null, openedBy: opener });
  await task("100.3", { bindingId: before, askedBy: asker });
  for (const [i, one] of NOTICE_LOCALE_CASES.entries()) {
    const askedBy = await person(`reader${i}`, [{}], one.requester);
    await task(`200.${i}`, { bindingId: here, askedBy, card: one.card });
  }

  await task("900.1", {
    bindingId: elsewhere,
    channelId: OTHER_CHANNEL,
    askedBy: asker,
  });
  await task("900.2", {
    bindingId: others,
    agentId: OTHER_AGENT,
    askedBy: asker,
  });
  await task("900.3", { bindingId: sharedBefore, askedBy: asker });
  for (const [thread, account] of [
    ["900.4", { tenant: OTHER_TEAM }],
    ["900.5", { status: "stale" }],
    ["900.6", { workspaceId: OTHER_WORKSPACE }],
    ["900.7", { provider: "github" }],
  ] as const) {
    await task(thread, {
      bindingId: here,
      askedBy: await person(thread, [account]),
    });
  }

  const record = (shared: boolean, at: number) =>
    externalSharingRecords(db).recordExternalShared(
      AGENT,
      CHANNEL,
      shared,
      new Date(at * 1000),
    );
  // Older than what is held: it changes nothing.
  expect(await record(true, 1000)).toBe("internal");
  expect(await told()).toEqual([]);

  expect(await record(true, 3000)).toBe("external");
  expect(await told()).toEqual([
    { thread: "100.1", to: `asker@${TEAM}`, locale: "en" },
    { thread: "100.2", to: `opener@${TEAM}`, locale: "en" },
    { thread: "100.3", to: `asker@${TEAM}`, locale: "en" },
    ...NOTICE_LOCALE_CASES.map((one, i) => ({
      thread: `200.${i}`,
      to: `reader${i}@${TEAM}`,
      locale: one.expected,
    })),
  ]);
});
