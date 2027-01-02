import {
  builtinMcpToolOf,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  GITHUB_MCP_SERVER,
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
  isRecord,
  workingFolderSchema,
  writesToAgent,
} from "@werft-ai/contracts";
import { connectedToolIn, type ToolSummaryContext } from "@werft-ai/platform";
import { inArray, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { agents, catalogRepositories, sessions, users } from "../schema.ts";

/** The tools that act on one repository: the session's when none is named. */
const ON_A_REPOSITORY: ReadonlySet<string> = new Set<GitHubMcpTool>([
  "open_pull_request",
  "update_pull_request",
  "comment_pull_request",
  "close_other_pull_request",
  "merge_pull_request",
]);

/** `owner/name` of a catalog repository; its id when the catalog has no row. */
export const repositoryName = readEach(
  async (db, asked: [repositoryId: string][]): Promise<string[]> => {
    const rows = await db
      .select({
        id: catalogRepositories.id,
        owner: catalogRepositories.owner,
        name: catalogRepositories.name,
      })
      .from(catalogRepositories)
      .where(inArray(catalogRepositories.id, asked.flat()));
    return asked.map(([repositoryId]) => {
      const row = rows.find(({ id }) => id === repositoryId);
      return row ? `${row.owner}/${row.name}` : repositoryId;
    });
  },
);

const repositoryOfSession = readEach(
  async (db, asked: [sessionId: string][]): Promise<(string | null)[]> => {
    const rows = await db
      .select({ id: sessions.id, repositoryId: sessions.repositoryId })
      .from(sessions)
      .where(inArray(sessions.id, asked.flat()));
    return asked.map(
      ([sessionId]) =>
        rows.find(({ id }) => id === sessionId.toLowerCase())?.repositoryId ??
        null,
    );
  },
);

/**
 * The agent named, or the one the session handed the work to, by name while
 * it is of the session's workspace.
 */
const agentNamed = readEach(
  async (
    db,
    asked: [
      sessionId: string,
      agentId: string | null,
      handoffId: string | null,
    ][],
  ): Promise<(string | null)[]> => {
    const named = await rowsOfEach<{ name: string }>(
      db,
      {
        session_id: ["uuid", asked.map(([sessionId]) => sessionId)],
        agent_id: ["uuid", asked.map(([, agentId]) => agentId)],
        handoff_id: ["uuid", asked.map(([, , handoffId]) => handoffId)],
      },
      sql`
        SELECT ${agents.name} AS name FROM ${agents}
        WHERE ${agents.id} = coalesce(asked.agent_id,
            (SELECT h.receiver_agent_id FROM agent_handoffs h
              WHERE h.id = asked.handoff_id
                AND h.giver_session_id = asked.session_id))
          AND ${agents.workspaceId} = (SELECT s.workspace_id FROM ${sessions} s
            WHERE s.id = asked.session_id)`,
    );
    return named.map(([agent]) => agent?.name ?? null);
  },
);

/**
 * The name of the agent the session's request would write to, by the field
 * its tool goes by: another one may name somebody else.
 */
async function agentWrittenTo(
  db: Database,
  sessionId: string,
  tool: string,
  input: unknown,
): Promise<string | null> {
  const handedTo = tool === CONFIRMED_HAND_OFF_REQUEST_TOOL;
  const { agent_id, handoff_id } = isRecord(input) ? input : {};
  const id = String(handedTo ? agent_id : handoff_id);
  if (!UUID.test(id) || !UUID.test(sessionId)) return null;
  return agentNamed(db, sessionId, handedTo ? id : null, handedTo ? null : id);
}

const personNamed = readEach(
  async (db, asked: [userId: string][]): Promise<(string | null)[]> => {
    const rows = await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, asked.flat()));
    return asked.map(
      ([userId]) => rows.find(({ id }) => id === userId)?.name || null,
    );
  },
);

async function connectedToolOf(
  db: Database,
  stored: unknown,
): Promise<Pick<ToolSummaryContext, "connected">> {
  const kept = connectedToolIn(stored);
  if (kept === undefined) return {};
  const { owner, connector, does } = kept;
  const name = connector === null ? null : await personNamed(db, connector);
  return { connected: { does, account: { owner, name } } };
}

/**
 * What a stored permission request's summary is drawn with beside its input:
 * the folder its worker named, the connected tool it asks about, and what
 * `namedByInput` reads.
 */
export async function toolSummaryContext(
  db: Database,
  sessionId: string,
  request: {
    tool: string;
    input: unknown;
    folder?: unknown;
    connected?: unknown;
  },
): Promise<ToolSummaryContext> {
  const { tool, input, folder, connected } = request;
  const [named, asked] = await Promise.all([
    namedByInput(db, sessionId, tool, input),
    connectedToolOf(db, connected),
  ]);
  const parsed = workingFolderSchema.safeParse(folder);
  return {
    ...named,
    ...asked,
    ...(parsed.success ? { folder: parsed.data } : {}),
  };
}

/**
 * The agent the tool's input writes to, or the repository a GitHub tool's
 * points at, by name. Empty for any other tool or an input that does not
 * parse.
 */
async function namedByInput(
  db: Database,
  sessionId: string,
  tool: string,
  input: unknown,
): Promise<ToolSummaryContext> {
  if (writesToAgent(tool)) {
    const agent = await agentWrittenTo(db, sessionId, tool, input);
    return agent === null ? {} : { agent };
  }
  const name = builtinMcpToolOf(GITHUB_MCP_SERVER, tool) ?? "";
  if (name !== "attach_repository" && !ON_A_REPOSITORY.has(name)) return {};
  const parsed =
    GITHUB_MCP_TOOL_ARGUMENTS[name as GitHubMcpTool].safeParse(input);
  if (!parsed.success) return {};
  const args = parsed.data as { repository_id?: string };
  let repositoryId = args.repository_id ?? null;
  if (repositoryId === null && UUID.test(sessionId)) {
    repositoryId = await repositoryOfSession(db, sessionId.toLowerCase());
  }
  return repositoryId === null
    ? {}
    : { repository: await repositoryName(db, repositoryId) };
}
