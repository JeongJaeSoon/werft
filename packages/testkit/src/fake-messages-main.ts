import { startFakeAnthropicServer } from "./fake-anthropic.ts";
import {
  bucketFrom,
  createAdmissionLog,
  createRefusalLog,
  rateLimitResponse,
} from "./fake-bucket.ts";
import { latencyFrom } from "./fake-latency.ts";
import { createRequestLog } from "./request-log.ts";
import { costOf, specIdOf } from "./scripted-messages.ts";

// The local stack's Messages API: the `fake-messages` connection in
// tests/fixtures/settings/fake-model.json points here, so a session runs end to end without an
// Anthropic account. A message carrying a GATE-SPEC plays that script
// (docs/quickstart.md, tests/e2e); any other gets the same short answer.
const FALLBACK = "Hello from the local fake Messages API.";
// Bounded, since the stack may run for days and under load.
const KEEP_RECORDED = 1000;

const port = Number(process.env.FAKE_MESSAGES_PORT ?? "4010");
const controlPort = Number(process.env.FAKE_MESSAGES_CONTROL_PORT ?? "4011");
const log = createRequestLog(KEEP_RECORDED);
// Both off unless a load run's stack sets them (tests/e2e/compose.yml).
const bucket = bucketFrom(process.env.FAKE_MESSAGES_BUCKET);
const refusals = createRefusalLog(KEEP_RECORDED);
const admissions = createAdmissionLog(KEEP_RECORDED);
// While a test holds them (POST /decisions/hold on the control port), the
// Decisions answers wait, so it can read the judgment's ledger mid-call.
let holdingDecisions = false;
const heldDecisions: (() => void)[] = [];
let answeredDecisions = 0;
const server = startFakeAnthropicServer(
  (request) => log.reply(request, FALLBACK),
  // The log above is the record; the server keeps no request bodies.
  {
    listen: { hostname: "0.0.0.0", port },
    keepRequests: 0,
    latencyMs: latencyFrom(process.env.FAKE_MESSAGES_LATENCY) ?? 0,
    holdDecision: async () => {
      if (holdingDecisions) {
        await new Promise<void>((resolve) => heldDecisions.push(resolve));
      }
      answeredDecisions += 1;
    },
    ...(bucket === undefined
      ? {}
      : {
          admit: (request) => {
            const cost = costOf(request);
            const refused = bucket.take(cost);
            if (refused === null) {
              admissions.add(specIdOf(request), cost);
              return undefined;
            }
            refusals.add(specIdOf(request), cost.class);
            return rateLimitResponse(refused.retryAfterSec);
          },
        }),
  },
);

// Which scripted step a model call has reached, so tests/e2e can act while a
// slow call is in flight rather than guess, and which earlier prompts the
// call carried as history, so a resume can be told from a fresh start
// (tests/e2e/restore-resume.sh). A port of its own: workers reach
// `port` through the egress proxy, and this one is on no allowlist, so no
// session reads what another one was asked. Only the e2e overlay publishes it.
Bun.serve({
  hostname: "0.0.0.0",
  port: controlPort,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok");
    // A load run reads what the bucket let through and turned away.
    if (url.pathname === "/bucket") {
      return bucket === undefined
        ? new Response("no bucket", { status: 404 })
        : Response.json(bucket.counts());
    }
    // ... and each request it turned away, past the `after` a load run last read.
    if (url.pathname === "/refused") {
      return bucket === undefined
        ? new Response("no bucket", { status: 404 })
        : Response.json(
            refusals.after(Number(url.searchParams.get("after") ?? 0) || 0),
          );
    }
    // ... and each request it let through, with its class and tokens.
    if (url.pathname === "/admitted") {
      return bucket === undefined
        ? new Response("no bucket", { status: 404 })
        : Response.json(
            admissions.after(Number(url.searchParams.get("after") ?? 0) || 0),
          );
    }
    if (url.pathname === "/decisions/hold" && request.method === "POST") {
      holdingDecisions = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/decisions/release" && request.method === "POST") {
      holdingDecisions = false;
      for (const release of heldDecisions.splice(0)) release();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/decisions") {
      return Response.json({
        held: heldDecisions.length,
        answered: answeredDecisions,
      });
    }
    if (url.pathname !== "/requests") {
      return new Response("not found", { status: 404 });
    }
    return Response.json(log.entries(url.searchParams.get("spec")));
  },
});

console.log(
  JSON.stringify({
    msg: "Fake Messages API listening",
    url: server.url,
    controlPort,
  }),
);
process.on("SIGTERM", () => {
  server.stop();
  process.exit(0);
});
