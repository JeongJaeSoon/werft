import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  listAgentBudgetsQuerySchema,
  listSessionsQuerySchema,
  listUsableAgentsQuerySchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { conversationViewerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ListRows,
  listRows,
  listServices,
  REQUEST_SORTS,
  webCaller,
} from "../testing/list-rows.ts";

// How many statements each list sends for one row and for fifty: the same.

const MANY = 50;
let client: PGlite;
let db: Database;
let sent: string[] = [];
let one: ListRows;
let many: ListRows;
let viewers: string[];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, {
    schema,
    logger: { logQuery: (query) => sent.push(query) },
  }) as unknown as Database;
  one = await listRows(db, 1);
  many = await listRows(db, MANY);
  await one.members([one.owner]);
  viewers = [many.owner];
  while (viewers.length < 10) viewers.push(await many.person("member"));
  await many.members(viewers);
  // All of a session's requests, on top of the one each session has.
  for (let turn = 2; turn <= MANY; turn += 1) {
    await many.ask(many.channels[0] as (typeof many.channels)[number], turn);
  }
}, 120_000);

afterAll(async () => {
  await client?.close();
});

type Services = ReturnType<typeof listServices>;

/** The statements `read` sends of each world, and the rows it answers. */
async function counted(
  read: (services: Services, world: ListRows) => Promise<number>,
) {
  const counts = [];
  for (const world of [one, many]) {
    const services = listServices(db);
    sent = [];
    const rows = await read(services, world);
    counts.push({ rows, statements: sent.length });
  }
  return counts as [Count, Count];
}
type Count = { rows: number; statements: number };

function expectSame([few, lots]: [Count, Count], rows = MANY) {
  expect([few.rows, lots.rows]).toEqual([1, rows]);
  expect(lots.statements).toBe(few.statements);
}

const ownerOf = (world: ListRows) => webCaller(world.workspaceId, world.owner);

test("the sessions list, with the private channels and their names", async () => {
  expectSame(
    await counted(async ({ sessions }, world) => {
      const { items } = await sessions.listSessions(
        ownerOf(world),
        listSessionsQuerySchema.parse({ limit: 100 }),
      );
      return items.filter(({ slack_channel }) => slack_channel?.name).length;
    }),
  );
});

test("the conversations a viewer sees", async () => {
  expectSame(
    await counted(async ({ authorization }, world) => {
      const viewer = await conversationViewerFor(
        authorization,
        ownerOf(world),
        world.agents.map(({ agentId }) => agentId),
      );
      expect(viewer.agentIds).toHaveLength(world.agents.length);
      return viewer.presentIn.length;
    }),
  );
});

test.each(REQUEST_SORTS)(
  "the requests waiting on a person: %s",
  async (sort) => {
    await one.asks(sort);
    await many.asks(sort);
    expectSame(
      await counted(async ({ pendingRequests }, world) => {
        const { items } = await pendingRequests.listAnswerable(ownerOf(world));
        return items.length;
      }),
      2 * MANY - 1,
    );
  },
);

test.each(REQUEST_SORTS)("the requests of one session: %s", async (sort) => {
  await one.asks(sort);
  await many.asks(sort);
  expectSame(
    await counted(async ({ pendingRequests }, world) => {
      const { items } = await pendingRequests.listPendingRequests(
        ownerOf(world),
        world.channels[0]?.sessionId as string,
      );
      return items.filter(({ answerable }) => answerable).length;
    }),
  );
});

test("one delivery of the console's changes, whoever has it open", async () => {
  const told = (people: (world: ListRows) => readonly string[]) =>
    counted(async ({ console: changes }, world) => {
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
    });
  const alone = await told((world) => [world.owner]);
  const ten = await told((world) => (world === one ? [one.owner] : viewers));
  expectSame(alone);
  expectSame(ten);
});

test("the agents' budgets", async () => {
  expectSame(
    await counted(async ({ budgets }, world) => {
      const { items } = await budgets.listAgentBudgets(
        ownerOf(world),
        listAgentBudgetsQuerySchema.parse({ limit: 100 }),
      );
      return items.length;
    }),
  );
});

test("the agents a person may use", async () => {
  expectSame(
    await counted(async ({ agents }, world) => {
      const { items } = await agents.listUsableAgents(
        ownerOf(world),
        listUsableAgentsQuerySchema.parse({}),
      );
      return items.length;
    }),
  );
});

test("an agent's routines, each in a channel of its own", async () => {
  expectSame(
    await counted(async ({ routines }, world) => {
      const { items } = await routines.list(
        ownerOf(world),
        world.agents[0]?.agentId as string,
      );
      return items.length;
    }),
  );
});
