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
const REMOVED = (
  JSON.parse(
    readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
  ) as { entries: { tag: string }[] }
).entries.find((entry) =>
  entry.tag.endsWith("_skill_path_sources_removed"),
)?.tag;

let client: PGlite;
let before: string;
const workspaceId = randomUUID();
const registrant = randomUUID();
const archiver = randomUUID();
const archivedEarlier = new Date("2026-11-01T00:00:00.000Z");
const bundle = {
  pathArchived: randomUUID(),
  pathOlder: randomUUID(),
  pathCurrent: randomUUID(),
  pathWaiting: randomUUID(),
  repository: randomUUID(),
  upload: randomUUID(),
};
const attachment = {
  pathPinned: randomUUID(),
  pathFollows: randomUUID(),
  pathForbidden: randomUUID(),
  repository: randomUUID(),
  upload: randomUUID(),
};

const insertBundle = (
  id: string,
  name: string,
  version: number,
  over: {
    git?: boolean;
    review?: string;
    current?: boolean;
    archived?: boolean;
  } = {},
) => {
  const git = over.git ?? true;
  const review = over.review ?? "approved";
  return client.query(
    `INSERT INTO extension_bundles (id, workspace_id, name, digest, label,
       source, size_bytes, manifest, review, registered_by, reviewed_by,
       reviewed_at, version, git, current, archived_at, archived_by)
     VALUES ($1, $2, $3, $4, $3, $5, 1, '{"slug": "x", "skills": []}', $6, $7,
       $8, $9, $10, $11, $12, $13, $14)`,
    [
      id,
      workspaceId,
      name,
      randomUUID().replaceAll("-", "").padEnd(64, "0"),
      git ? "github" : "upload",
      review,
      registrant,
      review === "pending" ? null : registrant,
      review === "pending" ? null : new Date(),
      version,
      git
        ? JSON.stringify({ repositoryId: 1, path: "skills/x", ref: "main" })
        : null,
      over.current ?? false,
      over.archived === true ? archivedEarlier : null,
      over.archived === true ? archiver : null,
    ],
  );
};

const insertSource = (name: string, repositorySourceId: string | null) =>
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
      repositorySourceId === null,
      registrant,
      repositorySourceId,
    ],
  );

const attach = (
  id: string,
  name: string,
  bundleId: string | null,
  over: { mode?: string; workspace?: boolean } = {},
) =>
  client.query(
    `INSERT INTO extension_attachments (id, workspace_id, scope, agent_id,
       name, bundle_id, mode, follows, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      workspaceId,
      over.workspace === true ? "workspace" : "agent",
      over.workspace === true ? null : randomUUID(),
      name,
      bundleId,
      over.mode ?? "optional",
      bundleId === null,
      registrant,
    ],
  );

beforeAll(async () => {
  if (REMOVED === undefined) throw new Error("no skill path sources migration");
  client = new PGlite();
  before = migrationsThrough(REMOVED, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspace, user, agent and repository rows named are not under test.
  await client.exec("SET session_replication_role = replica");
  await insertSource("deploy", null);
  await insertSource("skills:pdf", randomUUID());
  await insertBundle(bundle.pathArchived, "deploy", 1, { archived: true });
  await insertBundle(bundle.pathOlder, "deploy", 2);
  await insertBundle(bundle.pathCurrent, "deploy", 3, { current: true });
  await insertBundle(bundle.pathWaiting, "deploy", 4, { review: "pending" });
  await insertBundle(bundle.repository, "skills:pdf", 1, { current: true });
  await insertBundle(bundle.upload, "notes", 1, { git: false, current: true });
  await attach(attachment.pathPinned, "deploy", bundle.pathOlder);
  await attach(attachment.pathFollows, "deploy", null, {
    mode: "required",
    workspace: true,
  });
  await attach(attachment.pathForbidden, "deploy", bundle.pathCurrent, {
    mode: "forbidden",
  });
  await attach(attachment.repository, "skills:pdf", bundle.repository);
  await attach(attachment.upload, "notes", null, { workspace: true });
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("the migration that removes skills registered by GitHub path", () => {
  test("takes every attachment of a path skill's name, at each scope and mode, and leaves the others", async () => {
    const rows = (
      await client.query<{ id: string }>(
        "SELECT id FROM extension_attachments ORDER BY id",
      )
    ).rows;
    expect(rows.map((row) => row.id)).toEqual(
      [attachment.repository, attachment.upload].sort(),
    );
  });

  test("archives a path skill's versions with the source's registrant and keeps their rows; one archived before keeps its archive", async () => {
    const rows = (
      await client.query<{
        id: string;
        current: boolean;
        archived_at: Date | null;
        archived_by: string | null;
      }>("SELECT id, current, archived_at, archived_by FROM extension_bundles")
    ).rows;
    const of = (id: string) => rows.find((row) => row.id === id);
    expect(rows).toHaveLength(6);
    for (const id of [
      bundle.pathOlder,
      bundle.pathCurrent,
      bundle.pathWaiting,
    ]) {
      expect(of(id)?.current).toBe(false);
      expect(of(id)?.archived_at).not.toBeNull();
      expect(of(id)?.archived_by).toBe(registrant);
    }
    expect(of(bundle.pathArchived)?.archived_at?.toISOString()).toBe(
      archivedEarlier.toISOString(),
    );
    expect(of(bundle.pathArchived)?.archived_by).toBe(archiver);
    for (const id of [bundle.repository, bundle.upload]) {
      expect(of(id)?.current).toBe(true);
      expect(of(id)?.archived_at).toBeNull();
    }
  });

  test("deletes the path source rows and keeps a repository's", async () => {
    const rows = (
      await client.query<{ name: string }>(
        "SELECT name FROM skill_git_sources ORDER BY name",
      )
    ).rows;
    expect(rows.map((row) => row.name)).toEqual(["skills:pdf"]);
  });

  test("a host from before that registers a skill by path fails on NOT NULL: its insert names no repository source", async () => {
    await expect(
      client.query(
        `INSERT INTO skill_git_sources (workspace_id, name, connection_id,
           installation_id, access, repository_id, repository, path, ref,
           created_by)
         VALUES ($1, 'release-notes', $2, 1, 'installation', 1, 'acme/home',
           'skills/release-notes', 'main', $3)`,
        [workspaceId, randomUUID(), registrant],
      ),
    ).rejects.toThrow(/repository_source_id/);
  });
});
