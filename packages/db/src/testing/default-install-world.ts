// Test fixtures only: a workspace and its agents, for the default
// install scenes, written against any Database (PGlite or PostgreSQL).
import { createHash, randomUUID } from "node:crypto";
import { agentCardRequestSchema } from "@werft-ai/contracts";
import { createPostgresAgentStore } from "../agents/agents.ts";
import type { Database } from "../queries.ts";
import { workspaces } from "../schema.ts";
import { idOf, joinTeam, newTeam, person } from "./people.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export async function world(db: Database) {
  const ws = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
  const owner = await person(db, ws, "owner");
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
    managingTeam: { id: w.team },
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
