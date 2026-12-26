/** What each call holds of the budget until its usage is told, and what it costs. */
export const HELD_USD = 6;
const COST_USD = 1;

const refused = () =>
  Response.json(
    {
      code: "BUDGET_EXCEEDED",
      message: "refused",
      retryable: false,
      details: { reason_code: "budget_account" },
    },
    { status: 403 },
  );

/** The authorizer's 503 that tells a call to wait, for `reason`. */
export const toldToWait = (reason: string) =>
  Response.json(
    {
      code: "BACKEND_UNAVAILABLE",
      message: "waits",
      retryable: true,
      details: { reason_code: reason },
    },
    { status: 503, headers: { "x-werft-ask-again-ms": "20" } },
  );

export type BudgetOpen = { exchangeId: string; waits: boolean; answer: string };

/**
 * An authorizer whose one budget holds HELD_USD for each call it lets go
 * until the call's usage is told. A session's call is judged at its ledger
 * open, a conversation turn's (`turn`) at its grant.
 */
export function startBudgetAuthorizer(
  limit: number,
  /** The provider's port, on the host `upstream.test`. */
  upstreamPort: number,
  options: {
    turn?: boolean;
    /** An API from before the wait: it never says held. */
    older?: boolean;
    /** Answers a turn's nth grant question in the budget's place. */
    line?: (asked: number) => Response | null;
    /** What a session's grant also says. */
    grant?: object;
    /** Waited for before each grant question is answered. */
    beforeGrant?: () => Promise<void>;
    /** Tells the installation's own hosts, asked for once a connection stands. */
    hosts?: () => Response;
  } = {},
) {
  const held = new Set<string>();
  const opens: BudgetOpen[] = [];
  /** What the ledger was told of a call after its open, renewals left out. */
  const ends: { exchangeId: string; op: string }[] = [];
  const seen = {
    spent: 0,
    peak: 0,
    grants: 0,
    /** Every grant asked for from now on is refused. */
    revoked: false,
    /** Or cannot be decided. */
    undecided: false,
    /** The credential a grant from now on names. */
    key: "provider-key",
  };
  const judge = (exchangeId: string, waits: boolean) => {
    const used = seen.spent + held.size * HELD_USD;
    const fits = used + HELD_USD < limit;
    if (fits) {
      held.add(exchangeId);
      seen.peak = Math.max(seen.peak, used + HELD_USD);
    }
    const answer = fits
      ? "open"
      : waits && !options.older && seen.spent + HELD_USD < limit
        ? "held"
        : "refused";
    opens.push({ exchangeId, waits, answer });
    return answer;
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const waits = request.headers.get("x-werft-budget-wait") !== null;
      const body = (await request.json()) as {
        op?: string;
        exchange_id: string;
      };
      if (path === "/usage") {
        if (held.delete(body.exchange_id)) seen.spent += COST_USD;
        return Response.json({});
      }
      if (path === "/exchanges") {
        if (body.op !== "open") {
          if (body.op !== undefined && body.op !== "renew") {
            ends.push({ exchangeId: body.exchange_id, op: body.op });
          }
          if (body.op === "release") held.delete(body.exchange_id);
          return Response.json({ state: "open" });
        }
        const answer = judge(body.exchange_id, waits);
        if (answer === "refused") return refused();
        return Response.json(
          { state: answer },
          { status: answer === "open" ? 201 : 200 },
        );
      }
      if (path === "/private-deny" && options.hosts) return options.hosts();
      await options.beforeGrant?.();
      if (seen.revoked) {
        return Response.json(
          { code: "UNAUTHORIZED", message: "ended", retryable: false },
          { status: 401 },
        );
      }
      if (seen.undecided) return toldToWait("database_unreachable");
      const grant = {
        upstream: {
          url: `http://upstream.test:${upstreamPort}/base`,
          headers: [["x-api-key", seen.key]],
        },
      };
      if (!options.turn) {
        return Response.json({
          ...grant,
          ...options.grant,
          session_id: "sess-1",
          attempt_id: "att-1",
        });
      }
      const inLine = options.line?.(seen.grants++);
      if (inLine) return inLine;
      const answer = judge(
        request.headers.get("x-werft-exchange-id") ?? "",
        waits,
      );
      if (answer === "refused") return refused();
      if (answer === "held") return toldToWait("budget_held");
      return Response.json({
        ...grant,
        conversation_call_id: crypto.randomUUID(),
        request_limits: {
          path: "/v1/messages",
          model: "m-call",
          max_tokens: 64,
          max_request_bytes: 100_000,
        },
      });
    },
  });
  return {
    server,
    url: `http://127.0.0.1:${server.port}`,
    held,
    opens,
    ends,
    seen,
    of: (answer: string) => opens.filter((open) => open.answer === answer),
  };
}

/**
 * A provider that answers each Messages call after a moment, with what
 * `instead` gives for the nth in its place.
 */
export function startMessagesProvider(
  answerMs = 30,
  instead?: (nth: number) => Response | null,
) {
  const bodies: string[] = [];
  const keys: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      keys.push(request.headers.get("x-api-key"));
      await Bun.sleep(answerMs);
      const other = instead?.(bodies.length);
      if (other) return other;
      return Response.json({
        id: "msg_1",
        model: "m-call",
        usage: { input_tokens: 9, output_tokens: 3 },
      });
    },
  });
  return { server, port: server.port ?? 0, bodies, keys };
}
