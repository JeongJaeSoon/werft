import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

let client: PGlite;
let before: string;
let through: string;
const one = randomUUID();
const two = randomUUID();
const user = randomUUID();
const repositories = {
  first: randomUUID(),
  sameName: randomUUID(),
  dotted: randomUUID(),
  bothTaken: randomUUID(),
  idTaken: randomUUID(),
  elsewhere: randomUUID(),
};
const digest = () => randomUUID().replaceAll("-", "").repeat(2);

const insertRepository = (
  id: string,
  workspaceId: string,
  repositoryId: number,
  repository: string,
  createdAt: string,
) =>
  client.query(
    `INSERT INTO skill_repositories (id, workspace_id, repository_id, repository, ref,
       connection_id, installation_id, owner_id, created_by, created_at)
     VALUES ($1, $2, $3, $4, 'main', $5, 1, 1, $6, $7)`,
    [id, workspaceId, repositoryId, repository, randomUUID(), user, createdAt],
  );

const insertDirectory = (repositoryId: string, path: string) =>
  client.query(
    `INSERT INTO skill_repository_skills (id, skill_repository_id, path, name,
       tree_sha, file_count, total_bytes, has_scripts, passed_tree_sha)
     VALUES ($1, $2, $3, $4, 'c', 1, 1, false, 'passed')`,
    [randomUUID(), repositoryId, path, path.split("/").at(-1)],
  );

const insertSource = (
  workspaceId: string,
  name: string,
  repositorySourceId: string | null,
) =>
  client.query(
    `INSERT INTO skill_git_sources (workspace_id, name, connection_id, installation_id,
       access, repository_id, repository, path, ref, sync_enabled, repository_source_id, created_by)
     VALUES ($1, $2, $3, 1, 'public', 1, 'a/b', $4, 'main', false, $5, $6)`,
    [
      workspaceId,
      name,
      randomUUID(),
      `skills/${name}`,
      repositorySourceId,
      user,
    ],
  );

const insertBundle = (workspaceId: string, name: string, source: string) =>
  client.query(
    `INSERT INTO extension_bundles (id, workspace_id, name, digest, label, source,
       size_bytes, manifest, registered_by, git, version)
     VALUES ($1, $2, $3, $4, $3, $5, 1, '{}', $6, $7, 1)`,
    [
      randomUUID(),
      workspaceId,
      name,
      digest(),
      source,
      user,
      source === "github" ? "{}" : null,
    ],
  );

const insertAttachment = (workspaceId: string, name: string) =>
  client.query(
    `INSERT INTO extension_attachments (id, workspace_id, scope, name, mode, follows, created_by)
     VALUES ($1, $2, 'workspace', $3, 'optional', true, $4)`,
    [randomUUID(), workspaceId, name, user],
  );

const names = async (table: string) =>
  (
    await client.query<{ workspace_id: string; name: string }>(
      `SELECT workspace_id, name FROM ${table} ORDER BY workspace_id, name`,
    )
  ).rows
    .map((row) => [row.workspace_id === one ? "one" : "two", row.name])
    .sort();

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough("0421_skill_repository_source_names", {
    exclusive: true,
  });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The workspaces, people and connections the rows name are not under test.
  await client.exec("SET session_replication_role = replica");
  await insertRepository(
    repositories.first,
    one,
    1,
    "anthropics/skills",
    "2026-01-01",
  );
  await insertRepository(
    repositories.sameName,
    one,
    2,
    "acme/skills",
    "2026-01-02",
  );
  await insertRepository(
    repositories.dotted,
    one,
    3,
    "Acme/Skills_Repo.v2",
    "2026-01-03",
  );
  // A repository named as the fallback of a later one, then that one.
  await insertRepository(
    repositories.idTaken,
    one,
    5,
    `other/acme-skills-${repositories.bothTaken.slice(0, 8)}`,
    "2025-12-31",
  );
  // GitHub renamed a repository to a name two earlier ones hold both ways.
  await insertRepository(
    repositories.bothTaken,
    one,
    4,
    "acme/skills",
    "2026-01-04",
  );
  await insertRepository(
    repositories.elsewhere,
    two,
    1,
    "anthropics/skills",
    "2026-01-05",
  );
  await insertDirectory(repositories.first, "skills/pdf");
  await insertDirectory(repositories.first, "skills/docx");
  await insertSource(one, "pdf", repositories.first);
  await insertSource(one, "notes", null);
  await insertSource(two, "pdf", repositories.elsewhere);
  await insertBundle(one, "pdf", "github");
  await insertBundle(one, "notes", "github");
  await insertBundle(one, "mine", "upload");
  await insertBundle(two, "pdf", "github");
  await insertAttachment(one, "pdf");
  await insertAttachment(one, "mine");
  await insertAttachment(two, "pdf");
  // Through 0421 only: a later migration removes the path source here.
  through = migrationsThrough("0421_skill_repository_source_names");
  await migrate(drizzle(client), { migrationsFolder: through });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
  rmSync(through, { recursive: true, force: true });
});

describe("0421 skill repository source names", () => {
  test("each repository takes its name, then <owner>-<name>, earlier first; past both, its id's start and a count past one that holds it", async () => {
    const rows = (
      await client.query<{ id: string; source_name: string }>(
        "SELECT id, source_name FROM skill_repositories",
      )
    ).rows;
    const of = new Map(rows.map((row) => [row.id, row.source_name]));
    expect(of.get(repositories.first)).toBe("skills");
    expect(of.get(repositories.sameName)).toBe("acme-skills");
    expect(of.get(repositories.dotted)).toBe("skills-repo-v2");
    expect(of.get(repositories.idTaken)).toBe(
      `acme-skills-${repositories.bothTaken.slice(0, 8)}`,
    );
    expect(of.get(repositories.bothTaken)).toBe(
      `acme-skills-${repositories.bothTaken.slice(0, 8)}-1`,
    );
    expect(of.get(repositories.elsewhere)).toBe("skills");
  });

  test("a repository's skill is renamed <source>:<name> with its versions and attachments; the rest keep theirs", async () => {
    expect(await names("skill_git_sources")).toEqual(
      [
        ["one", "notes"],
        ["one", "skills:pdf"],
        ["two", "skills:pdf"],
      ].sort(),
    );
    expect(await names("extension_bundles")).toEqual(
      [
        ["one", "mine"],
        ["one", "notes"],
        ["one", "skills:pdf"],
        ["two", "skills:pdf"],
      ].sort(),
    );
    expect(await names("extension_attachments")).toEqual(
      [
        ["one", "mine"],
        ["one", "skills:pdf"],
        ["two", "skills:pdf"],
      ].sort(),
    );
  });

  test("a directory with a version is checked again under the new name; one without keeps its pass", async () => {
    const rows = (
      await client.query<{ path: string; passed_tree_sha: string | null }>(
        "SELECT path, passed_tree_sha FROM skill_repository_skills ORDER BY path",
      )
    ).rows;
    expect(rows).toEqual([
      { path: "skills/docx", passed_tree_sha: "passed" },
      { path: "skills/pdf", passed_tree_sha: null },
    ]);
  });

  test("the tables refuse a repository's source without one, another with one, and a source name twice", async () => {
    const refused = (run: Promise<unknown>) =>
      run.then(
        () => "",
        (error: unknown) => String((error as Error).message),
      );
    expect(
      await refused(insertSource(one, "bare", repositories.sameName)),
    ).toContain("skill_git_sources_repository_name_check");
    expect(await refused(insertSource(one, "acme-skills:pdf", null))).toContain(
      "skill_git_sources_repository_name_check",
    );
    expect(
      await refused(
        client.query(
          "UPDATE skill_repositories SET source_name = 'skills' WHERE id = $1",
          [repositories.sameName],
        ),
      ),
    ).toContain("skill_repositories_workspace_source_name_uniq");
    expect(
      await refused(
        client.query(
          "UPDATE skill_repositories SET source_name = 'Skills' WHERE id = $1",
          [repositories.sameName],
        ),
      ),
    ).toContain("skill_repositories_source_name_check");
  });
});
