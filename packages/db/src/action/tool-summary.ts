import {
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
  isRecord,
  workingFolderSchema,
  writesToAgent,
} from "@werft-ai/contracts";
import type { ToolSummaryContext } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { agents, catalogRepositories, sessions } from "../schema.ts";

const GITHUB_TOOL = "mcp__github__";

/** The tools that act on one repository: the session's when none is named. */
const ON_A_REPOSITORY: ReadonlySet<string> = new Set<GitHubMcpTool>([
  "open_pull_request",
  "update_pull_request",
  "comment_pull_request",
  "close_other_pull_request",
  "merge_pull_request",
]);

/** `owner/name` of a catalog repository; its id when the catalog has no row. */
export async function repositoryName(
  db: Database,
  repositoryId: string,
): Promise<string> {
  const [row] = await db
    .select({
      owner: catalogRepositories.owner,
      name: catalogRepositories.name,
    })
    .from(catalogRepositories)
    .where(eq(catalogRepositories.id, repositoryId))
    .limit(1);
  return row ? `${row.owner}/${row.name}` : repositoryId;
}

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
  const [agent] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(
      and(
        eq(
          agents.id,
          handedTo
            ? id
            : sql`(SELECT h.receiver_agent_id FROM agent_handoffs h
                WHERE h.id = ${id}::uuid AND h.giver_session_id = ${sessionId}::uuid)`,
        ),
        sql`${agents.workspaceId} = (SELECT s.workspace_id FROM ${sessions} s
          WHERE s.id = ${sessionId}::uuid)`,
      ),
    );
  return agent?.name ?? null;
}

/**
 * What a stored permission request's summary is drawn with beside its input:
 * the folder its worker named, and what `namedByInput` reads.
 */
export async function toolSummaryContext(
  db: Database,
  sessionId: string,
  request: { tool: string; input: unknown; folder?: unknown },
): Promise<ToolSummaryContext> {
  const { tool, input, folder } = request;
  const named = await namedByInput(db, sessionId, tool, input);
  const parsed = workingFolderSchema.safeParse(folder);
  return parsed.success ? { ...named, folder: parsed.data } : named;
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
  const name = tool.startsWith(GITHUB_TOOL)
    ? tool.slice(GITHUB_TOOL.length)
    : "";
  if (name !== "attach_repository" && !ON_A_REPOSITORY.has(name)) return {};
  const parsed =
    GITHUB_MCP_TOOL_ARGUMENTS[name as GitHubMcpTool].safeParse(input);
  if (!parsed.success) return {};
  const args = parsed.data as { repository_id?: string };
  let repositoryId = args.repository_id ?? null;
  if (repositoryId === null && UUID.test(sessionId)) {
    const [session] = await db
      .select({ repositoryId: sessions.repositoryId })
      .from(sessions)
      .where(eq(sessions.id, sessionId.toLowerCase()))
      .limit(1);
    repositoryId = session?.repositoryId ?? null;
  }
  return repositoryId === null
    ? {}
    : { repository: await repositoryName(db, repositoryId) };
}
