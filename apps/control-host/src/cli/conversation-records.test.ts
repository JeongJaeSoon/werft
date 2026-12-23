import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationIdSchema } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { bucketServer } from "../testing/bucket-server.ts";
import {
  CONVERSATION_RECORDS_EXIT,
  parseConversationRecordsCommand,
  runConversationRecords,
} from "./conversation-records.ts";

describe("conversation-records delete and the record of it", () => {
  const conversation = randomUUID();
  const workspace = randomUUID();
  let client: PGlite;
  let bucket: ReturnType<typeof bucketServer>;

  beforeEach(async () => {
    client = await migratedPGlite();
    bucket = bucketServer();
    const admin = randomUUID();
    const agent = randomUUID();
    await client.exec("SET session_replication_role = replica");
    for (const [text, values] of [
      [
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
        [workspace],
      ],
      [
        "INSERT INTO users (id, email, display_name) VALUES ($1, 'admin@example.com', 'a')",
        [admin],
      ],
      [
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
        [workspace, admin],
      ],
      [
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0TEAM', 'C0ONE')",
        [conversation, workspace, agent],
      ],
      [
        "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, 'T0TEAM', 'C0ONE', '1700000000.000100', 'mention', $3)",
        [workspace, agent, randomUUID()],
      ],
    ] as const) {
      await client.query(text, [...values]);
    }
    await client.exec("RESET session_replication_role");
  });
  afterEach(async () => {
    await bucket.stop();
    await client.close();
  });

  async function deletes(...more: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runConversationRecords(
      [
        "delete",
        "--conversation",
        conversation,
        "--by",
        "admin@example.com",
        ...more,
      ],
      {
        env: { ...bucket.environment, DATABASE_URL: "postgres://unused" },
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        openDatabase: async () => ({
          db: drizzle(client, { schema }) as unknown as schema.Database,
          close: async () => {},
        }),
      },
    );
    return { code, line: out.map((text) => JSON.parse(text)), err };
  }
  const engagements = async () =>
    (await client.query("SELECT 1 FROM conversation_engagements")).rows.length;

  test("is recorded in the bucket the API writes to", async () => {
    expect(await deletes()).toMatchObject({
      code: CONVERSATION_RECORDS_EXIT.ok,
      line: [{ outcome: "deleted", engagements: 1 }],
    });
    expect(await engagements()).toBe(0);
    expect(bucket.keys).toEqual([
      expect.stringMatching(/^deletions\/conversation\//),
    ]);
  });

  test.each([
    [
      "refuses its record",
      403,
      "deletion_record_not_written",
      "The object store refused a deletion record",
    ],
    [
      "may have stored its record",
      500,
      "deletion_record_unconfirmed",
      "It is not known whether the object store has a deletion record",
    ],
  ])(
    "is refused, with everything kept, when the bucket %s, and says so; a dry run is not",
    async (_, status, outcome, line) => {
      bucket.state.failing = status;
      expect(await deletes("--dry-run")).toMatchObject({
        code: CONVERSATION_RECORDS_EXIT.ok,
        line: [{ outcome: "dry_run" }],
        err: [],
      });
      expect(await deletes()).toEqual({
        code: CONVERSATION_RECORDS_EXIT.refused,
        line: [{ outcome }],
        err: [`conversation-records: ${line}`],
      });
      expect(await engagements()).toBe(1);
    },
  );
});

describe("conversation-records arguments", () => {
  test("delete is read with its conversation, its admin and an optional dry run", () => {
    const id = randomUUID();
    expect(
      parseConversationRecordsCommand([
        "delete",
        "--conversation",
        id.toUpperCase(),
        "--by",
        "Admin@Example.com",
      ]),
    ).toEqual({
      command: "delete",
      conversationId: conversationIdSchema.parse(id),
      by: "admin@example.com",
      dryRun: false,
    });
    expect(
      parseConversationRecordsCommand([
        "delete",
        "--conversation",
        id,
        "--by",
        "admin@example.com",
        "--dry-run",
      ]),
    ).toMatchObject({ dryRun: true });
  });

  test("anything else is a usage error", () => {
    const id = randomUUID();
    for (const argv of [
      [],
      ["purge", "--conversation", id, "--by", "admin@example.com"],
      ["delete"],
      ["delete", "--conversation", id],
      ["delete", "--by", "admin@example.com"],
      ["delete", "--conversation", "not-a-uuid", "--by", "admin@example.com"],
      ["delete", "--conversation", id, "--by", "not an address"],
      ["delete", "--conversation", id, "--by", "admin@example.com", "extra"],
      ["delete", "--conversation", id, "--by", "admin@example.com", "--all"],
      ["delete", "--conversation"],
    ]) {
      expect(() => parseConversationRecordsCommand(argv)).toThrow(UsageError);
    }
  });

  test("a usage error, and a missing DATABASE_URL, exit 2 with nothing on stdout and no database opened", async () => {
    const valid = [
      "delete",
      "--conversation",
      randomUUID(),
      "--by",
      "admin@example.com",
    ];
    for (const [argv, said] of [
      [["delete"], "Usage:"],
      [valid, "DATABASE_URL is required"],
    ] as const) {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runConversationRecords([...argv], {
        env: {},
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        openDatabase: () => {
          throw new Error("opened");
        },
      });
      expect(code).toBe(CONVERSATION_RECORDS_EXIT.usage);
      expect(out).toEqual([]);
      expect(err.join("\n")).toContain(said);
    }
  });

  test("an unexpected error exits 1 and says only its name", async () => {
    const err: string[] = [];
    const code = await runConversationRecords(
      ["delete", "--conversation", randomUUID(), "--by", "admin@example.com"],
      {
        env: { DATABASE_URL: "postgresql://db.example.invalid/werft" },
        out: () => {},
        err: (line) => err.push(line),
        openDatabase: () =>
          Promise.reject(new Error("connect to db.example.invalid refused")),
      },
    );
    expect(code).toBe(CONVERSATION_RECORDS_EXIT.unexpected);
    expect(err).toEqual(["conversation-records: unexpected error: Error"]);
  });
});
