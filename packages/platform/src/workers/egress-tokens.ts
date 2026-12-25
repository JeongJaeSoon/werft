import type { WorkerCapabilities } from "@werft-ai/contracts";
import { mint } from "@werft-ai/system";
import type { EgressPurpose } from "./ports/worker-unit-of-work.ts";

// The gateway never trusts how a token starts: the stored purpose decides
// which route it is for.
const EGRESS_TOKENS = {
  provider: "providerToken",
  repository: "repositoryToken",
  object_store: "objectStoreToken",
  mcp: "mcpToken",
  packages: "packagesToken",
} as const satisfies Record<EgressPurpose, string>;

export const generateEgressToken = (purpose: EgressPurpose) =>
  mint(EGRESS_TOKENS[purpose]);

// Not an EgressPurpose: the trace id is a lookup key the proxy reports a
// refusal with, and no route authorizes it.
// Issued only to a worker that binds it to its own address before its engine
// starts; any other runs without the allowed addresses.
export function issueEgressReportToken(
  capabilities: WorkerCapabilities | undefined,
) {
  return capabilities?.egress_start_bind === true
    ? mint("egressTraceId")
    : undefined;
}
