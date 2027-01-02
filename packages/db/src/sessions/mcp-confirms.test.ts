import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GOOGLE_DRIVE_MCP,
  type McpConfirmRequest,
  type UserId,
} from "@werft-ai/contracts";
import {
  type Caller,
  createMcpConnections,
  type WorkerGateway,
  type WorkspaceMcpEgressStore,
  type WorkspaceMcpSessionState,
} from "@werft-ai/platform";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import { REDACTED, REPLACEMENT } from "@werft-ai/system";
import { mcpCallSha256, sha256Hex } from "@werft-ai/system/mcp-confirm";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresMcpConfirmStore,
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  memberTeamMembers,
  pendingRequests,
  turns,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import {
  type AskingWorld,
  answerAs,
  askingWorld,
  onSlack,
  toldPerson,
} from "../testing/asking-session.ts";
import {
  deliverTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { idOf } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";

// What an MCP server asks a person about one call, from the worker's request
// through the person's answer to the egress judgement of the call that
// carries it.

const SERVER = "google-drive";
const TOOL = "trash_file";
const STATE = "state-1";
const FIELD = "approval_choice";
const OPTIONS = [
  { value: "ALLOW_ONCE", label: "Allow once" },
  { value: "DENY_ONCE", label: "Deny" },
  { value: "ALLOW_RESOURCE_ALWAYS", label: "Always allow for this file" },
];
type Args = Record<string, unknown>;
const ARGS: Args = { fileId: "f1" };

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: AskingWorld;
/** Asked for the turn; no owner of anything. */
let member: Caller;
let admin: Caller;
/** Whose connection the session's calls use now. */
let connected: Partial<WorkspaceMcpSessionState>;
let egressOf: { sessionId: string; attemptId: string };
/** The exchange each call on record went out on. */
let recorded: unknown[];

beforeEach(async () => {
  recorded = [];
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await askingWorld(db);
  member = await toldPerson(db, world, "member", "member");
  admin = await toldPerson(db, world, "member", "owner");
  connected = {};
  const store: WorkspaceMcpEgressStore = {
    sessionState: async ({ server }) =>
      server !== SERVER ? null : { ...STATE_OF_SERVER, ...connected },
    recordRefusal: async (record) => record.id,
    noteTools: async () => {},
    recordCall: async ({ result }) => {
      recorded.push(result.exchange_id);
      return "recorded";
    },
  };
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    work: {
      ...createPostgresWorkerUnitOfWork(db),
      authorizeEgressAtomic: async () =>
        ({ outcome: "ok", ...egressOf, binding: {} }) as never,
    },
    pending: createPostgresWorkerPendingStore(db),
    authorization: databasePolicy(db),
    workspaceMcp: {
      confirms: {
        store: createPostgresMcpConfirmStore(db),
        authorization: databasePolicy(db),
      },
      store,
      connections: createMcpConnections({
        facts: store,
        tools: openTools,
        credentialFor: async () => ({ kind: "none" }),
      }),
    },
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

const ELSEWHERE = "https://drive.example.test/mcp";

const STATE_OF_SERVER: WorkspaceMcpSessionState = {
  ownerId: "owner-a",
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  releaseId: "rel-1",
  serverId: randomUUID(),
  available: true,
  url: GOOGLE_DRIVE_MCP.url,
  network: null,
  connection: { state: "active", generation: 1 },
  authKind: "none",
  agentConnection: null,
  personConnection: null,
  place: null,
  askedBy: null,
  askedFromOutside: null,
  tools: [`mcp__${SERVER}__${TOOL}`],
  toolBlocks: {},
  turnId: null,
  requesterSlackKind: null,
  attemptRequesters: "inside",
  actor: null,
  routine: null,
  answersIn: ["web"],
};

type Run = { sessionId: string; worker: TestWorker; turnId: string };

async function started(by: Caller = member): Promise<Run> {
  const sessionId = await queuedSession(db, {
    principal: by,
    callerSubject: by.subject,
    agentReleaseId: world.releaseId,
    repository: "none",
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  egressOf = { sessionId, attemptId: worker.scope.attempt_id };
  return { sessionId, worker, turnId: await deliverTurn(gateway, worker) };
}

const refusalOf = (error: unknown) => {
  const { code, reasonCode } = error as { code: string; reasonCode?: string };
  return reasonCode ?? code;
};

async function ask(
  run: Run,
  over: {
    input?: Args;
    tool?: string;
    confirm?: Partial<McpConfirmRequest>;
  } = {},
): Promise<string> {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(run.worker.principal, {
    ...run.worker.scope,
    turn_id: run.turnId,
    request_id: requestId,
    input_hash: sha256Hex(requestId),
    request: {
      kind: "permission",
      tool: over.tool ?? `mcp__${SERVER}__${TOOL}`,
      input: over.input ?? ARGS,
      confirm: {
        server: SERVER,
        message: "Move notes.txt to the trash?",
        options: OPTIONS,
        key: "confirm",
        field: FIELD,
        state_sha256: sha256Hex(STATE),
        contents: [],
        ...over.confirm,
      },
    },
  });
  return requestId;
}

const answer = (
  run: Run,
  requestId: string,
  choice: string | undefined,
  by: Caller = member,
) =>
  answerAs(db, by, run.sessionId, {
    kind: "permission",
    request_id: requestId,
    decision: "allow",
    ...(choice === undefined ? {} : { choice }),
  });

/** What the egress judgement says of the call that carries `choice`. */
async function sent(
  run: Run,
  over: {
    choice?: string;
    args?: Args;
    state?: string | null;
    key?: string;
    field?: string;
    exchangeId?: string;
  } = {},
): Promise<string> {
  egressOf = {
    sessionId: run.sessionId,
    attemptId: run.worker.scope.attempt_id,
  };
  const state = over.state === undefined ? STATE : over.state;
  try {
    await gateway.authorizeMcpEgress({
      token: randomUUID(),
      server: SERVER,
      rpc: { method: "tools/call", tool: TOOL },
      regrant: false,
      registeredUpstream: true,
      ...(over.exchangeId && { exchangeId: over.exchangeId }),
      confirm: {
        key: over.key ?? "confirm",
        field: over.field ?? FIELD,
        choice: over.choice ?? "ALLOW_ONCE",
        state_sha256: state === null ? null : sha256Hex(state),
        call_sha256: mcpCallSha256(TOOL, over.args ?? ARGS),
      },
    });
    return "sent";
  } catch (error) {
    return refusalOf(error);
  }
}
const NOT_GIVEN = "mcp_answer_not_given";

const kindsIn = (listed: unknown) =>
  [...JSON.stringify(listed).matchAll(/"kind":"(once|refusal|lasting)"/g)].map(
    ([, kind]) => kind,
  );

describe("an answer to a server's confirmation", () => {
  test("goes out with the call it was given for, once", async () => {
    const run = await started();
    const asked = await ask(run);
    expect(await sent(run)).toBe(NOT_GIVEN);
    expect(await answer(run, asked, "ALLOW_ONCE")).toBe("ok");
    expect(await sent(run)).toBe("sent");
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test("goes with one of the calls that carry it at the same time", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    expect(
      (await Promise.all([sent(run), sent(run), sent(run)])).sort(),
    ).toEqual([NOT_GIVEN, NOT_GIVEN, "sent"]);
  });

  test("[보안] is given again to the exchange it went out on, and to no other exchange of the same call", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    const [exchangeId, another] = [randomUUID(), randomUUID()];
    const again = () =>
      Promise.all([0, 1].map(() => sent(run, { exchangeId })));
    expect(await again()).toEqual(["sent", "sent"]);
    expect(await sent(run, { exchangeId: another })).toBe(NOT_GIVEN);
    expect(await sent(run)).toBe(NOT_GIVEN);
    expect(await sent(run, { exchangeId })).toBe("sent");
    // Each is on record as that one exchange.
    expect(recorded).toEqual([exchangeId, exchangeId, exchangeId]);
    expect(await sent(run, { exchangeId, args: { fileId: "f2" } })).toBe(
      NOT_GIVEN,
    );
  });

  test.each<[string, (run: Run) => unknown, string]>([
    [
      "its turn is over",
      (run) =>
        db
          .update(turns)
          .set({ status: "interrupted" })
          .where(eq(turns.id, Number(run.turnId))),
      NOT_GIVEN,
    ],
    [
      "the account was connected anew",
      () => {
        connected = { connection: { state: "active", generation: 2 } };
      },
      NOT_GIVEN,
    ],
    [
      "the account has to sign in again",
      () => {
        connected = { connection: { state: "needs_reauth", generation: 1 } };
      },
      "workspace_account_needs_reauth",
    ],
    [
      "the server is off",
      () => {
        connected = { available: false };
      },
      "workspace_server_unavailable",
    ],
    [
      "who gave it may not answer any more",
      async () => {
        await db
          .delete(memberTeamMembers)
          .where(eq(memberTeamMembers.userId, idOf(member)));
        await db
          .delete(memberships)
          .where(eq(memberships.userId, idOf(member)));
      },
      NOT_GIVEN,
    ],
  ])(
    "[보안] is not given again to its exchange once %s",
    async (_name, change, refused) => {
      const run = await started();
      const exchangeId = randomUUID();
      expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
      expect(await sent(run, { exchangeId })).toBe("sent");
      await change(run);
      expect(await sent(run, { exchangeId })).toBe(refused);
    },
  );

  test("goes with no other call, state, question or choice", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    for (const other of [
      { args: { fileId: "f2" } },
      { state: "state-2" },
      { state: null },
      { key: "confirm-2" },
      { field: "another_field" },
      { choice: "ALLOW_RESOURCE_ALWAYS" },
    ]) {
      expect([other, await sent(run, other)]).toEqual([other, NOT_GIVEN]);
    }
    expect(await sent(run)).toBe("sent");
  });

  test("goes with no other session's call", async () => {
    const run = await started();
    const other = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    expect(await sent(other)).toBe(NOT_GIVEN);
    expect(await sent(run)).toBe("sent");
  });

  test("goes out on no other account than the one asked about", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    connected = { connection: { state: "active", generation: 2 } };
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test.each([
    ["Google's to another", GOOGLE_DRIVE_MCP.url, ELSEWHERE],
    ["another to Google's", ELSEWHERE, GOOGLE_DRIVE_MCP.url],
  ])(
    "no longer goes once the server's address went from %s",
    async (_name, asked, now) => {
      const run = await started();
      connected = { url: asked };
      expect(await answer(run, await ask(run), "ALLOW_ONCE", admin)).toBe("ok");
      connected = { url: now };
      expect(await sent(run)).toBe(NOT_GIVEN);
      connected = { url: asked };
      expect(await sent(run)).toBe("sent");
    },
  );

  test("no longer goes once who gave it may not answer any more", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    await db
      .delete(memberTeamMembers)
      .where(eq(memberTeamMembers.userId, idOf(member)));
    await db.delete(memberships).where(eq(memberships.userId, idOf(member)));
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test("a denied one goes out with nothing", async () => {
    const run = await started();
    const asked = await ask(run);
    expect(
      await answerAs(db, member, run.sessionId, {
        kind: "permission",
        request_id: asked,
        decision: "deny",
      }),
    ).toBe("ok");
    expect(await sent(run)).toBe(NOT_GIVEN);
    expect(await sent(run, { choice: "DENY_ONCE" })).toBe(NOT_GIVEN);
  });

  test("goes with no call once its turn is over", async () => {
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE")).toBe("ok");
    await db
      .update(turns)
      .set({ status: "interrupted" })
      .where(eq(turns.id, Number(run.turnId)));
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test("one the run never took goes out with nothing", async () => {
    const run = await started();
    const asked = await ask(run);
    expect(await answer(run, asked, "ALLOW_ONCE")).toBe("ok");
    await db
      .update(pendingRequests)
      .set({ settledAt: new Date(), settledOutcome: "lost" })
      .where(eq(pendingRequests.requestId, asked));
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test("covers a file's content by its digest, not by the path the card shows", async () => {
    const run = await started();
    const content = Buffer.from("a report").toString("base64");
    const asked = await ask(run, {
      input: { title: "a.txt", base64Content: "workspace-file:a.txt" },
      confirm: {
        contents: [{ at: "/base64Content", sha256: sha256Hex(content) }],
      },
    });
    expect(await answer(run, asked, "ALLOW_ONCE")).toBe("ok");
    const args = { title: "a.txt", base64Content: content };
    expect(
      await sent(run, { args: { ...args, base64Content: "b3RoZXI=" } }),
    ).toBe(NOT_GIVEN);
    expect(await sent(run, { args })).toBe("sent");
  });
});

test("one nobody answered in time ends neither the turn nor the requests beside it", async () => {
  const run = await started();
  const late = await ask(run);
  const beside = `req_${randomUUID()}`;
  await gateway.registerPending(run.worker.principal, {
    ...run.worker.scope,
    turn_id: run.turnId,
    request_id: beside,
    input_hash: sha256Hex(beside),
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
  });
  await db.update(pendingRequests).set({
    createdAt: sql`now() - interval '1 hour'`,
  });
  await db
    .update(pendingRequests)
    .set({ expiresAt: sql`now() - interval '1 second'` })
    .where(eq(pendingRequests.requestId, late));
  expect(await answer(run, late, "ALLOW_ONCE")).not.toBe("ok");
  expect(await sent(run)).toBe(NOT_GIVEN);
  expect(await answer(run, beside, undefined)).toBe("ok");
});

describe("the choice", () => {
  test("an allow names one, and one the server gave that allows", async () => {
    const run = await started();
    const asked = await ask(run);
    for (const choice of [undefined, "ALLOW_EVERYTHING", "DENY_ONCE"]) {
      expect([choice, await answer(run, asked, choice, admin)]).toEqual([
        choice,
        "BAD_REQUEST:undefined",
      ]);
    }
    expect(await answer(run, asked, "ALLOW_ONCE")).toBe("ok");
  });

  test("a lasting one on the workspace's account is an owner's alone, on the web and in Slack; the one call stays the requester's", async () => {
    const run = await started();
    const asked = await ask(run);
    const lasting = "ALLOW_RESOURCE_ALWAYS";
    expect(await answer(run, asked, lasting)).toBe("FORBIDDEN:lasting_choice");
    expect(
      await answer(
        run,
        asked,
        lasting,
        await onSlack(db, world, member, "member"),
      ),
    ).toBe("FORBIDDEN:lasting_choice");
    expect(await answer(run, asked, lasting, admin)).toBe("ok");
    expect(await sent(run)).toBe(NOT_GIVEN);
    expect(await sent(run, { choice: lasting })).toBe("sent");
    expect(
      await createPostgresPendingRequests(db).listSettled(
        world.workspaceId,
        run.sessionId,
      ),
    ).toMatchObject([{ outcome: "allowed", choice: lasting }]);
  });

  test.each([
    ["at another address than Google's", ELSEWHERE, FIELD],
    ["of another question than Google's", GOOGLE_DRIVE_MCP.url, "decision"],
  ])(
    "one %s is an owner's alone, whatever its words say",
    async (_name, url, field) => {
      connected = { url };
      const run = await started();
      const asked = await ask(run, { confirm: { field } });
      const listed = await createPostgresPendingRequests(db).listOpen(
        world.workspaceId,
        run.sessionId,
      );
      expect(kindsIn(listed)).toEqual(["lasting", "lasting", "lasting"]);
      expect(JSON.stringify(listed)).not.toContain("lasting_days");
      for (const { value } of OPTIONS) {
        expect([value, await answer(run, asked, value)]).toEqual([
          value,
          "FORBIDDEN:lasting_choice",
        ]);
      }
      expect(await answer(run, asked, "ALLOW_ONCE", admin)).toBe("ok");
      expect(await sent(run, { field })).toBe("sent");
    },
  );

  test("one at another address goes out with nothing once who gave it is no owner", async () => {
    connected = { url: ELSEWHERE };
    const run = await started();
    expect(await answer(run, await ask(run), "ALLOW_ONCE", admin)).toBe("ok");
    // A workspace keeps one.
    await toldPerson(db, world, "member", "owner");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, idOf(admin)));
    expect(await sent(run)).toBe(NOT_GIVEN);
  });

  test("the worker cannot say whose server it is", async () => {
    connected = { url: ELSEWHERE };
    const run = await started();
    const confirm = { google: true } as Partial<McpConfirmRequest>;
    const asked = await ask(run, { confirm }).catch(refusalOf);
    expect(await answer(run, asked, "ALLOW_ONCE")).not.toBe("ok");
  });

  test("a lasting one given by an owner who is one no more goes out with nothing", async () => {
    const run = await started();
    const lasting = "ALLOW_RESOURCE_ALWAYS";
    expect(await answer(run, await ask(run), lasting, admin)).toBe("ok");
    // A workspace keeps one.
    await toldPerson(db, world, "member", "owner");
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, idOf(admin)));
    expect(await sent(run, { choice: lasting })).toBe(NOT_GIVEN);
  });

  test("the list says who the call's account belongs to, and of each option what it does", async () => {
    const run = await started();
    await ask(run);
    const open = await createPostgresPendingRequests(db).listOpen(
      world.workspaceId,
      run.sessionId,
    );
    expect(JSON.stringify(open)).not.toContain("call_sha256");
    expect(JSON.stringify(open)).toContain('"account":{"owner":"workspace"}');
    expect(kindsIn(open)).toEqual(["once", "refusal", "lasting"]);
    expect(JSON.stringify(open)).toContain('"lasting_days":90');
  });
});

test.each(["workspace", "agent", "user"] as const)(
  "the list names who connected the %s's account the call goes by, and what its server says to it",
  async (owner) => {
    const agentId = randomUUID();
    const { serverId } = STATE_OF_SERVER;
    connected = {
      agentId,
      place: { kind: "personal", insideAgent: true },
      ...(owner === "agent"
        ? {
            agentConnection: {
              state: "active",
              generation: 1,
              authKind: "oauth",
              tools: [],
              toolBlocks: {},
            },
          }
        : {}),
      ...(owner === "user"
        ? {
            personConnection: {
              userId: idOf(member) as UserId,
              generation: 1,
              authKind: "oauth",
              tools: [],
              toolBlocks: {},
            },
          }
        : {}),
    };
    await db.insert(workspaceMcpServers).values({
      id: serverId,
      workspaceId: world.workspaceId,
      name: SERVER,
      url: GOOGLE_DRIVE_MCP.url,
      authKind: "bearer",
      acceptedAuthKinds: ["bearer"],
      tools: [{ name: TOOL, description: "For the workspace." }],
    });
    for (const [subject, connector] of [
      ["workspace", admin],
      [`agent:${agentId}`, admin],
      [`user:${idOf(member)}`, member],
    ] as const) {
      const [whose] = subject.split(":");
      await db.insert(workspaceMcpConnections).values({
        serverId,
        subject,
        authKind: subject === "workspace" ? null : "bearer",
        state: "active",
        generation: 1,
        connectedByUserId: idOf(connector),
        connectedAt: new Date(),
        toolList: {
          tools: [
            { name: TOOL, description: `For the ${whose}.`, readOnly: false },
          ],
          off: {},
          skipped: 0,
          unlistable: null,
          incomplete: null,
          generation: 1,
          readAt: new Date().toISOString(),
        },
      });
    }
    for (const [caller, displayName] of [
      [admin, "Admin"],
      [member, "Member"],
    ] as const) {
      await db
        .update(users)
        .set({ displayName })
        .where(eq(users.id, idOf(caller)));
    }

    const run = await started();
    await ask(run);
    expect(
      await createPostgresPendingRequests(db).listOpen(
        world.workspaceId,
        run.sessionId,
      ),
    ).toMatchObject([
      {
        connected_tool: {
          does: `For the ${owner}.`,
          account: { owner, name: owner === "user" ? "Member" : "Admin" },
        },
      },
    ]);
  },
);

describe("a confirmation nobody is asked about", () => {
  test.each<[string, Parameters<typeof ask>[1]]>([
    ["of another server than the tool's", { tool: "mcp__docs__trash_file" }],
    [
      "of a server the session does not have",
      { tool: "mcp__docs__trash_file", confirm: { server: "docs" } },
    ],
    [
      "of a call whose card would hide a secret in it",
      { input: { ...ARGS, note: REDACTED } },
    ],
    [
      "of a call whose card could not show all of its text",
      { input: { ...ARGS, note: REPLACEMENT } },
    ],
    [
      "of a call with a content named for an argument that is no file",
      { confirm: { contents: [{ at: "/fileId", sha256: sha256Hex("f2") }] } },
    ],
    [
      "of a call with a content named for an argument it does not have",
      { confirm: { contents: [{ at: "/other", sha256: sha256Hex("f2") }] } },
    ],
  ])("%s", async (_name, over) => {
    const run = await started();
    expect(await ask(run, over).catch(refusalOf)).toBe("NO_APPROVER");
    expect(await db.select().from(pendingRequests)).toEqual([]);
  });

  test("in a routine's turn, which goes on", async () => {
    const run = await started();
    await db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: randomUUID() })
      .where(eq(turns.id, Number(run.turnId)));
    expect(await ask(run).catch(refusalOf)).toBe("NO_APPROVER");
    const [turn] = await db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.id, Number(run.turnId)));
    expect(turn?.status).toBe("running");
  });
});
