import type { ProviderExchanges } from "@werft-ai/platform";
import { z } from "zod";
import { countedOf, usageSchema } from "./usage.ts";

// Open a provider call before calling upstream, with what its request alone
// says it may use, where the session's budget is judged; renew one still
// streaming; release one the provider never billed; cut one sent and ended
// before any answer, settled at once at an estimate. A session's calls only.
const exchangeCall = {
  exchange_id: z.string().uuid(),
  session_id: z.string().uuid(),
  attempt_id: z.string().min(1).max(256),
  reserve: usageSchema,
};
export const exchangeRequestSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("open"), ...exchangeCall }).strict(),
  z.object({ op: z.literal("renew"), exchange_id: z.string().uuid() }).strict(),
  z.object({ op: z.literal("release"), ...exchangeCall }).strict(),
  z.object({ op: z.literal("cut"), ...exchangeCall }).strict(),
]);

// The proxy calls upstream only on an open answered `open`; a renewal's
// and a release's answers only say what was done.
export async function recordExchange(
  exchanges: ProviderExchanges,
  body: z.infer<typeof exchangeRequestSchema>,
  title: boolean,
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
  const opened = await exchanges.open(call, title);
  return opened === "created"
    ? Response.json({ state: "open" }, { status: 201 })
    : Response.json({ state: opened });
}
