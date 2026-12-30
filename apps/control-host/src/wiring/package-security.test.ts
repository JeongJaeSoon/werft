import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "@werft-ai/db/testing/spec-pins";
import { type GitHubConfigRead, hashToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { recordingLogger } from "../testing/listener-refusal.ts";
import { defaultBranchVersionsOfToken } from "./package-security.ts";

let client: PGlite;
let db: schema.Database;
let workspaceId: string;
const sessionId = crypto.randomUUID();
const token = randomBytes(24).toString("hex");
const DAY_MS = 24 * 60 * 60_000;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
  const agentReleaseId = await makeFixtureRelease(db, {
    policyPins: {
      github: {
        repositories: ["web", "api", "other"],
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review: false,
        },
        actions_allow: [],
      },
    },
  });
  ({ workspaceId } = await releaseAgent(db, agentReleaseId));
  await db.update(schema.agents).set({ githubEnabled: true });
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ["web", "api", "other"],
      github_app_repositories: "listed",
    },
  });
  for (const id of ["web", "api", "other"]) {
    await db.insert(schema.catalogRepositories).values({
      id,
      owner: "acme",
      name: id,
      url: `https://github.com/acme/${id}.git`,
      branch: "release",
      source: "seed",
    });
  }
  await db.insert(schema.sessions).values({
    id: sessionId,
    workspaceId,
    ownerId: workspaceId,
    agentReleaseId,
    repositoryId: "web",
    attachedRepositoryIds: ["api"],
    repoUrl: "https://github.com/acme/web.git",
    branch: "work",
    leaseEpoch: 1,
    executionGeneration: 1,
    ...sessionPinColumns(),
  });
  await db.insert(schema.attempts).values({
    id: "worker",
    sessionId,
    executionId: "exec",
    state: "running",
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 0,
    leaseExpiresAt: new Date(Date.now() + DAY_MS),
  });
  await db.insert(schema.workerCredentials).values({
    tokenHash: hashToken(token),
    attemptId: "worker",
    purpose: "packages",
    binding: "public",
    expiresAt: new Date(Date.now() + DAY_MS),
  });
});
afterEach(async () => {
  await client.close();
});

const REPOSITORY = { web: 11, api: 12 } as const;

/** GitHub with one lockfile a repository, changed in the wait by a person. */
function asked() {
  const opened: GitHubConfigRead[] = [];
  const days: number[] = [];
  const lockfile = (name: string) =>
    new TextEncoder().encode(
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          [`node_modules/of-${name}`]: {
            version: "1.0.0",
            resolved: `https://registry.npmjs.org/of-${name}/-/of-${name}-1.0.0.tgz`,
          },
        },
      }),
    );
  const read = () =>
    defaultBranchVersionsOfToken(
      {
        db,
        logger: recordingLogger().logger,
        minReleaseAgeDays: async () => 9,
        gate: {
          async lockfileRead(input) {
            opened.push(input);
            const name = input.repositoryId as keyof typeof REPOSITORY;
            return {
              getRepository: async () => ({
                id: REPOSITORY[name],
                defaultBranch: "main",
                private: true,
              }),
              getBranchHead: async (branch) => {
                expect(branch).toBe("main");
                return { commitSha: "head", treeSha: "tree" };
              },
              readBlob: async () => lockfile(name),
              history: {
                files: async (commit) => ({
                  files: [
                    { path: "package-lock.json", sha: commit, size: 100 },
                  ],
                  whole: true,
                }),
                async headBefore(_branch, before) {
                  days.push(before);
                  return { commitSha: "before" };
                },
                commitsBetween: async () => new Set(["head"]),
                commitsTouching: async () => [
                  { sha: "head", message: "Update", byPeople: true },
                ],
                pullRequestsOfCommit: async () => [],
                commitsOfPullRequest: async () => [],
                mergedByPerson: async () => false,
              },
            };
          },
        },
      },
      hashToken(token),
    );
  return { read, opened, days };
}

const names = (
  versions: Awaited<ReturnType<typeof defaultBranchVersionsOfToken>>,
) => versions?.map(({ name }) => name).sort();

test("[보안] the versions are those of the repositories the token's session is connected to, over the wait set now", async () => {
  const { read, opened, days } = asked();
  expect(names(await read())).toEqual(["of-api", "of-web"]);
  expect(opened.map(({ repositoryId }) => repositoryId).sort()).toEqual([
    "api",
    "web",
  ]);
  expect(opened.map((input) => input.workspaceId)).toEqual([
    workspaceId,
    workspaceId,
  ]);
  expect(days).toEqual([9, 9]);
});

test("[보안] a repository whose default branch an agent pushed to counts for nothing there, and the others still do", async () => {
  await db.insert(schema.agentPushedBranches).values({
    githubRepositoryId: REPOSITORY.web,
    branch: "main",
    pushedAt: new Date(),
  });
  expect(names(await asked().read())).toEqual(["of-api"]);
});

test("[보안] a token that ended asks GitHub nothing and gets no version", async () => {
  await db
    .update(schema.workerCredentials)
    .set({ revokedAt: new Date() })
    .where(eq(schema.workerCredentials.attemptId, "worker"));
  const { read, opened } = asked();
  expect(await read()).toEqual([]);
  expect(opened).toEqual([]);
});
