// Test fixtures only: a worker on a person's session with the assistant, or
// with an agent, and the calls it makes to a connected server.
import { randomUUID } from "node:crypto";
import { createMcpConnections, type WorkerGateway } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import {
  createPostgresMcpConfirmStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import {
  agentMcpServerSettings,
  receipts,
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { dmTalkWorld } from "./dm-talk.ts";
import { dmWork } from "./dm-work.ts";
import { testWorkerGateway } from "./gateway.ts";
import { databasePolicy } from "./policy.ts";
import { claimLaunch } from "./sessions.ts";
import { testSessionCatalog } from "./spec-pins.ts";

/** A gateway that judges calls to connected and built-in servers. */
export const callGateway = (db: Database) => {
  const store = createPostgresWorkspaceMcpEgressStore(db);
  return testWorkerGateway(db, testSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
    workspaceMcp: {
      store,
      connections: createMcpConnections({
        facts: store,
        credentialFor: async () => ({ kind: "none" }),
        tools: async () => ({ refused: null, shared: false }),
      }),
      confirms: {
        store: createPostgresMcpConfirmStore(db),
        authorization: databasePolicy(db),
      },
    },
    werftMcp: {
      grantKey: async () => new Uint8Array(32),
      tools: ["get_status"],
    },
  });
};

/**
 * A worker on a person's session, with one connected server, `notes`: its
 * `look` is marked read-only and its `keep` is not.
 */
export async function workingOnNotes(
  db: Database,
  gateway: WorkerGateway,
  kind: "assistant" | "agent",
  {
    url = "https://notes.example.com/mcp",
    choices = {},
    agentAsks = [],
    workerAsks = true,
  }: {
    url?: string;
    /** The owners' words for its tools, and what the agent's managers ask about. */
    choices?: Record<string, "allow" | "ask" | "block">;
    agentAsks?: string[];
    /** A worker that says it knows of tools to ask about. */
    workerAsks?: boolean;
  } = {},
) {
  const world = await dmTalkWorld(db, { kind });
  const { workspaceId } = world;
  const serverId = randomUUID();
  const readAt = new Date();
  await db.insert(workspaceMcpServers).values({
    toolsReadAt: readAt,
    toolsHintsReadAt: readAt,
    id: serverId,
    workspaceId,
    name: "notes",
    url,
    authKind: "none",
    network: "public",
    tools: [
      { name: "look", description: null },
      { name: "keep", description: null },
    ],
    toolsReadOnly: ["look"],
    toolDefault: "allow_all",
    toolChoices: choices,
  });
  if (agentAsks.length > 0) {
    await db.insert(agentMcpServerSettings).values({
      agentId: world.agentId,
      workspaceId,
      serverId,
      blockedTools: agentAsks,
      askTools: agentAsks,
      blockedAt: new Date(),
    });
  }
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: "workspace",
    state: "active",
    connectedAt: new Date(),
  });
  const dm = await world.person({ linked: false });
  const { askedFor, effects } = dmWork(db, world);
  const { sessionId } = await askedFor(dm, "look into it");
  await db
    .update(sessions)
    .set({
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "notes",
            url,
            tools: ["mcp__notes__look", "mcp__notes__keep"],
          },
        ],
      },
    })
    .where(eq(sessions.id, sessionId));
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
    workspace_mcp: true,
    ...(workerAsks ? { workspace_mcp_asks: true as const } : {}),
    werft_mcp: true,
    permission_rules: true,
  });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const servers = claimed.runtime_config.mcp_servers ?? [];
  const access = servers[0]?.access;
  if (access === undefined) throw new Error("the claim names no server");
  return {
    sessionId,
    serverId,
    access,
    servers,
    worker,
    turnId: next.input.turn_id,
    dm,
    askedFor,
    caller: effects(dm).caller,
    world,
  };
}
export type NotesWorker = Awaited<ReturnType<typeof workingOnNotes>>;

type Question = Parameters<WorkerGateway["authorizeMcpEgress"]>[0];

/** How the gateway answers one call of a tool, in a word or two. */
export function callTool(
  gateway: WorkerGateway,
  from: Pick<NotesWorker, "access">,
  over: Partial<Question> & { tool?: string } = {},
): Promise<string> {
  const { tool = "look", ...rest } = over;
  return gateway
    .authorizeMcpEgress({
      ...from.access,
      server: "notes",
      rpc: { method: "tools/call", tool },
      regrant: false,
      registeredUpstream: true,
      toolInput: true,
      ...rest,
    })
    .then(
      (grant) => (grant.notes_addresses ? "granted, noted" : "granted"),
      (error: { reasonCode?: string }) => error.reasonCode ?? String(error),
    );
}

/** How many of the session's calls to connected servers were let out. */
export async function callsOut(
  db: Database,
  from: Pick<NotesWorker, "sessionId">,
): Promise<number> {
  const ofSession = sql`${receipts.targetRef} ->> 'session_id' = ${from.sessionId}`;
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(and(eq(receipts.operation, "call_mcp"), ofSession));
  return rows.length;
}
