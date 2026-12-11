import {
  exchangeBudgetRefusal,
  type JudgmentExchangeLedger,
  type ProviderExchangeLedger,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { z } from "zod";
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
export const exchangeRequestSchema = z.union([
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
  deps: Pick<
    EgressAuthorizerDeps,
    "budgetOf" | "logger" | "recordAccountRefusal" | "recordSessionRefusal"
  >,
  ledger: ProviderExchangeLedger,
  body: SessionExchangeRequest,
  title: boolean,
): Promise<Response> {
  if (body.op === "renew") {
    return Response.json({ state: await ledger.renew(body.exchange_id) });
  }
  const call = {
    exchangeId: body.exchange_id,
    sessionId: body.session_id,
    attemptId: body.attempt_id,
    reserve: countedOf(body.reserve),
  };
  const unknownAttempt = () =>
    new WorkerGatewayError(404, "NOT_FOUND", "No such attempt of that session");
  const conflict = () =>
    new WorkerGatewayError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "That exchange is another owner's or was opened with another reserve",
    );
  if (body.op === "release") {
    const released = await ledger.release(call);
    if (released === "unknown_attempt") throw unknownAttempt();
    if (released === "conflict") throw conflict();
    return Response.json({ state: released });
  }
  if (body.op === "cut") {
    const cut = await ledger.cut(call);
    if (cut.outcome === "unknown_attempt") throw unknownAttempt();
    if (cut.outcome === "conflict") throw conflict();
    if (cut.outcome === "estimated") {
      // Money moved without a report, as the reconciler's settlement logs.
      deps.logger.warn(
        "Provider exchange cut before its answer settled as estimated",
        {
          exchange_id: body.exchange_id,
          session_id: body.session_id,
          attempt_id: body.attempt_id,
          cost_usd: cut.costUsd,
        },
      );
    }
    return Response.json({ state: cut.outcome });
  }
  const chosen = await deps.budgetOf?.({
    exchangeId: call.exchangeId,
    sessionId: call.sessionId,
    attemptId: call.attemptId,
    ...(title ? { title: true } : {}),
  });
  const budget = chosen?.choice;
  const opened = await ledger.open(
    budget === undefined ? call : { ...call, budget },
  );
  switch (opened.outcome) {
    case "created":
      return Response.json({ state: "open" }, { status: 201 });
    case "open":
    case "settled":
    case "released":
      return Response.json({ state: opened.outcome });
    case "budget_exceeded": {
      deps.logger.info("Provider exchange refused for the budget", {
        session_id: body.session_id,
        attempt_id: body.attempt_id,
        turn_id: chosen?.turnId ?? undefined,
        refused_by: opened.by,
        session_limit: opened.limit,
        budget_root_kind: budget?.rootKind,
        budget_account_id: opened.accountId ?? undefined,
      });
      const refusal = exchangeBudgetRefusal(opened);
      if (refusal.keep === "session") {
        // The refusal stands whether or not its record lands.
        await deps
          .recordSessionRefusal?.({
            sessionId: body.session_id,
            attemptId: body.attempt_id,
            turnId: chosen?.turnId ?? null,
            limit: refusal.limit,
          })
          .then((result) =>
            deps.logger.info("Session limit refusal kept", {
              session_id: body.session_id,
              attempt_id: body.attempt_id,
              result,
            }),
          )
          .catch((error: unknown) =>
            deps.logger.warn("Session limit refusal not recorded", {
              session_id: body.session_id,
              attempt_id: body.attempt_id,
              error: error instanceof Error ? error.name : "error",
            }),
          );
        throw refusal.error;
      }
      // The refusal stands whether or not its record lands.
      await deps
        .recordAccountRefusal?.({
          sessionId: body.session_id,
          attemptId: body.attempt_id,
          turnId: chosen?.turnId ?? null,
          owner: refusal.owner,
        })
        .then((result) =>
          deps.logger.info("Budget account refusal kept", {
            session_id: body.session_id,
            attempt_id: body.attempt_id,
            result,
          }),
        )
        .catch((error: unknown) =>
          deps.logger.warn("Budget account refusal not recorded", {
            session_id: body.session_id,
            attempt_id: body.attempt_id,
            error: error instanceof Error ? error.name : "error",
          }),
        );
      throw refusal.error;
    }
    case "unknown_attempt":
      throw unknownAttempt();
    case "conflict":
      throw conflict();
  }
}
