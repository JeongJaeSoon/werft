import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { type ConversationInputId, scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAgentIdentityStore,
  resolveSlackEventAgent,
} from "./access-control/agent-identities.ts";
import { ONE_PLACE } from "./access-control/shared-credential-refs.ts";
import { createPostgresPullRequests } from "./action/pull-requests.ts";
import { inputTexts } from "./conversations/input-texts.ts";
import { emptyInputTextOf } from "./conversations/session-purge.ts";
import { moveWebInputTexts } from "./conversations/web-input-texts.ts";
import { createPostgresSkillGitSourceStore } from "./extensions/skills/skill-git-sources.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import { diffCatalogs, readCatalog } from "./schema-drift.ts";
import {
  migrationsThrough,
  migrationsWhere,
} from "./testing/migrations-through.ts";
import { type ReleaseData, restoreRows } from "./testing/release-data.ts";
import { sharedSlackSql } from "./testing/shared-slack-guide.ts";
import { UPGRADE_GUIDES } from "./testing/way-back.ts";

/**
 * An installation of v0.6.21 with each of the five facts in every state its
 * places could be left in: in both, in one alone, and in both with other
 * values. Two of its agents share a bot token, which stops the upgrade until
 * one is disconnected. Then what this release reads, and what the release
 * before still reads and writes beside it.
 */

const release = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../tests/fixtures/golden/db/release-data.json",
    ),
    "utf8",
  ),
) as ReleaseData;

type Row = Record<string, unknown>;

let old: PGlite;
let db: Database;
let empty: PGlite;
let atRelease: string;
let before: string;

const rows = async <T = Row>(sql: string, params: unknown[] = []) =>
  (await old.query<T>(sql, params)).rows;
const run = (sql: string, params: unknown[] = []) => old.query(sql, params);
const upTo = (migrationsFolder: string) =>
  migrate(drizzle(old), { migrationsFolder });

// The release's own rows.
let workspace: { id: string; name: string };
let user: string;
let research: { id: string; name: string };
let finance: { id: string; name: string };
let sessions: string[];

const at = (hour: number) => `2026-12-01T0${hour}:00:00.000Z`;
const server = Object.fromEntries(
  ["on", "off", "both", "blocked", "on-blocked", "unset"].map((name) => [
    name,
    randomUUID(),
  ]),
) as Record<string, string>;
const slack = {
  research: { appId: "A0RESEARCH", teamId: "T0TEAM" },
  finance: { appId: "A0FINANCE", teamId: "T0TEAM" },
};
const identity = { research: randomUUID(), finance: randomUUID() };
const install = { research: randomUUID(), finance: randomUUID() };
/** The one name both identities hold. */
const sharedRef = `slack/${randomUUID()}`;
const leftRef = `slack/${randomUUID()}`;
const pull = (n: number) => `https://github.com/acme/app/pull/${n}`;
const elsewhere = "https://github.com/acme/app-web/pull/8";
const topicId = randomUUID();
const input = Object.fromEntries(
  ["old", "blank", "same", "other"].map((name) => [name, randomUUID()]),
) as Record<string, ConversationInputId>;
const repository = { same: randomUUID(), moved: randomUUID() };
const MANY = 501;

const caller = () =>
  callerFor(
    {
      kind: "user",
      id: user,
      workspace_id: workspace.id,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );

async function seedMcp() {
  for (const [name, id] of Object.entries(server)) {
    await run(
      "INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind) VALUES ($1, $2, $3, $4, 'none')",
      [id, workspace.id, name, `https://${name}.example.com/mcp`],
    );
  }
  for (const [name, hour] of [
    ["on", 1],
    ["both", 2],
    ["on-blocked", 3],
  ] as const) {
    await run(
      "INSERT INTO agent_workspace_mcp_servers (agent_id, workspace_id, server_id, added_by_user_id, added_at) VALUES ($1, $2, $3, $4, $5)",
      [research.id, workspace.id, server[name], user, at(hour)],
    );
  }
  for (const [name, hour] of [
    ["off", 4],
    ["both", 5],
  ] as const) {
    await run(
      "INSERT INTO agent_workspace_mcp_servers_off (agent_id, workspace_id, server_id, turned_off_by_user_id, turned_off_at) VALUES ($1, $2, $3, NULL, $4)",
      [research.id, workspace.id, server[name], at(hour)],
    );
  }
  for (const [name, hour] of [
    ["blocked", 6],
    ["on-blocked", 7],
  ] as const) {
    await run(
      "INSERT INTO agent_workspace_mcp_server_tools (agent_id, workspace_id, server_id, blocked, changed_by_user_id, changed_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        research.id,
        workspace.id,
        server[name],
        [`${name}_tool`],
        user,
        at(hour),
      ],
    );
  }
}

async function seedPullRequests() {
  const receipt = release.tables.receipts?.[0]?.id;
  const kept = (n: number, head: string) =>
    run(
      `INSERT INTO pull_requests (session_id, url, owner_id, repository_id, number, head, base, receipt_id, created_at)
       VALUES ($1, $2, $3, 'app', $4, $5, 'main', $6, $7)`,
      [sessions[0], pull(n), user, n, head, receipt, at(1)],
    );
  const outcome = (
    n: number,
    set: { repository?: string; number?: string; metadata: Row },
  ) =>
    run(
      `INSERT INTO session_outcomes (id, owner_id, session_id, type, url, repository_id, external_id, state, state_changed_at, metadata, receipt_id, created_at)
       VALUES ($1, $2, $3, 'github_pull_request', $4, $5, $6, 'merged', $7, $8, $9, $10)`,
      [
        randomUUID(),
        user,
        sessions[0],
        pull(n),
        set.repository ?? null,
        set.number ?? null,
        at(2),
        JSON.stringify(set.metadata),
        set.number ? receipt : null,
        at(2),
      ],
    );
  // 1: in both, the same. 2: in both, with other values. 3: the outcome has
  // its URL alone. 4: no outcome. 5: no outcome, and its URL alone. 8: so too,
  // and of another repository than its session's.
  await kept(1, "fix/one");
  await outcome(1, {
    repository: "app",
    number: "1",
    metadata: { title: "One", head: "fix/one", base: "main" },
  });
  await kept(2, "fix/two");
  await outcome(2, {
    repository: "renamed",
    number: "22",
    metadata: { title: "Two", head: "fix/other", base: "dev" },
  });
  await kept(3, "fix/three");
  await outcome(3, { metadata: { title: "Three" } });
  await kept(4, "fix/four");
  await run(
    "UPDATE sessions SET repository_id = 'app', repo_url = 'https://github.com/Acme/app.git' WHERE id = $1",
    [sessions[1]],
  );
  for (const url of [pull(5), elsewhere]) {
    await run("INSERT INTO pull_requests (session_id, url) VALUES ($1, $2)", [
      sessions[1],
      url,
    ]);
  }
}

async function seedSkills() {
  const app = randomUUID();
  const movedApp = randomUUID();
  for (const [id, number] of [
    [app, 54],
    [movedApp, 55],
  ]) {
    await run(
      "INSERT INTO github_apps (id, workspace_id, app_id, slug, name, html_url, api_base, role) VALUES ($1, $2, $3, $4, 'n', 'https://github.com/apps/s', 'https://api.github.com', 'author')",
      [id, workspace.id, number, `s-${number}`],
    );
  }
  for (const [name, id, connection] of [
    ["same", repository.same, app],
    ["moved", repository.moved, movedApp],
  ] as const) {
    const numeric = name === "same" ? 7 : 8;
    await run(
      `INSERT INTO skill_repositories (id, workspace_id, repository_id, repository, ref, access, connection_id, installation_id, owner_id, created_by, source_name)
       VALUES ($1, $2, $3, $4, 'main', 'installation', $5, $6, 70, $7, $8)`,
      [
        id,
        workspace.id,
        numeric,
        `acme/${name}`,
        connection,
        numeric * 10,
        user,
        name,
      ],
    );
    // The moved one's skill still says where its repository was.
    await run(
      `INSERT INTO skill_git_sources (workspace_id, name, connection_id, installation_id, repository_id, repository, path, ref, sync_enabled, created_by, access, repository_source_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'skills/pdf', $7, false, $8, $9, $10)`,
      name === "same"
        ? [
            workspace.id,
            "same:pdf",
            app,
            70,
            7,
            "acme/same",
            "main",
            user,
            "installation",
            id,
          ]
        : [
            workspace.id,
            "moved:pdf",
            app,
            40,
            9,
            "acme/before",
            "v1",
            user,
            "public",
            id,
          ],
    );
  }
}

async function seedWords() {
  const conversation = randomUUID();
  await run(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
    [conversation, workspace.id, research.id, user],
  );
  await run(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind) VALUES ($1, $2, $3, $4, 'dm')",
    [topicId, workspace.id, research.id, conversation],
  );
  const words = async (
    seq: number,
    id: string,
    body: string,
    turnText?: string,
  ) => {
    const turn = turnText === undefined ? null : randomUUID();
    if (turn) {
      await run(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, input_text)
         VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6, $7)`,
        [
          turn,
          workspace.id,
          research.id,
          conversation,
          topicId,
          user,
          turnText,
        ],
      );
    }
    await run(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, requester_kind, requester_id, client_message_id, body, slack_mirror, received_at, conversation_turn_id, body_sha256)
       VALUES ($1, $2, $3, $4, $5, 'user', $6, $7, $8, 'not_target', $9, $10, CASE WHEN $10::uuid IS NOT NULL THEN sha256(convert_to($8, 'UTF8')) END)`,
      [
        id,
        workspace.id,
        research.id,
        topicId,
        seq,
        user,
        `key-${seq}`,
        body,
        at(3),
        turn,
      ],
    );
  };
  await words(1, input.old ?? "", "only on its own row, 한글도");
  await words(2, input.blank ?? "", "");
  await words(3, input.same ?? "", "in both", "in both");
  await words(4, input.other ?? "", "the copy", "the turn's");
  await run(
    `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, requester_kind, requester_id, client_message_id, body, slack_mirror, received_at)
     SELECT gen_random_uuid(), $1, $2, $3, 100 + n, 'user', $4, 'many-' || n, 'text ' || n, 'not_target', $5 FROM generate_series(1, $6::int) n`,
    [workspace.id, research.id, topicId, user, at(3), MANY],
  );
}

/** Two live identities of one name, the second written past the binding. */
async function seedIdentities() {
  for (const who of ["research", "finance"] as const) {
    const agent = who === "research" ? research : finance;
    await run(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at) VALUES ($1, $2, $3, $4, $5, 'verified', now())",
      [
        install[who],
        workspace.id,
        slack[who].appId,
        slack[who].teamId,
        `U0${who.toUpperCase()}`,
      ],
    );
    await run(
      "INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref, created_by) VALUES ($1, $2, $3, 'slack_bot', $4, $5, $6, $7)",
      [
        identity[who],
        workspace.id,
        agent.id,
        install[who],
        `U0${who.toUpperCase()}`,
        sharedRef,
        user,
      ],
    );
    await run(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface_kind, installation_id, external_surface_id, mode, ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'public_channel', $3, $4, 'on', '{}', 'full')`,
      [workspace.id, agent.id, install[who], `C0${who.toUpperCase()}`],
    );
  }
  // Another workspace's, of the same name: the two have nothing to do with it.
  const [other, agent, installation] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await run("SET session_replication_role = replica");
  await run(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'other', 'Other')",
    [other],
  );
  await run(
    "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'other', 'Other', $3)",
    [agent, other, randomUUID()],
  );
  await run(
    "INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref, created_by) VALUES (gen_random_uuid(), $1, $2, 'slack_bot', $3, 'U0OTHER', $4, $5)",
    [other, agent, installation, sharedRef, user],
  );
  await run("SET session_replication_role = origin");
  // One of them, and one no identity has any more: neither keeps a name taken.
  for (const [ref, target] of [
    [sharedRef, identity.research],
    [leftRef, randomUUID()],
  ]) {
    await run(
      "INSERT INTO credential_bindings (id, workspace_id, credential_ref, target, target_id, bound_by) VALUES (gen_random_uuid(), $1, $2, 'agent_identity', $3, $4)",
      [workspace.id, ref, target, user],
    );
  }
  await run(
    `INSERT INTO secret_values (id, workspace_id, owner_ref, purpose, secret_version, key_version, nonce, ciphertext, last4)
     VALUES (gen_random_uuid(), $1, 'slack_app:shared', 'slack_bot_token', 1, 1, '\\x00', '\\x00', 'abcd')`,
    [workspace.id],
  );
}

beforeAll(async () => {
  atRelease = migrationsWhere(({ tag }) => release.migrations.includes(tag));
  before = migrationsThrough(ONE_PLACE, { exclusive: true });
  empty = await migratedPGlite({ agentBudgets: false });
  old = new PGlite();
  db = drizzle(old, { schema }) as unknown as Database;
  await upTo(atRelease);
  await restoreRows(old, release.tables);
  [workspace] = (await rows("SELECT id, name FROM workspaces")) as [
    typeof workspace,
  ];
  [{ id: user }] = (await rows(
    "SELECT primary_owner_user_id AS id FROM workspaces",
  )) as [{ id: string }];
  [research, finance] = (await rows(
    "SELECT id, name FROM agents ORDER BY name DESC",
  )) as [typeof research, typeof finance];
  sessions = (await rows("SELECT id FROM sessions ORDER BY id")).map(({ id }) =>
    String(id),
  );
  await seedMcp();
  await seedPullRequests();
  await seedSkills();
  await seedWords();
  await seedIdentities();
}, 120_000);

afterAll(async () => {
  await old?.close();
  await empty?.close();
  for (const folder of [atRelease, before]) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const live = (who: "research" | "finance") =>
  resolveSlackEventAgent(db, slack[who]);

describe("two agents that share a bot token", () => {
  const refused = () =>
    upTo(MIGRATIONS_FOLDER).then(
      () => "",
      (error: unknown) => String(error),
    );
  const applied = () => rows("SELECT * FROM drizzle.__drizzle_migrations");

  async function expectNamed() {
    const ran = await applied();
    const said = await refused();
    expect(said).toContain("Refusing to migrate, nothing was changed");
    expect(said).toContain(`"${workspace.name}"`);
    for (const [agent, id] of [
      [research, identity.research],
      [finance, identity.finance],
    ] as const) {
      expect(said).toContain(
        `"${agent.name}" (agent ${agent.id}, identity ${id})`,
      );
    }
    expect(said).toContain("Disconnect");
    expect(said).not.toContain(sharedRef);
    expect(await applied()).toEqual(ran);
    for (const guide of UPGRADE_GUIDES) {
      const asked = await rows(sharedSlackSql(guide));
      expect(asked).toHaveLength(2);
      expect(asked).toEqual(
        expect.arrayContaining(
          [
            [research, identity.research],
            [finance, identity.finance],
          ].map(([agent, id]) => ({
            workspace: workspace.name,
            agent: (agent as typeof research).name,
            agent_id: (agent as typeof research).id,
            identity_id: id,
            shared: 1,
          })),
        ),
      );
    }
  }

  test("stop the upgrade before anything changes, from v0.6.21 and from the release before this one, which names both and says what to do", async () => {
    await expectNamed();
    await upTo(before);
    await expectNamed();
  }, 120_000);

  test("no longer do once one is disconnected: its token stays, and the other goes on answering", async () => {
    const secrets = await rows("SELECT * FROM secret_values");
    const channels = () =>
      rows<{ channel: string }>(
        "SELECT external_surface_id AS channel FROM surface_bindings WHERE revoked_at IS NULL",
      );
    const answering = await live("research");
    expect(answering).toMatchObject({
      status: "resolved",
      agentId: research.id,
      credentialRef: sharedRef,
    });
    expect(await channels()).toHaveLength(2);

    const revoked = await createPostgresAgentIdentityStore(db).revoke({
      principal: caller(),
      workspaceId: workspace.id,
      agentId: finance.id,
      identityId: identity.finance,
    });
    expect(revoked.outcome).toBe("revoked");
    for (const guide of UPGRADE_GUIDES) {
      expect(await rows(sharedSlackSql(guide))).toEqual([]);
    }
    expect(await live("finance")).toMatchObject({ status: "dropped" });

    // Cut short once and run again, every statement twice.
    const file = readFileSync(
      join(MIGRATIONS_FOLDER, `${ONE_PLACE}.sql`),
      "utf8",
    ).replaceAll("INDEX CONCURRENTLY", "INDEX");
    await upTo(before);
    await old.exec(file);
    await upTo(MIGRATIONS_FOLDER);

    expect(await live("research")).toEqual(answering);
    expect(await channels()).toEqual([{ channel: "C0RESEARCH" }]);
    expect(await rows("SELECT * FROM secret_values")).toEqual(secrets);
  }, 120_000);
});

test("the schema ends as an empty database's does", async () => {
  const [upgraded, fresh] = await Promise.all(
    [old, empty].map((client) =>
      readCatalog(async (sql) => (await client.query<Row>(sql)).rows),
    ),
  );
  expect(diffCatalogs(upgraded ?? [], fresh ?? [])).toEqual({
    migrationsOnly: [],
    schemaOnly: [],
  });
});

describe("an agent's MCP servers", () => {
  const settings = () =>
    rows(
      `SELECT s.name, state, state_by_user_id AS state_by, state_at, blocked_tools AS blocked, blocked_by_user_id AS blocked_by, blocked_at
       FROM agent_mcp_server_settings JOIN workspace_mcp_servers s ON s.id = server_id ORDER BY s.name`,
    );
  const oldPlaces = async () => ({
    on: await rows(
      "SELECT * FROM agent_workspace_mcp_servers ORDER BY server_id",
    ),
    off: await rows(
      "SELECT * FROM agent_workspace_mcp_servers_off ORDER BY server_id",
    ),
    tools: await rows(
      "SELECT * FROM agent_workspace_mcp_server_tools ORDER BY server_id",
    ),
  });

  test("have every pair of the three tables in one row, off where two tables disagree", async () => {
    const none = { blocked: [], blocked_by: null, blocked_at: null };
    expect(await settings()).toEqual([
      {
        name: "blocked",
        state: null,
        state_by: null,
        state_at: null,
        blocked: ["blocked_tool"],
        blocked_by: user,
        blocked_at: new Date(at(6)),
      },
      {
        name: "both",
        state: "off",
        state_by: null,
        state_at: new Date(at(5)),
        ...none,
      },
      {
        name: "off",
        state: "off",
        state_by: null,
        state_at: new Date(at(4)),
        ...none,
      },
      {
        name: "on",
        state: "on",
        state_by: user,
        state_at: new Date(at(1)),
        ...none,
      },
      {
        name: "on-blocked",
        state: "on",
        state_by: user,
        state_at: new Date(at(3)),
        blocked: ["on-blocked_tool"],
        blocked_by: user,
        blocked_at: new Date(at(7)),
      },
    ]);
    const left = await oldPlaces();
    expect([left.on.length, left.off.length, left.tools.length]).toEqual([
      3, 2, 2,
    ]);
  });

  test("are in the old tables too once this release writes them, and here once the release before does", async () => {
    const pair = [research.id, server.unset];
    await run(
      "INSERT INTO agent_mcp_server_settings (agent_id, server_id, workspace_id, state, state_at, blocked_tools, blocked_at) VALUES ($1, $2, $3, 'off', now(), '{a,b}', now())",
      [...pair, workspace.id],
    );
    const inOld = async () => {
      const { on, off, tools } = await oldPlaces();
      const of = (list: Row[]) =>
        list.filter(({ server_id }) => server_id === server.unset);
      return [of(on).length, of(off).length, of(tools).map((r) => r.blocked)];
    };
    expect(await inOld()).toEqual([0, 1, [["a", "b"]]]);
    await run(
      "UPDATE agent_mcp_server_settings SET state = 'on', blocked_tools = '{}' WHERE agent_id = $1 AND server_id = $2",
      pair,
    );
    expect(await inOld()).toEqual([1, 0, []]);

    const here = async () =>
      (await settings()).find(({ name }) => name === "unset");
    await run(
      "INSERT INTO agent_workspace_mcp_server_tools (agent_id, server_id, workspace_id, blocked) VALUES ($1, $2, $3, '{c}')",
      [...pair, workspace.id],
    );
    expect(await here()).toMatchObject({ state: "on", blocked: ["c"] });
    for (const table of [
      "agent_workspace_mcp_server_tools",
      "agent_workspace_mcp_servers",
    ]) {
      await run(
        `DELETE FROM ${table} WHERE agent_id = $1 AND server_id = $2`,
        pair,
      );
    }
    expect(await here()).toBeUndefined();
  });
});

describe("the pull requests a session opened", () => {
  const recorded = (table: string) =>
    rows(
      `SELECT url, ${table === "pull_requests" ? "number::text" : "external_id"} AS number FROM ${table} ORDER BY url`,
    );

  test("are all in one table: an outcome stays as it is, and one with none is of a state not read", async () => {
    const read = await rows(
      `SELECT type, url, repository_id AS repository, external_id AS number, state, metadata, receipt_id IS NOT NULL AS receipt, created_at
       FROM session_outcomes WHERE type <> 'github_review' ORDER BY url COLLATE "C"`,
    );
    const outcome = { type: "github_pull_request" };
    const unread = { type: "github_pull_request_unread", state: "open" };
    expect(read).toEqual([
      {
        ...unread,
        url: elsewhere,
        repository: null,
        number: "8",
        metadata: {},
        receipt: false,
        created_at: expect.any(Date),
      },
      {
        ...outcome,
        url: pull(1),
        repository: "app",
        number: "1",
        state: "merged",
        metadata: { title: "One", head: "fix/one", base: "main" },
        receipt: true,
        created_at: new Date(at(2)),
      },
      {
        ...outcome,
        url: pull(2),
        repository: "renamed",
        number: "22",
        state: "merged",
        metadata: { title: "Two", head: "fix/other", base: "dev" },
        receipt: true,
        created_at: new Date(at(2)),
      },
      {
        ...outcome,
        url: pull(3),
        repository: null,
        number: null,
        state: "merged",
        metadata: { title: "Three" },
        receipt: false,
        created_at: new Date(at(2)),
      },
      {
        ...unread,
        url: pull(4),
        repository: "app",
        number: "4",
        metadata: { head: "fix/four", base: "main" },
        receipt: true,
        created_at: new Date(at(1)),
      },
      {
        ...unread,
        url: pull(5),
        repository: "app",
        number: "5",
        metadata: {},
        receipt: false,
        created_at: expect.any(Date),
      },
    ]);
    expect(await recorded("pull_requests")).toHaveLength(6);
    const listed = await createPostgresPullRequests(db).listPullRequests(
      user,
      sessions[0] ?? "",
    );
    expect(listed.map(({ url, head }) => [url, head]).sort()).toEqual([
      [pull(1), "fix/one"],
      [pull(2), "fix/other"],
      [pull(4), "fix/four"],
    ]);
  });

  test("with no state read are one row once the release before records one, and after the next upgrade", async () => {
    const unread = () =>
      rows(
        "SELECT 1 FROM session_outcomes WHERE type = 'github_pull_request_unread'",
      );
    expect(await unread()).toHaveLength(3);
    // That release's save of one that kept its URL alone.
    const receipt = release.tables.receipts?.[0]?.id;
    await run(
      "UPDATE pull_requests SET owner_id = $3, repository_id = 'app', number = 5, head = 'fix/five', base = 'main', receipt_id = $4, created_at = now() WHERE session_id = $1 AND url = $2",
      [sessions[1], pull(5), user, receipt],
    );
    await run(
      `INSERT INTO session_outcomes (id, owner_id, session_id, type, url, repository_id, external_id, state, state_changed_at, metadata, receipt_id)
       VALUES (gen_random_uuid(), $1, $2, 'github_pull_request', $3, 'app', '5', 'open', now(), '{"head":"fix/five","base":"main"}', $4) ON CONFLICT DO NOTHING`,
      [user, sessions[1], pull(5), receipt],
    );
    const five = () =>
      rows("SELECT type FROM session_outcomes WHERE url = $1", [pull(5)]);
    expect(await five()).toEqual([{ type: "github_pull_request" }]);
    expect(await unread()).toHaveLength(2);
    await old.exec(
      readFileSync(
        join(MIGRATIONS_FOLDER, `${ONE_PLACE}.sql`),
        "utf8",
      ).replaceAll("INDEX CONCURRENTLY", "INDEX"),
    );
    expect(await five()).toEqual([{ type: "github_pull_request" }]);
    expect(await unread()).toHaveLength(2);
  });

  test("are in the old table too once this release records one, and once here when the release before does", async () => {
    await createPostgresPullRequests(db).savePullRequest({
      ownerId: user,
      sessionId: sessions[0] ?? "",
      actor: {
        principal: { kind: "user", id: user },
        actor_user_id: user,
        agent_id: null,
      },
      repositoryId: "app",
      number: 6,
      url: pull(6),
      title: "Six",
      head: "fix/six",
      base: "main",
      created: true,
    });
    expect(
      await rows(
        "SELECT session_id, owner_id, repository_id, number, head, base, receipt_id IS NOT NULL AS receipt FROM pull_requests WHERE url = $1",
        [pull(6)],
      ),
    ).toEqual([
      {
        session_id: sessions[0],
        owner_id: user,
        repository_id: "app",
        number: 6,
        head: "fix/six",
        base: "main",
        receipt: true,
      },
    ]);
    // The release before writes both itself, this table first.
    await run(
      "INSERT INTO pull_requests (session_id, url, owner_id, repository_id, number, head, base, created_at) VALUES ($1, $2, $3, 'app', 7, 'fix/seven', 'main', now())",
      [sessions[0], pull(7), user],
    );
    await run(
      `INSERT INTO session_outcomes (id, owner_id, session_id, type, url, repository_id, external_id, state, state_changed_at, metadata)
       VALUES (gen_random_uuid(), $1, $2, 'github_pull_request', $3, 'app', '7', 'open', now(), '{"head":"fix/seven","base":"main"}') ON CONFLICT DO NOTHING`,
      [user, sessions[0], pull(7)],
    );
    for (const table of ["pull_requests", "session_outcomes"]) {
      expect((await recorded(table)).slice(-2)).toEqual([
        { url: pull(6), number: "6" },
        { url: pull(7), number: "7" },
      ]);
    }
  });
});

describe("where a skill comes from", () => {
  test("is what its repository says, where the two disagree too", async () => {
    const listed = await createPostgresSkillGitSourceStore(db).list(
      workspace.id,
    );
    const read = listed.map((skill) => [
      skill.name,
      skill.repository,
      skill.repositoryId,
      skill.ref,
      skill.access,
      skill.installationId,
      skill.path,
    ]);
    expect(read).toEqual([
      ["moved:pdf", "acme/moved", 8, "main", "installation", 80, "skills/pdf"],
      ["same:pdf", "acme/same", 7, "main", "installation", 70, "skills/pdf"],
    ]);
  });

  test("is copied for the release before when either row is written, whatever that release writes", async () => {
    const copy = async () =>
      (
        await rows(
          "SELECT repository, repository_id::int, ref, access, installation_id::int FROM skill_git_sources WHERE name = 'moved:pdf'",
        )
      )[0];
    await run(
      "UPDATE skill_git_sources SET ref = 'v2', last_checked_at = now() WHERE name = 'moved:pdf'",
    );
    const now = {
      repository: "acme/moved",
      repository_id: 8,
      ref: "main",
      access: "installation",
      installation_id: 80,
    };
    expect(await copy()).toEqual(now);
    await run(
      "UPDATE skill_repositories SET installation_id = 81 WHERE id = $1",
      [repository.moved],
    );
    expect(await copy()).toEqual({ ...now, installation_id: 81 });
    // Removed, and back with another reader: its skills are checked first.
    for (const [removedBy, installation] of [
      [user, 82],
      [null, 83],
    ]) {
      await run(
        "UPDATE skill_repositories SET removed_at = CASE WHEN $2::uuid IS NOT NULL THEN now() END, removed_by = $2::uuid, installation_id = $3 WHERE id = $1",
        [repository.moved, removedBy, installation],
      );
      expect(await copy()).toEqual({ ...now, installation_id: 81 });
    }
  });
});

describe("what was written on the web", () => {
  test("is all on its turn, each text once, after the API's start; a second start moves none", async () => {
    const ids = (
      await rows<{ id: ConversationInputId; body: string }>(
        "SELECT id, body FROM conversation_inputs ORDER BY seq",
      )
    ).map((row) => row);
    const readBefore = await inputTexts(
      db,
      ids.map(({ id }) => id),
    );
    expect(await moveWebInputTexts(db)).toBe(MANY + 2);
    const moved = await rows(
      `SELECT i.id, t.input_text AS text, t.created_at = i.received_at AS dated, i.body_sha256 = sha256(convert_to(t.input_text, 'UTF8')) AS hashed, t.topic_id = i.topic_id AS topic
       FROM conversation_inputs i JOIN conversation_turns t ON t.id = i.conversation_turn_id ORDER BY i.seq`,
    );
    expect(moved).toHaveLength(MANY + 4);
    for (const [i, row] of moved.entries()) {
      const own = ids[i]?.id === input.other;
      expect(row).toMatchObject({
        id: ids[i]?.id,
        // Where they differ, the turn's is the one that was read all along.
        text: own ? "the turn's" : ids[i]?.body,
        topic: true,
        ...(own || ids[i]?.id === input.same
          ? {}
          : { dated: true, hashed: true }),
      });
    }
    expect(
      await inputTexts(
        db,
        ids.map(({ id }) => id),
      ),
    ).toEqual(readBefore);
    expect(await moveWebInputTexts(db)).toBe(0);
  });

  test("is in neither place once the session it asked is deleted, whichever release took it", async () => {
    const [turn] = await rows<{ id: number }>(
      "INSERT INTO turns (session_id, sequence, message, status) VALUES ($1, 9001, '', 'completed') RETURNING id",
      [sessions[2]],
    );
    await run(
      "UPDATE conversation_inputs SET turn_id = $1 WHERE id = ANY($2)",
      [turn?.id, [input.old, input.same, input.other]],
    );
    await emptyInputTextOf(db, [Number(turn?.id)]);
    expect(
      await rows(
        "SELECT i.body, t.input_text AS text FROM conversation_inputs i JOIN conversation_turns t ON t.id = i.conversation_turn_id WHERE i.turn_id = $1",
        [turn?.id],
      ),
    ).toEqual(Array(3).fill({ body: "", text: "" }));
    // The others' stay.
    expect(
      await rows(
        "SELECT 1 FROM conversation_turns WHERE input_text = 'text 1'",
      ),
    ).toHaveLength(1);
  });
});

describe("a bot token's name", () => {
  const link = (ref: string) =>
    createPostgresAgentIdentityStore(db).link({
      principal: caller(),
      workspaceId: workspace.id,
      agentId: finance.id,
      key: slack.finance,
      credentialRef: ref,
    });
  // What the release before asks: is the name held?
  const heldBefore = (ref: string) =>
    rows(
      "SELECT target_id AS id FROM credential_bindings WHERE workspace_id = $1 AND credential_ref = $2 AND revoked_at IS NULL",
      [workspace.id, ref],
    );

  test("is one live identity's, whichever release links the second", async () => {
    expect(await link(sharedRef)).toEqual({ outcome: "credential_ref_in_use" });
    expect(await heldBefore(sharedRef)).toEqual([{ id: identity.research }]);
    await expect(
      run(
        "UPDATE agent_identities SET status = 'active', revoked_at = NULL, revoked_by = NULL WHERE id = $1",
        [identity.finance],
      ),
    ).rejects.toThrow("agent_identities_credential_ref_live_uniq");
  });

  test("that an old row alone still held is free, and the release before sees who holds it now", async () => {
    const linked = await link(leftRef);
    if (linked.outcome !== "linked") throw new Error(linked.outcome);
    expect(await heldBefore(leftRef)).toEqual([{ id: linked.identity.id }]);
    expect(await live("finance")).toMatchObject({
      status: "resolved",
      agentId: finance.id,
    });
    const { outcome } = await createPostgresAgentIdentityStore(db).revoke({
      principal: caller(),
      workspaceId: workspace.id,
      agentId: finance.id,
      identityId: linked.identity.id,
    });
    expect(outcome).toBe("revoked");
    expect(await heldBefore(leftRef)).toEqual([]);
  });
});
