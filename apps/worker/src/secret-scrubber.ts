import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import type { WorkerGatewayClient } from "@werft-ai/runtime-core";
import { hiddenValueIn, REDACTED, SecretScrubber } from "@werft-ai/system";

import type { WorkerLogger } from "./console-logger.ts";

export { SecretScrubber };
export const SCRUBBED = REDACTED;

/** Everything a claim hands this process that the engine's tools could print. */
export function claimSecrets(
  claim: BootstrapClaimResponse,
  bootstrapNonce: string,
): Array<string | undefined> {
  return [
    bootstrapNonce,
    claim.session_credential,
    claim.runtime_config.provider.auth.token,
    claim.workspace.repository?.access?.token,
    ...(claim.workspace.additional_repositories ?? []).map(
      (repository) => repository.access?.token,
    ),
    claim.repository_access?.token,
    claim.object_store.access.token,
    claim.packages.access.token,
    claim.egress_report?.token,
    ...(claim.runtime_config.mcp_servers ?? []).map((s) => s.access.token),
  ];
}

/**
 * The gateway as the event stream and the pending requests see it: the two
 * calls that carry what the engine said or asked go out scrubbed. The
 * engine's tools run with the engine's environment, and the launch
 * environment is theirs to read from PID 1, so a Bash call that prints a
 * value hands it to the model, and from there to a tool result or a reply.
 * This process itself is closed to them (process-hardening.ts), but what it
 * hands the engine and git is not. The tokens are attempt-scoped and
 * worthless off the worker's network, which bounds what a re-encoded value
 * that gets past the scrubber is worth.
 */
export function scrubbingGateway(
  gateway: Pick<
    WorkerGatewayClient,
    "appendEvents" | "pendingControl" | "registerPending"
  >,
  scrubber: SecretScrubber,
): Pick<
  WorkerGatewayClient,
  "appendEvents" | "pendingControl" | "registerPending"
> {
  return {
    appendEvents: (request) =>
      gateway.appendEvents(scrubber.forReader(request)),
    pendingControl: (request) => gateway.pendingControl(request),
    // Nobody is asked to allow a call they are not shown: a request that could
    // not be checked throws, and the call is refused.
    registerPending: async (request) =>
      gateway.registerPending(
        scrubber.scrub(request, { hidden: hiddenValueIn }),
      ),
  };
}

/**
 * The log gets the same treatment: an error message can quote what
 * the process holds. `scrubber` is read per line, because the claim that
 * brings most of the secrets arrives after the logger is handed out.
 */
export function scrubbingLogger(
  logger: WorkerLogger,
  scrubber: () => SecretScrubber | undefined,
): WorkerLogger {
  const scrubbed =
    (write: WorkerLogger["info"]) =>
    (event: string, fields?: Record<string, unknown>): void => {
      const current = scrubber();
      write(
        event,
        current === undefined || fields === undefined
          ? fields
          : current.forLog(fields),
      );
    };
  return {
    info: scrubbed((event, fields) => logger.info(event, fields)),
    warn: scrubbed((event, fields) => logger.warn(event, fields)),
    error: scrubbed((event, fields) => logger.error(event, fields)),
    identify: (ids) => logger.identify?.(ids),
  };
}
