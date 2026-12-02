import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// Found by name: their numbers move as other migrations land first.
const tagEndingIn = (suffix: string) =>
  (
    JSON.parse(
      readFileSync(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] }
  ).entries.find((entry) => entry.tag.endsWith(suffix))?.tag;
const GATE = tagEndingIn("_extension_bundle_gate");
// Its rows name repositories this file never writes, which the later rename
// of a repository skill to <source>:<name> needs: the file stops before it.
const SOURCE_NAMES = tagEndingIn("_skill_repository_source_names");

let client: PGlite;
let before: string;
let through: string;
const workspaceId = randomUUID();
const userId = randomUUID();
const bundle = {
  repositoryOlder: randomUUID(),
  repositoryCurrent: randomUUID(),
  repositoryWaiting: randomUUID(),
  repositoryPerson: randomUUID(),
  pathOlder: randomUUID(),
  pathCurrent: randomUUID(),
  upload: randomUUID(),
};
const attachment = {
  pinnedCurrent: randomUUID(),
  pinnedOlder: randomUUID(),
  pinnedWaiting: randomUUID(),
  follows: randomUUID(),
  forbidden: randomUUID(),
  pinnedToPerson: randomUUID(),
  pinnedPath: randomUUID(),
};

const insertBundle = (
  id: string,
  name: string,
  version: number,
  over: {
    git?: boolean;
    review?: string;
    reviewedBy?: string | null;
    current?: boolean;
  } = {},
) => {
  const git = over.git ?? true;
  const review = over.review ?? "approved";
  return client.query(
    `INSERT INTO extension_bundles (id, workspace_id, name, digest, label,
       source, size_bytes, manifest, review, registered_by, reviewed_by,
       reviewed_at, version, git, current)
     VALUES ($1, $2, $3, $4, $3, $5, 1, '{"slug": "x", "skills": []}', $6, $7,
       $8, $9, $10, $11, $12)`,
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
      over.current ?? false,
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
  if (SOURCE_NAMES === undefined) throw new Error("no source names migration");
  client = new PGlite();
  before = migrationsThrough(GATE, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspace, agent and repository rows named are not under test.
  await client.exec("SET session_replication_role = replica");
  await insertSource("pdf", true);
  await insertSource("slides", true);
  await insertSource("deploy", false);
  await insertBundle(bundle.repositoryOlder, "pdf", 1);
  await insertBundle(bundle.repositoryCurrent, "pdf", 2, { current: true });
  await insertBundle(bundle.repositoryWaiting, "pdf", 3, { review: "pending" });
  await insertBundle(bundle.repositoryPerson, "slides", 1, {
    reviewedBy: userId,
    current: true,
  });
  await insertBundle(bundle.pathOlder, "deploy", 1);
  await insertBundle(bundle.pathCurrent, "deploy", 2, { current: true });
  await insertBundle(bundle.upload, "notes", 1, {
    git: false,
    reviewedBy: userId,
    current: true,
  });
  await attach(attachment.pinnedCurrent, "pdf", bundle.repositoryCurrent);
  await attach(attachment.pinnedOlder, "pdf", bundle.repositoryOlder);
  await attach(attachment.pinnedWaiting, "pdf", bundle.repositoryWaiting);
  await attach(attachment.follows, "pdf", null);
  await attach(
    attachment.forbidden,
    "pdf",
    bundle.repositoryCurrent,
    "forbidden",
  );
  await attach(attachment.pinnedToPerson, "slides", bundle.repositoryPerson);
  await attach(attachment.pinnedPath, "deploy", bundle.pathOlder);
  through = migrationsThrough(SOURCE_NAMES, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

describe("the extension bundle gate migration", () => {
  test("marks a repository skill's current version, a person behind it or not, and every path skill's version approved with no person", async () => {
    const rows = (
      await client.query<{ id: string; gate_auto_approved: boolean }>(
        "SELECT id, gate_auto_approved FROM extension_bundles",
      )
    ).rows;
    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.gate_auto_approved])),
    ).toEqual({
      [bundle.repositoryOlder]: false,
      [bundle.repositoryCurrent]: true,
      [bundle.repositoryWaiting]: false,
      [bundle.repositoryPerson]: true,
      [bundle.pathOlder]: true,
      [bundle.pathCurrent]: true,
      [bundle.upload]: false,
    });
  });

  test("marks a repository skill's pin to any approved version, never a follow, a forbidding, a pin to one waiting or a path skill's pin", async () => {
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
      [attachment.pinnedCurrent]: true,
      [attachment.pinnedOlder]: true,
      [attachment.pinnedWaiting]: false,
      [attachment.follows]: false,
      [attachment.forbidden]: false,
      [attachment.pinnedToPerson]: true,
      [attachment.pinnedPath]: false,
    });
  });

  test("after it, a GitHub version becomes current only with a person or the mark behind it", async () => {
    const set = (id: string, to: string) =>
      client.query(`UPDATE extension_bundles SET ${to} WHERE id = $1`, [id]);
    // Approved with no one, as a host from before the release still writes:
    // kept, as long as it is not current.
    await set(
      bundle.repositoryWaiting,
      "review = 'approved', reviewed_at = now()",
    );
    await set(bundle.repositoryCurrent, "current = false");
    // An earlier version an old host goes back to, by a rejection or upstream.
    await expect(set(bundle.repositoryOlder, "current = true")).rejects.toThrow(
      "extension_bundles_git_approval_check",
    );
    await expect(
      set(bundle.repositoryWaiting, "current = true"),
    ).rejects.toThrow("extension_bundles_git_approval_check");
    await set(bundle.repositoryCurrent, "current = true");
    await set(bundle.pathCurrent, "current = false");
    await set(bundle.pathOlder, "current = true");
  });
});
