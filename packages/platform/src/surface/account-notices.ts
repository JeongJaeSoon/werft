import {
  type AccountNoticeItem,
  ANSWERABLE_PENDING_REQUESTS_MAX,
  type AnswerAccountAskRequest,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  SessionServiceError,
  watchReaderOf,
  watchViewerOf,
} from "../access-control/index.ts";
import type { McpAccountAskStore } from "../extensions/ports/mcp-account-ask-store.ts";
import type {
  AccountNotice,
  AccountNoticeStore,
} from "./ports/account-notice-store.ts";

/**
 * Where in the console an account of an MCP server is connected: the page opens
 * at `server`, or, for a line kept by an earlier release, at its list.
 */
export function connectPathOf(
  account: NonNullable<AccountNotice["account"]>,
  agentId: string,
  server: string | undefined,
) {
  const at = server === undefined ? "" : `server=${encodeURIComponent(server)}`;
  return {
    own: `/account${at && `?${at}`}#linked-accounts`,
    agent: `/agents/${agentId}?tab=mcp${at && `&${at}`}`,
    workspace: `/settings/workspace/mcp-servers${at && `?${at}`}`,
  }[account];
}

/**
 * What Slack asked a person about an account, for the Home tab and the web's
 * inbox, and their answer from either.
 */
export function createAccountNoticeService({
  authorization,
  notices,
  asks,
}: {
  authorization: AuthorizationPolicy;
  notices: AccountNoticeStore;
  asks: McpAccountAskStore;
}) {
  const waitingOn = async (
    caller: Caller,
    agentId?: string,
  ): Promise<AccountNotice[]> =>
    notices.list({
      workspaceId: caller.ownerId as WorkspaceId,
      userId: watchReaderOf(caller),
      viewer: await watchViewerOf(authorization, caller),
      limit: ANSWERABLE_PENDING_REQUESTS_MAX,
      ...(agentId === undefined ? {} : { agentId }),
    });
  return {
    waitingOn,

    async list(caller: Caller): Promise<AccountNoticeItem[]> {
      return (await waitingOn(caller)).map((one) => ({
        id: one.id,
        need: one.need,
        account: one.account,
        answers: one.answers,
        server_name: one.serverName,
        session_id: one.sessionId,
        session_title: one.sessionTitle,
        agent_id: one.agentName === null ? null : one.agentId,
        agent_name: one.agentName,
        asked_at: one.askedAt.toISOString(),
        expires_at: one.expiresAt?.toISOString() ?? null,
      }));
    },

    /**
     * Takes the answer of the person the question was asked of, who asked the
     * turn, once; to anyone else there is no such question. What it starts is
     * the pass's over the questions chosen, as after a press.
     */
    async answer(
      caller: Caller,
      id: string,
      { choice }: AnswerAccountAskRequest,
    ): Promise<void> {
      const me = watchReaderOf(caller).toLowerCase();
      const ask = await asks.forPress(id);
      if (
        ask === null ||
        ask.workspaceId !== caller.ownerId ||
        ask.requesterUserId.toLowerCase() !== me ||
        ask.turnRequesterUserId?.toLowerCase() !== me
      ) {
        throw NOT_FOUND();
      }
      const kept = choice === "use" ? "review" : choice;
      if (!(await asks.choose({ id, choice: kept }))) {
        throw new SessionServiceError(
          "REQUEST_EXPIRED",
          "The question is already answered, or takes no answer any more",
        );
      }
    },
  };
}
export type AccountNoticeService = ReturnType<
  typeof createAccountNoticeService
>;
