import { busyAdmit } from "./busy-answers.ts";
import { startFakeAnthropicServer } from "./fakes/anthropic.ts";
import { createRequestLog } from "./fakes/request-log.ts";

// fake-messages as scripts/verify/compose.busy-messages.yml runs it: the same
// scripted answers, but a busy run's engine calls are first turned away
// (busy-answers.ts). Each call of a run is logged with when it came.
const FALLBACK = "Hello from the local fake Messages API.";
const KEEP_RECORDED = 1000;

const port = Number(process.env.FAKE_MESSAGES_PORT ?? "4010");
const log = createRequestLog(KEEP_RECORDED);
const server = startFakeAnthropicServer(
  (request) => log.reply(request, FALLBACK),
  {
    listen: { hostname: "0.0.0.0", port },
    keepRequests: 0,
    admit: busyAdmit((turn) =>
      console.log(
        JSON.stringify({
          msg: "Busy run call",
          at: new Date().toISOString(),
          ...turn,
        }),
      ),
    ),
  },
);

console.log(
  JSON.stringify({ msg: "Busy fake Messages API listening", url: server.url }),
);
process.on("SIGTERM", () => {
  server.stop();
  process.exit(0);
});
