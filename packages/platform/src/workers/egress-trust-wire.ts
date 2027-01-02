import { X509Certificate } from "node:crypto";
import type { BootstrapClaimRequest, EgressTrust } from "@werft-ai/contracts";
import type { EgressCaRecord } from "./ports/egress-ca.ts";
import type { ClaimInput } from "./ports/worker-unit-of-work.ts";

/**
 * What a session starting now trusts for inspected HTTPS, handed to a worker
 * that announced `egress_trust`. Absent, a claim hands none.
 */
export type EgressTrustSource = {
  trusted(): Promise<readonly EgressCaRecord[]>;
  // The read failed and the claim went on handing none: the attempt's tools
  // then fail at an inspected address, never pass it unchecked.
  onUnread(failure: { attemptId: string; reason: string }): void;
};

export const trustOnWire = (
  records: readonly EgressCaRecord[],
): EgressTrust => ({
  certificates: records.map((record) => ({
    fingerprint: record.fingerprint,
    pem: new X509Certificate(record.certificate).toString(),
  })),
});

/** One claim's handout of the authorities, read before the claim runs. */
export type EgressTrustHandout = {
  /** What the claim keeps on the attempt: the fingerprints it hands. */
  input: Pick<ClaimInput, "egressCaFingerprints">;
  /** What the claim answers with. */
  response: { egress_trust?: EgressTrust };
  /** The read failed: a log line with the error's name alone as reason. */
  reportUnread(attemptId: string): void;
};

// Read before the claim, so the attempt keeps the fingerprints of exactly
// what its worker is handed.
export async function egressTrustForClaim(
  source: EgressTrustSource | undefined,
  request: BootstrapClaimRequest,
): Promise<EgressTrustHandout> {
  const none: EgressTrustHandout = {
    input: {},
    response: {},
    reportUnread: () => {},
  };
  if (source === undefined || request.capabilities?.egress_trust !== true) {
    return none;
  }
  try {
    const records = await source.trusted();
    if (records.length === 0) return none;
    const wire = trustOnWire(records);
    return {
      input: {
        egressCaFingerprints: wire.certificates.map(
          (certificate) => certificate.fingerprint,
        ),
      },
      response: { egress_trust: wire },
      reportUnread: () => {},
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    return {
      ...none,
      reportUnread: (attemptId) => source.onUnread({ attemptId, reason }),
    };
  }
}
