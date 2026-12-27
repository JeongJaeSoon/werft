import { randomUUID } from "node:crypto";
import {
  createLogForwarder,
  type LogForwarder,
  postLogLines,
} from "@werft-ai/system/log-forward";

import type { ProxyLogger } from "./logger.ts";

/**
 * This proxy's log lines on their way to the authorizer's listener, from
 * where the api sends them to a monitoring tool. No call through the proxy
 * waits for them, and those the api does not take are dropped.
 */
export function startLogLines(options: {
  authorizerUrl: string;
  token: string;
  /** Writes to stdout alone, or what is said of the sending would be sent. */
  local: ProxyLogger;
}): LogForwarder {
  const { local, token } = options;
  const headers = {
    authorization: `Bearer ${token}`,
    "werft-instance-id": randomUUID(),
  };
  const lines = createLogForwarder({
    onDropped: (count) =>
      local.warn("Telemetry dropped", {
        event: "monitoring.dropped",
        signal: "logs",
        count,
      }),
  });
  lines.open(
    postLogLines(
      new URL("/egress-logs", options.authorizerUrl).href,
      () => headers,
    ),
  );
  return lines;
}
