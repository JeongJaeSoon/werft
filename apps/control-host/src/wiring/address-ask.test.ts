import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  ADDRESS_ASK_TOOL,
  egressDeniedText,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { agentError, readAgentError } from "@werft-ai/contracts/agent-error";
import {
  createPostgresAccessEnds,
  createPostgresDecisionLog,
  createPostgresEgressAllowRequestStore,
  createPostgresLinkedAccountStore,
  createPostgresMemberStore,
  createPostgresSessionReader,
  createPostgresSlackOutboxStore,
  createPostgresWorkStore,
  type Database,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureEgressEntry } from "@werft-ai/db/testing/egress-entry";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { allowFor } from "@werft-ai/db/testing/member-manage-allow";
import { acting, idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import {
  type AuthorizationPolicy,
  type Caller,
  createWorkFinder,
  WERFT_STATUS_TOOL,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { drizzle } from "drizzle-orm/pglite";
import { wireAgentStatus, wireWorkFinding } from "./agent-status.ts";
import { slackAddressAsker } from "./slack-address-ask.ts";

// The card that offers to ask for an address the session was refused, over
// the real policy and stores: who is shown it, that it asks nothing by
// itself, and that its button asks as whoever pressed it.

const TEAM = "T0ACME";
const ROOM = "C0ROOM";
const HOST = "api.example.com";
const WHO = ["member", "manager", "teamManager", "teammate", "owner"] as const;
type Who = (typeof WHO)[number];

let client: PGlite;
let db: Database;
let authorization: AuthorizationPolicy;
let release: string;
let agentId: string;
const ws = crypto.randomUUID();
const installation = crypto.randomUUID();
const people = {} as Record<Who, Caller>;
const slackIdOf = (who: Who) => `U0${who.toUpperCase()}`;

const run = <T>(text: string, values: unknown[] = []) =>
  client.query<T>(text, values);

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  release = await makeFixtureRelease(db, { workspaceId: ws });
  ({ agentId } = await releaseAgent(db, release));
  for (const who of WHO) {
    const role: WorkspaceRole = who === "owner" ? "owner" : "member";
    people[who] = await person(db, ws, role);
    await run(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'slack_oidc', now())",
      [ws, idOf(people[who]), TEAM, slackIdOf(who)],
    );
    await run(
      "INSERT INTO slack_people_kinds (installation_id, slack_user_id, kind, seen_at) VALUES ($1, $2, 'member', now())",
      [installation, slackIdOf(who)],
    );
  }
  await db.insert(schema.agentAdmins).values({
    workspaceId: ws,
    agentId,
    userId: idOf(people.manager),
  });
  await joinFixtureTeam(db, ws, idOf(people.teamManager), "manager");
  await joinFixtureTeam(db, ws, idOf(people.teammate), "member");
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3)",
    [installation, ws, TEAM],
  );
  await run(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, redirect_url) VALUES (gen_random_uuid(), $1, 'agent', $2, 'creating', 'A0APP', 'https://example.test')",
    [ws, agentId],
  );
  await run(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at)
     VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'public_channel', 'on', '{}', 'summary', false, now())`,
    [ws, agentId, installation, ROOM],
  );
  await run(
    "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, $2, $3, now())",
    [installation, ROOM, WHO.map(slackIdOf)],
  );
  await run(
    "INSERT INTO slack_people_reads (installation_id, read_at) VALUES ($1, now())",
    [installation],
  );
  authorization = databasePolicy(db, {
    decisions: createPostgresDecisionLog(db),
  });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_outbox; DELETE FROM egress_denials; DELETE FROM egress_allow_request_agents; DELETE FROM egress_allow_requests; DELETE FROM egress_bundle_places; DELETE FROM egress_bundle_entries; DELETE FROM egress_bundles; UPDATE slack_people_kinds SET kind = 'member'",
  );
});

type Asked = {
  by?: { kind: string; id: string };
  channel?: string | null;
  handed?: boolean;
  share?: "workspace" | "private";
  /** Whether they opened the session, and so may read it always. */
  opened?: boolean;
};

/** A session whose running turn `who` asked, in the room unless told not to. */
async function asked(
  who: Who,
  {
    by,
    channel = ROOM,
    handed = false,
    share = "workspace",
    opened = true,
  }: Asked = {},
) {
  const sessionId = crypto.randomUUID();
  const attemptId = `att_${sessionId}`;
  await run(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, agent_release_id, created_by_user_id)
     VALUES ($1, $2::text, $2::uuid, 'none', $3, $4)`,
    [sessionId, ws, release, opened ? idOf(people[who]) : null],
  );
  if (handed) {
    await db.insert(schema.agentHandoffs).values({
      id: crypto.randomUUID(),
      workspaceId: ws,
      giverAgentId: crypto.randomUUID(),
      giverSessionId: crypto.randomUUID(),
      giverTurnSequence: 1,
      receiverAgentId: agentId,
      receiverSessionId: sessionId,
      sendKey: crypto.randomUUID(),
      askedByUserId: idOf(people[who]),
      personWroteAt: new Date(),
      openedAt: new Date(),
      state: "working",
    } as never);
  }
  await run(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2::text, $2::uuid, $3)",
    [sessionId, ws, share],
  );
  await run(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 0, 0, 0, 'running', now() + interval '1 hour')",
    [attemptId, sessionId],
  );
  if (channel !== null) {
    await run(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id)
       VALUES (gen_random_uuid(), $1::uuid, $1::text, $2, $3, (SELECT id FROM surface_bindings ORDER BY external_surface_id = $5 DESC LIMIT 1), $4, $5, '1700.1', '1700.1', $6, $7)`,
      [ws, sessionId, installation, sessionId, channel, agentId, release],
    );
  }
  const requester = by ?? { kind: "user", id: idOf(people[who]) };
  const { rows } = await run<{ id: number }>(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id, slack_message)
     VALUES ($1, 1, 'fetch the notes', 'running', $2, $3, $4, $5, $6::jsonb) RETURNING id`,
    [
      sessionId,
      attemptId,
      requester.kind,
      requester.id,
      requester.kind === "user" ? requester.id : null,
      channel === null
        ? null
        : JSON.stringify({ team_id: TEAM, channel_id: channel, ts: "1700.2" }),
    ],
  );
  return { sessionId, attemptId, turnId: rows[0]?.id };
}
type Call = Awaited<ReturnType<typeof asked>>;

const refuse = (of: Call, host = HOST, port = 443) =>
  run(
    "INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host, port) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)",
    [of.sessionId, of.attemptId, of.turnId, host, port],
  );

const WHY = "It reads the release notes from there.";

async function callTool(
  of: Call,
  toolName: string,
  input: Record<string, unknown>,
) {
  const asked = {
    db,
    consoleOrigin: "https://werft.example",
    readers: { settle: async () => {} },
    authorization,
  };
  const { parts } = wireAgentStatus({
    ...asked,
    version: "test",
    objectStoreUrl: null,
    minReleaseAgeDays: async () => 7,
  });
  const { part } = wireWorkFinding({
    ...asked,
    events: createPostgresSessionReader(db),
  });
  const tool = [...parts, part]
    .flatMap((part) => part.tools ?? [])
    .find(({ name }) => name === toolName);
  if (tool === undefined) throw new Error("no such tool");
  const result = await tool.call(input, {
    sessionId: of.sessionId,
    attemptId: of.attemptId,
    requestId: crypto.randomUUID(),
  } as never);
  const [content] = result.content as { text: string }[];
  return JSON.parse(content?.text ?? "") as Record<string, unknown>;
}

async function offer(of: Call, input: Record<string, unknown> = {}) {
  const said = await callTool(of, ADDRESS_ASK_TOOL, {
    host: HOST,
    why: WHY,
    ...input,
  });
  return { said, code: readAgentError(said.error)?.code ?? null };
}

const cards = async () =>
  (
    await run<{
      channel_id: string;
      slack_user_id: string | null;
      body: Record<string, unknown>;
    }>("SELECT channel_id, slack_user_id, body FROM slack_outbox")
  ).rows;
const requests = async () =>
  (
    await run<{ host: string; port: number; note: string | null }>(
      "SELECT r.host, r.port, a.note FROM egress_allow_requests r JOIN egress_allow_request_agents a ON a.request_id = r.id",
    )
  ).rows;

const press = (
  who: Who | "stranger",
  host = HOST,
  links: Parameters<
    typeof slackAddressAsker
  >[0]["links"] = createPostgresLinkedAccountStore(db),
) =>
  slackAddressAsker({ db, authorization, links }).ask({
    agentId,
    workspaceId: ws,
    teamId: TEAM,
    slackUserId: who === "stranger" ? "U0STRANGER" : slackIdOf(who),
    host,
    port: 443,
    why: WHY,
  });

const decided = (state: string, at = "0 seconds") =>
  run(
    "UPDATE egress_allow_requests SET state = $1, decided_at = now() + $2::interval, scope = CASE WHEN $1 = 'allowed' THEN 'agent' END, reason = CASE WHEN $1 = 'returned' THEN 'no' END",
    [state, at],
  );

describe("offering the card", () => {
  test.each(WHO)(
    "[보안] %s, who asked, is shown it alone in the channel, and nothing is asked yet",
    async (who) => {
      const call = await asked(who);
      await refuse(call);
      const { said } = await offer(call);
      expect(said).toMatchObject({
        state: "card_shown",
        address: { host: HOST, port: 443 },
        why: WHY,
      });
      expect(await cards()).toEqual([
        {
          channel_id: ROOM,
          slack_user_id: slackIdOf(who),
          body: expect.objectContaining({
            tells: "addressAsk",
            address_ask: { host: HOST, port: 443, why: WHY },
          }),
        },
      ]);
      expect(await requests()).toEqual([]);
    },
  );

  test.each([
    ["member", "address_ask_needs_manager"],
    ["teammate", "address_ask_needs_manager"],
    ["manager", null],
  ] as const)(
    "[보안] for an address refused in another person's turn of the session, a %s is told %p",
    async (who, refused) => {
      const call = await asked("owner");
      await refuse(call);
      await run("UPDATE turns SET status = 'completed' WHERE session_id = $1", [
        call.sessionId,
      ]);
      await run(
        `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, actor_id)
         VALUES ($1, 2, 'and this', 'running', $2, 'user', $3::uuid::text, $3::uuid)`,
        [call.sessionId, call.attemptId, idOf(people[who])],
      );
      const { said, code } = await offer(call);
      expect(code).toBe(refused);
      if (refused === null) return;
      expect(said).toMatchObject({
        error: {
          next: "ask_person",
          who: expect.stringMatching(
            /^a manager of this agent .* or a workspace owner /,
          ),
        },
      });
      expect(await cards()).toEqual([]);
    },
  );

  test("[보안] whoever asked is shown it only while they may open the session", async () => {
    const call = await asked("manager", { opened: false });
    await refuse(call);
    const chosen = (who: Who) =>
      run(
        "INSERT INTO session_share_targets (id, workspace_id, session_id, user_id) VALUES (gen_random_uuid(), $1, $2, $3)",
        [ws, call.sessionId, idOf(people[who])],
      );
    await run(
      "UPDATE session_shares SET scope = 'people', revision = 1 WHERE session_id = $1",
      [call.sessionId],
    );
    await chosen("teamManager");
    expect((await offer(call)).code).toBe("address_ask_needs_manager");
    expect(await cards()).toEqual([]);
    await chosen("manager");
    expect((await offer(call)).said).toMatchObject({ state: "card_shown" });
    // On the web: the thread in the room is not the session's any more.
    expect(await cards()).toEqual([]);
  });

  test("[보안] a session a person stopped stays at rest when its card is pressed and the address is allowed", async () => {
    const call = await asked("owner");
    await refuse(call);
    await offer(call);
    await run("UPDATE turns SET status = 'cancelled' WHERE session_id = $1", [
      call.sessionId,
    ]);
    await run(
      `INSERT INTO session_stops (session_id, idempotency_key, cancelled, running_turn_id, held_by)
       VALUES ($1, 'stop', 0, '1', $2::jsonb)`,
      [
        call.sessionId,
        JSON.stringify({
          principal: { kind: "user", id: idOf(people.owner) },
        }),
      ],
    );
    const session = async () =>
      (
        await run(
          `SELECT s.status, s.admission_state, s.updated_at,
            (SELECT count(*)::int FROM turns t WHERE t.session_id = s.id) AS turns,
            (SELECT count(*)::int FROM queue_messages q WHERE q.session_id = s.id) AS queued
           FROM sessions s WHERE s.id = $1`,
          [call.sessionId],
        )
      ).rows;
    const before = await session();
    expect(before).toMatchObject([{ turns: 1, queued: 0 }]);
    expect(await press("owner")).toBe("asked");
    expect(await session()).toEqual(before);
    const [open] = (
      await run<{ id: string }>("SELECT id FROM egress_allow_requests")
    ).rows;
    const { outcome } = await createPostgresEgressAllowRequestStore(db).allow({
      workspaceId: ws,
      principal: people.owner,
      actorUserId: idOf(people.owner),
      viewer: { userId: idOf(people.owner), apiKeyId: null, agentIds: [] },
      id: open?.id,
      scope: "agent",
      network: "public",
      methods: null,
      newId: () => crypto.randomUUID(),
    } as never);
    expect(outcome).toBe("allowed");
    expect(await session()).toEqual(before);
    expect((await offer(call)).code).toBe("turn_over");
  });

  test("[보안] a turn no person asked, a session handed on, and one outsiders read are shown none", async () => {
    const routine = await asked("owner", {
      by: { kind: "routine", id: crypto.randomUUID() },
    });
    await refuse(routine);
    expect((await offer(routine)).code).toBe("no_person_asked");
    const handed = await asked("owner", { handed: true });
    await refuse(handed);
    expect((await offer(handed)).code).toBe("address_ask_handed");
    const guests = await asked("owner");
    await refuse(guests);
    await run(
      "UPDATE slack_people_kinds SET kind = 'guest' WHERE slack_user_id = $1",
      [slackIdOf("member")],
    );
    expect((await offer(guests)).code).toBe("address_ask_outsiders");
    expect(await cards()).toEqual([]);
  });

  test("[보안] an address refused in another session alone is told as one never refused", async () => {
    const [call, other] = [await asked("owner"), await asked("owner")];
    await refuse(other);
    const never = await offer(call, { host: "never.example.com" });
    const elsewhere = await offer(call);
    expect(elsewhere.code).toBe("address_not_refused_here");
    expect(JSON.stringify(elsewhere.said)).toBe(
      JSON.stringify(never.said).replaceAll("never.example.com", HOST),
    );
    expect(await cards()).toEqual([]);
  });

  test.each([
    ["never.example.com", "not_denied"],
    ["*.example.com", "not_allowable"],
  ])("pressed for %s, asks nothing and is told %s", async (host, told) => {
    expect(await press("owner", host)).toBe(told as never);
    expect(await requests()).toEqual([]);
  });

  test("[보안] once the turn is over there is none", async () => {
    const call = await asked("owner");
    await refuse(call);
    await run("UPDATE turns SET status = 'completed' WHERE session_id = $1", [
      call.sessionId,
    ]);
    expect((await offer(call)).code).toBe("turn_over");
    const lost = await asked("owner");
    await refuse(lost);
    await run("UPDATE attempts SET lease_epoch = 7 WHERE id = $1", [
      lost.attemptId,
    ]);
    expect((await offer(lost)).code).toBe("turn_over");
    expect(await cards()).toEqual([]);
  });

  test("one allowed or blocked by now, or asked for already, needs no card", async () => {
    const call = await asked("owner");
    await refuse(call);
    await press("owner");
    expect((await offer(call)).said).toMatchObject({ state: "asked_already" });
    await fixtureEgressEntry(db, {
      workspaceId: ws,
      agentId,
      host: HOST,
      port: 443,
    });
    expect((await offer(call)).code).toBe("address_open_now");
    await fixtureEgressEntry(db, {
      workspaceId: ws,
      agentId: null,
      host: HOST,
      port: 443,
      kind: "block",
    } as never);
    expect((await offer(call)).code).toBe("address_shut");
    expect(await cards()).toEqual([]);
  });

  test("offered again it is one card, and another port or person's is another", async () => {
    const call = await asked("owner");
    await refuse(call);
    // Another agent's request for it is not this one's.
    await press("owner");
    await run(
      "UPDATE egress_allow_request_agents SET agent_id = gen_random_uuid()",
    );
    expect((await offer(call)).said).toMatchObject({ state: "card_shown" });
    expect((await offer(call, { host: "API.example.com" })).said).toMatchObject(
      { state: "shown_already" },
    );
    expect(await cards()).toHaveLength(1);
    await refuse(call, HOST, 8443);
    await offer(call, { port: 8443 });
    expect(await cards()).toHaveLength(2);
    await run(
      "UPDATE turns SET requester_id = $2::uuid::text, actor_id = $2::uuid WHERE session_id = $1",
      [call.sessionId, idOf(people.manager)],
    );
    expect((await offer(call, { port: 443 })).said).toMatchObject({
      state: "card_shown",
    });
    expect(await cards()).toHaveLength(3);
  });

  test("while the request waits it is told so, with no new card", async () => {
    const call = await asked("owner");
    await refuse(call);
    await offer(call);
    await press("owner");
    const { said } = await offer(call);
    expect(said).toMatchObject({ state: "asked_already" });
    expect(said.note).toContain("waits for a workspace owner's answer");
    expect(await cards()).toHaveLength(1);
  });

  test("a request turned down is told in that session, and another session gets a card", async () => {
    const call = await asked("owner");
    await refuse(call);
    await offer(call);
    await press("owner");
    await decided("returned");
    // Refused there again since: it was turned down all the same.
    await run(
      "UPDATE egress_denials SET last_at = now() + interval '1 second'",
    );
    const { said, code } = await offer(call);
    expect(code).toBe("address_ask_turned_down");
    expect(said.error).toMatchObject({
      message: expect.stringContaining("asked for again in the Werft console"),
      next: "ask_person",
      where: expect.stringContaining("https://werft.example/"),
    });
    expect(await cards()).toHaveLength(1);

    await run(
      "UPDATE egress_allow_requests SET decided_at = decided_at - interval '1 minute'",
    );
    const later = await asked("owner");
    await refuse(later);
    expect((await offer(later)).said).toMatchObject({ state: "card_shown" });
    expect(await cards()).toHaveLength(2);
  });

  test("[보안] how the request stands is told of the work wherever it is asked about, and never who decided it or why", async () => {
    const call = await asked("owner");
    await refuse(call);
    const conversationId = crypto.randomUUID();
    await run(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
      [conversationId, ws, agentId, TEAM, ROOM],
    );
    await run("UPDATE sessions SET parent_conversation_id = $1 WHERE id = $2", [
      conversationId,
      call.sessionId,
    ]);
    await db.insert(schema.toldErrors).values({
      sessionId: call.sessionId,
      attemptId: call.attemptId,
      digest: crypto.getRandomValues(new Uint8Array(32)),
      error: agentError("ADDRESS_NOT_ALLOWED", { fill: { host: HOST } }),
      names: [HOST],
    } as never);
    const owner = idOf(people.owner);
    const finder = createWorkFinder({
      store: createPostgresWorkStore(db),
      events: createPostgresSessionReader(db),
      consoleOrigin: null,
    });
    const stands = async () => {
      const found = [];
      for (const audience of [
        { kind: "person", userId: owner, teamId: null },
        { kind: "workspace", slackTeamId: TEAM, channelId: ROOM },
      ] as const) {
        const work = await finder.read(
          {
            workspaceId: ws,
            agentId,
            audiences: [audience],
            viewers: [
              {
                userId: owner,
                apiKeyId: null,
                agentIds: [agentId],
                privateChannels: [],
              },
            ],
            except: null,
            handsOnFrom: null,
            addressReader:
              audience.kind === "person"
                ? { userId: owner, manages: true }
                : null,
          },
          call.sessionId,
        );
        found.push(work?.addressRequests);
      }
      const status = await callTool(call, WERFT_STATUS_TOOL, {
        about: "network",
      });
      expect(JSON.stringify([found, status])).not.toContain("not for work");
      const [here] = status.refused_here as Record<string, unknown>[];
      expect(found[1]).toEqual(
        found[0]?.map((one) => ({ ...one, address: null })),
      );
      return [
        found[0]?.map(({ address, state }) => [address, state]),
        (here?.address_request_now as { state: string } | undefined)?.state,
      ];
    };
    const address = `${HOST}:443`;
    expect(await stands()).toEqual([[], undefined]);
    await press("owner");
    expect(await stands()).toEqual([[[address, "waiting"]], "waiting"]);
    const [open] = (
      await run<{ id: string }>("SELECT id FROM egress_allow_requests")
    ).rows;
    await createPostgresEgressAllowRequestStore(db).return({
      workspaceId: ws,
      principal: people.owner,
      actorUserId: owner,
      viewer: { userId: owner, apiKeyId: null, agentIds: [] },
      id: open?.id,
      reason: "not for work",
    } as never);
    expect(await stands()).toEqual([[[address, "turned_down"]], "turned_down"]);
    // Turned down before this work was first refused it: not about this work.
    await run(
      "UPDATE egress_allow_requests SET decided_at = decided_at - interval '1 minute'",
    );
    expect(await stands()).toEqual([[], undefined]);
  });

  test("a request taken back is offered again with a card of its own", async () => {
    const call = await asked("owner");
    await refuse(call);
    await offer(call);
    await press("owner");
    await run("UPDATE slack_outbox SET status = 'sent'");
    await decided("cancelled");
    expect((await offer(call)).said).toMatchObject({ state: "card_shown" });
    expect(await cards()).toHaveLength(2);
    expect((await offer(call)).said).toMatchObject({ state: "shown_already" });
    expect(await cards()).toHaveLength(2);
  });

  test.each<[string, string, Record<string, string | boolean>]>([
    ["a path no rule lets by", HOST, { reason: "traversal" }],
    ["web search being off", HOST, { reason: "web_search_off" }],
    ["a websocket", HOST, { reason: "websocket" }],
    ["a package registry", "registry.npmjs.org", {}],
    ["a repository's route", "git.example.com", { credential_route: true }],
  ])("allowing it would not open it: %s", async (_, host, columns) => {
    await run(
      `INSERT INTO catalog_repositories (id, owner, name, url, branch, auth_kind, source)
       VALUES ('repo', 'acme', 'app', 'https://git.example.com/acme/app.git', 'main', 'none', 'console')
       ON CONFLICT DO NOTHING`,
    );
    const call = await asked("owner");
    await refuse(call, host);
    for (const [column, value] of Object.entries(columns)) {
      await run(`UPDATE egress_denials SET ${column} = $1`, [value]);
    }
    const { said, code } = await offer(call, { host });
    expect(code).toBe("address_not_opened");
    expect(said.error).toMatchObject({ next: "stop" });
    // Nor does it once it is on the list.
    await fixtureEgressEntry(db, { workspaceId: ws, agentId, host, port: 443 });
    expect((await offer(call, { host })).code).toBe("address_not_opened");
    expect(await cards()).toEqual([]);
  });

  test("a direct message gets it too, and a question from the web gets none in Slack", async () => {
    const dm = await asked("owner", { channel: "D0OWNER" });
    await refuse(dm);
    await offer(dm);
    expect(await cards()).toMatchObject([
      { channel_id: "D0OWNER", slack_user_id: slackIdOf("owner") },
    ]);
    const web = await asked("owner", { channel: null });
    await refuse(web);
    expect((await offer(web)).said).toMatchObject({ state: "card_shown" });
    expect(await cards()).toHaveLength(1);
  });

  test("[보안] the reason goes on one line with its secrets masked", async () => {
    const call = await asked("owner");
    await refuse(call);
    const secret = fakeSecret("github-pat");
    const { said } = await offer(call, { why: `It needs\n\nthis: ${secret}` });
    expect(said.why).toStartWith("It needs this: ");
    expect(JSON.stringify([said, await cards()])).not.toContain(secret);
  });
});

describe("[보안] naming an address refused", () => {
  const ADDRESS = `${HOST}:443`;
  const ELSEWHERE = "C0ELSE";

  beforeAll(async () => {
    await run(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure, external_shared, external_shared_at)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'public_channel', 'on', '{}', 'summary', false, now())`,
      [ws, agentId, installation, ELSEWHERE],
    );
    await run(
      "INSERT INTO slack_channel_member_cache (installation_id, channel_id, member_ids, fetched_at) VALUES ($1, $2, $3, now())",
      [installation, ELSEWHERE, WHO.map(slackIdOf)],
    );
    // Published, so everyone in the company may use it.
    await run("UPDATE agents SET active_release_id = $1 WHERE id = $2", [
      release,
      agentId,
    ]);
    await run(
      "UPDATE agent_usage SET scope = 'workspace' WHERE agent_id = $1",
      [agentId],
    );
    for (const channel of [ROOM, ELSEWHERE]) {
      await run(
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES (gen_random_uuid(), $1, $2, 'channel', $3, $4) ON CONFLICT DO NOTHING",
        [ws, agentId, TEAM, channel],
      );
    }
  });

  /** `asked`, in a thread of the channel's own conversation. */
  async function threaded(who: Who, over: Asked = {}) {
    const call = await asked(who, over);
    const { channel = ROOM } = over;
    await run(
      "UPDATE sessions SET parent_conversation_id = (SELECT id FROM conversations WHERE channel_id = $1) WHERE id = $2",
      [channel, call.sessionId],
    );
    return call;
  }

  /** A call refused the address, and what its agent was told of that. */
  async function stopped(who: Who, over: Asked = {}) {
    const call = await threaded(who, over);
    await refuse(call);
    await db.insert(schema.toldErrors).values({
      sessionId: call.sessionId,
      attemptId: call.attemptId,
      digest: crypto.getRandomValues(new Uint8Array(32)),
      error: agentError("ADDRESS_NOT_ALLOWED", { fill: { host: HOST } }),
      names: [HOST],
    } as never);
    return call;
  }

  /** A line of an answer posted in the call's thread, saying it was refused. */
  const line = (
    { sessionId }: Call,
    {
      turn = 1,
      status = "sent",
      ts = "1700.9",
      tells = "egressDenied",
      text = egressDeniedText("en", [{ host: HOST, port: 443 }]),
    } = {},
  ) =>
    run(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, session_id, body, dedupe_key, status, slack_ts, sources_turn)
       VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, 'reply', $4, '1700.1', $5, $6::jsonb, gen_random_uuid()::text, $7, $8, $9)`,
      [
        ws,
        agentId,
        installation,
        ROOM,
        sessionId,
        JSON.stringify({ text: "Done.", facts: [{ tells, text }] }),
        status,
        ts,
        turn,
      ],
    );

  /** Whether `get_status` names it to the call: in every answer, or in none. */
  async function named(call: Call) {
    const { id } = await onlyTold(call);
    const all = await Promise.all(
      [{ about: "network" }, { about: "session" }, {}, { error: id }].map(
        (about) => callTool(call, WERFT_STATUS_TOOL, about),
      ),
    );
    const names = all.map((one) => JSON.stringify(one).includes(HOST));
    expect(new Set(names).size).toBe(1);
    return names[0];
  }
  const onlyTold = async ({ sessionId }: Call) => {
    const { rows } = await run<{ id: string }>(
      "SELECT 'e_' || left(id::text, 8) AS id FROM told_errors WHERE session_id = $1",
      [sessionId],
    );
    return { id: rows[0]?.id };
  };

  test("in its thread, once a line all who read it see names it", async () => {
    const call = await stopped("owner");
    expect(await named(call)).toBe(false);
    for (const other of [
      { status: "pending" },
      { turn: 2 },
      { tells: "addressesUnopened" },
      { text: egressDeniedText("en", [{ host: HOST, port: 8443 }]) },
      { text: "An address was refused." },
    ]) {
      await line(call, other);
      expect(await named(call)).toBe(false);
    }
    // Shown to whoever asked alone.
    await run(
      "INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, slack_user_id, session_id, body, dedupe_key, status, slack_ts, sources_turn) SELECT gen_random_uuid(), workspace_id, agent_id, slack_app_id, installation_id, 'notice', channel_id, thread_ts, $2, session_id, $3::jsonb, gen_random_uuid()::text, 'sent', '1700.8', 1 FROM slack_outbox WHERE session_id = $1 LIMIT 1",
      [
        call.sessionId,
        slackIdOf("owner"),
        JSON.stringify({
          text: "x",
          facts: [
            {
              tells: "egressDenied",
              text: egressDeniedText("en", [{ host: HOST, port: 443 }]),
            },
          ],
        }),
      ],
    );
    expect(await named(call)).toBe(false);
    await line(call, { ts: "1700.95" });
    expect(await named(call)).toBe(true);
    const { refused_here: here } = await callTool(call, WERFT_STATUS_TOOL, {
      about: "network",
    });
    expect(JSON.stringify(here)).not.toMatch(/https?:\/\/api\.example\.com/);
    await db.insert(schema.deletedSources).values({
      workspaceId: ws,
      teamId: TEAM,
      channelId: ROOM,
      ts: "1700.95",
      deletedAt: new Date(),
    });
    expect(await named(call)).toBe(false);
  });

  test("not once a message its turn rests on was deleted", async () => {
    const call = await stopped("owner", { channel: null, share: "private" });
    expect(await named(call)).toBe(true);
    const post = { team_id: TEAM, channel_id: ROOM, ts: "1600.5" };
    await run("UPDATE turns SET sources = $1::jsonb WHERE session_id = $2", [
      JSON.stringify({ direct: [], inherited: [post] }),
      call.sessionId,
    ]);
    expect(await named(call)).toBe(true);
    await db.insert(schema.deletedSources).values({
      workspaceId: ws,
      teamId: TEAM,
      channelId: ROOM,
      ts: post.ts,
      deletedAt: new Date(),
    });
    expect(await named(call)).toBe(false);
  });

  test("one not reached, while the messages of the turn it was told in stand", async () => {
    const call = await threaded("owner", { channel: null, share: "private" });
    const post = { team_id: TEAM, channel_id: ROOM, ts: "1600.6" };
    // The attempt went on with another turn after the one it was told in.
    await run(
      "UPDATE turns SET sequence = 2, delivery_started_at = now() WHERE session_id = $1",
      [call.sessionId],
    );
    await run(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id, requester_kind, requester_id, delivery_started_at, sources)
       VALUES ($1, 1, 'read it', 'completed', $2, 'user', $3, now() - interval '2 minutes', $4::jsonb)`,
      [
        call.sessionId,
        call.attemptId,
        idOf(people.owner),
        JSON.stringify({ direct: [post], inherited: [] }),
      ],
    );
    await db.insert(schema.toldErrors).values({
      sessionId: call.sessionId,
      attemptId: call.attemptId,
      digest: crypto.getRandomValues(new Uint8Array(32)),
      error: agentError("ADDRESS_NOT_CONNECTED", { fill: { host: HOST } }),
      names: [HOST],
      at: new Date(Date.now() - 60_000),
    } as never);
    expect(await named(call)).toBe(true);
    await db.insert(schema.deletedSources).values({
      workspaceId: ws,
      teamId: TEAM,
      channelId: ROOM,
      ts: post.ts,
      deletedAt: new Date(),
    });
    expect(await named(call)).toBe(false);
  });

  test("alone with whoever asked for it or manages the agent, and in no channel, how its request stands told all the same", async () => {
    const work = await stopped("member");
    await press("owner");
    const finds = async (call: Call) => {
      const { work: found } = (await callTool(call, "find_work", {
        id: work.sessionId,
      })) as { work: { address_requests_now?: object[] } | null };
      return found?.address_requests_now;
    };
    const alone = { channel: null, share: "private" } as const;
    const state = { state: "waiting" };
    for (const [who, over, expected] of [
      ["member", alone, { address: ADDRESS, ...state }],
      ["teammate", alone, state],
      ["manager", alone, { address: ADDRESS, ...state }],
      ["owner", alone, { address: ADDRESS, ...state }],
      ["member", {}, state],
      ["owner", {}, state],
      ["owner", { channel: ELSEWHERE }, state],
      // The agent that handed the work on reads its answers too.
      ["owner", { ...alone, handed: true }, state],
    ] as const) {
      const found = await finds(await threaded(who, over));
      expect([who, over, found]).toEqual([who, over, [expected]]);
    }
    for (const [who, over, expected] of [
      ["member", alone, true],
      ["owner", alone, true],
      ["owner", { channel: ELSEWHERE }, false],
      ["owner", { ...alone, handed: true }, false],
    ] as const) {
      expect(await named(await stopped(who, over))).toBe(expected);
    }
  });

  test("nowhere someone from outside reads, whatever its thread says", async () => {
    const work = await stopped("owner");
    await line(work);
    expect(await named(work)).toBe(true);
    await run(
      "UPDATE surface_bindings SET external_shared = true WHERE external_surface_id = $1",
      [ROOM],
    );
    try {
      expect(await named(work)).toBe(false);
      const found = await callTool(await threaded("owner"), "find_work", {
        id: work.sessionId,
      });
      expect(JSON.stringify(found)).not.toContain(HOST);
    } finally {
      await run("UPDATE surface_bindings SET external_shared = false");
    }
  });
});

describe("when the card is over", () => {
  /** Whether a card still to go goes up: Slack changes none that did. */
  async function goesUp(): Promise<boolean> {
    const claimed = await createPostgresSlackOutboxStore(db).claim({
      limit: 5,
      leaseMs: 30_000,
    });
    return claimed.some(({ body }) => body.tells === "addressAsk");
  }
  const listed = (over: Record<string, unknown>) =>
    fixtureEgressEntry(db, {
      workspaceId: ws,
      agentId,
      host: HOST,
      port: 443,
      ...over,
    } as never);

  test.each<[string, (call: Call) => Promise<unknown>, boolean]>([
    ["nothing happened", async () => {}, true],
    ["it was asked for", () => press("manager"), false],
    [
      "that was returned",
      async () => {
        await press("owner");
        await decided("returned", "0 seconds");
      },
      false,
    ],
    [
      "that was cancelled",
      async () => {
        await press("owner");
        await decided("cancelled", "0 seconds");
      },
      true,
    ],
    [
      "one was returned before the card",
      async () => {
        await press("owner");
        await decided("returned", "-1 hour");
      },
      true,
    ],
    ["an owner allowed it", () => listed({}), false],
    ["an owner blocked it", () => listed({ kind: "block" }), false],
    [
      "a block of every name over it",
      () => listed({ agentId: null, kind: "block", host: "*.example.com" }),
      false,
    ],
    ["another port was allowed", () => listed({ port: 8443 }), true],
    [
      "another agent was allowed",
      () => listed({ agentId: crypto.randomUUID() }),
      true,
    ],
    [
      "its turn ended",
      ({ sessionId }) =>
        run(
          "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1",
          [sessionId],
        ),
      true,
    ],
    [
      "another turn began",
      ({ sessionId }) =>
        run(
          "INSERT INTO turns (session_id, sequence, message, status, started_at) VALUES ($1, 2, 'next', 'running', now())",
          [sessionId],
        ),
      true,
    ],
    [
      "its session was closed",
      ({ sessionId }) =>
        run("UPDATE sessions SET admission_state = 'closed' WHERE id = $1", [
          sessionId,
        ]),
      false,
    ],
  ])("%s", async (_, happened, up) => {
    const call = await asked("owner");
    await refuse(call);
    await offer(call);
    await happened(call);
    expect(await goesUp()).toBe(up);
  });

  test("the turn's own line of blocked addresses knows the ones its asker was shown a card about", async () => {
    const notes = async (call: Call) => {
      await run(
        "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1",
        [call.sessionId],
      );
      const turns =
        await createPostgresSlackOutboxStore(db).unansweredTurns(50);
      return turns.find(({ sessionId }) => sessionId === call.sessionId);
    };
    const shown = await asked("owner");
    await refuse(shown);
    await offer(shown);
    expect((await notes(shown))?.egressOffered).toEqual([
      expect.objectContaining({ host: HOST, port: 443 }),
    ]);
    const none = await asked("owner");
    await refuse(none);
    const row = await notes(none);
    expect(row?.egressDenied).toHaveLength(1);
    expect(row?.egressOffered).toBeUndefined();
  });
});

describe("[Ask to allow] in Slack", () => {
  test("[보안] a person linked in another workspace is refused", async () => {
    await refuse(await asked("owner"));
    const real = createPostgresLinkedAccountStore(db);
    const elsewhere: typeof real = {
      ...real,
      async resolveLinkedSubject(account) {
        const linked = await real.resolveLinkedSubject(account);
        if (linked.status !== "linked") throw new Error("not linked");
        return { ...linked, workspaceId: crypto.randomUUID() };
      },
    };
    expect(await press("owner", HOST, elsewhere)).toBe("refused");
    expect(await requests()).toEqual([]);
  });

  test.each([
    ["member", "refused"],
    ["manager", "asked"],
    ["teamManager", "asked"],
    ["teammate", "refused"],
    ["owner", "asked"],
    ["stranger", "refused"],
  ] as const)(
    "[보안] is judged by who pressed it: %s is %s",
    async (who, outcome) => {
      await refuse(await asked("owner"));
      expect(await press(who)).toBe(outcome);
      expect(await requests()).toEqual(
        outcome === "asked" ? [{ host: HOST, port: 443, note: WHY }] : [],
      );
    },
  );

  test.each(["member", "teammate"] as const)(
    "[보안] a %s asks only for what a turn of their own was refused",
    async (who) => {
      const call = await asked(who);
      await refuse(call);
      await refuse(await asked("owner"), "other.example.com");
      expect(await press(who, "other.example.com")).toBe("refused");
      expect(await press(who, "never.example.com")).toBe("refused");
      expect(await requests()).toEqual([]);
      // Linked to a Slack account of a guest or another company's.
      for (const kind of ["guest", "external"]) {
        await run(
          "UPDATE slack_people_kinds SET kind = $1 WHERE slack_user_id = $2",
          [kind, slackIdOf(who)],
        );
        expect(await press(who)).toBe("refused");
      }
      await run("UPDATE slack_people_kinds SET kind = 'member'");
      expect(await press(who)).toBe("asked");
      expect(await requests()).toEqual([{ host: HOST, port: 443, note: WHY }]);
    },
  );

  test("[보안] a member who may not open the session any more is refused", async () => {
    await refuse(await asked("member", { opened: false }));
    expect(await press("member")).toBe("refused");
    expect(await requests()).toEqual([]);
  });

  test("pressed twice, or by another person after, it is one request", async () => {
    await refuse(await asked("owner"));
    expect(await press("owner")).toBe("asked");
    expect(await press("owner")).toBe("asked_before");
    expect(await press("manager")).toBe("asked_before");
    expect(await requests()).toHaveLength(1);
  });

  test("an address allowed since says so and asks nothing", async () => {
    await refuse(await asked("owner"));
    await fixtureEgressEntry(db, {
      workspaceId: ws,
      agentId,
      host: HOST,
      port: 443,
    });
    expect(await press("owner")).toBe("allowed");
    expect(await requests()).toEqual([]);
  });

  test("joins the request another agent made of the same address", async () => {
    await refuse(await asked("owner"));
    const { agentId: other } = await releaseAgent(
      db,
      await makeFixtureRelease(db, { workspaceId: ws }),
    );
    const id = crypto.randomUUID();
    await run(
      "INSERT INTO egress_allow_requests (id, workspace_id, host, port, state) VALUES ($1, $2, $3, 443, 'open')",
      [id, ws, HOST],
    );
    expect(await press("owner")).toBe("asked");
    const page = await createPostgresEgressAllowRequestStore(db).list({
      workspaceId: ws,
      viewer: { userId: null, apiKeyId: null, agentIds: [] },
      state: "open",
      limit: 10,
    });
    expect(page?.items.map((item) => String(item.id))).toEqual([id]);
    expect(other).not.toBe(agentId);
  });
});

// Last: whoever loses access here does not get it back.
describe("[보안] whoever loses access", () => {
  const disable = async (who: Who) => {
    const { outcome } = await createPostgresMemberStore(db).setAccess({
      decision: allowFor(acting(people.owner)),
      actor: acting(people.owner),
      userId: idOf(people[who]),
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: crypto.randomUUID(),
    });
    expect(outcome).toBe("changed");
  };
  // The one owner is kept a member, and kept from signing in.
  const slackTurnsOff = async (who: Who) => {
    await createPostgresAccessEnds(db).slackAccountsSeen({
      workspaceId: ws,
      teamId: TEAM,
      at: new Date(Date.now() + 1000),
      accounts: [{ slackUserId: slackIdOf(who), deactivated: true }],
    } as never);
    const { rows } = await run(
      "SELECT disabled_at, blocked_at IS NOT NULL AS blocked FROM memberships WHERE user_id = $1",
      [idOf(people[who])],
    );
    expect(rows).toEqual([{ disabled_at: null, blocked: true }]);
  };

  test.each([
    ["disabled", "manager", disable],
    ["blocked", "owner", slackTurnsOff],
  ] as const)(
    "%s, is sent no card, not one on its way either, and their press asks nothing",
    async (_, who, cut) => {
      const call = await asked(who);
      await refuse(call);
      await offer(call);
      expect(await cards()).toHaveLength(1);
      const later = await asked(who);
      await refuse(later);
      expect(await press(who)).toBe("asked");
      await run("DELETE FROM egress_allow_request_agents");
      await run("DELETE FROM egress_allow_requests");

      await cut(who);

      const sent = await createPostgresSlackOutboxStore(db).claim({
        limit: 50,
        leaseMs: 30_000,
      });
      expect(sent.filter(({ body }) => body.tells === "addressAsk")).toEqual(
        [],
      );
      await run("DELETE FROM slack_outbox");
      await offer(later);
      expect(await cards()).toEqual([]);
      expect(await press(who)).toBe("refused");
      expect(await requests()).toEqual([]);
    },
  );
});
