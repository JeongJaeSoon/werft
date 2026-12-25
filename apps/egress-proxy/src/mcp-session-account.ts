/**
 * An MCP server's session id, bound to the account it was given to. The
 * worker is handed `<account>.<the server's id>`, the account as the grant
 * marks it; each request's is told to the authorizer, which refuses one of
 * another account, and the server is sent its own id again. A session begun
 * on one account is so never gone on with on another's credential.
 */

export const MCP_SESSION_HEADER = "mcp-session-id";
const HEADER = MCP_SESSION_HEADER;
/** On an authorize: the account the request's session was given to. */
const ACCOUNT_HEADER = "x-werft-mcp-session-account";
/** The authorizer's reason_code for a session of another account. */
export const MCP_SESSION_MOVED = "mcp_session_moved";

const ACCOUNT = /^[0-9a-f]{16}$/;
const BOUND = /^([0-9a-f]{16})\.([!-~]+)$/;

export const isMcpAccount = (value: unknown): value is string =>
  typeof value === "string" && ACCOUNT.test(value);

/** `none` for an id no grant marked, from before the mark. */
export function sessionAccountHeaders(
  incoming: Headers,
): Record<string, string> {
  const id = incoming.get(HEADER);
  return id === null ? {} : { [ACCOUNT_HEADER]: BOUND.exec(id)?.[1] ?? "none" };
}

/** Puts the server's own id back on a request to it. */
export function unbindSession(outgoing: Headers): void {
  const id = BOUND.exec(outgoing.get(HEADER) ?? "")?.[2];
  if (id !== undefined) outgoing.set(HEADER, id);
}

export function bindSession(answer: Headers, account: string): void {
  const id = answer.get(HEADER);
  if (id !== null) answer.set(HEADER, `${account}.${id}`);
}

/** As a server says it of a session it no longer knows: start a new one. */
export const sessionNotFound = () =>
  Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32001, message: "Session not found" },
      id: null,
    },
    { status: 404 },
  );
