import {
  type AssistantDraft,
  builtinMcpToolOf,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  type DraftReaders,
  GITHUB_MCP_SERVER,
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
  isRecord,
  SEND_DRAFT_REQUEST_TOOL,
  workingFolderSchema,
  writesToAgent,
} from "@werft-ai/contracts";
import { connectedToolIn, type ToolSummaryContext } from "@werft-ai/platform";
import { inArray, type SQL, sql } from "drizzle-orm";
import { agentUsable, sessionShownToPerson } from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import { agents, catalogRepositories, sessions, users } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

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

/** A session's title as its reader is served it, in the domain that keeps it. */
export type ServedTitle = (
  session: "sessions",
  reader: { db: Database; viewer: { userId: string; apiKeyId: null } },
) => SQL;

/** How long Slack's word that the person reads a private channel holds here. */
const REACHED = sql.raw("interval '5 minutes'");

/**
 * The assistant's text a request would send. What the person may not see now
 * is not named, nor where nobody lately confirmed that they may.
 */
async function draftShown(
  db: Database,
  sessionId: string,
  input: unknown,
  servedTitle: ServedTitle,
): Promise<AssistantDraft | null> {
  const id = String(isRecord(input) ? input.draft_id : null);
  if (!UUID.test(id) || !UUID.test(sessionId)) return null;
  const [row] = rowsOf<{
    state: AssistantDraft["state"];
    readers: DraftReaders | null;
    user_id: string;
    sender: string | null;
    to_session_id: string | null;
    agent: string | null;
  }>(
    await db.execute(sql`
      SELECT d.state, d.readers, d.asked_by_user_id AS user_id,
        u.display_name AS sender, d.to_session_id,
        CASE WHEN ${agentUsable(
          db,
          sql`d.workspace_id`,
          { userId: sql`d.asked_by_user_id`, keyAgentId: null },
          sql`a.id`,
        )} THEN a.name END AS agent
      FROM assistant_drafts d
      JOIN users u ON u.id = d.asked_by_user_id
      LEFT JOIN agents a ON a.id = d.to_agent_id
      WHERE d.id = ${id}::uuid AND d.from_session_id = ${sessionId}::uuid`),
  );
  if (row === undefined) return null;
  // Once sent it is the new session that is named.
  const title =
    row.to_session_id === null
      ? undefined
      : await titleShown(db, servedTitle, {
          draftId: id,
          sessionId: row.to_session_id,
          userId: row.user_id,
        });
  const name = row.to_session_id === null ? (row.agent ?? undefined) : title;
  return {
    to: row.to_session_id === null ? "agent" : "session",
    ...(name === undefined ? {} : { name }),
    sender: row.sender,
    readers:
      name === undefined
        ? "others"
        : (row.readers ?? { channel: null, share: null }),
    state: row.state,
  };
}

/** The title, null for a session with none; undefined where it is not shown. */
async function titleShown(
  db: Database,
  servedTitle: ServedTitle,
  of: { draftId: string; sessionId: string; userId: string },
): Promise<string | null | undefined> {
  const [row] = rowsOf<{ title: string | null }>(
    await db.execute(sql`
      SELECT ${servedTitle("sessions", {
        db,
        viewer: { userId: of.userId, apiKeyId: null },
      })} AS title
      FROM sessions
      WHERE sessions.id = ${of.sessionId}::uuid
        AND ${sessionShownToPerson(db, {
          sessionId: sql`${of.sessionId}::uuid`,
          userId: sql`${of.userId}::uuid`,
          presentIn: () => sql`EXISTS (SELECT 1 FROM assistant_drafts d
            WHERE d.id = ${of.draftId}::uuid
              AND d.reached_at > now() - ${REACHED})`,
        })}`),
  );
  return row?.title;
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
  servedTitle: ServedTitle,
): Promise<ToolSummaryContext> {
  const { tool, input, folder, connected } = request;
  const [named, asked] = await Promise.all([
    namedByInput(db, sessionId, tool, input, servedTitle),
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
  servedTitle: ServedTitle,
): Promise<ToolSummaryContext> {
  if (tool === SEND_DRAFT_REQUEST_TOOL) {
    const draft = await draftShown(db, sessionId, input, servedTitle);
    return draft === null ? {} : { draft };
  }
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
