import { randomBytes } from "node:crypto";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { EgressPurpose } from "./ports/worker-unit-of-work.ts";

// Prefixes say which route a token is for when one turns up in a log or an
// event; the gateway never trusts them, the stored purpose decides.
const EGRESS_TOKEN_PREFIXES: Record<EgressPurpose, string> = {
  provider: "wep",
  repository: "wer",
  object_store: "weo",
  mcp: "wem",
  packages: "wek",
};

export function generateEgressToken(purpose: EgressPurpose): string {
  return `${EGRESS_TOKEN_PREFIXES[purpose]}_${randomBytes(32).toString("base64url")}`;
}

// Not an EgressPurpose: the token is a lookup key the proxy reports a
// refusal with, and no route authorizes it.
// Issued only to a worker that binds it to its own address before its engine
// starts; any other runs without the allowed addresses.
export function issueEgressReportToken(
  capabilities: WorkerCapabilities | undefined,
): string | undefined {
  return capabilities?.egress_start_bind === true
    ? `wed_${randomBytes(32).toString("base64url")}`
    : undefined;
}
