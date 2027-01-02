import { onStopSignals } from "../../role-start.ts";
import type { Achievements } from "./achievements.ts";
import type { ConversationRuntimes } from "./conversation-runtime.ts";
import type { Databases } from "./databases.ts";
import type { EgressListener } from "./egress-listener.ts";
import type { Environment } from "./environment.ts";
import type { GitHubWork } from "./github-work.ts";
import type { Handoffs } from "./handoffs.ts";
import type { Installation } from "./installation.ts";
import type { InternalApi } from "./internal-api.ts";
import type { Judgments } from "./judgments.ts";
import type { PublicApi } from "./public-api.ts";
import type { SessionEvents } from "./session-events.ts";
import type { WerftMcp } from "./werft-mcp.ts";
import type { WorkerGateway } from "./worker-gateway.ts";

export function stopOnSignals(
  parts: Environment &
    Databases &
    Installation &
    GitHubWork &
    Handoffs &
    Achievements &
    Judgments &
    WerftMcp &
    WorkerGateway &
    EgressListener &
    ConversationRuntimes &
    SessionEvents &
    PublicApi &
    InternalApi,
) {
  const {
    addressReports,
    shutdown,
    server,
    internalServer,
    authorizerListener,
    ingestListener,
    metricsServer,
    pushes,
    packageSecurity,
    environmentUpkeep,
    outcomeRefresher,
    dueReads,
    mentions,
    slackFiles,
    handoffPass,
    achievementJudge,
    m1Judgments,
    stream,
    notifier,
    conversationTurnNotifier,
    runtimeEnrollment,
    monitoring,
    pool,
    heartbeatDb,
    databases,
    addressPool,
    probePool,
  } = parts;
  // Pools close last: requests still draining hold their clients until then.
  onStopSignals(
    (signal) => {
      // Said before the drain, not after it: a replica killed while it drains
      // would leave a row that stands for whatever takes its address.
      void addressReports.stop();
      void shutdown.run(
        signal,
        // The authorizer drains with the API: a proxy exchange mid-regrant
        // gets its answer, and one refused after the stop rides its grace.
        [
          server,
          internalServer,
          ...(authorizerListener === undefined ? [] : [authorizerListener]),
          ingestListener,
          ...(metricsServer === undefined ? [] : [metricsServer]),
        ],
        [
          ...pushes.loops,
          ...packageSecurity.loops,
          ...environmentUpkeep.loops,
          { name: "outcome-refresher", close: () => outcomeRefresher.stop() },
          ...dueReads.closing,
          ...mentions.closing,
          ...slackFiles.loops,
          { name: "handoffs", close: () => handoffPass.stop() },
          { name: "achievement-judge", close: () => achievementJudge.stop() },
          ...(m1Judgments === undefined
            ? []
            : [{ name: "m1-judgments", close: () => m1Judgments.stop() }]),
          { name: "console-notifier", close: () => stream.close() },
          { name: "event-listener", close: () => notifier.close() },
          ...(conversationTurnNotifier === undefined
            ? []
            : [
                {
                  name: "conversation-turn-listener",
                  close: () => conversationTurnNotifier.close(),
                },
              ]),
          runtimeEnrollment.closer,
          // What was handed in and what this process wrote gets a bounded time
          // to reach the monitoring tool.
          { name: "telemetry-ingest", close: () => ingestListener.close() },
          { name: "monitoring", close: () => monitoring.close() },
          { name: "pool", close: () => pool.end() },
          { name: "heartbeat-pool", close: () => heartbeatDb.$client.end() },
          { name: "commit-notices", close: () => databases.notices.close() },
          {
            name: "address-pool",
            close: async () => {
              await addressReports.stop();
              await addressPool.end();
            },
          },
          { name: "probe-pool", close: () => probePool.end() },
        ],
      );
    },
    { once: false },
  );
}
