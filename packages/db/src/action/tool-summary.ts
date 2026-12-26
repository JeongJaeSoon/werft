import {
  GITHUB_MCP_TOOL_ARGUMENTS,
  type GitHubMcpTool,
} from "@werft-ai/contracts";
import type { ToolSummaryContext } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, sessions } from "../schema.ts";

const GITHUB_TOOL = "mcp__github__";

/** The tools that act on one repository: the session's when none is named. */
const ON_A_REPOSITORY: ReadonlySet<string> = new Set<GitHubMcpTool>([
  "open_pull_request",
  "update_pull_request",
  "comment_pull_request",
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
 * The repository a GitHub tool's input points at, by name. Empty for any
 * other tool or an input that does not parse.
 */
export async function toolSummaryContext(
  db: Database,
  sessionId: string,
  tool: string,
  input: unknown,
): Promise<ToolSummaryContext> {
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
