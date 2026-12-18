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
  CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
} from "@werft-ai/contracts/repository-reads";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { tallyRepositoryRead } from "../conversations/turn-repository-reads.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { readPlatformMetrics } from "./metrics-reader.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.query("DELETE FROM conversation_repository_read_tallies");
});

const read = async () =>
  (
    await readPlatformMetrics(db, {
      budget: null,
      buckets: [1],
      storageLimitBytes: null,
    })
  ).repositoryReads;

describe("repository read tallies", () => {
  test("each read adds one to its tool and outcome, whichever agent's; the metrics read every pair", async () => {
    expect(await read()).toEqual([]);
    await tallyRepositoryRead(db, "read_repository_file", "read");
    await tallyRepositoryRead(db, "read_repository_file", "read");
    await tallyRepositoryRead(db, "read_repository_file", "private_repository");
    await tallyRepositoryRead(db, "list_repositories", "read");
    expect(await read()).toEqual([
      { tool: "list_repositories", outcome: "read", count: 1 },
      { tool: "read_repository_file", outcome: "private_repository", count: 1 },
      { tool: "read_repository_file", outcome: "read", count: 2 },
    ]);
  });

  // The migration's lists are written out; a reason or a tool the contract
  // gains needs a migration that lets the table hold it.
  test("the table's tool and outcome lists are the contract's, read, every refusal reason and every tool", async () => {
    const listed = async (constraint: string) => {
      const [row] = (
        await client.query<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
           WHERE conname = $1`,
          [constraint],
        )
      ).rows;
      return [...(row?.definition ?? "").matchAll(/'([a-z_]+)'/g)]
        .map((match) => match[1])
        .sort();
    };
    expect(
      await listed("conversation_repository_read_tallies_outcome_check"),
    ).toEqual(["read", ...CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES].sort());
    expect(
      await listed("conversation_repository_read_tallies_tool_check"),
    ).toEqual([...CONVERSATION_REPOSITORY_READ_TOOL_VALUES].sort());
  });

  test("an outcome or tool outside the contract is refused", async () => {
    const refused = (tool: string, outcome: string) =>
      client
        .query(
          "INSERT INTO conversation_repository_read_tallies (tool, outcome, count) VALUES ($1, $2, 1)",
          [tool, outcome],
        )
        .then(
          () => null,
          (error: { code?: string; constraint?: string }) => ({
            code: error.code,
            constraint: error.constraint,
          }),
        );
    expect({
      outcome: await refused("read_repository_file", "agent_1"),
      tool: await refused("read_issue", "read"),
    }).toEqual({
      outcome: {
        code: "23514",
        constraint: "conversation_repository_read_tallies_outcome_check",
      },
      tool: {
        code: "23514",
        constraint: "conversation_repository_read_tallies_tool_check",
      },
    });
    expect(await read()).toEqual([]);
  });
});
