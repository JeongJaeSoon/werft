import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { reportModeChoiceSchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { reportsTurns } from "./link-posting.ts";

let client: PGlite;
let db: Database;
const bindingId = randomUUID();

/** A link that names no way to report. */
async function link(binding = bindingId): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
       surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
       agent_id, release_id)
     VALUES ($1, gen_random_uuid(), 'owner', gen_random_uuid(),
       $2, 'T1:C1:1', 'C1', '1', '1', gen_random_uuid(), 'r1')`,
    [id, binding],
  );
  return id;
}

const posting = async (id: string) =>
  rowsOf(
    await db.execute(sql`
      SELECT report_mode, mirror_instructions, post_prompts,
             ${reportsTurns(sql.raw("l"))} AS reports_turns
      FROM session_links l WHERE l.id = ${id}
    `),
  )[0];

const bindingReports = (mode: string | null) =>
  client.query("UPDATE surface_bindings SET report_mode = $2 WHERE id = $1", [
    bindingId,
    mode,
  ]);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  // The rows a link names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, mode,
       ceiling_actions, ceiling_disclosure)
     VALUES ($1, gen_random_uuid(), gen_random_uuid(), 'web', 'on', '{}', 'full')`,
    [bindingId],
  );
});

beforeEach(async () => {
  await client.exec("DELETE FROM session_links");
  await bindingReports(null);
});

afterAll(() => client.close());

test("a link without a report mode takes its binding's; one with a mode keeps its own", async () => {
  const id = await link();
  await bindingReports("progress");
  expect(await posting(id)).toMatchObject({ reports_turns: true });
  await client.query("UPDATE session_links SET report_mode = 'none'");
  expect(await posting(id)).toMatchObject({ reports_turns: false });
});

test("a link whose binding is not found still reports: only none silences", async () => {
  const id = await link(randomUUID());
  expect(await posting(id)).toMatchObject({ reports_turns: true });
});

test("none stays readable on links but no binding or writer may pick it", async () => {
  await link();
  await expect(bindingReports("none")).rejects.toThrow(
    /surface_bindings_report_mode_check/,
  );
  await expect(
    client.query("UPDATE session_links SET report_mode = 'turns'"),
  ).rejects.toThrow(/session_links_report_mode_check/);
  expect(reportModeChoiceSchema.options).toEqual([
    "notify_only",
    "progress",
    "per_step",
  ]);
});
