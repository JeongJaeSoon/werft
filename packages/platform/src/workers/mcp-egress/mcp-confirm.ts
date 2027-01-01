import {
  isGoogleMcp,
  type McpConfirmRequest,
  WORKSPACE_FILE,
} from "@werft-ai/contracts";
import { REDACTED, REPLACEMENT } from "@werft-ai/system";
import {
  type McpConfirmReply,
  mcpCallSha256,
} from "@werft-ai/system/mcp-confirm";
import {
  type AuthorizationPolicy,
  type McpConnections,
  usedConnectionMark,
} from "../../access-control/index.ts";
import { judgeGiverSafely } from "../../action/index.ts";
import {
  mcpChoiceMismatch,
  mcpChoiceReach,
  type StoredMcpConfirm,
} from "../../sessions/index.ts";
import type {
  McpConfirmStore,
  WorkspaceMcpEgressStore,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";

/** An allow of a confirmation that no call has used, as the store reads it. */
export type GivenMcpConfirm = {
  requestId: string;
  ownerScope: string;
  /** Who gave it. */
  subject: unknown;
  choice: string | undefined;
  confirm: StoredMcpConfirm;
};

export type McpConfirmDeps = {
  store: McpConfirmStore;
  authorization: AuthorizationPolicy;
  onJudgeError?: (
    error: unknown,
    context: { sessionId: string; requestId: string },
  ) => void;
};

const holdsMask = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.includes(REDACTED) || text.includes(REPLACEMENT);
};

/** Whether the input has a file's path at the place, a JSON pointer. */
const showsFile = (input: unknown, at: string): boolean => {
  const [start, ...keys] = at.split("/");
  let value = start === "" ? input : undefined;
  for (const part of keys) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    value =
      typeof value === "object" && value !== null && Object.hasOwn(value, key)
        ? (value as Record<string, unknown>)[key]
        : undefined;
  }
  return typeof value === "string" && value.startsWith(WORKSPACE_FILE);
};

/**
 * The confirmation to keep with the request, with the account and the call
 * read here rather than taken from the worker. Null when nobody can be asked:
 * the card would not show the whole call, names another server's, or the
 * call has no connection to go out on.
 */
export async function mcpConfirmToStore(
  deps: {
    store: Pick<WorkspaceMcpEgressStore, "sessionState">;
    connections: Pick<McpConnections<WorkspaceMcpSessionState>, "chosen">;
  },
  attempt: { sessionId: string; attemptId: string },
  request: { tool: string; input: unknown; confirm: McpConfirmRequest },
): Promise<StoredMcpConfirm | null> {
  const { tool, input, confirm } = request;
  const prefix = `mcp__${confirm.server}__`;
  if (!tool.startsWith(prefix) || holdsMask(input)) return null;
  if (!confirm.contents.every(({ at }) => showsFile(input, at))) return null;
  const state = await deps.store.sessionState({
    ...attempt,
    server: confirm.server,
  });
  if (state === null || !state.available || state.url === null) return null;
  // A file is shown by its path, and the assistant's person reads all of it.
  if (state.ofAssistant === true && confirm.contents.length > 0) return null;
  const used = await deps.connections.chosen(state);
  if (used === null) return null;
  return {
    ...confirm,
    account:
      used.subject.kind === "user"
        ? { owner: "user", user_id: used.subject.userId }
        : { owner: used.subject.kind },
    mark: usedConnectionMark(state.serverId, used),
    google: isGoogleMcp(state.url),
    call_sha256: mcpCallSha256(
      tool.slice(prefix.length),
      input,
      new Map(confirm.contents.map(({ at, sha256 }) => [at, sha256])),
    ),
  };
}

/**
 * Whether a person gave the answer a call carries to its server, for this
 * very call, state and account, and may still give it now. The allow is used
 * up by saying so: by the proxy's exchange, which is still that one call when
 * it asks again. `url` is the server's registered address now: what its
 * options do was told to the person by the one it had then.
 */
export async function useMcpAnswer(
  deps: McpConfirmDeps,
  attempt: { sessionId: string; attemptId: string },
  call: {
    server: string;
    url: string;
    reply: McpConfirmReply;
    mark: string;
    exchangeId: string | undefined;
  },
): Promise<boolean> {
  const { reply, exchangeId } = call;
  const given = await deps.store.given({
    ...attempt,
    callSha256: reply.call_sha256,
    exchangeId,
  });
  for (const { requestId, ownerScope, subject, choice, confirm } of given) {
    const same =
      confirm.server === call.server &&
      confirm.mark === call.mark &&
      confirm.google === isGoogleMcp(call.url) &&
      confirm.key === reply.key &&
      confirm.field === reply.field &&
      confirm.state_sha256 === reply.state_sha256 &&
      confirm.call_sha256 === reply.call_sha256 &&
      choice === reply.choice &&
      mcpChoiceMismatch(confirm, choice) === null;
    if (!same) continue;
    const reach = mcpChoiceReach(confirm, choice);
    const context = { sessionId: attempt.sessionId, requestId };
    const judged = await judgeGiverSafely(
      deps.authorization,
      {
        ...context,
        ownerScope,
        allow: { requestId, subject },
        lasting: reach.lasting === true,
        ...(reach.lasting_account === undefined
          ? {}
          : { account: reach.lasting_account }),
      },
      (error) => deps.onJudgeError?.(error, context),
    );
    if (
      judged === "allowed" &&
      (await deps.store.spend({ ...context, exchangeId }))
    ) {
      return true;
    }
  }
  return false;
}
