import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  createPostgresAuditLogReader,
  createPostgresExtensionBundleStore,
  createPostgresSkillRepositoryStore,
  extensionBundles,
  memberships,
  receipts,
  users,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  createGitHubAppDirectory,
  createGitHubSkillReader,
} from "@werft-ai/forge-github";
import {
  callerFor,
  createAuthorizationPolicy,
  createExtensionBundleService,
  createSkillRepositoryService,
  createSkillService,
  type GitHubAppCredential,
  plainTextHostExtractor,
  type SecretFinding,
} from "@werft-ai/platform";
import { inProcessSkillGate } from "@werft-ai/platform/testing/skill-gate";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKey = keys.privateKey
  .export({ type: "pkcs1", format: "pem" })
  .toString();
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const APP_ID = 101;
const INSTALLATION = 77;

const skillMd = (name: string, body = "Body.") =>
  `---\nname: ${name}\ndescription: Use for ${name}\n---\n${body}\n`;

// Each check runs whole: a person's press or the platform's own, GitHub, the
// gate, the write, and the audit log that reads it.
describe("who a skill repository's check is from in the audit log", () => {
  let pool: Awaited<ReturnType<typeof migratedPGlite>>;
  let db: Database;
  let github: FakeGitHub;
  let service: ReturnType<typeof createSkillRepositoryService>;
  let skills: ReturnType<typeof createSkillService>;
  const connections: GitHubAppCredential[] = [];
  const found = { secrets: [] as SecretFinding[] };
  let clock = Date.now();
  let seq = 0;

  beforeAll(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema }) as unknown as Database;
    github = await startFakeGitHub({
      appId: APP_ID,
      publicKey,
      installationId: INSTALLATION,
      installedOn: ["acme/home"],
    });
    await github.createRepository("acme", "home", { "README.md": "x\n" });
    const directory = createGitHubAppDirectory({ retryAfterBaseMs: 1 });
    const store = createPostgresExtensionBundleStore(db);
    const objects = createMemoryCheckpointObjectStore();
    const gate = inProcessSkillGate(found);
    service = createSkillRepositoryService({
      authorization: createAuthorizationPolicy({}),
      store: createPostgresSkillRepositoryStore(db),
      readers: {
        installation: createGitHubSkillReader({ retryAfterBaseMs: 1 }),
        public: createGitHubSkillReader({
          retryAfterBaseMs: 1,
          publicOnly: true,
        }),
      },
      apps: async (workspaceId) =>
        connections.filter((one) => one.workspaceId === workspaceId),
      installations: (app) => directory.installations(app),
      installationFor: (app, repo) => directory.installationFor(app, repo),
      installation: (app, id) => directory.installation(app, id),
      bundles: createExtensionBundleService({
        store,
        objects,
        hosts: plainTextHostExtractor,
        gate,
      }),
      now: () => new Date(clock),
    });
    skills = createSkillService({
      authorization: createAuthorizationPolicy({}),
      store,
      objects,
      hosts: plainTextHostExtractor,
      gate,
      repositoryAccess: (workspaceId, name) =>
        service.readableForApproval(workspaceId, name),
    });
  }, 60_000);

  afterAll(async () => {
    await github.stop();
    await pool.close();
  }, 60_000);

  /** An owner's workspace following a repository of one skill, still off. */
  async function following() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    const connectionId = randomUUID();
    await pool.query(
      `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
       VALUES ($1, $2, 'author', $3, 's', 'n', 'https://github.com/apps/s', $4)`,
      [connectionId, workspaceId, APP_ID, github.origin],
    );
    connections.push({
      id: connectionId,
      workspaceId,
      appId: APP_ID,
      apiBase: github.origin,
      privateKey,
      updatedAt: new Date(),
    });
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `owner-${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "owner",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    const caller = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    );
    seq += 1;
    const name = `skills-${seq}`;
    await github.createRepository(
      "anthropics",
      name,
      { LICENSE: "Apache\n", "skills/pdf/SKILL.md": skillMd("pdf") },
      { private: false, ownerId: 4242, license: "Apache-2.0" },
    );
    const { repository, skills: listed } = await service.register(caller, {
      url: `https://github.com/anthropics/${name}`,
    });
    const id = repository.id;
    const skillId = listed[0]?.id ?? "";
    return {
      userId,
      name,
      check: () => service.checkNow(caller, id),
      follow: (ref: string) => service.setRef(caller, id, ref),
      turnOn: () => service.setSwitch(caller, id, skillId, true),
      /** The daily pass, a day after the last check. */
      async daily() {
        clock += 25 * 60 * 60 * 1000;
        expect(await service.daily()).toBeGreaterThan(0);
      },
      /** The check a push's webhook starts. */
      push: () =>
        service.check(workspaceId, id, { kind: "push", userId: null }),
      write: (body: string, as = "pdf") =>
        github.writeFiles("anthropics", name, "main", {
          "skills/pdf/SKILL.md": skillMd(as, body),
        }),
      async approve() {
        const [waiting] = await db
          .select({ id: extensionBundles.id })
          .from(extensionBundles)
          .where(
            and(
              eq(extensionBundles.workspaceId, workspaceId),
              eq(extensionBundles.review, "pending"),
            ),
          );
        await skills.review(caller, waiting?.id ?? "", {
          decision: "approved",
        });
      },
      /** The newest receipt of `action`: who it is from, as the log lists it. */
      async newest(action: string) {
        const { items } = await createPostgresAuditLogReader(db).page(
          workspaceId,
          { action },
          undefined,
          50,
        );
        const [row] = items;
        return row && { user: row.actor.user_id, automatic: row.automatic };
      },
      count: async (action: string) =>
        (
          await db
            .select({ id: receipts.id })
            .from(receipts)
            .where(
              and(
                eq(receipts.ownerId, workspaceId),
                eq(receipts.operation, action),
              ),
            )
        ).length,
    };
  }
  const WERFT = { user: null, automatic: true as const };

  test("a version is from who switched the skill on, pressed [check now] or changed the ref", async () => {
    const ws = await following();
    const theirs = { user: ws.userId, automatic: undefined };
    await ws.turnOn();
    expect(await ws.count("register_extension")).toBe(1);
    expect(await ws.newest("register_extension")).toEqual(theirs);

    await ws.write("Second.");
    await ws.check();
    expect(await ws.count("register_extension")).toBe(2);
    expect(await ws.newest("register_extension")).toEqual(theirs);

    const tip = (await github.refs("anthropics", ws.name))["refs/heads/main"];
    await github.writeFiles("anthropics", ws.name, "main", {
      "skills/pdf/SKILL.md": skillMd("pdf", "Third."),
    });
    const third = (await github.refs("anthropics", ws.name))["refs/heads/main"];
    expect(third).not.toBe(tip);
    await github.setRef("anthropics", ws.name, "refs/tags/v3", third ?? "");
    await ws.follow("v3");
    expect(await ws.count("register_extension")).toBe(3);
    expect(await ws.newest("register_extension")).toEqual(theirs);
  }, 60_000);

  test("a version the daily pass or a push brought is Werft's own", async () => {
    const ws = await following();
    await ws.turnOn();
    await ws.write("Second.");
    await ws.daily();
    expect(await ws.count("register_extension")).toBe(2);
    expect(await ws.newest("register_extension")).toEqual(WERFT);
    await ws.write("Third.");
    await ws.push();
    expect(await ws.count("register_extension")).toBe(3);
    expect(await ws.newest("register_extension")).toEqual(WERFT);
  }, 60_000);

  test.each([
    ["a person's check", "check"],
    ["a push", "push"],
  ] as const)(
    "an earlier version %s made current again is from whoever that was",
    async (_, by) => {
      const ws = await following();
      await ws.turnOn();
      await ws.approve();
      await ws.write("Second.");
      await ws.check();
      await ws.approve();
      expect(await ws.count("approve_extension")).toBe(2);
      await ws.write("Body.");
      await ws[by]();
      expect(await ws.count("approve_extension")).toBe(3);
      expect(await ws.newest("approve_extension")).toEqual(
        by === "check" ? { user: ws.userId, automatic: undefined } : WERFT,
      );
    },
    60_000,
  );

  test.each([
    ["a person's check", "check"],
    ["the daily pass", "daily"],
  ] as const)(
    "a skill %s switched off is from whoever that was",
    async (_, by) => {
      const ws = await following();
      // Switched on with no version: the scan found something.
      found.secrets = [{ rule: "pat", path: "skills/pdf/SKILL.md", line: 1 }];
      try {
        await ws.turnOn();
      } finally {
        found.secrets = [];
      }
      expect(await ws.count("set_skill_repository_switch")).toBe(1);
      await ws.write("Body.", "reader");
      await ws[by]();
      expect(await ws.count("set_skill_repository_switch")).toBe(2);
      expect(await ws.newest("set_skill_repository_switch")).toEqual(
        by === "check" ? { user: ws.userId, automatic: undefined } : WERFT,
      );
    },
    60_000,
  );
});
