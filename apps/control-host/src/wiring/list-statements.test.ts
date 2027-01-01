import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  listAgentBudgetsQuerySchema,
  listSessionsQuerySchema,
  listUsableAgentsQuerySchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { type Caller, conversationViewerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ListRows,
  listRows,
  listServices,
  REQUEST_SORTS,
  webCaller,
} from "../testing/list-rows.ts";

// How many statements each list sends for one row and for fifty: the same,
// whoever asks.

const MANY = 50;
let client: PGlite;
let db: Database;
let sent: string[] = [];
let one: ListRows;
let many: ListRows;
let viewers: { one: string[]; many: string[] };

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, {
    schema,
    logger: { logQuery: (query) => sent.push(query) },
  }) as unknown as Database;
  one = await listRows(db, 1);
  many = await listRows(db, MANY);
  viewers = { one: [one.owner], many: [many.owner] };
  viewers.one.push(await one.person("member"));
  while (viewers.many.length < 10) {
    viewers.many.push(await many.person("member"));
  }
  await one.members(viewers.one);
  await many.members(viewers.many);
  // All of a session's requests, on top of the one each session has.
  for (let turn = 2; turn <= MANY; turn += 1) {
    await many.ask(many.channels[0] as (typeof many.channels)[number], turn);
  }
}, 120_000);

afterAll(async () => {
  await client?.close();
});

type Services = ReturnType<typeof listServices>;
type Read = (
  services: Services,
  world: ListRows,
  caller: Caller,
) => Promise<number>;

/** The statements `read` sends for one of the world's people, and its rows. */
async function counted(read: Read, world: ListRows, role: "owner" | "member") {
  const people = world === one ? viewers.one : viewers.many;
  const userId = people[role === "owner" ? 0 : 1] as string;
  const services = listServices(db);
  sent = [];
  const rows = await read(
    services,
    world,
    webCaller(world.workspaceId, userId, role),
  );
  return { rows, statements: sent.length };
}

async function expectSame(
  read: Read,
  rows = MANY,
  roles: readonly ("owner" | "member")[] = ["owner", "member"],
) {
  for (const role of roles) {
    const few = await counted(read, one, role);
    const lots = await counted(read, many, role);
    expect([few.rows, lots.rows]).toEqual([1, rows]);
    expect(lots.statements).toBe(few.statements);
  }
}

test("the sessions list, with the private channels and their names", () =>
  expectSame(async ({ sessions }, _world, caller) => {
    const { items } = await sessions.listSessions(
      caller,
      listSessionsQuerySchema.parse({ limit: 100 }),
    );
    return items.filter(({ slack_channel }) => slack_channel?.name).length;
  }));

test("the conversations a viewer sees", () =>
  expectSame(async ({ authorization }, world, caller) => {
    const viewer = await conversationViewerFor(
      authorization,
      caller,
      world.agents.map(({ agentId }) => agentId),
    );
    expect(viewer.agentIds).toHaveLength(world.agents.length);
    return viewer.presentIn.length;
  }));

describe.each(REQUEST_SORTS)("requests of a kind: %s", (sort) => {
  beforeAll(async () => {
    await one.asks(sort);
    await many.asks(sort);
  });

  test("those waiting on a person", () =>
    expectSame(
      async ({ pendingRequests }, _world, caller) => {
        const { items } = await pendingRequests.listAnswerable(caller);
        return items.length;
      },
      2 * MANY - 1,
    ));

  test("those of one session", () =>
    expectSame(async ({ pendingRequests }, world, caller) => {
      const { items } = await pendingRequests.listPendingRequests(
        caller,
        world.channels[0]?.sessionId as string,
      );
      return items.filter(({ answerable }) => answerable).length;
    }));
});

test("one delivery of the console's changes, however many have it open", async () => {
  const told =
    (people: (world: ListRows) => readonly string[]): Read =>
    async ({ console: changes }, world) => {
      const read = await changes.changesFor(
        world.workspaceId,
        world.channels.map(({ sessionId }) => sessionId),
        people(world).map((id) =>
          webCaller(
            world.workspaceId,
            id,
            id === world.owner ? "owner" : "member",
          ),
        ),
      );
      return Math.min(...read.map((items) => items.length));
    };
  await expectSame(
    told((world) => [world.owner]),
    MANY,
    ["owner"],
  );
  await expectSame(
    told((world) => (world === one ? [one.owner] : viewers.many)),
    MANY,
    ["owner"],
  );
});

test("the agents' budgets", () =>
  expectSame(
    async ({ budgets }, _world, caller) => {
      const { items } = await budgets.listAgentBudgets(
        caller,
        listAgentBudgetsQuerySchema.parse({ limit: 100 }),
      );
      return items.length;
    },
    MANY,
    ["owner"],
  ));

test("the agents a person may use", () =>
  expectSame(async ({ agents }, _world, caller) => {
    const { items } = await agents.listUsableAgents(
      caller,
      listUsableAgentsQuerySchema.parse({}),
    );
    return items.length;
  }));

test("an agent's routines, each in a channel of its own", () =>
  expectSame(async ({ routines }, world, caller) => {
    const { items } = await routines.list(
      caller,
      world.agents[0]?.agentId as string,
    );
    return items.length;
  }));
