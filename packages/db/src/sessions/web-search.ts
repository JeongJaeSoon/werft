import { webSearchDomainsSchema } from "@werft-ai/contracts";
import type { WebSearchState, WorkerBinding } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agentReleases, agents, sessions, workspaces } from "../schema.ts";
import { isAssistantSession } from "./assistant-session.ts";
import { claimedBuiltinTools } from "./builtin-tools.ts";
import type { AttemptRow, SessionRow } from "./fence.ts";
import { webFetchPreflightSkipped } from "./web-fetch-preflight.ts";

/**
 * Whether the session may use WebSearch, and its workspace's domain list, as
 * one jsonb: on while the workspace has it on and the release's agent is not
 * turned off. An agent that blocks the web tools has it off; else a session of
 * no workspace keeps the engine's default, on. The outer row is named in full:
 * drizzle leaves a column of a one-table select bare, which inside this
 * subquery binds to the agent's own workspace_id.
 */
export const webSearchOfSession = sql<unknown>`(
  SELECT jsonb_build_object(
    'on', a.builtin_tools ->> 'web' IS DISTINCT FROM 'block'
      AND ("sessions"."workspace_id" IS NULL OR (
        coalesce(w.settings -> 'web_search' = 'true'::jsonb, false)
        AND NOT coalesce(a.web_search_off, false))),
    'domains', w.settings -> 'web_search_domains')
  FROM (SELECT 1) AS one
  LEFT JOIN ${workspaces} w ON w.id = "sessions"."workspace_id"
  LEFT JOIN ${agentReleases} r ON r.id = "sessions"."agent_release_id"
  LEFT JOIN ${agents} a ON a.id = r.agent_id)`;

/** A list that does not read is no list: only a strict write stores one. */
export function webSearchStateOf(value: unknown): WebSearchState {
  const row = (value ?? {}) as { on?: unknown; domains?: unknown };
  const domains = webSearchDomainsSchema.safeParse(row.domains);
  return {
    on: row.on === true,
    domains: domains.success ? domains.data : null,
  };
}

export async function readWebSearchOfSession(
  tx: Database,
  sessionId: string,
): Promise<WebSearchState> {
  const [row] = await tx
    .select({ webSearch: webSearchOfSession })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return webSearchStateOf(row?.webSearch);
}

/** What the claim says of the engine's own tools. */
export async function claimedToolSwitches(
  tx: Database,
  session: SessionRow,
  attempt: AttemptRow,
): Promise<
  Pick<WorkerBinding, "builtinTools"> & {
    skipWebFetchPreflight: boolean;
    webFetchOff: boolean;
    webSearchOff: boolean;
  }
> {
  return {
    ...claimedBuiltinTools(attempt),
    // Its worker reaches no address: it reads pages through Werft's own tool.
    webFetchOff: await isAssistantSession(tx, session.id),
    skipWebFetchPreflight: await webFetchPreflightSkipped(tx, session),
    webSearchOff: !(await readWebSearchOfSession(tx, session.id)).on,
  };
}
