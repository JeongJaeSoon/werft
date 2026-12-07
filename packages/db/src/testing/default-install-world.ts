// Test fixtures only: a workspace, its agents and skills, for the default
// install scenes, written against any Database (PGlite or PostgreSQL).
import { createHash, randomUUID } from "node:crypto";
import {
  agentCardRequestSchema,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import { createPostgresAgentStore } from "../agents/agents.ts";
import { createPostgresSkillDefaultInstallStore } from "../extensions/bundles/default-installs.ts";
import type { Database } from "../queries.ts";
import {
  extensionAttachments,
  extensionBundles,
  githubApps,
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
  workspaces,
} from "../schema.ts";
import { idOf, joinTeam, newTeam, person } from "./people.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export async function world(db: Database) {
  const ws = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
  const owner = await person(db, ws, "admin");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, await person(db, ws, "member"));
  return { ws, owner, team };
}
export type World = Awaited<ReturnType<typeof world>>;

export async function newAgent(db: Database, w: World): Promise<string> {
  const made = await createPostgresAgentStore(db).create({
    principal: w.owner,
    workspaceId: w.ws,
    slug: `a-${randomUUID().slice(0, 8)}`,
    name: "agent",
    managingTeam: { id: w.team, managerRoles: [...WORKSPACE_MANAGER_ROLES] },
    card: agentCardRequestSchema.parse({
      role: "analyst",
      instructions: "x",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
    }),
    contentSha256: sha256(randomUUID()),
    createdBy: idOf(w.owner),
  });
  if (made.outcome !== "created") throw new Error(made.outcome);
  return made.detail.agent.id;
}

/** A skill version; `current` ones are approved. */
export async function skill(
  db: Database,
  w: World,
  name: string,
  state: "current" | "pending" | "archived",
  over: { git?: Record<string, unknown> } = {},
) {
  const reviewed = state !== "pending";
  await db.insert(extensionBundles).values({
    id: randomUUID(),
    workspaceId: w.ws,
    name,
    digest: sha256(randomUUID()),
    label: name,
    source: over.git === undefined ? "upload" : "github",
    sizeBytes: 10,
    manifest: {},
    review: reviewed ? "approved" : "pending",
    registeredBy: idOf(w.owner),
    reviewedBy: reviewed ? idOf(w.owner) : null,
    reviewedAt: reviewed ? new Date() : null,
    version: 1,
    current: state === "current",
    archivedBy: state === "archived" ? idOf(w.owner) : null,
    archivedAt: state === "archived" ? new Date() : null,
    ...(over.git === undefined ? {} : { git: over.git }),
  });
}

const GITHUB_VERSION = {
  repository_id: 7,
  path: "skills/x",
  ref: "main",
  commit: "d".repeat(40),
  trigger: { kind: "register" },
};

/** A current version read from GitHub, with no source row behind it. */
export const githubSkillWithoutSource = (
  db: Database,
  w: World,
  name: string,
) => skill(db, w, name, "current", { git: GITHUB_VERSION });

/**
 * A current version of `<source>:<dir>`, a skill of a registered repository,
 * as the repository's switch and its removal leave it.
 */
export async function repositorySkill(
  db: Database,
  w: World,
  dir: string,
  state: "on" | "off" | "removed",
) {
  const name = `skills:${dir}`;
  const repositoryId = randomUUID();
  const connectionId = randomUUID();
  const userId = idOf(w.owner);
  await db.insert(githubApps).values({
    id: connectionId,
    workspaceId: w.ws,
    appId: 54,
    slug: "s",
    name: "n",
    htmlUrl: "https://github.com/apps/s",
    apiBase: "https://api.github.com",
    role: "author",
  });
  await db.insert(skillRepositories).values({
    id: repositoryId,
    workspaceId: w.ws,
    repositoryId: 7,
    repository: "anthropics/skills",
    sourceName: "skills",
    ref: "main",
    connectionId,
    installationId: 40,
    ownerId: 70,
    createdBy: userId,
    ...(state === "removed"
      ? { removedAt: new Date(), removedBy: userId }
      : {}),
  });
  await db.insert(skillRepositorySkills).values({
    id: randomUUID(),
    skillRepositoryId: repositoryId,
    path: `skills/${dir}`,
    name: dir,
    treeSha: "c".repeat(40),
    fileCount: 1,
    totalBytes: 10,
    hasScripts: false,
    enabled: state !== "off",
    ...(state === "off"
      ? {}
      : {
          enabledBy: userId,
          enabledAt: new Date(),
          enableGrantId: randomUUID(),
        }),
  });
  await db.insert(skillGitSources).values({
    workspaceId: w.ws,
    name,
    connectionId,
    installationId: 40,
    access: "public",
    repositoryId: 7,
    repository: "anthropics/skills",
    path: `skills/${dir}`,
    ref: "main",
    syncEnabled: false,
    repositorySourceId: repositoryId,
    createdBy: userId,
  });
  await skill(db, w, name, "current", {
    git: { ...GITHUB_VERSION, path: `skills/${dir}` },
  });
  return name;
}

/**
 * Turns the skill `prepare` made on as a default install, makes an agent, and
 * names what the agent started with: one fresh workspace per call, as a
 * workspace holds one registered repository of an id.
 */
export async function startedWith(
  db: Database,
  prepare: (w: World) => Promise<string>,
): Promise<string[]> {
  const w = await world(db);
  const name = await prepare(w);
  const saved = await createPostgresSkillDefaultInstallStore(db).set({
    workspaceId: w.ws,
    name,
    defaultInstall: true,
    principal: w.owner,
    managerRoles: WORKSPACE_MANAGER_ROLES,
  });
  if (saved.outcome !== "saved") throw new Error(saved.outcome);
  return (await skillsOf(db, await newAgent(db, w))).map((row) => row.name);
}

export const skillsOf = async (db: Database, agentId: string) =>
  (
    await db
      .select({
        name: extensionAttachments.name,
        follows: extensionAttachments.follows,
        mode: extensionAttachments.mode,
        bundleId: extensionAttachments.bundleId,
      })
      .from(extensionAttachments)
      .where(eq(extensionAttachments.agentId, agentId))
  ).sort((a, b) => a.name.localeCompare(b.name));
