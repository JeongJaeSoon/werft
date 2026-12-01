import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// Found by name: its number moves as other migrations land first.
const GATE = (
  JSON.parse(
    readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string }[] }
).entries.find((entry) => entry.tag.endsWith("_extension_bundle_gate"))?.tag;

let client: PGlite;
let before: string;
const workspaceId = randomUUID();
const userId = randomUUID();
const bundle = {
  repositoryGate: randomUUID(),
  repositoryPerson: randomUUID(),
  repositoryWaiting: randomUUID(),
  pathGate: randomUUID(),
  upload: randomUUID(),
};
const attachment = {
  pinned: randomUUID(),
  follows: randomUUID(),
  forbidden: randomUUID(),
  pinnedToPerson: randomUUID(),
  pinnedPath: randomUUID(),
};

const insertBundle = (
  id: string,
  name: string,
  version: number,
  over: { git?: boolean; review?: string; reviewedBy?: string | null } = {},
) => {
  const git = over.git ?? true;
  const review = over.review ?? "approved";
  return client.query(
    `INSERT INTO extension_bundles (id, workspace_id, name, digest, label,
       source, size_bytes, manifest, review, registered_by, reviewed_by,
       reviewed_at, version, git)
     VALUES ($1, $2, $3, $4, $3, $5, 1, '{"slug": "x", "skills": []}', $6, $7,
       $8, $9, $10, $11)`,
    [
      id,
      workspaceId,
      name,
      randomUUID().replaceAll("-", "").padEnd(64, "0"),
      git ? "github" : "upload",
      review,
      git ? null : userId,
      over.reviewedBy ?? null,
      review === "pending" ? null : new Date(),
      version,
      git
        ? JSON.stringify({
            repositoryId: 1,
            path: `skills/${name}`,
            ref: "main",
          })
        : null,
    ],
  );
};

const insertSource = (name: string, repository: boolean) =>
  client.query(
    `INSERT INTO skill_git_sources (workspace_id, name, connection_id,
       installation_id, repository_id, repository, path, ref, sync_enabled,
       created_by, repository_source_id)
     VALUES ($1, $2, $3, 1, 1, 'acme/home', $4, 'main', $5, $6, $7)`,
    [
      workspaceId,
      name,
      randomUUID(),
      `skills/${name}`,
      !repository,
      userId,
      repository ? randomUUID() : null,
    ],
  );

const attach = (
  id: string,
  name: string,
  bundleId: string | null,
  mode = "optional",
) =>
  client.query(
    `INSERT INTO extension_attachments (id, workspace_id, scope, agent_id,
       name, bundle_id, mode, follows, created_by)
     VALUES ($1, $2, 'agent', $3, $4, $5, $6, $7, $8)`,
    [
      id,
      workspaceId,
      randomUUID(),
      name,
      bundleId,
      mode,
      bundleId === null,
      userId,
    ],
  );

beforeAll(async () => {
  if (GATE === undefined) throw new Error("no extension bundle gate migration");
  client = new PGlite();
  before = migrationsThrough(GATE, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspace, agent and repository rows named are not under test.
  await client.exec("SET session_replication_role = replica");
  await insertSource("pdf", true);
  await insertSource("deploy", false);
  await insertBundle(bundle.repositoryGate, "pdf", 1);
  await insertBundle(bundle.repositoryPerson, "pdf", 2, { reviewedBy: userId });
  await insertBundle(bundle.repositoryWaiting, "pdf", 3, { review: "pending" });
  await insertBundle(bundle.pathGate, "deploy", 1);
  await insertBundle(bundle.upload, "notes", 1, {
    git: false,
    reviewedBy: userId,
  });
  await attach(attachment.pinned, "pdf", bundle.repositoryGate);
  await attach(attachment.follows, "pdf", null);
  await attach(attachment.forbidden, "pdf", bundle.repositoryGate, "forbidden");
  await attach(attachment.pinnedToPerson, "pdf", bundle.repositoryPerson);
  await attach(attachment.pinnedPath, "deploy", bundle.pathGate);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("the extension bundle gate migration", () => {
  test("marks every GitHub version approved with no person behind it, a repository's or a path's, and nothing else", async () => {
    const rows = (
      await client.query<{ id: string; gate_auto_approved: boolean }>(
        "SELECT id, gate_auto_approved FROM extension_bundles",
      )
    ).rows;
    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.gate_auto_approved])),
    ).toEqual({
      [bundle.repositoryGate]: true,
      [bundle.repositoryPerson]: false,
      [bundle.repositoryWaiting]: false,
      [bundle.pathGate]: true,
      [bundle.upload]: false,
    });
  });

  test("marks only a repository skill's pin to such a version, never a follow, a forbidding or a path skill's pin", async () => {
    const rows = (
      await client.query<{ id: string; pinned_before_approval: boolean }>(
        "SELECT id, pinned_before_approval FROM extension_attachments",
      )
    ).rows;
    expect(
      Object.fromEntries(
        rows.map((row) => [row.id, row.pinned_before_approval]),
      ),
    ).toEqual({
      [attachment.pinned]: true,
      [attachment.follows]: false,
      [attachment.forbidden]: false,
      [attachment.pinnedToPerson]: false,
      [attachment.pinnedPath]: false,
    });
  });

  test("after it, a GitHub version approved with neither a person nor the mark is refused", async () => {
    await expect(
      client.query(
        "UPDATE extension_bundles SET review = 'approved', reviewed_at = now() WHERE id = $1",
        [bundle.repositoryWaiting],
      ),
    ).rejects.toThrow("extension_bundles_git_approval_check");
  });
});
