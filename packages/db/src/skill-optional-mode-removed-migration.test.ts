import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

describe("the migration that removes the optional skill mode", () => {
  const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_skill_optional_mode_removed"),
  )?.tag;
  if (tag === undefined) throw new Error("the migration is not in the journal");
  const sql = readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8");
  let client: PGlite;
  let before: string;
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const creator = randomUUID();

  const attach = (name: string, scope: "agent" | "workspace", mode: string) =>
    client.query(
      `INSERT INTO extension_attachments (id, workspace_id, scope, agent_id,
         name, bundle_id, mode, follows, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        randomUUID(),
        workspaceId,
        scope,
        scope === "agent" ? agentId : null,
        name,
        // A forbidding row names a version; the others follow the skill.
        mode === "forbidden" ? randomUUID() : null,
        mode,
        mode !== "forbidden",
        creator,
      ],
    );

  beforeAll(async () => {
    client = new PGlite();
    before = migrationsThrough(tag, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    // The workspace, agent and user rows named are not under test.
    await client.exec("SET session_replication_role = replica");
    await attach("deploy", "agent", "optional");
    await attach("lint", "agent", "required");
    await attach("notes", "agent", "forbidden");
    await attach("docs", "workspace", "optional");
    await attach("pdf", "workspace", "optional");
    await attach("review", "workspace", "required");
    await attach("secrets", "workspace", "forbidden");
  }, 120_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("an agent's optional skill becomes required, a workspace's is deleted and named in a notice, and the rest stay", async () => {
    const notices: string[] = [];
    await client.exec(sql, {
      onNotice: (notice) => notices.push(notice.message ?? ""),
    });
    // Postgres adds its own "verifying table" line for the new CHECK.
    expect(
      notices.filter((line) => line.includes("skill attachments")),
    ).toEqual([
      expect.stringContaining(
        "1 agent skill attachments moved from optional to required",
      ),
      expect.stringContaining(
        `workspace optional skill attachments removed (workspace name): ${workspaceId} docs, ${workspaceId} pdf`,
      ),
    ]);
    const rows = await client.query<{
      scope: string;
      name: string;
      mode: string;
    }>(
      "SELECT scope, name, mode FROM extension_attachments ORDER BY scope, name",
    );
    expect(rows.rows).toEqual([
      { scope: "agent", name: "deploy", mode: "required" },
      { scope: "agent", name: "lint", mode: "required" },
      { scope: "agent", name: "notes", mode: "forbidden" },
      { scope: "workspace", name: "review", mode: "required" },
      { scope: "workspace", name: "secrets", mode: "forbidden" },
    ]);
  });

  test("a host from before that writes optional fails on the CHECK", async () => {
    await expect(attach("later", "agent", "optional")).rejects.toThrow(
      /extension_attachments_mode_check/,
    );
  });
});
