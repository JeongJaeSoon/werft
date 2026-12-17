import { parseSessionId } from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createWerftMcpServer,
  docsPart,
  guidePart,
  statusPart,
  type ThreadPersonalSessionStore,
  threadPostPart,
  type WerftMcpPart,
  type WerftMcpPartContext,
  type WerftStatusStore,
  werftMcpJudgedToolNames,
  werftMcpToolNames,
} from "@werft-ai/platform";
import { installedWerftDocs } from "../../../werft-docs.ts";

/** What a part may read beyond the context. */
export type WerftMcpPartDeps = {
  statusStore: WerftStatusStore;
  /** The response language the session's agent fixes, if it fixes one. */
  responseLanguageOf: NonNullable<Parameters<typeof docsPart>[2]>;
  authorization: AuthorizationPolicy;
  /** The posts of personal sessions attached to a Slack thread. */
  threadPosts: Parameters<typeof threadPostPart>[0];
};

/**
 * The parts the built-in `werft` MCP server is made of, in the order their
 * tools, resources and prompts are listed. Each part is one area's: what it
 * takes from `deps` is passed on its own line here.
 */
export function werftMcpParts(
  context: WerftMcpPartContext,
  deps: WerftMcpPartDeps,
): WerftMcpPart[] {
  return [
    // The installed documentation: search, and the pages as resources.
    docsPart(context, installedWerftDocs(), deps.responseLanguageOf),

    // What this session's agent is connected to and may do.
    statusPart(context, {
      store: deps.statusStore,
      authorization: deps.authorization,
    }),

    // The usage guide, its tool for an engine that takes no skill, and the
    // prompts for common checks.
    guidePart(context),

    // The one tool that writes: an attached personal session's post to its
    // thread, which the engine judges and only such a session is claimed.
    threadPostPart(deps.threadPosts),
  ];
}

/**
 * The built-in `werft` MCP server every session has. What it serves is its
 * parts': a claim trusts exactly the tools they name that read only, and
 * names a judged one only to the sessions `attached` holds.
 */
export function wireWerftMcp(
  deps: WerftMcpPartDeps & {
    version: string;
    logger: StructuredLogger;
    attached: Pick<ThreadPersonalSessionStore, "forSession">;
  },
) {
  const { version, logger } = deps;
  const parts = werftMcpParts({ version }, deps);
  return {
    handle: createWerftMcpServer({
      parts,
      version,
      // No message: an exception's text can carry what a part read.
      onInternalError: (error, { method, name, call }) =>
        logger.error("Werft MCP call failed", {
          session_id: call.sessionId,
          request_id: call.requestId,
          method,
          name,
          error: error instanceof Error ? error.name : "error",
        }),
    }),
    /** What a claim and the route read of the server, beside its grant key. */
    claimed: {
      tools: werftMcpToolNames(parts),
      judged: {
        tools: werftMcpJudgedToolNames(parts),
        attached: threadAttachments(deps.attached),
      },
    },
  };
}

/**
 * Whether a session is a personal one attached to a Slack thread, as a claim
 * and each call of a judged tool ask it: read from the attachments now.
 */
export function threadAttachments(
  sessions: Pick<ThreadPersonalSessionStore, "forSession">,
) {
  return async (sessionId: string): Promise<boolean> =>
    (await sessions.forSession(parseSessionId(sessionId))) !== null;
}
