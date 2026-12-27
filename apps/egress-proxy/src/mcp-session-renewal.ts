import type { Authorized } from "./credential.ts";
import type { EgressGrant } from "./credential-grant.ts";
import type { McpCall } from "./credential-route.ts";
import {
  MCP_SESSION_HEADER,
  sessionAccountHeaders,
} from "./mcp-session-account.ts";

/**
 * A call refused before the server was sent it, since its MCP session was
 * begun on another account, goes on in a new session the proxy begins in the
 * worker's place. The worker's client only ever begins one, and takes the id
 * an answer carries for its session from then on.
 */

const PROTOCOL = "mcp-protocol-version";
/** What an MCP client that sends no version header speaks. */
const PROTOCOL_BEFORE_HEADER = "2025-03-26";
const BEGIN_TIMEOUT_MS = 60_000;

type NotGranted = Exclude<Authorized, { kind: "granted" }>;

/** How the worker's own messages are sent: asked for, then exchanged. */
export type McpSending = {
  ask(rpc: McpCall, session: Record<string, string>): Promise<Authorized>;
  send(
    message: Request,
    rpc: McpCall,
    grant: EgressGrant,
    body: Uint8Array,
    signal: AbortSignal,
  ): Promise<Response>;
};

/** Nothing of such a call went out: it was refused before the server. */
export function sessionMovedUnder(
  request: Request,
  answer: Authorized,
): boolean {
  return (
    request.method === "POST" &&
    answer.kind === "refused" &&
    answer.sessionMoved === true
  );
}

/**
 * The worker's request in the session begun for it, or in none with a server
 * that keeps none; else what ended the beginning, for the worker in place of
 * its call's answer.
 */
export async function inNewSession(
  worker: Request,
  ends: AbortSignal,
  sending: McpSending,
): Promise<Request | Response | NotGranted> {
  const signal = AbortSignal.any([ends, AbortSignal.timeout(BEGIN_TIMEOUT_MS)]);
  const say = async (method: string, rest: object, id: string | null) => {
    const message = inSession(worker, id);
    const rpc: McpCall = { method, tool: null };
    const its = await sending.ask(rpc, sessionAccountHeaders(message.headers));
    if (its.kind !== "granted") return its;
    const body = new TextEncoder().encode(
      JSON.stringify({ jsonrpc: "2.0", method, ...rest }),
    );
    return sending.send(message, rpc, its.grant, body, signal);
  };
  const begun = await say(
    "initialize",
    {
      id: 0,
      params: {
        protocolVersion: worker.headers.get(PROTOCOL) ?? PROTOCOL_BEFORE_HEADER,
        capabilities: {},
        clientInfo: { name: "werft-worker", version: "1" },
      },
    },
    null,
  );
  if (!(begun instanceof Response) || !begun.ok) return begun;
  const id = begun.headers.get(MCP_SESSION_HEADER);
  await answeredOnce(begun);
  const told = await say("notifications/initialized", {}, id);
  if (!(told instanceof Response) || !told.ok) return told;
  await told.body?.cancel();
  return inSession(worker, id);
}

/** The answer's headers, naming the session `going` was begun in for `worker`. */
export function toldSession(
  answer: Headers,
  going: Request,
  worker: Request,
): Headers {
  const id = going.headers.get(MCP_SESSION_HEADER);
  if (going === worker || id === null) return answer;
  const headers = new Headers(answer);
  headers.set(MCP_SESSION_HEADER, id);
  return headers;
}

/** The worker's request, its body aside, with `id` for its session or none. */
function inSession(worker: Request, id: string | null): Request {
  const headers = new Headers(worker.headers);
  headers.delete(MCP_SESSION_HEADER);
  if (id !== null) headers.set(MCP_SESSION_HEADER, id);
  return new Request(worker.url, { method: worker.method, headers });
}

/** Waits for the answer, not for the end of a stream it may come in. */
async function answeredOnce(response: Response): Promise<void> {
  const reader = response.body?.getReader();
  await reader?.read();
  await reader?.cancel();
}
