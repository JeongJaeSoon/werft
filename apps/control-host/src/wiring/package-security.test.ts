import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GITHUB_CEILING_DEFAULT } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  makeFixtureRelease,
  releaseAgent,
  sessionPinColumns,
} from "@werft-ai/db/testing/spec-pins";
import { type GitHubConfigRead, hashToken } from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "../api/app.ts";
import {
  asPerson,
  bearerFor,
  testKeyStore,
  withTestPeople,
} from "../api/test-support/bearer.ts";
import { recordingLogger } from "../testing/listener-refusal.ts";
import { allowingPolicy } from "../testing/releases.ts";
import {
  defaultBranchVersionsOfToken,
  wirePackageSecurity,
} from "./package-security.ts";

let client: PGlite;
let db: schema.Database;
let workspaceId: string;
const sessionId = crypto.randomUUID();
const token = randomBytes(24).toString("hex");
const DAY_MS = 24 * 60 * 60_000;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  const agentReleaseId = await makeFixtureRelease(db, {
    policyPins: {
      github: {
        repositories: ["web", "api", "other"],
        features: {
          workflows: false,
          actions: false,
          checks: false,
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

test("a stop waits for no answer about alerts, and has them asked for again at the next start", async () => {
  const opened = Promise.withResolvers<void>();
  const never = () => new Promise<never>(() => {});
  const wired = wirePackageSecurity({
    db,
    logger: recordingLogger().logger,
    minReleaseAgeDays: async () => 9,
    blocked: () => {},
    gate: {
      lockfileRead: never,
      pullRequestChecksRead: never,
      dependabotAlertsRead: () => {
        opened.resolve();
        return never();
      },
    },
  });
  const close = (name: string) =>
    wired.loops.find((loop) => loop.name === name)?.close();
  await close("package-advisories");
  const api = createApiApp({
    keyStore: testKeyStore,
    identity: withTestPeople(),
    registerRoutes: (router) =>
      wired.screenRoutes(router, allowingPolicy, {
        createSession: () => Promise.reject(new Error("starts none")),
      }),
  });
  const screen = await api.request(
    ...asPerson("/v1/workspace/package-security/updates", {
      headers: { Authorization: bearerFor(workspaceId) },
    }),
  );
  expect(screen.status).toBe(200);
  await opened.promise;
  await close("dependabot-alerts");
  const { rows } = await client.query<{ due: boolean }>(
    "SELECT tried_at = 'epoch' AS due FROM repository_dependabot_alerts",
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every(({ due }) => due)).toBe(true);
  await close("package-findings");
});

test("a package kept from a preparation is told of with it, and is no session's receipt", async () => {
  let blocks = 0;
  const wired = wirePackageSecurity({
    db,
    logger: recordingLogger().logger,
    minReleaseAgeDays: async () => 9,
    blocked: () => {
      blocks += 1;
    },
    gate: {
      lockfileRead: async () => null,
      pullRequestChecksRead: async () => null,
      dependabotAlertsRead: async () => null,
    },
  });
  const preparation = mint("environmentToken");
  await db.insert(tables.environmentBuilds).values({
    id: crypto.randomUUID(),
    workspaceId,
    repositoryId: "web",
    commitSha: "c1",
    plan: { commands: ["npm ci"], env: {}, tools: [], hash: "h" },
    baseHash: "base",
    image: "worker",
    operationId: "op",
    tokenHash: hashToken(preparation),
  });
  const proxy = randomBytes(24).toString("hex");
  const listener = wired.route(
    { token: proxy },
    async () => new Response(null, { status: 404 }),
  );
  const answer = await listener(
    new Request("http://api/package-holds", {
      method: "POST",
      headers: { authorization: `Bearer ${proxy}` },
      body: JSON.stringify({
        token: preparation,
        registry: "npm",
        package: "left-pad",
        version: "1.3.1",
        reason: "known_malware",
        advisory_id: "MAL-2027-1",
      }),
    }),
  );
  expect(answer.status).toBe(204);
  const [build] = await db.select().from(tables.environmentBuilds);
  expect(build?.blocked).toEqual([
    { name: "left-pad", version: "1.3.1", reason: "known_malware" },
  ]);
  expect(await db.select().from(tables.receipts)).toEqual([]);
  expect(blocks).toBe(0);
  await Promise.all(wired.loops.map((loop) => loop.close()));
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
