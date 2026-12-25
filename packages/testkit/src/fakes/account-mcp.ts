import { randomBytes, randomUUID } from "node:crypto";
import { startFakeEgressAuthorizer } from "./egress-authorizer.ts";

export type AccountMcpRequest = {
  method: string;
  session: string | null;
  account: string | null;
};

/**
 * An MCP server that knows its sessions, each its own credential's. A tool
 * call is answered with who it came as, `Bearer for-<who>`; once `hold` is
 * called, only when its entry of `held` is run.
 */
export function startAccountMcpServer() {
  const seen: AccountMcpRequest[] = [];
  const sessions = new Map<string, string | null>();
  const held: Array<() => void> = [];
  let holding = false;
  let failing: string | undefined;
  let keeping = true;
  const during = new Map<string, () => void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      // It keeps no stream open for a client that only listens.
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { method, id, params } = (await request.json()) as {
        method: string;
        id?: number;
        params?: { protocolVersion?: string };
      };
      const account = request.headers.get("authorization");
      const session = request.headers.get("mcp-session-id");
      seen.push({ method, session, account });
      during.get(method)?.();
      const answer = (result: object, headers = {}) =>
        Response.json({ jsonrpc: "2.0", id, result }, { headers });
      if (method === failing) return new Response("not now", { status: 500 });
      if (method === "initialize") {
        const begun = `s.${randomUUID()}`;
        if (keeping) sessions.set(begun, account);
        return answer(
          {
            protocolVersion: params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "accounts", version: "1" },
          },
          keeping ? { "mcp-session-id": begun } : {},
        );
      }
      if (session !== null && !sessions.has(session)) {
        return new Response("no such session", { status: 404 });
      }
      if (keeping && (!session || sessions.get(session) !== account)) {
        return new Response("whose session is this?", { status: 400 });
      }
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "tools/list") {
        return answer({
          tools: [{ name: "whoami", inputSchema: { type: "object" } }],
        });
      }
      if (holding) await new Promise<void>((go) => held.push(go));
      // Not the credential itself: the proxy relays no answer that has it.
      const as = account?.replace("Bearer for-", "");
      return answer({ as, content: [{ type: "text", text: as }] });
    },
  });
  return {
    port: server.port ?? 0,
    seen,
    hold: () => {
      holding = true;
    },
    held,
    /** Loses its sessions, as one restarted. */
    forget: () => sessions.clear(),
    /** Loses them, and gives out none from then on. */
    keepNone: () => {
      keeping = false;
      sessions.clear();
    },
    /** Runs `then` each time it is sent `method`, before it answers. */
    during: (method: string, then: () => void) => {
      during.set(method, then);
    },
    /** Answers `method` with a 500, until told another or none. */
    fail: (method?: string) => {
      failing = method;
    },
    stop: () => void server.stop(true),
  };
}

export const accountMark = () => randomBytes(8).toString("hex");

/**
 * The egress authorizer in front of that server at `upstream.test`: it grants
 * on `now.account` and refuses a session of another. With no account it is
 * one from before the mark.
 */
export function startAccountAuthorizer(upstream: { port: number }) {
  const now: { account: string | undefined } = { account: accountMark() };
  let regrants = 0;
  const authorizer = startFakeEgressAuthorizer(({ headers, body }) => {
    const { regrant } = JSON.parse(body) as { regrant?: boolean };
    if (regrant) regrants++;
    const of = headers.get("x-werft-mcp-session-account");
    if (
      now.account !== undefined &&
      of !== null &&
      of !== now.account &&
      !regrant
    ) {
      return Response.json(
        {
          code: "FORBIDDEN",
          message: "x",
          details: { reason_code: "mcp_session_moved" },
        },
        { status: 403 },
      );
    }
    return Response.json({
      session_id: "sess-1",
      attempt_id: "att-1",
      upstream: {
        url: `http://upstream.test:${upstream.port}/mcp`,
        headers: [["authorization", `Bearer for-${now.account}`]],
        ...(now.account === undefined ? {} : { account: now.account }),
      },
    });
  });
  return { ...authorizer, now, regrants: () => regrants };
}
