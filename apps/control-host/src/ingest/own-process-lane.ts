// The lane of the server's own processes that are not the api: the slack
// role, the scheduler and the reconciler, each under a token of its own that
// opens nothing but this listener.

import type { IngestGrant } from "./ports.ts";

/** Which of a service's processes is sending: a random id it made at its start. */
export const INSTANCE_HEADER = "werft-instance-id";

const INSTANCE = /^[0-9a-f-]{36}$/;

/** What `service`, by its token, may write: the name is never the sender's word. */
export function ownProcessGrant(
  service: string,
  headers: Headers,
): IngestGrant {
  const instance = headers.get(INSTANCE_HEADER) ?? "";
  return {
    rateKey: `service:${service}`,
    traceIds: async () => null,
    identity: {
      span: {},
      resource: {
        "service.name": service,
        "service.instance.id": INSTANCE.test(instance) ? instance : service,
      },
    },
    engine: null,
    fenced: false,
    ownProcess: true,
  };
}
