import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { reportModeChoiceSchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { moveSummaryLinks, reportsTurns } from "./link-posting.ts";

let client: PGlite;
let db: Database;
const bindingId = randomUUID();

/** Links that name no way to report, as before a link could. */
async function links(
  visibility: "full" | "summary",
  count = 1,
  binding = bindingId,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO session_links (id, workspace_id, owner_id, installation_id,
       surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts,
       agent_id, release_id, visibility)
     SELECT gen_random_uuid(), gen_random_uuid(), 'owner', gen_random_uuid(),
       $1, 'T1:C1:' || n, 'C1', n::text, n::text, gen_random_uuid(), 'r1', $2
     FROM generate_series(1, $3::int) n RETURNING id`,
    [binding, visibility, count],
  );
  return rows[0]?.id ?? "";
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

test("the start pass moves a summary link to none, off, off, and a full one stays", async () => {
  const full = await links("full");
  const summary = await links("summary");
  await bindingReports("per_step");
  const unmoved = {
    report_mode: null,
    mirror_instructions: true,
    post_prompts: true,
  };
  // Before the pass an unmoved summary link already reads as silent: the
  // outbox's gates hold that, since the pass may run late or fail.
  expect(await posting(summary)).toEqual({ ...unmoved, reports_turns: false });
  expect(await moveSummaryLinks(db)).toBe(1);
  expect(await moveSummaryLinks(db)).toBe(0);
  expect(await posting(full)).toEqual({ ...unmoved, reports_turns: true });
  expect(await posting(summary)).toEqual({
    report_mode: "none",
    mirror_instructions: false,
    post_prompts: false,
    reports_turns: false,
  });
});

test("the pass moves links past one batch, and none is left", async () => {
  await links("summary", 501);
  expect(await moveSummaryLinks(db)).toBe(501);
  expect(await moveSummaryLinks(db)).toBe(0);
});

test("a link without a report mode takes its binding's; one with a mode keeps its own", async () => {
  const id = await links("full");
  await bindingReports("progress");
  expect(await posting(id)).toMatchObject({ reports_turns: true });
  await client.query("UPDATE session_links SET report_mode = 'none'");
  expect(await posting(id)).toMatchObject({ reports_turns: false });
});

test("a link whose binding is not found still reports: only none silences", async () => {
  const id = await links("full", 1, randomUUID());
  expect(await posting(id)).toMatchObject({ reports_turns: true });
});

test("none stays readable on links but no binding or writer may pick it", async () => {
  await links("full");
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
