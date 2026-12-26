import {
  type JudgmentExchangeLedger,
  type ProviderExchanges,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { z } from "zod";
import { withChargedIds } from "./billing-ref.ts";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { countedOf, usageSchema } from "./usage.ts";

// Open a provider call before calling upstream, with what its request alone
// says it may use, where the session's budget is judged; renew one still
// streaming; release one the provider never billed; cut one sent and ended
// before any answer, settled at once at an estimate. A session's calls and a
// judgment's; a judgment's call is never renewed, ending within seconds.
const exchangeCall = {
  exchange_id: z.string().uuid(),
  session_id: z.string().uuid(),
  attempt_id: z.string().min(1).max(256),
  reserve: usageSchema,
};
const judgmentExchangeCall = {
  exchange_id: z.string().uuid(),
  judgment_id: z.string().uuid(),
  reserve: usageSchema,
};
const judgmentOp = z.enum(["open", "release", "cut"]);
const chargedExchangeSchema = z.union([
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("open"), ...exchangeCall }).strict(),
    z
      .object({ op: z.literal("renew"), exchange_id: z.string().uuid() })
      .strict(),
    z.object({ op: z.literal("release"), ...exchangeCall }).strict(),
    z.object({ op: z.literal("cut"), ...exchangeCall }).strict(),
  ]),
  z.object({ op: judgmentOp, ...judgmentExchangeCall }).strict(),
]);
/** A request naming who is charged, in id fields or by a grant's ref. */
export const exchangeRequestSchema = z.preprocess(
  withChargedIds,
  chargedExchangeSchema,
);
type ExchangeRequest = z.infer<typeof exchangeRequestSchema>;
export type SessionExchangeRequest = Exclude<
  ExchangeRequest,
  { judgment_id: string }
>;
export type JudgmentExchangeRequest = Extract<
  ExchangeRequest,
  { judgment_id: string }
>;

// As a session's call, without a budget: the daily judgment budget was
// judged when its token was authorized.
export async function recordJudgmentExchange(
  deps: Pick<EgressAuthorizerDeps, "logger">,
  ledger: JudgmentExchangeLedger | undefined,
  body: JudgmentExchangeRequest,
): Promise<Response> {
  if (ledger === undefined) {
    throw new WorkerGatewayError(404, "NOT_FOUND", "Not found");
  }
  const call = {
    exchangeId: body.exchange_id,
    judgmentId: body.judgment_id,
    reserve: countedOf(body.reserve),
  };
  let outcome: string;
  if (body.op === "open") outcome = await ledger.open(call);
  else if (body.op === "release") outcome = await ledger.release(call);
  else {
    const cut = await ledger.cut(call);
    outcome = cut.outcome;
    if (cut.outcome === "estimated") {
      // Money moved without a report, as the reconciler's settlement logs.
      deps.logger.warn(
        "Judgment exchange cut before its answer settled as estimated",
        {
          exchange_id: body.exchange_id,
          judgment_id: body.judgment_id,
          cost_usd: cut.costUsd,
        },
      );
    }
  }
  if (outcome === "unknown_judgment") {
    throw new WorkerGatewayError(404, "NOT_FOUND", "No such judgment");
  }
  if (outcome === "conflict") {
    throw new WorkerGatewayError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "That exchange is another owner's or was opened with another reserve",
    );
  }
  if (outcome === "created") {
    return Response.json({ state: "open" }, { status: 201 });
  }
  return Response.json({ state: outcome });
}

// The proxy calls upstream only on an open answered `open`; a renewal's
// and a release's answers only say what was done.
export async function recordExchange(
  exchanges: ProviderExchanges,
  body: SessionExchangeRequest,
  asked: { title: boolean; waitsForBudget: boolean },
): Promise<Response> {
  if (body.op === "renew") {
    return Response.json({ state: await exchanges.renew(body.exchange_id) });
  }
  const call = {
    exchangeId: body.exchange_id,
    sessionId: body.session_id,
    attemptId: body.attempt_id,
    reserve: countedOf(body.reserve),
  };
  if (body.op === "release") {
    return Response.json({ state: await exchanges.release(call) });
  }
  if (body.op === "cut") {
    return Response.json({ state: await exchanges.cut(call) });
  }
  const opened = await exchanges.open(call, asked.title, asked.waitsForBudget);
  return opened === "created"
    ? Response.json({ state: "open" }, { status: 201 })
    : Response.json({ state: opened });
}
