import { expect, test } from "bun:test";
import * as schema from "@werft-ai/db";
import { type Database, projectToolCalls } from "@werft-ai/db";
import { sessionPinColumns } from "@werft-ai/db/testing/spec-pins";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eventNeutralizer, startNeutralFill } from "./neutral-fields.ts";

const quiet = { info: () => {}, warn: () => {} };

test("fills what was stored without the fields, then stops, and the tool call projection goes on without it", async () => {
  const client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const sessionId = crypto.randomUUID();
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: "owner-neutral",
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    ...sessionPinColumns(),
  });
  const stored = async (id: string, neutral: object | null) => {
    await db.insert(schema.events).values({
      sessionId,
      type: "tool_use",
      payload: {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id, name: "Bash", input: {} }],
        },
        parent_tool_use_id: null,
      },
      neutral,
      createdAt: new Date(Date.now() - 600_000),
    });
  };
  const lastEvent = async () => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT max(id) AS id FROM events",
    );
    return Number(rows[0]?.id);
  };
  const filledThrough = async () => {
    const { rows } = await client.query<{ through: string }>(
      "SELECT filled_through AS through FROM neutral_field_progress",
    );
    return Number(rows[0]?.through);
  };

  await stored("before", null);
  await client.query(
    "UPDATE neutral_field_progress SET filled_through = 0, history_through = (SELECT max(id) FROM events)",
  );
  let passes = 0;
  startNeutralFill(db, eventNeutralizer(quiet), quiet, async () => {
    passes += 1;
  });
  for (let i = 0; i < 100 && (await filledThrough()) <= 1_000; i++) {
    await Bun.sleep(20);
  }
  const { rows: bare } = await client.query(
    "SELECT id FROM events WHERE neutral IS NULL",
  );
  expect(bare).toEqual([]);

  // Stored as this release's api stores it, with no fill left to run.
  await stored("after", {
    tool_call: { id: "after", name: "Bash", input: {} },
  });
  const projected = await projectToolCalls(db, {
    batchSize: 100,
    budgetMs: 10_000,
  });
  expect(projected.appliedThrough).toBe(await lastEvent());
  expect(projected.heldByFillSeconds).toBeNull();
  const { rows: calls } = await client.query<{ tool_use_id: string }>(
    "SELECT tool_use_id FROM tool_calls ORDER BY use_event_id",
  );
  expect(calls.map((call) => call.tool_use_id)).toEqual(["before", "after"]);
  expect(passes).toBe(1);
  await client.close();
}, 60_000);
