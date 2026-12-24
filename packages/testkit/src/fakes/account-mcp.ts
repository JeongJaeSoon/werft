import { randomUUID } from "node:crypto";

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
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { method, id } = (await request.json()) as {
        method: string;
        id: number;
      };
      const account = request.headers.get("authorization");
      const session = request.headers.get("mcp-session-id");
      seen.push({ method, session, account });
      if (method === "initialize") {
        const begun = `s.${randomUUID()}`;
        sessions.set(begun, account);
        return Response.json(
          { jsonrpc: "2.0", id, result: {} },
          { headers: { "mcp-session-id": begun } },
        );
      }
      if (session === null || sessions.get(session) !== account) {
        return new Response("whose session is this?", { status: 400 });
      }
      if (holding) await new Promise<void>((go) => held.push(go));
      // Not the credential itself: the proxy relays no answer that has it.
      const as = account?.replace("Bearer for-", "");
      return Response.json({ jsonrpc: "2.0", id, result: { as } });
    },
  });
  return {
    port: server.port ?? 0,
    seen,
    hold: () => {
      holding = true;
    },
    held,
    stop: () => void server.stop(true),
  };
}
